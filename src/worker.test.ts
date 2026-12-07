import { mkdtemp, mkdir, rm, utimes, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { assert, test } from 'orca/testing'
import activate, {
  buildExternalResumeCommand,
  buildHandoffSendArgs,
  buildSnapshotFromCliRows,
  buildSnapshotFromHostOnly,
  buildTakeoverExternalArgs,
  buildTakeoverWorktreeArgs,
  classifySessionAuto,
  discoverExternalSessions,
  enrichSnapshotWithExternalAndClassification,
  fitSnapshotForTransport,
  loadSessionMetaStore,
  normalizeAgentBucket,
  normalizeSessionState,
  parseAgentRows,
  pickTargetWorktreeForExternal,
  sanitizeBotConfig,
  shellQuote,
  snapshotStructuralFingerprint,
  sortBots,
  sortWorktrees,
  toStrictJsonValue,
  updateSessionMeta
} from './worker'

test('groups worktrees under owning bot and resolves activeBotName from child worktree', () => {
  const cfg = sanitizeBotConfig({
    title: 'RSI Kaggle 看板',
    metrics: [{ label: '主项目', value: 'kaggle-auto', tone: 'accent' }]
  })
  assert.ok(cfg)

  const snap = buildSnapshotFromCliRows(
    [
      {
        displayName: 'rsi-kaggle',
        workspaceKind: 'folder-workspace',
        worktreeId: 'folder:bot-rsi',
        repo: 'Bots',
        bot: 'rsi-kaggle',
        botHome: true,
        status: 'working',
        hostId: 'local'
      },
      {
        displayName: 'kaggle-auto',
        workspaceKind: 'git',
        worktreeId: 'repo::/work/kaggle-auto',
        repo: 'kaggle-auto',
        branch: 'refs/heads/aprilvkuo/kaggle-auto',
        bot: 'rsi-kaggle',
        botHome: null,
        status: 'inactive',
        hostId: 'local'
      }
    ],
    new Map(),
    true,
    { workspaceId: 'repo::/work/kaggle-auto', displayName: 'kaggle-auto' },
    { 'rsi-kaggle': cfg! }
  )

  assert.equal(snap.activeBotName, 'rsi-kaggle')
  assert.equal(snap.bots[0].config?.title, 'RSI Kaggle 看板')
  assert.equal(snap.bots[0].projects.length, 1)
  assert.equal(snap.bots[0].sessionStats.total, 0)
  assert.deepEqual(snap.sessions, [])
  assert.ok(snap.categories.length >= 7)
})

test('parses antigravity, claude, codex, other agents and nested children subagents recursively', () => {
  assert.equal(normalizeAgentBucket('antigravity'), 'agy')
  assert.equal(normalizeAgentBucket('agy'), 'agy')
  assert.equal(normalizeAgentBucket('claude'), 'claude')
  assert.equal(normalizeAgentBucket('claude-code'), 'claude')
  assert.equal(normalizeAgentBucket('codex'), 'codex')
  assert.equal(normalizeAgentBucket('pi'), 'other')
  assert.equal(normalizeSessionState('blocked'), 'permission')
  assert.equal(normalizeSessionState('running'), 'working')

  const sessions = parseAgentRows(
    [
      {
        paneKey: 'pane-agy-1',
        address: 'orca_session_id:aaaa1111-2222-3333-4444-555566667777',
        orcaSessionId: 'aaaa1111-2222-3333-4444-555566667777',
        parentPaneKey: null,
        agentType: 'antigravity',
        state: 'working',
        taskTitle: 'Upgrade sessions view',
        prompt: 'Add sessions analysis tab',
        lastAssistantMessage: 'Working on protocol and worker parsing',
        toolName: 'run_command',
        interrupted: false,
        stateStartedAt: 1700000100000,
        updatedAt: 1700000200000,
        children: [
          {
            paneKey: 'pane-child-claude',
            address: 'orca_session_id:bbbb1111-2222-3333-4444-555566667777',
            orcaSessionId: 'bbbb1111-2222-3333-4444-555566667777',
            parentPaneKey: 'pane-agy-1',
            agentType: 'claude',
            state: 'done',
            displayName: 'Claude Researcher',
            prompt: 'Inspect SDK types',
            updatedAt: 1700000150000,
            children: [
              {
                paneKey: 'pane-grandchild-codex',
                agentType: 'codex',
                state: 'working',
                prompt: 'Verify schema extraction quickly',
                updatedAt: 1700000160000
              }
            ]
          }
        ]
      },
      {
        paneKey: 'pane-codex-2',
        agentType: 'codex',
        state: 'done',
        prompt: 'Fix unit tests for worker',
        interrupted: true,
        updatedAt: 1700000050000
      }
    ],
    {
      botName: '系统看板',
      worktreeId: 'wt-1',
      worktreeName: 'sessions-view',
      repo: 'bot-projects-board',
      branch: 'aprilvkuo/sessions-view',
      path: '/work/bot-projects-board/sessions-view',
      isBotHome: false
    }
  )

  assert.equal(sessions.length, 2)
  const first = sessions[0]
  assert.equal(first.id, 'aaaa1111-2222-3333-4444-555566667777')
  assert.equal(first.source, 'orca')
  assert.equal(first.agentBucket, 'agy')
  assert.equal(first.agentLabel, 'agy')
  assert.equal(first.title, 'Upgrade sessions view')
  assert.equal(first.toolName, 'run_command')
  assert.equal(first.subagentCount, 2)
  assert.equal(first.children.length, 1)
  assert.equal(first.children[0].agentBucket, 'claude')
  assert.equal(first.children[0].subagentCount, 1)
  assert.equal(first.children[0].children[0].agentBucket, 'codex')
  assert.equal(first.children[0].children[0].botName, '系统看板')
  assert.equal(first.children[0].children[0].repo, 'bot-projects-board')

  const second = sessions[1]
  assert.equal(second.id, 'pane-codex-2')
  assert.equal(second.agentBucket, 'codex')
  assert.equal(second.interrupted, true)
  assert.equal(second.category, 'debug')
})

test('aggregates homeSessions, mounted project sessions, unassigned sessions, and sessionStats', () => {
  const snap = buildSnapshotFromCliRows(
    [
      {
        displayName: '系统看板',
        workspaceKind: 'folder-workspace',
        worktreeId: 'folder:bot-sys',
        repo: 'Bots',
        path: '/home/user/.orca/bots/bot',
        bot: '系统看板',
        botHome: true,
        status: 'active',
        hostId: 'local',
        agents: [
          {
            orcaSessionId: 'home-agy-1',
            paneKey: 'pane-home-1',
            agentType: 'antigravity',
            state: 'done',
            conversationName: '系统看板',
            prompt: '帮我开发插件',
            updatedAt: 1700000300000
          }
        ]
      },
      {
        displayName: 'sessions-view',
        workspaceKind: 'git',
        worktreeId: 'repo::/work/sessions-view',
        repo: 'bot-projects-board',
        path: '/work/sessions-view',
        branch: 'refs/heads/aprilvkuo/sessions-view',
        bot: '系统看板',
        botHome: false,
        status: 'working',
        hostId: 'local',
        agents: [
          {
            orcaSessionId: 'proj-claude-1',
            paneKey: 'pane-proj-1',
            agentType: 'claude',
            state: 'working',
            taskTitle: 'Implement panel UI',
            toolName: 'edit_file',
            updatedAt: 1700000500000,
            children: [
              {
                orcaSessionId: 'sub-codex-1',
                agentType: 'codex',
                state: 'done',
                prompt: 'Check types',
                updatedAt: 1700000450000
              }
            ]
          },
          {
            orcaSessionId: 'proj-codex-2',
            paneKey: 'pane-proj-2',
            agentType: 'codex',
            state: 'permission',
            prompt: 'Run npm build',
            updatedAt: 1700000400000
          }
        ]
      },
      {
        displayName: 'standalone-wt',
        workspaceKind: 'git',
        worktreeId: 'repo::/work/standalone',
        repo: 'misc-repo',
        path: '/work/standalone',
        branch: 'main',
        bot: null,
        botHome: false,
        status: 'inactive',
        hostId: 'local',
        agents: [
          {
            orcaSessionId: 'unassigned-pi-1',
            agentType: 'pi',
            state: 'idle',
            prompt: 'Quick check',
            updatedAt: 1700000100000
          }
        ]
      }
    ],
    new Map(),
    true,
    { workspaceId: 'folder:bot-sys', displayName: '系统看板' }
  )

  assert.equal(snap.bots.length, 1)
  const bot = snap.bots[0]
  assert.equal(bot.homeSessions.length, 1)
  assert.equal(bot.homeSessions[0].isBotHome, true)
  assert.equal(bot.projects.length, 1)
  assert.equal(bot.projects[0].sessions.length, 2)
  assert.equal(bot.sessionStats.total, 3)
  assert.equal(bot.sessionStats.working, 2)
  assert.equal(bot.sessionStats.subagents, 1)
  assert.equal(bot.sessionStats.orca, 3)
  assert.equal(bot.sessionStats.external, 0)
  assert.deepEqual(bot.sessionStats.byBucket, { agy: 1, claude: 1, codex: 1, other: 0 })

  assert.equal(snap.unassigned.length, 1)
  assert.equal(snap.unassigned[0].sessions.length, 1)
  assert.equal(snap.unassigned[0].sessions[0].botName, null)

  assert.equal(snap.sessions.length, 4)
  assert.deepEqual(
    snap.sessions.map((s) => s.id),
    ['proj-claude-1', 'proj-codex-2', 'home-agy-1', 'unassigned-pi-1']
  )
  assert.deepEqual(snap.sessionStats.byBucket, { agy: 1, claude: 1, codex: 1, other: 1 })
})

test('preserves graceful host-only fallback with empty sessions and stats', () => {
  const snap = buildSnapshotFromHostOnly(
    [
      {
        id: 'folder:bot-rsi',
        kind: 'folder',
        name: 'rsi-kaggle',
        project: 'Bots',
        path: '/home/user/.orca/bots/rsi-kaggle',
        branch: null,
        hostId: 'local',
        status: { state: 'active', unread: false, lastActivityAt: 1700000000000 }
      },
      {
        id: 'wt-1',
        kind: 'worktree',
        name: 'kaggle-auto',
        project: 'kaggle-auto',
        path: '/work/kaggle-auto',
        branch: 'refs/heads/main',
        hostId: 'local'
      }
    ],
    true,
    { workspaceId: 'folder:bot-rsi', displayName: 'rsi-kaggle' },
    {},
    'CLI unavailable'
  )

  assert.equal(snap.source, 'host-only')
  assert.equal(snap.activeBotName, 'rsi-kaggle')
  assert.equal(snap.bots.length, 1)
  assert.deepEqual(snap.bots[0].homeSessions, [])
  assert.equal(snap.bots[0].sessionStats.total, 0)
  assert.equal(snap.unassigned.length, 1)
  assert.deepEqual(snap.unassigned[0].sessions, [])
  assert.deepEqual(snap.sessions, [])
  assert.equal(snap.sessionStats.total, 0)
  assert.equal(snap.note, 'CLI unavailable')
})

test('sorts bots and worktrees deterministically without jitter on timestamp or status ticks', () => {
  const snapA = buildSnapshotFromCliRows(
    [
      {
        displayName: 'system_dashboard',
        workspaceKind: 'folder-workspace',
        worktreeId: 'folder:bot-sys',
        repo: 'Bots',
        bot: 'system_dashboard',
        botHome: true,
        status: 'working',
        lastActivityAt: 1700000900000,
        hostId: 'local'
      },
      {
        displayName: 'alpha-bot',
        workspaceKind: 'folder-workspace',
        worktreeId: 'folder:bot-alpha',
        repo: 'Bots',
        bot: 'alpha-bot',
        botHome: true,
        status: 'inactive',
        lastActivityAt: 1700000100000,
        hostId: 'local'
      },
      {
        displayName: 'sessions-view',
        workspaceKind: 'git',
        worktreeId: 'wt-b',
        repo: 'bot-projects-board',
        bot: 'system_dashboard',
        status: 'inactive',
        lastActivityAt: 1700000200000,
        hostId: 'local'
      },
      {
        displayName: 'main',
        workspaceKind: 'git',
        worktreeId: 'wt-a',
        repo: 'bot-projects-board',
        bot: 'system_dashboard',
        status: 'working',
        lastActivityAt: 1700000800000,
        hostId: 'local'
      },
      {
        displayName: 'main',
        workspaceKind: 'git',
        worktreeId: 'wt-a-remote',
        repo: 'bot-projects-board',
        bot: 'system_dashboard',
        status: 'active',
        lastActivityAt: 1700000950000,
        hostId: 'remote-1'
      }
    ],
    new Map(),
    true
  )

  // Bots sorted strictly by name regardless of project count or lastActivityAt
  assert.deepEqual(
    snapA.bots.map((b) => b.name),
    ['alpha-bot', 'system_dashboard']
  )
  assert.deepEqual(
    sortBots([...snapA.bots].reverse()).map((b) => b.name),
    ['alpha-bot', 'system_dashboard']
  )

  // Worktrees sorted strictly by repo -> name -> id
  const sysBotA = snapA.bots.find((b) => b.name === 'system_dashboard')!
  assert.deepEqual(
    sysBotA.projects.map((p) => p.id),
    ['wt-a', 'wt-a-remote', 'wt-b']
  )

  // Flipping lastActivityAt & transient updatedAt keeps exact order AND identical structural fingerprint
  const snapB = {
    ...snapA,
    updatedAt: snapA.updatedAt + 50_000,
    bots: snapA.bots.map((b) => ({
      ...b,
      lastActivityAt: (b.lastActivityAt ?? 0) + 99_999,
      projects: sortWorktrees(
        b.projects.map((p, idx) => ({
          ...p,
          lastActivityAt: 1700009999999 - idx * 1000
        }))
      )
    }))
  }
  assert.deepEqual(
    snapB.bots[1].projects.map((p) => p.id),
    ['wt-a', 'wt-a-remote', 'wt-b']
  )
  assert.equal(snapshotStructuralFingerprint(snapA), snapshotStructuralFingerprint(snapB))

  // Structural status change alters fingerprint so UI refreshes cleanly
  const snapC = {
    ...snapA,
    bots: snapA.bots.map((b) =>
      b.name === 'system_dashboard' ? { ...b, status: 'done' as const } : b
    )
  }
  assert.ok(snapshotStructuralFingerprint(snapA) !== snapshotStructuralFingerprint(snapC))
})

test('auto-classifies sessions by source, prompt, title, toolName, and repo heuristics', () => {
  assert.equal(
    classifySessionAuto({ source: 'orca', title: 'Fix crash in worker parser' }),
    'debug'
  )
  assert.equal(
    classifySessionAuto({ source: 'orca', prompt: 'Please review PR #42 and audit permissions' }),
    'review'
  )
  assert.equal(
    classifySessionAuto({ source: 'orca', prompt: 'Check GPU cluster dashboard monitor alerts' }),
    'ops'
  )
  assert.equal(
    classifySessionAuto({ source: 'orca', prompt: '调研 Orca 插件架构并分析文档' }),
    'research'
  )
  assert.equal(
    classifySessionAuto({ source: 'orca', prompt: 'Implement new panel layout' }),
    'dev'
  )
  assert.equal(
    classifySessionAuto({ source: 'external', title: 'agy (12345678)', prompt: 'Continue building sidebar' }),
    'inbox'
  )
  assert.equal(
    classifySessionAuto({ source: 'external', prompt: '排查线上报错 traceback' }),
    'debug'
  )
})

test('discovers external agy, claude, codex sessions from temp fixtures, deduplicates, and matches cwd', async () => {
  const root = await mkdtemp(join(tmpdir(), 'bot-board-ext-'))
  try {
    const agyDir = join(root, 'agy')
    const claudeDir = join(root, 'claude')
    const codexDir = join(root, 'codex')

    // 1. AGY fixtures (one live in Orca -> should deduplicate, one external -> should discover)
    const agyLiveId = '11111111-1111-4111-8111-111111111111'
    const agyExtId = '22222222-2222-4222-8222-222222222222'
    await mkdir(join(agyDir, 'brain', agyLiveId, '.system_generated', 'logs'), { recursive: true })
    await mkdir(join(agyDir, 'brain', agyExtId, '.system_generated', 'logs'), { recursive: true })
    await mkdir(join(agyDir, 'conversations'), { recursive: true })
    await writeFile(
      join(agyDir, 'brain', agyLiveId, '.system_generated', 'logs', 'transcript.jsonl'),
      `${JSON.stringify({
        type: 'USER_INPUT',
        content: '<USER_REQUEST>Live Orca AGY session</USER_REQUEST>\nCommand Working Directory: /work/kaggle-auto'
      })}\n`,
      'utf8'
    )
    await writeFile(
      join(agyDir, 'brain', agyExtId, '.system_generated', 'logs', 'transcript.jsonl'),
      `${JSON.stringify({
        type: 'USER_INPUT',
        content: '<USER_REQUEST>Build feature pipeline for competition</USER_REQUEST>\nCommand Working Directory: /work/kaggle-auto/src'
      })}\n`,
      'utf8'
    )
    await writeFile(join(agyDir, 'conversations', `${agyExtId}.db`), 'sqlite-stub', 'utf8')

    // 2. Claude fixture (plus an agent-* sidechain file that should be skipped)
    const claudeId = '33333333-3333-4333-8333-333333333333'
    const claudeProj = join(claudeDir, '-work-system-dashboard')
    await mkdir(claudeProj, { recursive: true })
    await writeFile(
      join(claudeProj, `${claudeId}.jsonl`),
      [
        JSON.stringify({
          type: 'user',
          sessionId: claudeId,
          cwd: '/work/system_dashboard',
          gitBranch: 'main',
          timestamp: '2026-12-02T10:00:00.000Z',
          message: { role: 'user', content: 'Check GPU dashboard health monitor' }
        }),
        JSON.stringify({
          type: 'summary',
          sessionId: claudeId,
          summary: 'GPU Monitor Health Check'
        })
      ].join('\n') + '\n',
      'utf8'
    )
    await writeFile(
      join(claudeProj, 'agent-sidechain.jsonl'),
      `${JSON.stringify({ type: 'user', sessionId: 'sidechain-1', isSidechain: true })}\n`,
      'utf8'
    )

    // 3. Codex fixture (nested YYYY/MM/DD + boilerplate AGENTS.md skipped)
    const codexId = '44444444-4444-4444-8444-444444444444'
    const codexDayDir = join(codexDir, '2026', '12', '02')
    await mkdir(codexDayDir, { recursive: true })
    const codexFile = join(codexDayDir, `rollout-2026-12-02T12-00-00-${codexId}.jsonl`)
    await writeFile(
      codexFile,
      [
        JSON.stringify({
          type: 'session_meta',
          payload: { id: codexId, cwd: '/work/standalone' }
        }),
        JSON.stringify({
          type: 'response_item',
          payload: {
            role: 'user',
            content: [{ type: 'input_text', text: '# AGENTS.md instructions\n<INSTRUCTIONS>...' }]
          }
        }),
        JSON.stringify({
          type: 'response_item',
          payload: {
            role: 'user',
            content: [{ type: 'input_text', text: 'Fix parser crash on malformed JSON line' }]
          }
        })
      ].join('\n') + '\n',
      'utf8'
    )
    // Ensure deterministic mtimes
    const t = new Date('2026-12-02T12:00:00Z')
    await utimes(codexFile, t, t)

    const discovered = await discoverExternalSessions({
      enabled: true,
      maxPerProvider: 20,
      dirs: { agy: agyDir, claude: claudeDir, codex: codexDir }
    })

    assert.equal(discovered.length, 4)
    const byId = new Map(discovered.map((d) => [d.sessionId, d]))
    assert.equal(byId.get(agyExtId)?.resumeCommand, `agy --resume ${agyExtId}`)
    assert.equal(byId.get(agyExtId)?.cwd, '/work/kaggle-auto/src')
    assert.equal(byId.get(claudeId)?.resumeCommand, `claude --resume ${claudeId}`)
    assert.equal(byId.get(claudeId)?.title, 'GPU Monitor Health Check')
    assert.equal(byId.get(claudeId)?.gitBranch, 'main')
    assert.equal(byId.get(codexId)?.resumeCommand, `codex resume ${codexId}`)
    assert.equal(byId.get(codexId)?.title, 'Fix parser crash on malformed JSON line')

    // Missing directories should never throw
    const missingRes = await discoverExternalSessions({
      enabled: true,
      dirs: {
        agy: join(root, 'nope-agy'),
        claude: join(root, 'nope-claude'),
        codex: join(root, 'nope-codex')
      }
    })
    assert.deepEqual(missingRes, [])

    // Build base Orca snapshot with agyLiveId already live in Orca
    const baseSnap = buildSnapshotFromCliRows(
      [
        {
          displayName: 'rsi-kaggle',
          workspaceKind: 'folder-workspace',
          worktreeId: 'folder:bot-rsi',
          repo: 'Bots',
          path: '/home/user/.orca/bots/rsi-kaggle',
          bot: 'rsi-kaggle',
          botHome: true,
          status: 'active',
          hostId: 'local'
        },
        {
          displayName: 'kaggle-auto',
          workspaceKind: 'git',
          worktreeId: 'repo::/work/kaggle-auto',
          repo: 'kaggle-auto',
          path: '/work/kaggle-auto',
          branch: 'main',
          bot: 'rsi-kaggle',
          botHome: false,
          status: 'working',
          hostId: 'local',
          agents: [
            {
              orcaSessionId: agyLiveId,
              paneKey: 'pane-live-agy',
              agentType: 'antigravity',
              state: 'working',
              taskTitle: 'Live AGY work',
              updatedAt: 1700000900000
            }
          ]
        },
        {
          displayName: 'standalone',
          workspaceKind: 'git',
          worktreeId: 'repo::/work/standalone',
          repo: 'standalone-repo',
          path: '/work/standalone',
          branch: 'dev',
          bot: null,
          botHome: false,
          status: 'inactive',
          hostId: 'local'
        }
      ],
      new Map(),
      true
    )

    // Persist a manual category override and custom category to temp store
    const metaPath = join(root, 'plugin-data', 'session-meta.json')
    await updateSessionMeta(
      {
        sessionKey: agyExtId,
        category: 'kaggle',
        customCategoryLabel: 'Kaggle 实验',
        tags: ['cv', 'lgbm'],
        note: 'Resume on GPU box'
      },
      metaPath
    )
    const reloadedStore = await loadSessionMetaStore(metaPath)
    assert.equal(reloadedStore.sessions[agyExtId]?.category, 'kaggle')
    assert.deepEqual(reloadedStore.sessions[agyExtId]?.tags, ['cv', 'lgbm'])

    const enriched = enrichSnapshotWithExternalAndClassification(
      baseSnap,
      discovered,
      reloadedStore,
      [],
      true
    )

    // 1 live Orca session + 3 non-duplicate external sessions = 4 total
    assert.equal(enriched.sessions.length, 4)
    assert.equal(enriched.sessionStats.orca, 1)
    assert.equal(enriched.sessionStats.external, 3)
    assert.equal(enriched.externalSessionCount, 3)

    const liveSession = enriched.sessions.find((s) => s.id === agyLiveId)
    assert.equal(liveSession?.source, 'orca')
    assert.equal(liveSession?.externalSessionId, agyLiveId)

    const extAgy = enriched.sessions.find((s) => s.id === agyExtId)
    assert.equal(extAgy?.source, 'external')
    assert.equal(extAgy?.matchedWorktreeId, 'repo::/work/kaggle-auto')
    assert.equal(extAgy?.matchedRepo, 'kaggle-auto')
    assert.equal(extAgy?.matchedBotName, 'rsi-kaggle')
    assert.equal(extAgy?.category, 'kaggle')
    assert.equal(extAgy?.categorySource, 'manual')
    assert.deepEqual(extAgy?.tags, ['cv', 'lgbm'])
    assert.equal(extAgy?.note, 'Resume on GPU box')

    const extClaude = enriched.sessions.find((s) => s.id === claudeId)
    assert.equal(extClaude?.category, 'ops')
    assert.equal(extClaude?.categorySource, 'auto')
    assert.equal(extClaude?.matchedWorktreeId, null)

    const extCodex = enriched.sessions.find((s) => s.id === codexId)
    assert.equal(extCodex?.category, 'debug')
    assert.equal(extCodex?.matchedWorktreeId, 'repo::/work/standalone')
    assert.equal(extCodex?.matchedRepo, 'standalone-repo')

    assert.ok(enriched.categories.some((c) => c.id === 'kaggle' && c.label === 'Kaggle 实验'))

    // Resetting manual category to null restores auto-classification
    await updateSessionMeta({ sessionKey: agyExtId, category: null, tags: [], note: null }, metaPath)
    const afterReset = await loadSessionMetaStore(metaPath)
    assert.equal(afterReset.sessions[agyExtId], undefined)
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})

test('builds safe takeover commands for worktree, handoff, and external resume sessions', () => {
  assert.equal(shellQuote("/tmp/my 'dir'/sub"), `'/tmp/my '\\''dir'\\''/sub'`)
  assert.equal(buildExternalResumeCommand('agy', 'uuid-1234'), 'agy --resume uuid-1234')
  assert.equal(buildExternalResumeCommand('claude', 'uuid-1234'), 'claude --resume uuid-1234')
  assert.equal(buildExternalResumeCommand('codex', 'uuid-1234'), 'codex resume uuid-1234')

  assert.deepEqual(
    buildTakeoverWorktreeArgs('wt-1', 'folder:bot-rsi', 'gpu-3'),
    [
      'worktree',
      'set',
      '--worktree',
      'wt-1',
      '--parent-worktree',
      'folder:bot-rsi',
      '--environment',
      'gpu-3',
      '--json'
    ]
  )

  assert.deepEqual(
    buildHandoffSendArgs('orca_session_id:abc', '请接管'),
    ['orchestration', 'send', '--to', 'orca_session_id:abc', '--subject', '接管会话', '--body', '请接管', '--json']
  )

  const extBuilt = buildTakeoverExternalArgs({
    sessionId: 'abcdef12-3456-7890-abcd-ef1234567890',
    agentBucket: 'claude',
    cwd: '/work/my project/sub',
    targetWorktreeId: 'folder:bot-rsi',
    targetWorktreePath: '/home/user/.orca/bots/rsi-kaggle',
    cwdExists: true
  })
  assert.equal(extBuilt.title, 'claude:abcdef12')
  assert.equal(
    extBuilt.command,
    `cd '/work/my project/sub' && claude --resume abcdef12-3456-7890-abcd-ef1234567890`
  )
  assert.deepEqual(extBuilt.args, [
    'terminal',
    'create',
    '--worktree',
    'folder:bot-rsi',
    '--title',
    'claude:abcdef12',
    '--command',
    `cd '/work/my project/sub' && claude --resume abcdef12-3456-7890-abcd-ef1234567890`,
    '--focus',
    '--keep-open',
    '--json'
  ])

  // Target worktree picker priority: explicit -> cwd match -> target bot home
  const snap = buildSnapshotFromCliRows(
    [
      {
        displayName: 'rsi-kaggle',
        workspaceKind: 'folder-workspace',
        worktreeId: 'folder:bot-rsi',
        repo: 'Bots',
        path: '/bots/rsi',
        bot: 'rsi-kaggle',
        botHome: true
      },
      {
        displayName: 'kaggle-auto',
        workspaceKind: 'git',
        worktreeId: 'repo::/work/kaggle-auto',
        repo: 'kaggle-auto',
        path: '/work/kaggle-auto',
        bot: 'rsi-kaggle',
        botHome: false
      }
    ],
    new Map(),
    true
  )

  const byCwd = pickTargetWorktreeForExternal(snap, { cwd: '/work/kaggle-auto/notebooks' })
  assert.equal(byCwd.worktreeId, 'repo::/work/kaggle-auto')

  const byBotHome = pickTargetWorktreeForExternal(snap, {
    cwd: '/unmatched/dir',
    targetBotName: 'rsi-kaggle'
  })
  assert.equal(byBotHome.worktreeId, 'folder:bot-rsi')
})

test('worker handlers execute focusSession, takeoverWorktree, takeoverSession, takeoverExternalSession, and setSessionCategory', async () => {
  const root = await mkdtemp(join(tmpdir(), 'bot-board-handlers-'))
  try {
    const handlers = new Map<string, (input: any) => Promise<any>>()
    const hostCalls: { method: string; params: any }[] = []
    const cliCalls: { bin: string; args: string[] }[] = []
    const broadcasts: any[] = []
    let focusReturns = true

    const fakeWorktrees = {
      ok: true,
      result: {
        worktrees: [
          {
            displayName: 'rsi-kaggle',
            workspaceKind: 'folder-workspace',
            worktreeId: 'folder:bot-rsi',
            repo: 'Bots',
            path: root,
            bot: 'rsi-kaggle',
            botHome: true,
            status: 'active',
            hostId: 'local'
          },
          {
            displayName: 'loose-wt',
            workspaceKind: 'git',
            worktreeId: 'repo::/work/loose',
            repo: 'loose-repo',
            path: '/work/loose',
            bot: null,
            botHome: false,
            status: 'inactive',
            hostId: 'local'
          }
        ]
      }
    }

    const fakeApi: any = {
      panels: {
        handle(name: string, fn: (input: any) => Promise<any>) {
          handlers.set(name, fn)
        },
        post(event: string, payload: any) {
          broadcasts.push({ event, payload })
        }
      },
      host: {
        has(method: string) {
          return method === 'terminal.focus'
        },
        async call(method: string, params: any) {
          hostCalls.push({ method, params })
          if (method === 'terminal.focus') return { focused: focusReturns }
          if (method === 'workspace.list') return { workspaces: [] }
          if (method === 'workspace.readContext') return null
          return { opened: true }
        }
      },
      events: { on() {} },
      settings: {
        async get(key: string) {
          if (key === 'discoverExternalSessions') return false
          if (key === 'showUnassigned') return true
          return ''
        },
        onDidChange() {}
      }
    }

    const metaPath = join(root, 'session-meta.json')
    activate(fakeApi, {
      sessionMetaPath: metaPath,
      cliRunner: async (bin, args) => {
        cliCalls.push({ bin, args })
        if (args[0] === 'environment' && args[1] === 'list') {
          return { stdout: JSON.stringify({ ok: true, result: { environments: [] } }), stderr: '' }
        }
        if (args[0] === 'worktree' && args[1] === 'ps') {
          return { stdout: JSON.stringify(fakeWorktrees), stderr: '' }
        }
        return { stdout: JSON.stringify({ ok: true, result: {} }), stderr: '' }
      }
    })

    // 1. board.focusSession
    const focusHandler = handlers.get('board.focusSession')!
    const res1 = await focusHandler({ workspaceId: 'wt-1', paneKey: 'pane-1' })
    assert.deepEqual(res1, { ok: true, focusedTerminal: true })
    assert.deepEqual(hostCalls, [{ method: 'terminal.focus', params: { terminalId: 'pane-1' } }])

    hostCalls.length = 0
    focusReturns = false
    const res2 = await focusHandler({ workspaceId: 'wt-1', paneKey: 'pane-2' })
    assert.deepEqual(res2, { ok: true, focusedTerminal: false })
    assert.deepEqual(hostCalls, [
      { method: 'terminal.focus', params: { terminalId: 'pane-2' } },
      { method: 'workspace.open', params: { workspaceId: 'wt-1' } }
    ])

    // 2. board.takeoverWorktree
    cliCalls.length = 0
    const wtRes = await handlers.get('board.takeoverWorktree')!({
      worktreeId: 'repo::/work/loose',
      targetBotName: 'rsi-kaggle'
    })
    assert.equal(wtRes.ok, true)
    assert.ok(
      cliCalls.some(
        (c) =>
          c.args[0] === 'worktree' &&
          c.args[1] === 'set' &&
          c.args.includes('repo::/work/loose') &&
          c.args.includes('folder:bot-rsi')
      )
    )

    // 3. board.takeoverSession (adopt + handoff + focus)
    cliCalls.length = 0
    focusReturns = true
    const sessRes = await handlers.get('board.takeoverSession')!({
      workspaceId: 'repo::/work/loose',
      paneKey: 'pane-loose',
      address: 'orca_session_id:99999999-aaaa-bbbb-cccc-ddddeeeeffff',
      targetBotName: 'rsi-kaggle',
      adoptWorktree: true,
      handoffPrompt: '请汇报进度'
    })
    assert.equal(sessRes.ok, true)
    assert.equal(sessRes.adoptedWorktree, true)
    assert.equal(sessRes.sentHandoff, true)
    assert.equal(sessRes.focusedTerminal, true)
    assert.ok(cliCalls.some((c) => c.args[0] === 'orchestration' && c.args[1] === 'send'))

    // 4. board.takeoverExternalSession (adopts unassigned worktree + launches resume terminal)
    cliCalls.length = 0
    const extRes = await handlers.get('board.takeoverExternalSession')!({
      sessionId: '77777777-1111-2222-3333-444444444444',
      agentBucket: 'codex',
      cwd: '/work/loose',
      targetBotName: 'rsi-kaggle',
      adoptWorktree: true,
      category: 'debug'
    })
    assert.equal(extRes.ok, true)
    assert.equal(extRes.targetWorktreeId, 'repo::/work/loose')
    assert.equal(extRes.adoptedWorktree, true)
    assert.equal(extRes.command, 'codex resume 77777777-1111-2222-3333-444444444444')
    assert.ok(
      cliCalls.some(
        (c) =>
          c.args[0] === 'terminal' &&
          c.args[1] === 'create' &&
          c.args.includes('--keep-open') &&
          c.args.includes('codex resume 77777777-1111-2222-3333-444444444444')
      )
    )

    // 5. board.setSessionCategory
    const catRes = await handlers.get('board.setSessionCategory')!({
      sessionKey: '77777777-1111-2222-3333-444444444444',
      category: 'ops',
      tags: ['prod']
    })
    assert.equal(catRes.ok, true)
    const saved = await loadSessionMetaStore(metaPath)
    assert.equal(saved.sessions['77777777-1111-2222-3333-444444444444']?.category, 'ops')
    assert.ok(broadcasts.length >= 4)
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})

test('board.get returns fast bootstrap snapshot when CLI is slow and hydrates via board.updated', async () => {
  const handlers = new Map<string, (input: any) => Promise<any>>()
  const broadcasts: any[] = []
  let cliCount = 0

  const fakeApi: any = {
    panels: {
      handle(name: string, fn: (input: any) => Promise<any>) {
        handlers.set(name, fn)
      },
      post(event: string, payload: any) {
        broadcasts.push({ event, payload })
      }
    },
    host: {
      has() {
        return false
      },
      async call(method: string) {
        if (method === 'workspace.list') {
          return {
            workspaces: [
              {
                id: 'folder:bot-fast',
                kind: 'folder',
                name: 'fast-bot',
                project: 'Bots',
                path: '/tmp/.orca/bots/fast-bot',
                branch: null,
                hostId: 'local'
              }
            ]
          }
        }
        return null
      }
    },
    events: { on() {} },
    settings: {
      async get(key: string) {
        if (key === 'discoverExternalSessions') return false
        if (key === 'showUnassigned') return true
        return ''
      },
      onDidChange() {}
    }
  }

  activate(fakeApi, {
    bootstrapWaitMs: 30,
    cliRunner: async (_bin, args) => {
      cliCount += 1
      await new Promise((r) => setTimeout(r, 120))
      if (args[0] === 'environment') {
        return { stdout: JSON.stringify({ ok: true, result: { environments: [] } }), stderr: '' }
      }
      return {
        stdout: JSON.stringify({
          ok: true,
          result: {
            worktrees: [
              {
                displayName: 'fast-bot',
                workspaceKind: 'folder-workspace',
                worktreeId: 'folder:bot-fast',
                repo: 'Bots',
                bot: 'fast-bot',
                botHome: true,
                status: 'active',
                hostId: 'local'
              }
            ]
          }
        }),
        stderr: ''
      }
    }
  })

  const t0 = Date.now()
  const first = await handlers.get('board.get')!(undefined)
  const elapsed = Date.now() - t0
  // Returned fast host-only bootstrap well before the 120ms slow CLI finished
  assert.equal(first.source, 'host-only')
  assert.equal(first.bots[0].name, 'fast-bot')
  assert.ok(elapsed < 110)

  // Wait for background hydration to finish and push board.updated
  await new Promise((r) => setTimeout(r, 160))
  assert.ok(broadcasts.some((b) => b.event === 'board.updated' && b.payload.source === 'cli+host'))

  // Warm board.get returns cached cli+host snapshot immediately without another CLI call
  const prevCliCount = cliCount
  const second = await handlers.get('board.get')!(undefined)
  assert.equal(second.source, 'cli+host')
  assert.equal(cliCount, prevCliCount)
})

test('fitSnapshotForTransport trims oversized snapshots below Orca 256 KiB post limit while preserving Orca sessions', () => {
  const base = buildSnapshotFromCliRows(
    [
      {
        displayName: 'rsi-kaggle',
        workspaceKind: 'folder-workspace',
        worktreeId: 'folder:bot-rsi',
        repo: 'Bots',
        bot: 'rsi-kaggle',
        botHome: true,
        status: 'working',
        hostId: 'local',
        agents: [
          {
            orcaSessionId: 'live-orca-1',
            agentType: 'antigravity',
            state: 'working',
            prompt: 'A'.repeat(2000),
            lastAssistantMessage: 'B'.repeat(2000),
            updatedAt: 1700000900000
          }
        ]
      }
    ],
    new Map(),
    true
  )

  // parseAgentRows should already cap prompt & lastAssistantMessage to 400 chars
  assert.ok((base.sessions[0].prompt?.length ?? 0) <= 400)
  assert.ok((base.sessions[0].lastAssistantMessage?.length ?? 0) <= 400)

  const hugeExternal = Array.from({ length: 220 }, (_, i) => ({
    sessionId: `00000000-0000-4000-8000-${String(i).padStart(12, '0')}`,
    agentBucket: 'codex' as const,
    agentType: 'codex',
    title: `External Codex session ${i} ${'x'.repeat(60)}`,
    prompt: `Prompt payload ${i} ${'p'.repeat(220)}`,
    cwd: `/Users/demo/work/project-${i}/nested/path`,
    gitBranch: 'main',
    updatedAt: 1700000000000 - i * 1000,
    resumeCommand: `codex resume 00000000-0000-4000-8000-${String(i).padStart(12, '0')}`
  }))

  const enriched = enrichSnapshotWithExternalAndClassification(
    base,
    hugeExternal,
    { version: 1, sessions: {}, customCategories: [] },
    [],
    true
  )

  const rawBytes = Buffer.byteLength(JSON.stringify(enriched), 'utf8')
  assert.ok(rawBytes > 120 * 1024)

  const fitted = fitSnapshotForTransport(enriched, 90 * 1024)
  const fittedBytes = Buffer.byteLength(JSON.stringify(fitted), 'utf8')
  assert.ok(fittedBytes <= 90 * 1024, `expected <= 90 KiB, got ${fittedBytes}`)
  assert.ok(fitted.sessions.some((s) => s.id === 'live-orca-1'))
  assert.equal(fitted.sessionStats.total, fitted.sessions.length)
  assert.equal(
    fitted.externalSessionCount,
    fitted.sessions.filter((s) => s.source === 'external').length
  )
})

test('buildSnapshotFromHostOnly deduplicates duplicate bot names across hosts', () => {
  const snap = buildSnapshotFromHostOnly(
    [
      {
        id: 'folder:bot-local',
        kind: 'folder',
        name: 'dashboard',
        project: 'Bots',
        path: '/Users/demo/.orca/bots/dashboard',
        branch: null,
        hostId: 'local'
      },
      {
        id: 'folder:bot-remote',
        kind: 'folder',
        name: 'dashboard',
        project: 'Bots',
        path: '/home/demo/.orca/bots/dashboard',
        branch: null,
        hostId: 'gpu-1'
      }
    ],
    true,
    null,
    {},
    'bootstrap'
  )
  assert.equal(snap.bots.length, 1)
  assert.equal(snap.bots[0].name, 'dashboard')
})

/**
 * Strict recursive JSON checker matching Orca's PluginPanelBridge `z.json()` contract:
 * fails on any `undefined` own property, `NaN`, `Infinity`, `bigint`, `function`, `symbol`, or cycle.
 */
function assertStrictJson(value: unknown, path = '$', seen = new WeakSet<object>()): void {
  if (value === null) return
  const t = typeof value
  if (t === 'string' || t === 'boolean') return
  if (t === 'number') {
    assert.ok(Number.isFinite(value), `${path} must be a finite number, got ${String(value)}`)
    return
  }
  assert.equal(t, 'object', `${path} has non-JSON type ${t}`)
  const obj = value as object
  assert.ok(!seen.has(obj), `${path} contains a circular reference`)
  seen.add(obj)
  try {
    if (Array.isArray(obj)) {
      for (let i = 0; i < obj.length; i += 1) {
        assertStrictJson(obj[i], `${path}[${i}]`, seen)
      }
      return
    }
    for (const [k, v] of Object.entries(obj as Record<string, unknown>)) {
      assert.notEqual(v, undefined, `${path}.${k} must not be undefined (breaks Orca z.json() validation)`)
      assertStrictJson(v, `${path}.${k}`, seen)
    }
  } finally {
    seen.delete(obj)
  }
}

test('regression v0.5.1: sanitizeBotConfig and board.get never emit undefined keys or non-JSON values (dashboard board.json)', async () => {
  // Exact shape of local board.json omitting optional workspaceId / url / description / tone
  const cfg = sanitizeBotConfig({
    title: '系统运维看板',
    metrics: [{ label: '主项目', value: 'system_dashboard' }],
    sections: [
      {
        title: '运维入口',
        description: '快速访问',
        items: [{ title: 'GPU Ops', url: 'https://ops.egguo.com/', icon: 'activity' }]
      },
      {
        title: '项目与配置',
        items: [{ title: '本地仓库', description: '/mnt/disk2/Projects/system_dashboard', icon: 'folder' }]
      }
    ]
  })
  assert.ok(cfg)
  assertStrictJson(cfg)
  assert.equal('tone' in cfg!.metrics![0], false)
  assert.equal('workspaceId' in cfg!.sections![0].items[0], false)
  assert.equal('description' in cfg!.sections![1], false)
  assert.equal('url' in cfg!.sections![1].items[0], false)

  // Verify toStrictJsonValue strips undefined, converts NaN/Infinity/cycles to null
  const cyclic: Record<string, unknown> = {
    a: 1,
    b: undefined,
    c: Number.NaN,
    d: Number.POSITIVE_INFINITY,
    arr: [1, undefined, Number.NaN]
  }
  cyclic.self = cyclic
  const cleaned = toStrictJsonValue(cyclic) as Record<string, unknown>
  assertStrictJson(cleaned)
  assert.equal('b' in cleaned, false)
  assert.equal(cleaned.c, null)
  assert.equal(cleaned.d, null)
  assert.equal(cleaned.self, null)
  assert.deepEqual(cleaned.arr, [1, null, null])

  // Full board.get integration with local board.json, noisy ANSI CLI stdout, and multi-bot worker stats
  const tmpDir = await mkdtemp(join(tmpdir(), 'bpb-item117-'))
  try {
    const botHome = join(tmpDir, 'dashboard')
    await mkdir(botHome, { recursive: true })
    await writeFile(
      join(botHome, 'board.json'),
      JSON.stringify({
        title: '系统运维看板',
        metrics: [{ label: '节点', value: 'gpu3' }],
        sections: [
          {
            title: '项目与配置',
            items: [{ title: 'system_dashboard', description: 'gpu3 repo', icon: 'folder' }]
          }
        ]
      }),
      'utf8'
    )

    const handlers = new Map<string, (input?: unknown) => Promise<unknown>>()
    const posted: Array<{ event: string; payload: unknown }> = []
    const mockOrca: any = {
      log: () => {},
      panels: {
        handle: (name: string, fn: (input?: unknown) => Promise<unknown>) => {
          handlers.set(name, fn)
          return { dispose: () => {} }
        },
        post: (event: string, payload: unknown) => {
          posted.push({ event, payload })
        }
      },
      events: { on: () => ({ dispose: () => {} }) },
      settings: {
        get: async (key: string) => {
          if (key === 'discoverExternalSessions') return false
          return undefined
        },
        onDidChange: () => ({ dispose: () => {} })
      },
      host: {
        has: () => true,
        call: async (method: string) => {
          if (method === 'workspace.list') {
            return {
              workspaces: [
                {
                  id: 'folder:bot-dashboard',
                  kind: 'folder',
                  name: 'dashboard',
                  project: 'Bots',
                  path: botHome,
                  branch: null,
                  hostId: 'local'
                }
              ]
            }
          }
          return null
        }
      }
    }

    const noisyRunner = async (_bin: string, args: string[]) => {
      const joined = args.join(' ')
      if (joined.startsWith('environment list')) {
        return { stdout: '\x1b[33mwarn: slow remote\x1b[0m\n{"ok":true,"result":{"environments":[]}}', stderr: '' }
      }
      if (joined.startsWith('worktree ps')) {
        return {
          stdout:
            'WARNING: experimental flag\n' +
            JSON.stringify({
              ok: true,
              result: {
                worktrees: [
                  {
                    displayName: 'dashboard',
                    workspaceKind: 'folder-workspace',
                    worktreeId: 'folder:bot-dashboard',
                    repo: 'Bots',
                    path: botHome,
                    bot: 'dashboard',
                    botHome: true,
                    status: 'working',
                    hostId: 'local'
                  }
                ]
              }
            }),
          stderr: ''
        }
      }
      if (joined.startsWith('bot list')) {
        return {
          stdout: JSON.stringify({
            ok: true,
            result: { bots: [{ name: 'dashboard' }, { name: 'rsi-kaggle' }] }
          }),
          stderr: ''
        }
      }
      if (joined.startsWith('bot work list --bot dashboard')) {
        return {
          stdout: JSON.stringify({
            ok: true,
            result: {
              items: [
                { id: 'w1', dispatchId: 'ctx_1', state: 'working', title: 'Live task' },
                { id: 'w2', dispatchId: 'ctx_2', state: 'completed', title: 'Old task' },
                { id: 'w3', dispatchId: 'ctx_3', state: 'failed', title: 'Failed task' }
              ]
            }
          }),
          stderr: ''
        }
      }
      if (joined.startsWith('bot work list --bot rsi-kaggle')) {
        return {
          stdout: JSON.stringify({
            ok: true,
            result: {
              items: [
                { id: 'w4', dispatchId: 'ctx_4', state: 'working', title: 'RSI active' },
                { id: 'w5', dispatchId: 'ctx_5', state: 'completed', title: 'RSI done' }
              ]
            }
          }),
          stderr: ''
        }
      }
      return { stdout: '{"ok":true,"result":{}}', stderr: '' }
    }

    activate(mockOrca, {
      cliRunner: noisyRunner,
      sessionMetaPath: join(tmpDir, 'session-meta.json'),
      skipExternalCache: true
    })

    const boardGet = handlers.get('board.get')
    assert.ok(boardGet)
    const snap: any = await boardGet!()
    assertStrictJson(snap)
    assert.equal(snap.source, 'cli+host')
    assert.equal(snap.bots[0].config.title, '系统运维看板')
    assert.deepEqual(snap.bots[0].workerStats, { active: 1, finished: 2, total: 3 })
    assert.deepEqual(snap.workerStats, { active: 2, finished: 3, total: 5 })
    for (const p of posted) {
      assertStrictJson(p.payload)
    }
  } finally {
    await rm(tmpDir, { recursive: true, force: true })
  }
})
