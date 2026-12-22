import { execFileSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { readFile } from 'node:fs/promises'
import vm from 'node:vm'
import { assert, test } from 'orca/testing'
import type { OrcaWorkerApi } from 'orca/worker'
import type { SkillsSnapshot } from './protocol'
import {
  MAX_SKILLS_SNAPSHOT_BYTES,
  buildGpu3SshArgs,
  buildRemoteViewCommand,
  buildSkillsSnapshot,
  fitSkillsSnapshotForTransport,
  openLocalSkillTarget,
  parseRemoteGpu3ScanOutput,
  parseSkillMarkdown,
  readDiskSkillsSnapshot,
  scanLocalSkills,
  scanRemoteGpu3Skills,
  validateLocalSkillOpenTarget,
  writeDiskSkillsSnapshot
} from './skills-collector'
import activate, { deactivate } from './worker'

function makeTempDir(prefix: string): string {
  return mkdtempSync(path.join(tmpdir(), prefix))
}

function writeSkill(dir: string, content: string): void {
  mkdirSync(dir, { recursive: true })
  writeFileSync(path.join(dir, 'SKILL.md'), content, 'utf8')
}

test('v0.10.0 parseSkillMarkdown: supports YAML block scalars (> / >- / | / |-), CRLF, quotes, and never leaks bare >', () => {
  const foldedStrip = parseSkillMarkdown(
    '---\r\nname: agentfork\r\ndescription: >-\r\n  Apply the AgentFork paradigm\r\n  across agy and codex.\r\n---\r\n# Body',
    'fallback'
  )
  assert.equal(foldedStrip.name, 'agentfork')
  assert.equal(foldedStrip.description, 'Apply the AgentFork paradigm across agy and codex.')

  const foldedPlain = parseSkillMarkdown(
    '---\nname: agent-reach\ndescription: >\n  全网多平台调研与网页读取。\n  支持 15 个平台。\n---\n',
    'fallback'
  )
  assert.equal(foldedPlain.name, 'agent-reach')
  assert.ok(foldedPlain.description.includes('全网多平台调研'))
  assert.ok(!/^[>|][+-]?$/.test(foldedPlain.description))

  const literal = parseSkillMarkdown(
    '---\nname: lit-skill\ndescription: |-\n  Line one.\n  Line two.\n---\n',
    'fallback'
  )
  assert.equal(literal.description, 'Line one. Line two.')

  const bareOnly = parseSkillMarkdown(
    '---\nname: broken-yaml\ndescription: >-\n---\n# Heading\n---\nActual body summary line for fallback.\n',
    'broken-yaml'
  )
  assert.equal(bareOnly.description, 'Actual body summary line for fallback.')

  const noFrontmatter = parseSkillMarkdown(
    '# My Skill\n\n---\n\n```bash\necho skip\n```\n\nFirst meaningful paragraph with **bold** and `code` text.\n',
    'plain-dir'
  )
  assert.equal(noFrontmatter.name, 'plain-dir')
  assert.equal(
    noFrontmatter.description,
    'First meaningful paragraph with bold and code text.'
  )

  const longBody = parseSkillMarkdown(`# Title\n\n${'x'.repeat(240)}\n`, 'long-skill')
  assert.ok(longBody.description.length <= 160)
  assert.ok(longBody.description.endsWith('…'))
})

test('v0.10.0 scanLocalSkills: deduplicates Bot/Global/Project symlink mirrors and reads bot.json real names', () => {
  const root = makeTempDir('bpb-skills-local-')
  try {
    const botsDir = path.join(root, '.orca', 'bots')
    // Bot 1: real display name "内容出版" with .agents/skills and .claude/skills symlinked to skills/
    const bot1 = path.join(botsDir, 'bot')
    mkdirSync(path.join(bot1, '.agents'), { recursive: true })
    mkdirSync(path.join(bot1, '.claude'), { recursive: true })
    writeFileSync(path.join(bot1, 'bot.json'), JSON.stringify({ name: '内容出版' }), 'utf8')
    writeSkill(
      path.join(bot1, 'skills', 'rss-zh'),
      '---\nname: rss-zh\ndescription: "英文 RSS 精译"\n---\n'
    )
    symlinkSync(path.join(bot1, 'skills'), path.join(bot1, '.agents', 'skills'))
    symlinkSync(path.join(bot1, 'skills'), path.join(bot1, '.claude', 'skills'))

    // Bot 2: missing bot.json falls back to directory name
    const bot2 = path.join(botsDir, 'custom-bot')
    writeSkill(
      path.join(bot2, 'skills', 'gpu-pool'),
      '---\nname: gpu-pool\ndescription: >-\n  跨机 GPU 调度\n---\n'
    )
    // Non-symlink duplicate copy in .claude/skills should still deduplicate by name
    writeSkill(
      path.join(bot2, '.claude', 'skills', 'gpu-pool'),
      '---\nname: gpu-pool\ndescription: duplicate copy\n---\n'
    )

    // Local global skills with symlinks across .agents, .claude, .gemini + external target symlink + AppleDouble noise
    const externalTarget = path.join(root, 'external-repo', 'agentfork')
    writeSkill(
      externalTarget,
      '---\nname: agentfork\ndescription: >-\n  Brain/Worker separation\n---\n'
    )
    const globalAgents = path.join(root, '.agents', 'skills')
    const globalClaude = path.join(root, '.claude', 'skills')
    const globalGemini = path.join(root, '.gemini', 'config', 'skills')
    mkdirSync(globalAgents, { recursive: true })
    mkdirSync(globalClaude, { recursive: true })
    mkdirSync(globalGemini, { recursive: true })
    symlinkSync(externalTarget, path.join(globalAgents, 'agentfork'))
    symlinkSync(externalTarget, path.join(globalClaude, 'agentfork'))
    symlinkSync(externalTarget, path.join(globalGemini, 'agentfork'))
    // AppleDouble noise file and empty folder without SKILL.md
    writeFileSync(path.join(globalAgents, '._ghost'), 'noise', 'utf8')
    mkdirSync(path.join(globalAgents, 'empty-dir'), { recursive: true })

    // Local project repo with .agents/skills and .claude/skills symlink
    const projRepo = path.join(root, 'Projects', 'my-app')
    writeSkill(
      path.join(projRepo, '.agents', 'skills', 'deploy-app'),
      '---\nname: deploy-app\ndescription: Deploy app safely\n---\n'
    )
    mkdirSync(path.join(projRepo, '.claude'), { recursive: true })
    symlinkSync(
      path.join(projRepo, '.agents', 'skills'),
      path.join(projRepo, '.claude', 'skills')
    )

    const res = scanLocalSkills({
      homeDir: root,
      botsDir,
      projectRepos: [
        { name: 'my-app', path: projRepo },
        { name: 'bot-home-ignored', path: bot1 }
      ]
    })

    assert.equal(res.botSkills.length, 2)
    assert.equal(res.bots.length, 2)
    const pubSkill = res.botSkills.find((s) => s.name === 'rss-zh')
    assert.ok(pubSkill)
    assert.equal(pubSkill.botName, '内容出版')
    assert.equal(pubSkill.canonicalPath, '~/.orca/bots/bot/skills/rss-zh/SKILL.md')
    assert.deepEqual(pubSkill.mirrors, ['skills', '.agents', '.claude'])

    const customSkill = res.botSkills.find((s) => s.name === 'gpu-pool')
    assert.ok(customSkill)
    assert.equal(customSkill.botName, 'custom-bot')
    assert.deepEqual(customSkill.mirrors, ['skills', '.claude'])

    assert.equal(res.globalSkills.length, 1)
    assert.equal(res.globalSkills[0].name, 'agentfork')
    assert.equal(res.globalSkills[0].canonicalPath, '~/.agents/skills/agentfork/SKILL.md')
    assert.deepEqual(res.globalSkills[0].mirrors, ['agents', 'claude', 'gemini'])

    assert.equal(res.projectSkills.length, 1)
    assert.equal(res.projectSkills[0].projectName, 'my-app')
    assert.deepEqual(res.projectSkills[0].mirrors, ['.agents', '.claude'])
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})

test('v0.10.0 remote gpu3 parser, cross-machine matching, SSH ControlMaster args, and fallback', async () => {
  const sshArgs = buildGpu3SshArgs('gpu3_ali', 3, '/tmp/orca-ssh-cm-501')
  assert.ok(sshArgs.includes('ControlMaster=auto'))
  assert.ok(sshArgs.includes('ControlPath=/tmp/orca-ssh-cm-501/%C'))
  assert.ok(sshArgs.includes('gpu3_ali'))

  const rawRemoteStdout = JSON.stringify({
    entries: [
      {
        entryName: 'token-guard',
        displayPath: '~/.agents/skills/token-guard/SKILL.md',
        displayDir: '~/.agents/skills/token-guard',
        realPath: '/mnt/disk2/home/.gemini/config/skills/token-guard/SKILL.md',
        mirror: 'agents',
        head: '---\nname: token-guard\ndescription: >-\n  Protect token budgets.\n---\n'
      },
      {
        entryName: 'agentfork',
        displayPath: '~/.agents/skills/agentfork/SKILL.md',
        displayDir: '~/.agents/skills/agentfork',
        realPath: '/mnt/disk2/Projects/AgentFork/skills/agentfork/SKILL.md',
        mirror: 'agents',
        head: '---\nname: agentfork\ndescription: >-\n  Brain/Worker split\n---\n'
      },
      {
        entryName: 'agentfork',
        displayPath: '~/.claude/skills/agentfork/SKILL.md',
        displayDir: '~/.claude/skills/agentfork',
        realPath: '/mnt/disk2/Projects/AgentFork/skills/agentfork/SKILL.md',
        mirror: 'claude',
        head: '---\nname: agentfork\ndescription: dup\n---\n'
      },
      {
        entryName: 'gpu-pool',
        displayPath: '~/.agents/skills/gpu-pool/SKILL.md',
        displayDir: '~/.agents/skills/gpu-pool',
        realPath: '/mnt/disk2/home/.gemini/config/skills/gpu-pool/SKILL.md',
        mirror: 'agents',
        head: '---\nname: gpu-pool\ndescription: Shared GPU scheduler\n---\n'
      }
    ]
  })

  const parsedGpu3 = parseRemoteGpu3ScanOutput(rawRemoteStdout, 'gpu3_ali')
  assert.equal(parsedGpu3.length, 3)
  const af = parsedGpu3.find((s) => s.name === 'agentfork')
  assert.ok(af)
  assert.deepEqual(af.mirrors, ['agents', 'claude'])
  assert.equal(af.description, 'Brain/Worker split')

  const snap = buildSkillsSnapshot({
    botSkills: [
      {
        id: 'bot:rsi-kaggle:gpu-pool',
        name: 'gpu-pool',
        description: 'GPU pool',
        scope: 'bot',
        botName: 'rsi-kaggle',
        botDirName: 'rsi-kaggle',
        canonicalPath: '~/.orca/bots/rsi-kaggle/skills/gpu-pool/SKILL.md',
        dirPath: '~/.orca/bots/rsi-kaggle/skills/gpu-pool',
        mirrors: ['skills']
      }
    ],
    globalSkills: [
      {
        id: 'global:agentfork',
        name: 'agentfork',
        description: 'AgentFork',
        scope: 'global',
        canonicalPath: '~/.agents/skills/agentfork/SKILL.md',
        dirPath: '~/.agents/skills/agentfork',
        mirrors: ['agents']
      }
    ],
    projectSkills: [],
    bots: [{ botName: 'rsi-kaggle', botDirName: 'rsi-kaggle', count: 1 }],
    gpu3Skills: parsedGpu3,
    remote: {
      host: 'gpu3',
      connectedVia: 'gpu3_ali',
      status: 'online',
      fetchedAt: 1700000000000,
      lastAttemptAt: 1700000000000,
      error: null,
      fromCache: false
    }
  })

  assert.equal(snap.counts.gpu3, 3)
  assert.equal(snap.counts.gpu3Only, 1)
  assert.equal(snap.counts.total, 3) // 1 bot + 1 global + 1 gpu3Only
  const botGpuPool = snap.skills.find((s) => s.id === 'bot:rsi-kaggle:gpu-pool')
  assert.equal(botGpuPool?.alsoOnGpu3, true)
  const remoteTokenGuard = snap.skills.find((s) => s.id === 'gpu3:token-guard')
  assert.equal(remoteTokenGuard?.gpu3Only, true)
  const remoteGpuPool = snap.skills.find((s) => s.id === 'gpu3:gpu-pool')
  assert.equal(remoteGpuPool?.gpu3Only, false)
  assert.deepEqual(remoteGpuPool?.sharedWithLocalScopes, ['rsi-kaggle'])

  // Test fallback from gpu3_ali -> gpu3
  const triedHosts: string[] = []
  const remoteRes = await scanRemoteGpu3Skills({
    hosts: ['gpu3_ali', 'gpu3'],
    disableControlMaster: true,
    runner: async (_file, args) => {
      const host = args[args.indexOf('--') + 1]
      triedHosts.push(host)
      if (host === 'gpu3_ali') throw new Error('Connection timed out')
      return { stdout: rawRemoteStdout, stderr: '' }
    }
  })
  assert.deepEqual(triedHosts, ['gpu3_ali', 'gpu3'])
  assert.equal(remoteRes.ok, true)
  assert.equal(remoteRes.connectedVia, 'gpu3')
  assert.equal(remoteRes.skills.length, 3)
})

test('v0.10.0 fail-closed cache cap (<160 KiB) & isolated disk cache read/write', () => {
  const dir = makeTempDir('bpb-skills-cache-')
  try {
    const cacheFile = path.join(dir, 'skills-snapshot-v1.json')
    const hugeSkills = Array.from({ length: 1500 }, (_, i) => ({
      id: `global:skill-${i}`,
      name: `skill-${String(i).padStart(4, '0')}`,
      description: `Detailed description ${'A'.repeat(280)} #${i}`,
      scope: 'global' as const,
      canonicalPath: `~/.agents/skills/skill-${i}/SKILL.md`,
      dirPath: `~/.agents/skills/skill-${i}`,
      mirrors: ['agents', 'claude', 'gemini']
    }))
    const bigSnap = buildSkillsSnapshot({
      botSkills: [],
      globalSkills: hugeSkills,
      projectSkills: [],
      bots: [],
      gpu3Skills: [],
      remote: {
        host: 'gpu3',
        connectedVia: null,
        status: 'offline',
        fetchedAt: null,
        lastAttemptAt: null,
        error: null,
        fromCache: false
      }
    })
    const fitted = fitSkillsSnapshotForTransport(bigSnap, MAX_SKILLS_SNAPSHOT_BYTES)
    const byteLen = Buffer.byteLength(JSON.stringify(fitted), 'utf8')
    assert.ok(byteLen <= MAX_SKILLS_SNAPSHOT_BYTES, `Expected <= ${MAX_SKILLS_SNAPSHOT_BYTES}, got ${byteLen}`)
    assert.ok(byteLen < 160 * 1024)

    assert.equal(writeDiskSkillsSnapshot(cacheFile, fitted), true)
    const loaded = readDiskSkillsSnapshot(cacheFile)
    assert.ok(loaded)
    assert.equal(loaded.snapshot.version, 1)
    assert.equal(loaded.snapshot.skills.length, fitted.skills.length)
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('v0.10.0 validateLocalSkillOpenTarget: allows allowlisted files/dirs & symlinks, blocks traversal and arbitrary paths', async () => {
  const root = makeTempDir('bpb-skills-sec-')
  try {
    const agentsDir = path.join(root, '.agents', 'skills')
    const realSkillDir = path.join(agentsDir, 'safe-skill')
    writeSkill(realSkillDir, '---\nname: safe-skill\ndescription: ok\n---\n')

    const externalRealDir = path.join(root, 'external', 'linked-skill')
    writeSkill(externalRealDir, '---\nname: linked-skill\ndescription: linked\n---\n')
    symlinkSync(externalRealDir, path.join(agentsDir, 'linked-skill'))

    const secretFile = path.join(root, '.ssh', 'id_rsa')
    mkdirSync(path.dirname(secretFile), { recursive: true })
    writeFileSync(secretFile, 'SECRET', 'utf8')

    // Valid file & dir
    const okFile = validateLocalSkillOpenTarget('~/.agents/skills/safe-skill/SKILL.md', 'file', {
      homeDir: root
    })
    assert.equal(okFile.ok, true)
    const okDir = validateLocalSkillOpenTarget('~/.agents/skills/safe-skill', 'dir', {
      homeDir: root
    })
    assert.equal(okDir.ok, true)

    // Valid symlinked skill under ~/.agents/skills
    const okLink = validateLocalSkillOpenTarget('~/.agents/skills/linked-skill/SKILL.md', 'file', {
      homeDir: root
    })
    assert.equal(okLink.ok, true)

    // Blocked: remote gpu3 path
    const blockRemote = validateLocalSkillOpenTarget('gpu3:~/.agents/skills/token-guard/SKILL.md', 'file', {
      homeDir: root
    })
    assert.equal(blockRemote.ok, false)

    // Blocked: traversal
    const blockTrav = validateLocalSkillOpenTarget('~/.agents/skills/../../.ssh/id_rsa', 'file', {
      homeDir: root
    })
    assert.equal(blockTrav.ok, false)

    // Blocked: outside allowlist
    const blockOutside = validateLocalSkillOpenTarget(secretFile, 'file', { homeDir: root })
    assert.equal(blockOutside.ok, false)

    // Blocked: non-SKILL.md inside skill dir
    writeFileSync(path.join(realSkillDir, 'other.txt'), 'nope', 'utf8')
    const blockOther = validateLocalSkillOpenTarget('~/.agents/skills/safe-skill/other.txt', 'file', {
      homeDir: root
    })
    assert.equal(blockOther.ok, false)

    // openLocalSkillTarget invokes openRunner with verified realpath
    const openedCalls: Array<{ file: string; args: string[] }> = []
    const openRes = await openLocalSkillTarget('~/.agents/skills/safe-skill/SKILL.md', 'file', {
      homeDir: root,
      platform: 'darwin',
      openRunner: async (file, args) => {
        openedCalls.push({ file, args })
      }
    })
    assert.equal(openRes.ok, true)
    assert.equal(openedCalls.length, 1)
    assert.equal(openedCalls[0].file, 'open')
    assert.ok(openedCalls[0].args[0].endsWith('/safe-skill/SKILL.md'))
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})

test('v0.10.0 worker RPC skills.get & skills.open: non-blocking local return, background skills.updated, degraded cache retention', async () => {
  const root = makeTempDir('bpb-skills-worker-')
  try {
    const botsDir = path.join(root, '.orca', 'bots')
    const botDir = path.join(botsDir, 'orca')
    mkdirSync(botDir, { recursive: true })
    writeFileSync(path.join(botDir, 'bot.json'), JSON.stringify({ name: 'orca 插件' }), 'utf8')
    writeSkill(
      path.join(botDir, 'skills', 'orca-plugin-sync'),
      '---\nname: orca-plugin-sync\ndescription: >-\n  Sync Orca plugins\n---\n'
    )
    writeSkill(
      path.join(root, '.agents', 'skills', 'agent-reach'),
      '---\nname: agent-reach\ndescription: Web research\n---\n'
    )

    const cachePath = path.join(root, 'cache', 'skills-snapshot-v1.json')
    const handlers = new Map<string, (input: unknown) => Promise<unknown>>()
    const posted: Array<{ event: string; payload: unknown }> = []

    const mockOrca = {
      log: () => {},
      settings: {
        get: async () => ({}),
        onDidChange: () => ({ dispose: () => {} })
      },
      events: {
        on: () => ({ dispose: () => {} })
      },
      commands: {
        register: () => ({ dispose: () => {} })
      },
      host: {
        has: () => false,
        call: async () => ({})
      },
      panels: {
        handle: (name: string, fn: (input: unknown) => Promise<unknown>) => {
          handlers.set(name, fn)
          return { dispose: () => {} }
        },
        post: (event: string, payload: unknown) => {
          posted.push({ event, payload })
        }
      }
    } as unknown as OrcaWorkerApi

    let shouldFailRemote = false
    let clock = 1700000100000
    const opened: string[] = []

    activate(mockOrca, {
      disableStatusBarPolling: true,
      dagCachePath: null,
      boardCachePath: null,
      skillsCachePath: cachePath,
      skillsHomeDir: root,
      skillsBotsDir: botsDir,
      skillsProjectRepos: [],
      statusBarNow: () => clock,
      skillsOpenRunner: async (_f, args) => {
        opened.push(args[0])
      },
      skillsRemoteRunner: async () => {
        await new Promise((r) => setTimeout(r, 25))
        if (shouldFailRemote) {
          throw new Error('Connection timed out')
        }
        return {
          stdout: JSON.stringify({
            entries: [
              {
                entryName: 'token-guard',
                displayPath: '~/.agents/skills/token-guard/SKILL.md',
                displayDir: '~/.agents/skills/token-guard',
                realPath: '/remote/token-guard/SKILL.md',
                mirror: 'agents',
                head: '---\nname: token-guard\ndescription: Guard tokens\n---\n'
              }
            ]
          }),
          stderr: ''
        }
      }
    })

    const skillsGet = handlers.get('skills.get')
    const skillsOpen = handlers.get('skills.open')
    assert.ok(skillsGet && skillsOpen)

    // 1) Immediate non-blocking local return before remote resolves
    const first = (await skillsGet({})) as SkillsSnapshot
    assert.equal(first.counts.bot, 1)
    assert.equal(first.counts.global, 1)
    assert.equal(first.remote.status, 'pending')

    // Wait for background remote refresh to post skills.updated
    await new Promise((r) => setTimeout(r, 80))
    const pushed1 = posted.filter((p) => p.event === 'skills.updated').at(-1)?.payload as SkillsSnapshot
    assert.ok(pushed1)
    assert.equal(pushed1.remote.status, 'online')
    assert.equal(pushed1.counts.gpu3, 1)
    assert.equal(pushed1.counts.gpu3Only, 1)
    const savedFetchedAt = pushed1.remote.fetchedAt
    assert.ok(typeof savedFetchedAt === 'number')

    // 2) Simulate gpu3 disconnect on forced refresh -> degrades gracefully while preserving cached gpu3 skills & fetchedAt
    shouldFailRemote = true
    clock += 120_000
    await skillsGet({ force: true })
    await new Promise((r) => setTimeout(r, 80))
    const pushed2 = posted.filter((p) => p.event === 'skills.updated').at(-1)?.payload as SkillsSnapshot
    assert.equal(pushed2.remote.status, 'degraded')
    assert.equal(pushed2.remote.fromCache, true)
    assert.equal(pushed2.remote.fetchedAt, savedFetchedAt)
    assert.equal(pushed2.counts.gpu3, 1)
    assert.ok(pushed2.remote.error && pushed2.remote.error.length > 0)

    // 3) skills.open allows valid local skill and rejects traversal
    const openOk = (await skillsOpen({
      path: '~/.orca/bots/orca/skills/orca-plugin-sync/SKILL.md',
      mode: 'file'
    })) as { ok: boolean }
    assert.equal(openOk.ok, true)
    assert.equal(opened.length, 1)

    const openBad = (await skillsOpen({
      path: '~/.agents/skills/../../etc/passwd',
      mode: 'file'
    })) as { ok: boolean }
    assert.equal(openBad.ok, false)
  } finally {
    deactivate()
    rmSync(root, { recursive: true, force: true })
  }
})

test('v0.10.0 panel UI Scheme B: top dual tabs, 3-col overview cards + toggle drill-down, cross-scope search, degraded banner, XSS-safe & zero inline style', async () => {
  const appJs = await readFile(path.join(process.cwd(), 'panel', 'app.js'), 'utf8')
  const manifest = JSON.parse(await readFile(path.join(process.cwd(), 'orca-plugin.json'), 'utf8'))

  // Manifest guard: 0.10.0 with ZERO new capabilities or settings
  assert.equal(manifest.version, '0.10.0')
  assert.deepEqual(
    manifest.capabilities.map((c: { kind: string }) => c.kind),
    ['workspace:read', 'workspace:write', 'agent:read', 'settings:own']
  )

  const listeners = new Map<string, (ev: unknown) => void>()
  const pluginListeners = new Map<string, (payload: unknown) => void>()
  const storageMap = new Map<string, string>()
  const copiedTexts: string[] = []
  const openCalls: unknown[] = []

  const skillsSnap: SkillsSnapshot = {
    version: 1,
    updatedAt: Date.now(),
    localScannedAt: Date.now(),
    bots: [
      { botName: 'rsi-kaggle', botDirName: 'rsi-kaggle', count: 1 },
      { botName: 'orca 插件', botDirName: 'orca', count: 1 }
    ],
    skills: [
      {
        id: 'bot:rsi-kaggle:gpu-pool',
        name: 'gpu-pool',
        description: '跨机 GPU 调度器 <img src=x onerror=alert(1)>',
        scope: 'bot',
        botName: 'rsi-kaggle',
        botDirName: 'rsi-kaggle',
        canonicalPath: '~/.orca/bots/rsi-kaggle/skills/gpu-pool/SKILL.md',
        dirPath: '~/.orca/bots/rsi-kaggle/skills/gpu-pool',
        mirrors: ['skills', '.agents', '.claude'],
        alsoOnGpu3: true
      },
      {
        id: 'bot:orca:orca-plugin-sync',
        name: 'orca-plugin-sync',
        description: '本机与配对电脑插件同步',
        scope: 'bot',
        botName: 'orca 插件',
        botDirName: 'orca',
        canonicalPath: '~/.orca/bots/orca/skills/orca-plugin-sync/SKILL.md',
        dirPath: '~/.orca/bots/orca/skills/orca-plugin-sync',
        mirrors: ['skills', '.agents', '.claude'],
        alsoOnGpu3: false
      },
      {
        id: 'gpu3:token-guard',
        name: 'token-guard',
        description: '远端 Token 保护',
        scope: 'gpu3',
        canonicalPath: 'gpu3:~/.agents/skills/token-guard/SKILL.md',
        dirPath: 'gpu3:~/.agents/skills/token-guard',
        mirrors: ['agents'],
        gpu3Only: true,
        remoteCommand: "ssh gpu3_ali 'cat \"$HOME/\"'\\''.agents/skills/token-guard/SKILL.md'\\'''"
      },
      {
        id: 'gpu3:gpu-pool',
        name: 'gpu-pool',
        description: '跨机 GPU 调度器',
        scope: 'gpu3',
        canonicalPath: 'gpu3:~/.agents/skills/gpu-pool/SKILL.md',
        dirPath: 'gpu3:~/.agents/skills/gpu-pool',
        mirrors: ['agents'],
        gpu3Only: false,
        sharedWithLocalScopes: ['rsi-kaggle']
      },
      {
        id: 'global:agent-reach',
        name: 'agent-reach',
        description: '全网多平台调研',
        scope: 'global',
        canonicalPath: '~/.agents/skills/agent-reach/SKILL.md',
        dirPath: '~/.agents/skills/agent-reach',
        mirrors: ['agents', 'claude'],
        alsoOnGpu3: false
      }
    ],
    counts: {
      total: 4,
      scopeTotal: 5,
      bot: 2,
      global: 1,
      project: 0,
      gpu3: 2,
      gpu3Only: 1
    },
    remote: {
      host: 'gpu3',
      connectedVia: 'gpu3_ali',
      status: 'online',
      fetchedAt: Date.now() - 60_000,
      lastAttemptAt: Date.now() - 60_000,
      error: null,
      fromCache: false
    },
    note: null
  }

  let appHtml = ''
  let dynamicHtml = ''
  const dynamicNode = {
    get innerHTML() {
      return dynamicHtml
    },
    set innerHTML(v: string) {
      dynamicHtml = v
    }
  }
  const appNode = {
    get innerHTML() {
      return appHtml
    },
    set innerHTML(v: string) {
      appHtml = v
      const marker = '<div id="skills-dynamic-body">'
      const idx = v.indexOf(marker)
      dynamicHtml = idx >= 0 ? v.slice(idx) : ''
    },
    addEventListener: (type: string, fn: (ev: unknown) => void) => {
      listeners.set(type, fn)
    },
    querySelector: () => null
  }

  const sandbox: Record<string, unknown> = {
    console,
    setTimeout,
    clearTimeout,
    setInterval: () => 1,
    clearInterval: () => {},
    requestAnimationFrame: (cb: () => void) => {
      cb()
      return 1
    },
    cancelAnimationFrame: () => {},
    localStorage: {
      getItem: (k: string) => (storageMap.has(k) ? storageMap.get(k)! : null),
      setItem: (k: string, v: string) => storageMap.set(k, String(v)),
      removeItem: (k: string) => storageMap.delete(k)
    },
    navigator: {
      clipboard: {
        writeText: async (text: string) => {
          copiedTexts.push(text)
        }
      }
    },
    document: {
      hidden: false,
      documentElement: {
        classList: { add: () => {}, remove: () => {}, toggle: () => {}, contains: () => false },
        style: { setProperty: () => {}, removeProperty: () => {} }
      },
      getElementById: (id: string) => {
        if (id === 'app') return appNode
        if (id === 'skills-dynamic-body') return dynamicNode
        return null
      },
      addEventListener: () => {},
      removeEventListener: () => {},
      querySelector: () => null,
      querySelectorAll: () => []
    },
    window: {
      innerWidth: 420,
      addEventListener: () => {},
      removeEventListener: () => {},
      orca: {
        settings: { get: async () => ({}), onDidChange: () => ({ dispose: () => {} }) },
        on: () => ({ dispose: () => {} }),
        shell: { openExternal: async () => ({ opened: true }) },
        plugin: {
          on: (event: string, fn: (payload: unknown) => void) => {
            pluginListeners.set(event, fn)
            return { dispose: () => {} }
          },
          request: async (name: string, input: unknown) => {
            if (name === 'skills.get') return skillsSnap
            if (name === 'skills.open') {
              openCalls.push(input)
              return { ok: true, message: '已在系统默认应用打开 SKILL.md' }
            }
            if (name === 'dag.get') {
              return {
                selectedBot: 'all',
                selectedHost: 'all',
                activeBotName: null,
                bots: [],
                nodes: [],
                edges: [],
                stats: { totalOpen: 0, working: 0, ready: 0, blocked: 0, waiting: 0, needsYou: 0, done: 0 },
                note: null,
                updatedAt: Date.now()
              }
            }
            return {}
          }
        }
      }
    }
  }
  ;(sandbox.window as Record<string, unknown>).document = sandbox.document
  ;(sandbox.window as Record<string, unknown>).localStorage = sandbox.localStorage
  ;(sandbox.window as Record<string, unknown>).navigator = sandbox.navigator

  vm.runInNewContext(appJs, sandbox)
  await new Promise((r) => setTimeout(r, 30))

  // Default view is 项目总览 (zero regression) and has top segmented tabs + v0.10.0
  assert.ok(appHtml.includes('项目总览'))
  assert.ok(appHtml.includes('技能总览'))
  assert.ok(appHtml.includes('v0.10.0'))
  assert.ok(appHtml.includes('拓扑工坊'))

  const clickHandler = listeners.get('click')
  const inputHandler = listeners.get('input')
  assert.ok(clickHandler && inputHandler)

  const makeTarget = (attrs: Record<string, string>) => ({
    getAttribute: (k: string) => attrs[k] ?? null,
    closest: (sel: string) => {
      if (sel === '[data-action]' && attrs['data-action']) return makeTarget(attrs)
      return null
    }
  })

  // Switch to 技能总览 tab
  await clickHandler({
    target: makeTarget({ 'data-action': 'switch-top-tab', 'data-top-tab': 'skills' })
  })
  await new Promise((r) => setTimeout(r, 30))

  assert.equal(storageMap.get('bot-projects-board.top-tab.v1'), 'skills')
  // Scheme B overview cards rendered (2 bots + 本机全局 + 远端 gpu3; 本机项目 hidden since 0)
  assert.ok(appHtml.includes('skills-ov-grid'))
  assert.ok(appHtml.includes('rsi-kaggle'))
  assert.ok(appHtml.includes('orca 插件'))
  assert.ok(appHtml.includes('本机全局'))
  assert.ok(appHtml.includes('远端 gpu3'))
  assert.ok(!appHtml.includes('本机项目'))
  // XSS escaped properly
  assert.ok(!appHtml.includes('<img src=x onerror=alert(1)>'))
  assert.ok(appHtml.includes('&lt;img src=x onerror=alert(1)&gt;'))
  // Zero inline style or inline on* handlers in rendered HTML tags
  assert.ok(!/<[^>]*\sstyle\s*=/i.test(appHtml), 'Must not emit inline style= attributes')
  assert.ok(!/<[^>]*\son(?:click|input|change|error|load)\s*=/i.test(appHtml), 'Must not emit inline event handlers')
  assert.ok(!appHtml.includes('NaN') && !appHtml.includes('undefined'))

  // Unique data-key attributes across all rendered cards & rows
  const keys = [...appHtml.matchAll(/data-key="([^"]+)"/g)].map((m) => m[1])
  assert.equal(keys.length, new Set(keys).size, 'All data-key attributes must be unique')

  // Drill into rsi-kaggle card
  await clickHandler({
    target: makeTarget({ 'data-action': 'skills-pick-card', 'data-card-id': 'bot:rsi-kaggle' })
  })
  assert.ok(appHtml.includes('当前：<strong>rsi-kaggle</strong>'))
  assert.ok(appHtml.includes('gpu-pool'))
  assert.ok(!appHtml.includes('agent-reach'))

  // Click same card again -> resets to 'all' summary list
  await clickHandler({
    target: makeTarget({ 'data-action': 'skills-pick-card', 'data-card-id': 'bot:rsi-kaggle' })
  })
  assert.ok(appHtml.includes('全部汇总'))
  assert.ok(appHtml.includes('agent-reach'))
  assert.ok(appHtml.includes('token-guard'))

  // Cross-scope search works across bots, global, and gpu3 without duplicate shared rows
  inputHandler({
    target: {
      value: 'gpu',
      getAttribute: (k: string) => (k === 'data-action' ? 'skills-search' : null)
    }
  })
  assert.ok(dynamicHtml.includes('搜索「gpu」命中'))
  assert.ok(dynamicHtml.includes('gpu-pool'))
  assert.ok(dynamicHtml.includes('token-guard'))

  // Clear search, expand row, test copy path & open file
  await clickHandler({ target: makeTarget({ 'data-action': 'skills-clear-search' }) })
  await clickHandler({
    target: makeTarget({ 'data-action': 'skills-toggle-row', 'data-skill-id': 'bot:rsi-kaggle:gpu-pool' })
  })
  assert.ok(dynamicHtml.includes('打开 SKILL.md'))
  assert.ok(dynamicHtml.includes('打开目录'))
  assert.ok(dynamicHtml.includes('已合并镜像：skills · .agents · .claude'))

  await clickHandler({
    target: makeTarget({ 'data-action': 'skills-copy-path', 'data-skill-id': 'bot:rsi-kaggle:gpu-pool' }),
    stopPropagation: () => {}
  })
  assert.equal(copiedTexts[0], '~/.orca/bots/rsi-kaggle/skills/gpu-pool/SKILL.md')

  await clickHandler({
    target: makeTarget({ 'data-action': 'skills-open-file', 'data-skill-id': 'bot:rsi-kaggle:gpu-pool' }),
    stopPropagation: () => {}
  })
  assert.equal(openCalls.length, 1)

  // Degraded gpu3 push renders amber degraded status + keeps cached gpu3 skills
  const onSkillsUpdated = pluginListeners.get('skills.updated')
  assert.ok(onSkillsUpdated)
  onSkillsUpdated({
    ...skillsSnap,
    remote: {
      host: 'gpu3',
      connectedVia: 'gpu3_ali',
      status: 'degraded',
      fetchedAt: Date.now() - 3600_000,
      lastAttemptAt: Date.now(),
      error: 'gpu3_ali: SSH 超时（≤5s）',
      fromCache: true
    }
  })
  assert.ok(appHtml.includes('skills-cache-bar is-degraded'))
  assert.ok(appHtml.includes('已降级展示'))
  assert.ok(appHtml.includes('SSH 超时'))
  assert.ok(appHtml.includes('token-guard'))
})

test('v0.10.0 Codex regression guards: malformed remote JSON rejected, shell quoting safe with spaces/apostrophes, multiline plain YAML & inline comments, duplicate repo basenames, disk envelope <160KiB, persisted skills tab restores', async () => {
  // 1) Malformed remote output must throw (never silently wipe cache with empty list)
  assert.throws(() => parseRemoteGpu3ScanOutput('{}', 'gpu3_ali'))
  assert.throws(() => parseRemoteGpu3ScanOutput('{"entries":"bad"}', 'gpu3_ali'))

  // 2) Multiline plain YAML scalar & quoted scalar with trailing inline # comment
  const plainMulti = parseSkillMarkdown(
    '---\nname: multi-plain\ndescription: First line of plain scalar\n  continued on second line\nversion: 1\n---\n',
    'fallback'
  )
  assert.equal(plainMulti.description, 'First line of plain scalar continued on second line')

  const quotedWithComment = parseSkillMarkdown(
    '---\nname: q-comment\ndescription: "Quoted summary" # trailing comment\nauthor: egg\n---\n',
    'fallback'
  )
  assert.equal(quotedWithComment.description, 'Quoted summary')

  // 3) Remote view command quoting handles spaces, $, and apostrophes safely
  const trickyCmd = buildRemoteViewCommand("gpu3:~/.agents/skills/my skill/O'Reilly/SKILL.md", 'gpu3_ali')
  assert.ok(trickyCmd.startsWith('ssh gpu3_ali '))
  // Verify the quoted argument parses cleanly under POSIX sh (echoing remote command verbatim)
  const remoteCmdArg = execFileSync(
    'sh',
    ['-c', `set -- ${trickyCmd.slice('ssh gpu3_ali '.length)}; printf '%s' "$1"`],
    { encoding: 'utf8' }
  )
  assert.ok(remoteCmdArg.includes('cat -- "$HOME"'))
  assert.ok(remoteCmdArg.includes('my skill'))

  // 4) Two local repos with same basename produce distinct project skill IDs
  const root = makeTempDir('bpb-codex-reg-')
  try {
    const repoA = path.join(root, 'a', 'app')
    const repoB = path.join(root, 'b', 'app')
    writeSkill(path.join(repoA, '.agents', 'skills', 'deploy'), '---\nname: deploy\ndescription: Repo A\n---\n')
    writeSkill(path.join(repoB, '.agents', 'skills', 'deploy'), '---\nname: deploy\ndescription: Repo B\n---\n')
    const scanned = scanLocalSkills({
      homeDir: root,
      projectRepos: [
        { name: 'app', path: repoA },
        { name: 'app', path: repoB }
      ]
    })
    assert.equal(scanned.projectSkills.length, 2)
    assert.notEqual(scanned.projectSkills[0].id, scanned.projectSkills[1].id)

    // 5) Disk envelope strictly <= MAX_SKILLS_SNAPSHOT_BYTES even with oversized bots list
    const cacheFile = path.join(root, 'skills-snapshot-v1.json')
    const hugeBotsSnap = buildSkillsSnapshot({
      botSkills: [],
      globalSkills: [],
      projectSkills: [],
      bots: Array.from({ length: 2000 }, (_, i) => ({
        botName: `bot-${'X'.repeat(80)}-${i}`,
        botDirName: `dir-${i}`,
        count: 1
      })),
      gpu3Skills: [],
      remote: {
        host: 'gpu3',
        connectedVia: null,
        status: 'offline',
        fetchedAt: null,
        lastAttemptAt: null,
        error: 'E'.repeat(1000),
        fromCache: false
      }
    })
    assert.equal(writeDiskSkillsSnapshot(cacheFile, hugeBotsSnap), true)
    const diskBytes = Buffer.byteLength(readFileSync(cacheFile, 'utf8'), 'utf8')
    assert.ok(diskBytes <= MAX_SKILLS_SNAPSHOT_BYTES, `Disk envelope ${diskBytes} exceeded ${MAX_SKILLS_SNAPSHOT_BYTES}`)
  } finally {
    rmSync(root, { recursive: true, force: true })
  }

  // 6) Persisted topTab='skills' loads on startup and shows snap.note + refresh error alongside cached data
  const appJs = await readFile(path.join(process.cwd(), 'panel', 'app.js'), 'utf8')
  const cachedSnap: SkillsSnapshot = {
    version: 1,
    updatedAt: Date.now(),
    localScannedAt: Date.now(),
    bots: [],
    skills: [
      {
        id: 'global:agent-reach',
        name: 'agent-reach',
        description: 'Web research',
        scope: 'global',
        canonicalPath: '~/.agents/skills/agent-reach/SKILL.md',
        dirPath: '~/.agents/skills/agent-reach',
        mirrors: ['agents']
      }
    ],
    counts: { total: 1, scopeTotal: 1, bot: 0, global: 1, project: 0, gpu3: 0, gpu3Only: 0 },
    remote: { host: 'gpu3', connectedVia: null, status: 'offline', fetchedAt: null, lastAttemptAt: null, error: null, fromCache: false },
    note: '快照超过体积上限，已安全截断保留前 1/500 条技能'
  }
  const storage = new Map<string, string>([
    ['bot-projects-board.top-tab.v1', 'skills'],
    ['bot-projects-board.skills-snapshot.v1', JSON.stringify(cachedSnap)]
  ])
  let appHtml = ''
  const appNode = {
    get innerHTML() {
      return appHtml
    },
    set innerHTML(v: string) {
      appHtml = v
    },
    addEventListener: () => {},
    querySelector: () => null
  }
  const sandbox: Record<string, unknown> = {
    console,
    setTimeout,
    clearTimeout,
    setInterval: () => 1,
    clearInterval: () => {},
    requestAnimationFrame: (cb: () => void) => {
      cb()
      return 1
    },
    cancelAnimationFrame: () => {},
    localStorage: {
      getItem: (k: string) => (storage.has(k) ? storage.get(k)! : null),
      setItem: (k: string, v: string) => storage.set(k, String(v)),
      removeItem: (k: string) => storage.delete(k)
    },
    document: {
      hidden: false,
      documentElement: {
        classList: { add: () => {}, remove: () => {}, toggle: () => {}, contains: () => false },
        style: { setProperty: () => {}, removeProperty: () => {} }
      },
      getElementById: (id: string) => (id === 'app' ? appNode : null),
      addEventListener: () => {},
      removeEventListener: () => {},
      querySelector: () => null,
      querySelectorAll: () => []
    },
    window: {
      innerWidth: 420,
      addEventListener: () => {},
      removeEventListener: () => {},
      orca: {
        settings: { get: async () => ({}), onDidChange: () => ({ dispose: () => {} }) },
        on: () => ({ dispose: () => {} }),
        plugin: {
          on: () => ({ dispose: () => {} }),
          request: async (name: string) => {
            if (name === 'skills.get') throw new Error('worker temporary error')
            return {}
          }
        }
      }
    }
  }
  ;(sandbox.window as Record<string, unknown>).document = sandbox.document
  ;(sandbox.window as Record<string, unknown>).localStorage = sandbox.localStorage

  vm.runInNewContext(appJs, sandbox)
  await new Promise((r) => setTimeout(r, 40))

  // Persisted skills tab restored directly on mount
  assert.ok(appHtml.includes('skills-ov-grid'))
  assert.ok(appHtml.includes('agent-reach'))
  // Both snap.note and refresh error rendered alongside cached data
  assert.ok(appHtml.includes('已安全截断'))
  assert.ok(appHtml.includes('worker temporary error'))
})
