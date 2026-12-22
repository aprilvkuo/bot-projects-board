import { execFile } from 'node:child_process'
import {
  chmodSync,
  closeSync,
  existsSync,
  lstatSync,
  mkdirSync,
  openSync,
  readdirSync,
  readFileSync,
  readSync,
  realpathSync,
  renameSync,
  statSync,
  writeFileSync
} from 'node:fs'
import { homedir } from 'node:os'
import { basename, dirname, join, resolve } from 'node:path'
import { promisify } from 'node:util'
import type {
  SkillItem,
  SkillScope,
  SkillsBotSummary,
  SkillsOpenOutput,
  SkillsRemoteStatus,
  SkillsSnapshot
} from './protocol'

const execFileAsync = promisify(execFile)

export const MAX_SKILLS_SNAPSHOT_BYTES = 150 * 1024 // Fail-closed strictly < 160 KiB (target < 80 KiB)
export const SKILLS_REMOTE_TTL_MS = 60_000
export const SKILLS_REMOTE_TOTAL_TIMEOUT_MS = 5_000
export const SKILLS_REMOTE_PRIMARY_TIMEOUT_MS = 4_000
export const SKILLS_REMOTE_FALLBACK_TIMEOUT_MS = 2_500
const SKILL_MD_READ_BYTES = 16 * 1024
const REMOTE_SKILL_HEAD_CHARS = 2400
const MAX_DESCRIPTION_CHARS = 320
const MAX_FALLBACK_DESCRIPTION_CHARS = 160

export type SkillsCommandRunner = (
  file: string,
  args: string[],
  options: { timeout?: number; maxBuffer?: number; input?: string }
) => Promise<{ stdout: string; stderr: string }>

export interface LocalProjectRepoRef {
  name: string
  path: string
}

export interface LocalSkillsScanOptions {
  homeDir?: string
  botsDir?: string
  projectRepos?: LocalProjectRepoRef[]
}

export interface RemoteGpu3ScanOptions {
  hosts?: string[]
  totalTimeoutMs?: number
  controlMasterDir?: string | null
  disableControlMaster?: boolean
  runner?: SkillsCommandRunner
  now?: () => number
}

export interface RemoteGpu3ScanResult {
  ok: boolean
  skills: SkillItem[]
  connectedVia: string | null
  fetchedAt: number | null
  error: string | null
}

export interface ValidateOpenTargetOptions {
  homeDir?: string
  botsDir?: string
  projectRepos?: LocalProjectRepoRef[]
}

export interface ValidatedOpenTarget {
  ok: boolean
  resolvedPath: string | null
  message: string
}

export interface OpenLocalSkillOptions extends ValidateOpenTargetOptions {
  platform?: NodeJS.Platform
  openRunner?: (file: string, args: string[]) => Promise<void>
}

// ---------------------------------------------------------------------------
// Text & YAML frontmatter parsing
// ---------------------------------------------------------------------------

const BARE_YAML_BLOCK_INDICATOR_RE = /^[>|][+-]?\d*(?:\s+#.*)?$/

function stripControlChars(input: string): string {
  return input.replace(/[\x00-\x08\x0b\x0c\x0e-\x1f\x7f]/g, '')
}

function collapseSpaces(input: string): string {
  return stripControlChars(input).replace(/\s+/g, ' ').trim()
}

function clampText(input: string, maxChars: number): string {
  const clean = collapseSpaces(input)
  if (!clean) return ''
  if (clean.length <= maxChars) return clean
  return `${clean.slice(0, Math.max(1, maxChars - 1)).trimEnd()}…`
}

function stripTrailingQuotedComment(trimmed: string, quoteChar: '"' | "'"): string {
  if (!trimmed.startsWith(quoteChar)) return trimmed
  let i = 1
  while (i < trimmed.length) {
    const ch = trimmed[i]
    if (quoteChar === '"' && ch === '\\') {
      i += 2
      continue
    }
    if (ch === quoteChar) {
      if (quoteChar === "'" && trimmed[i + 1] === "'") {
        i += 2
        continue
      }
      const rest = trimmed.slice(i + 1).trim()
      if (rest === '' || rest.startsWith('#')) {
        return trimmed.slice(0, i + 1)
      }
      return trimmed
    }
    i += 1
  }
  return trimmed
}

function isCompleteQuotedScalar(trimmed: string, quoteChar: '"' | "'"): boolean {
  const cleaned = stripTrailingQuotedComment(trimmed, quoteChar)
  if (cleaned.length < 2 || !cleaned.startsWith(quoteChar) || !cleaned.endsWith(quoteChar)) {
    return false
  }
  if (quoteChar === '"') {
    let bs = 0
    for (let i = cleaned.length - 2; i >= 1 && cleaned[i] === '\\'; i -= 1) bs += 1
    return bs % 2 === 0
  }
  return true
}

function unquoteYamlScalar(raw: string): string {
  const trimmed = raw.trim()
  if (trimmed.startsWith('"')) {
    const cleaned = stripTrailingQuotedComment(trimmed, '"')
    if (cleaned.length >= 2 && cleaned.endsWith('"')) {
      const inner = cleaned.slice(1, -1)
      return inner
        .replace(/\\n/g, ' ')
        .replace(/\\r/g, '')
        .replace(/\\t/g, ' ')
        .replace(/\\"/g, '"')
        .replace(/\\\\/g, '\\')
    }
  }
  if (trimmed.startsWith("'")) {
    const cleaned = stripTrailingQuotedComment(trimmed, "'")
    if (cleaned.length >= 2 && cleaned.endsWith("'")) {
      return cleaned.slice(1, -1).replace(/''/g, "'")
    }
  }
  return trimmed
}

function parseYamlBlockScalar(
  lines: string[],
  startIndex: number,
  indicator: string
): { value: string; nextIndex: number } {
  const isFolded = indicator.trim().startsWith('>')
  const collected: string[] = []
  let blockIndent: number | null = null
  let i = startIndex

  while (i < lines.length) {
    const line = lines[i]
    if (line.trim() === '') {
      collected.push('')
      i += 1
      continue
    }
    const indentMatch = /^([ \t]+)/.exec(line)
    if (!indentMatch) {
      // Back to top-level key
      break
    }
    const indentLen = indentMatch[1].replace(/\t/g, '  ').length
    if (blockIndent === null) {
      blockIndent = indentLen
    } else if (indentLen < blockIndent) {
      break
    }
    collected.push(line.slice(Math.min(indentMatch[1].length, blockIndent)))
    i += 1
  }

  // Trim leading/trailing empty lines
  while (collected.length > 0 && collected[0].trim() === '') collected.shift()
  while (collected.length > 0 && collected[collected.length - 1].trim() === '') collected.pop()

  if (collected.length === 0) {
    return { value: '', nextIndex: i }
  }

  if (isFolded) {
    const paragraphs: string[] = []
    let current: string[] = []
    for (const part of collected) {
      const t = part.trim()
      if (!t) {
        if (current.length > 0) {
          paragraphs.push(current.join(' '))
          current = []
        }
      } else {
        current.push(t)
      }
    }
    if (current.length > 0) paragraphs.push(current.join(' '))
    return { value: collapseSpaces(paragraphs.join(' ')), nextIndex: i }
  }

  // Literal block scalar (`|`, `|-`, `|+`): join non-empty lines cleanly for compact UI summary
  const nonEmpty = collected.map((l) => l.trim()).filter(Boolean)
  return { value: collapseSpaces(nonEmpty.join(' ')), nextIndex: i }
}

function extractBodyFallbackDescription(body: string): string {
  const lines = body.split('\n')
  let inCodeFence = false
  let inHtmlComment = false
  let firstHeading = ''

  for (const rawLine of lines) {
    const trimmed = rawLine.trim()
    if (!trimmed) continue

    if (trimmed.startsWith('```') || trimmed.startsWith('~~~')) {
      inCodeFence = !inCodeFence
      continue
    }
    if (inCodeFence) continue

    if (inHtmlComment) {
      if (trimmed.includes('-->')) inHtmlComment = false
      continue
    }
    if (trimmed.startsWith('<!--')) {
      if (!trimmed.includes('-->')) inHtmlComment = true
      continue
    }

    // Horizontal rules (---, ***, ___)
    if (/^([-*_])\1{2,}$/.test(trimmed)) continue

    // ATX headings (# Title)
    const headingMatch = /^#{1,6}\s+(.+)$/.exec(trimmed)
    if (headingMatch) {
      if (!firstHeading) {
        firstHeading = headingMatch[1].replace(/\s+#+\s*$/, '').trim()
      }
      continue
    }

    // Skip markdown table dividers or pure image/badge links
    if (/^\|?[\s:-]+\|[\s|:-]*$/.test(trimmed)) continue
    if (/^!\[[^\]]*\]\([^)]+\)$/.test(trimmed)) continue

    // Strip simple leading blockquote / bullet markers for crisp summary
    const cleaned = trimmed
      .replace(/^>\s*/, '')
      .replace(/^[-*+]\s+/, '')
      .replace(/\*\*([^*]+)\*\*/g, '$1')
      .replace(/`([^`]+)`/g, '$1')
      .trim()

    if (cleaned && !BARE_YAML_BLOCK_INDICATOR_RE.test(cleaned)) {
      return clampText(cleaned, MAX_FALLBACK_DESCRIPTION_CHARS)
    }
  }

  if (firstHeading) {
    return clampText(firstHeading, MAX_FALLBACK_DESCRIPTION_CHARS)
  }
  return ''
}

export function parseSkillMarkdown(
  content: string,
  fallbackName: string
): { name: string; description: string } {
  const normalized = (content || '')
    .replace(/^\uFEFF/, '')
    .replace(/\r\n/g, '\n')
    .replace(/\r/g, '\n')

  let parsedName = ''
  let parsedDesc = ''
  let body = normalized

  const lines = normalized.split('\n')
  if (lines.length > 0 && /^---\s*$/.test(lines[0])) {
    let closeIdx = -1
    for (let i = 1; i < lines.length; i += 1) {
      if (/^(---|\.\.\.)\s*$/.test(lines[i])) {
        closeIdx = i
        break
      }
    }
    if (closeIdx > 0) {
      const fmLines = lines.slice(1, closeIdx)
      body = lines.slice(closeIdx + 1).join('\n')

      let idx = 0
      while (idx < fmLines.length) {
        const line = fmLines[idx]
        const keyMatch = /^([A-Za-z0-9_-]+)\s*:\s*(.*)$/.exec(line)
        if (!keyMatch) {
          idx += 1
          continue
        }
        const key = keyMatch[1].toLowerCase()
        const rawVal = keyMatch[2] ?? ''
        const trimmedVal = rawVal.trim()

        if (key === 'name' || key === 'description') {
          let val = ''
          if (BARE_YAML_BLOCK_INDICATOR_RE.test(trimmedVal)) {
            const block = parseYamlBlockScalar(fmLines, idx + 1, trimmedVal)
            val = block.value
            idx = block.nextIndex
          } else if (trimmedVal === '') {
            // Possible indented continuation under bare `description:`
            const block = parseYamlBlockScalar(fmLines, idx + 1, '>')
            val = block.value
            idx = block.nextIndex
          } else if (trimmedVal.startsWith('"') && !isCompleteQuotedScalar(trimmedVal, '"')) {
            // Multi-line double-quoted string
            const parts = [trimmedVal]
            idx += 1
            while (idx < fmLines.length) {
              const nextLine = fmLines[idx]
              parts.push(nextLine.trim())
              idx += 1
              if (isCompleteQuotedScalar(parts.join(' '), '"')) break
            }
            val = unquoteYamlScalar(parts.join(' '))
          } else if (trimmedVal.startsWith("'") && !isCompleteQuotedScalar(trimmedVal, "'")) {
            // Multi-line single-quoted string
            const parts = [trimmedVal]
            idx += 1
            while (idx < fmLines.length) {
              const nextLine = fmLines[idx]
              parts.push(nextLine.trim())
              idx += 1
              if (isCompleteQuotedScalar(parts.join(' '), "'")) break
            }
            val = unquoteYamlScalar(parts.join(' '))
          } else if (trimmedVal.startsWith('"') || trimmedVal.startsWith("'")) {
            val = unquoteYamlScalar(trimmedVal)
            idx += 1
          } else {
            // Plain scalar: collect indented continuation lines
            const parts = [trimmedVal]
            idx += 1
            while (idx < fmLines.length) {
              const nextLine = fmLines[idx]
              if (nextLine.trim() === '') {
                idx += 1
                continue
              }
              if (/^[ \t]+/.test(nextLine)) {
                parts.push(nextLine.trim())
                idx += 1
                continue
              }
              break
            }
            val = unquoteYamlScalar(parts.join(' '))
          }

          if (key === 'name' && !parsedName) {
            parsedName = collapseSpaces(val)
          } else if (key === 'description' && !parsedDesc) {
            const cleaned = collapseSpaces(val)
            if (cleaned && !BARE_YAML_BLOCK_INDICATOR_RE.test(cleaned)) {
              parsedDesc = clampText(cleaned, MAX_DESCRIPTION_CHARS)
            }
          }
          continue
        }

        idx += 1
      }
    }
  }

  const finalName = parsedName || collapseSpaces(fallbackName) || 'unnamed-skill'
  let finalDesc = parsedDesc
  if (!finalDesc || BARE_YAML_BLOCK_INDICATOR_RE.test(finalDesc)) {
    finalDesc = extractBodyFallbackDescription(body)
  }
  if (!finalDesc) {
    finalDesc = `${finalName} 技能`
  }
  return { name: finalName, description: finalDesc }
}

// ---------------------------------------------------------------------------
// Path formatting helpers
// ---------------------------------------------------------------------------

export function toTildePath(absPath: string, homeDir: string): string {
  const normHome = homeDir.replace(/\/+$/, '')
  if (!normHome) return absPath
  if (absPath === normHome) return '~'
  if (absPath.startsWith(`${normHome}/`)) {
    return `~/${absPath.slice(normHome.length + 1)}`
  }
  return absPath
}

function safeRealpath(targetPath: string): string {
  try {
    return realpathSync(targetPath)
  } catch {
    return resolve(targetPath)
  }
}

function readSkillHead(filePath: string): string {
  let fd: number | null = null
  try {
    fd = openSync(filePath, 'r')
    const buf = Buffer.allocUnsafe(SKILL_MD_READ_BYTES)
    const bytesRead = readSync(fd, buf, 0, SKILL_MD_READ_BYTES, 0)
    return buf.subarray(0, bytesRead).toString('utf8')
  } catch {
    return ''
  } finally {
    if (fd !== null) {
      try {
        closeSync(fd)
      } catch {
        // ignore close errors
      }
    }
  }
}

function shellSingleQuote(value: string): string {
  return `'${value.replace(/'/g, "'\\''")}'`
}

export function buildRemoteViewCommand(remoteDisplayPath: string, host = 'gpu3_ali'): string {
  const stripped = remoteDisplayPath.replace(/^gpu3:/, '')
  const safeHost = /^[A-Za-z0-9._-]+$/.test(host) ? host : 'gpu3_ali'
  const remoteCmd = stripped.startsWith('~/')
    ? `cat -- "$HOME"${shellSingleQuote(`/${stripped.slice(2)}`)}`
    : `cat -- ${shellSingleQuote(stripped)}`
  return `ssh ${safeHost} ${shellSingleQuote(remoteCmd)}`
}

// ---------------------------------------------------------------------------
// Generic directory-group scanner with realpath + name deduplication
// ---------------------------------------------------------------------------

interface ScannedEntryInternal {
  name: string
  description: string
  canonicalPath: string
  dirPath: string
  realPath: string
  mirrors: string[]
  mirrorPaths: string[]
}

function scanSkillRootsWithDedup(
  roots: Array<{ dir: string; mirrorLabel: string }>,
  homeDir: string
): ScannedEntryInternal[] {
  const results: ScannedEntryInternal[] = []
  const byRealPath = new Map<string, ScannedEntryInternal>()
  const byNormName = new Map<string, ScannedEntryInternal>()

  for (const root of roots) {
    if (!root.dir || !existsSync(root.dir)) continue
    let dirEntries: string[]
    try {
      dirEntries = readdirSync(root.dir).sort((a, b) => a.localeCompare(b))
    } catch {
      continue
    }

    for (const entryName of dirEntries) {
      if (!entryName || entryName.startsWith('.')) continue
      const entryDir = join(root.dir, entryName)
      const skillMdPath = join(entryDir, 'SKILL.md')
      try {
        if (!statSync(entryDir).isDirectory()) continue
        if (!statSync(skillMdPath).isFile()) continue
      } catch {
        continue
      }

      const realSkillPath = safeRealpath(skillMdPath)
      const displayFilePath = toTildePath(skillMdPath, homeDir)
      const displayDirPath = toTildePath(entryDir, homeDir)

      const existingByReal = byRealPath.get(realSkillPath)
      if (existingByReal) {
        if (!existingByReal.mirrors.includes(root.mirrorLabel)) {
          existingByReal.mirrors.push(root.mirrorLabel)
        }
        if (
          displayFilePath !== existingByReal.canonicalPath &&
          !existingByReal.mirrorPaths.includes(displayFilePath)
        ) {
          existingByReal.mirrorPaths.push(displayFilePath)
        }
        continue
      }

      const content = readSkillHead(skillMdPath)
      const parsed = parseSkillMarkdown(content, entryName)
      const normName = parsed.name.toLowerCase()

      const existingByName = byNormName.get(normName)
      if (existingByName) {
        if (!existingByName.mirrors.includes(root.mirrorLabel)) {
          existingByName.mirrors.push(root.mirrorLabel)
        }
        if (
          displayFilePath !== existingByName.canonicalPath &&
          !existingByName.mirrorPaths.includes(displayFilePath)
        ) {
          existingByName.mirrorPaths.push(displayFilePath)
        }
        byRealPath.set(realSkillPath, existingByName)
        continue
      }

      const item: ScannedEntryInternal = {
        name: parsed.name,
        description: parsed.description,
        canonicalPath: displayFilePath,
        dirPath: displayDirPath,
        realPath: realSkillPath,
        mirrors: [root.mirrorLabel],
        mirrorPaths: []
      }
      results.push(item)
      byRealPath.set(realSkillPath, item)
      byNormName.set(normName, item)
    }
  }

  results.sort((a, b) => a.name.localeCompare(b.name))
  return results
}

// ---------------------------------------------------------------------------
// Local skills scanning (Bot private, Local global, Local project)
// ---------------------------------------------------------------------------

function readBotDisplayName(botDir: string, fallbackDirName: string): string {
  const botJsonPath = join(botDir, 'bot.json')
  try {
    const raw = readFileSync(botJsonPath, 'utf8')
    const parsed = JSON.parse(raw) as { name?: unknown } | null
    if (parsed && typeof parsed.name === 'string' && parsed.name.trim()) {
      return parsed.name.trim()
    }
  } catch {
    // fallback to directory name
  }
  return fallbackDirName
}

export function scanLocalSkills(opts: LocalSkillsScanOptions = {}): {
  botSkills: SkillItem[]
  globalSkills: SkillItem[]
  projectSkills: SkillItem[]
  bots: SkillsBotSummary[]
  scannedAt: number
} {
  const homeDir = resolve(opts.homeDir || homedir())
  const botsDir = resolve(opts.botsDir || join(homeDir, '.orca', 'bots'))
  const botsDirReal = safeRealpath(botsDir)

  // 1. Bot private skills (~/.orca/bots/*)
  const botSkills: SkillItem[] = []
  const bots: SkillsBotSummary[] = []

  if (existsSync(botsDir)) {
    let botFolders: string[] = []
    try {
      botFolders = readdirSync(botsDir).sort((a, b) => a.localeCompare(b))
    } catch {
      botFolders = []
    }

    for (const folderName of botFolders) {
      if (!folderName || folderName.startsWith('.')) continue
      const botPath = join(botsDir, folderName)
      try {
        if (!statSync(botPath).isDirectory()) continue
      } catch {
        continue
      }

      const botDisplayName = readBotDisplayName(botPath, folderName)
      const scanned = scanSkillRootsWithDedup(
        [
          { dir: join(botPath, 'skills'), mirrorLabel: 'skills' },
          { dir: join(botPath, '.agents', 'skills'), mirrorLabel: '.agents' },
          { dir: join(botPath, '.claude', 'skills'), mirrorLabel: '.claude' }
        ],
        homeDir
      )
      if (scanned.length === 0) continue

      bots.push({
        botName: botDisplayName,
        botDirName: folderName,
        count: scanned.length
      })

      for (const s of scanned) {
        botSkills.push({
          id: `bot:${folderName}:${s.name.toLowerCase()}`,
          name: s.name,
          description: s.description,
          scope: 'bot',
          botName: botDisplayName,
          botDirName: folderName,
          canonicalPath: s.canonicalPath,
          dirPath: s.dirPath,
          mirrors: s.mirrors,
          ...(s.mirrorPaths.length > 0 ? { mirrorPaths: s.mirrorPaths } : {})
        })
      }
    }
  }

  bots.sort((a, b) => b.count - a.count || a.botName.localeCompare(b.botName))

  // 2. Local global skills (~/.agents/skills, ~/.claude/skills, ~/.gemini/config/skills)
  const globalRoots = [
    { dir: join(homeDir, '.agents', 'skills'), mirrorLabel: 'agents' },
    { dir: join(homeDir, '.claude', 'skills'), mirrorLabel: 'claude' },
    { dir: join(homeDir, '.gemini', 'config', 'skills'), mirrorLabel: 'gemini' }
  ]
  const globalScanned = scanSkillRootsWithDedup(globalRoots, homeDir)
  const globalSkills: SkillItem[] = globalScanned.map((s) => ({
    id: `global:${s.name.toLowerCase()}`,
    name: s.name,
    description: s.description,
    scope: 'global',
    canonicalPath: s.canonicalPath,
    dirPath: s.dirPath,
    mirrors: s.mirrors,
    ...(s.mirrorPaths.length > 0 ? { mirrorPaths: s.mirrorPaths } : {})
  }))

  // 3. Local project skills (registered Orca repos only, no full-disk crawl)
  const projectSkills: SkillItem[] = []
  const seenRepoReals = new Set<string>()
  const homeReal = safeRealpath(homeDir)

  for (const repo of opts.projectRepos || []) {
    if (!repo || !repo.path) continue
    const repoAbs = resolve(repo.path)
    if (!existsSync(repoAbs)) continue
    try {
      if (!statSync(repoAbs).isDirectory()) continue
    } catch {
      continue
    }
    const repoReal = safeRealpath(repoAbs)
    if (seenRepoReals.has(repoReal)) continue
    // Exclude homeDir itself or bot home dirs to avoid double-counting global/bot skills as project skills
    if (
      repoReal === homeReal ||
      repoReal === botsDirReal ||
      repoReal.startsWith(`${botsDirReal}/`)
    ) {
      continue
    }
    seenRepoReals.add(repoReal)

    const repoName = (repo.name || basename(repoAbs) || 'project').trim()
    const scanned = scanSkillRootsWithDedup(
      [
        { dir: join(repoAbs, '.agents', 'skills'), mirrorLabel: '.agents' },
        { dir: join(repoAbs, '.claude', 'skills'), mirrorLabel: '.claude' }
      ],
      homeDir
    )
    let repoHash = 2166136261
    for (let i = 0; i < repoReal.length; i += 1) {
      repoHash ^= repoReal.charCodeAt(i)
      repoHash = Math.imul(repoHash, 16777619) >>> 0
    }
    const repoTag = repoHash.toString(16).padStart(8, '0')
    for (const s of scanned) {
      projectSkills.push({
        id: `project:${repoName.toLowerCase()}:${repoTag}:${s.name.toLowerCase()}`,
        name: s.name,
        description: s.description,
        scope: 'project',
        projectName: repoName,
        canonicalPath: s.canonicalPath,
        dirPath: s.dirPath,
        mirrors: s.mirrors,
        ...(s.mirrorPaths.length > 0 ? { mirrorPaths: s.mirrorPaths } : {})
      })
    }
  }
  projectSkills.sort((a, b) => a.name.localeCompare(b.name))

  return {
    botSkills,
    globalSkills,
    projectSkills,
    bots,
    scannedAt: Date.now()
  }
}

// ---------------------------------------------------------------------------
// Remote gpu3 read-only SSH scanner (<= 5s, ControlMaster reuse, non-blocking)
// ---------------------------------------------------------------------------

export function getSshControlMasterDir(): string | null {
  if (process.platform === 'win32') return null
  if (process.env.BPB_DISABLE_SSH_CONTROL_MASTER === '1') return null
  const uid = typeof process.getuid === 'function' ? process.getuid() : 'u'
  return `/tmp/orca-ssh-cm-${uid}`
}

function ensureControlMasterDir(dir: string | null): string | null {
  if (!dir) return null
  try {
    mkdirSync(dir, { recursive: true, mode: 0o700 })
    chmodSync(dir, 0o700)
    return dir
  } catch {
    return null
  }
}

export function buildGpu3SshArgs(
  host: string,
  connectTimeoutSec: number,
  controlMasterDir: string | null
): string[] {
  const args = [
    '-T',
    '-o',
    'BatchMode=yes',
    '-o',
    `ConnectTimeout=${Math.max(1, Math.min(4, Math.round(connectTimeoutSec)))}`,
    '-o',
    'StrictHostKeyChecking=accept-new',
    '-o',
    'ServerAliveInterval=15',
    '-o',
    'ServerAliveCountMax=3'
  ]
  if (controlMasterDir) {
    args.push(
      '-o',
      'ControlMaster=auto',
      '-o',
      'ControlPersist=300',
      '-o',
      `ControlPath=${controlMasterDir}/%C`
    )
  }
  args.push('--', host, 'python3', '-')
  return args
}

const REMOTE_GPU3_SCAN_PYTHON = `
import glob, json, os, sys

home = os.path.expanduser("~")
home_real = os.path.realpath(home)

def to_tilde(p):
    for prefix in (home, home_real):
        p_norm = prefix.rstrip("/")
        if p == p_norm:
            return "~"
        if p.startswith(p_norm + "/"):
            return "~/" + p[len(p_norm) + 1:]
    return p

roots = [
    (os.path.join(home, ".agents", "skills"), "agents", None),
    (os.path.join(home, ".claude", "skills"), "claude", None),
]
for proj_root in sorted(glob.glob("/mnt/disk2/guohongjie_home/Projects/*")):
    if not os.path.isdir(proj_root):
        continue
    proj_name = os.path.basename(proj_root)
    for sub, lbl in ((".agents/skills", "project:.agents"), (".claude/skills", "project:.claude")):
        cand = os.path.join(proj_root, sub)
        if os.path.isdir(cand):
            roots.append((cand, lbl, proj_name))

entries = []
for base, label, proj_name in roots:
    if not os.path.isdir(base):
        continue
    try:
        names = sorted(os.listdir(base))
    except OSError:
        continue
    for entry_name in names:
        if not entry_name or entry_name.startswith("."):
            continue
        entry_dir = os.path.join(base, entry_name)
        skill_md = os.path.join(entry_dir, "SKILL.md")
        if not os.path.isdir(entry_dir) or not os.path.isfile(skill_md):
            continue
        try:
            real_md = os.path.realpath(skill_md)
        except OSError:
            real_md = os.path.abspath(skill_md)
        try:
            with open(skill_md, "r", encoding="utf-8", errors="replace") as f:
                head = f.read(${REMOTE_SKILL_HEAD_CHARS})
        except OSError:
            head = ""
        entries.append({
            "entryName": entry_name,
            "displayPath": to_tilde(skill_md),
            "displayDir": to_tilde(entry_dir),
            "realPath": real_md,
            "mirror": label,
            "projectName": proj_name,
            "head": head,
        })

sys.stdout.write(json.dumps({"entries": entries}, ensure_ascii=False))
`.trim()

interface RawRemoteSkillEntry {
  entryName?: string
  displayPath?: string
  displayDir?: string
  realPath?: string
  mirror?: string
  projectName?: string | null
  head?: string
}

export function parseRemoteGpu3ScanOutput(
  stdout: string,
  connectedVia = 'gpu3_ali'
): SkillItem[] {
  const parsed = JSON.parse(stdout) as { entries?: RawRemoteSkillEntry[] } | null
  if (!parsed || typeof parsed !== 'object' || !Array.isArray(parsed.entries)) {
    throw new Error('远端 gpu3 返回格式异常（缺少 entries 列表）')
  }
  const rawEntries = parsed.entries

  const items: SkillItem[] = []
  const byOwnerRealPath = new Map<string, SkillItem>()
  const byOwnerNormName = new Map<string, SkillItem>()

  for (const row of rawEntries) {
    if (!row || typeof row !== 'object') continue
    const entryName = typeof row.entryName === 'string' ? row.entryName.trim() : ''
    const displayPathRaw = typeof row.displayPath === 'string' ? row.displayPath.trim() : ''
    const displayDirRaw = typeof row.displayDir === 'string' ? row.displayDir.trim() : ''
    const realPath = typeof row.realPath === 'string' ? row.realPath.trim() : displayPathRaw
    const mirror = typeof row.mirror === 'string' && row.mirror.trim() ? row.mirror.trim() : 'gpu3'
    const projName = typeof row.projectName === 'string' && row.projectName.trim() ? row.projectName.trim() : null
    const ownerBucket = projName ? `project:${projName.toLowerCase()}` : 'global'
    const head = typeof row.head === 'string' ? row.head : ''
    if (!entryName || !displayPathRaw) continue

    const prefixedPath = displayPathRaw.startsWith('gpu3:')
      ? displayPathRaw
      : `gpu3:${displayPathRaw}`
    const prefixedDir = displayDirRaw
      ? displayDirRaw.startsWith('gpu3:')
        ? displayDirRaw
        : `gpu3:${displayDirRaw}`
      : `gpu3:${dirname(displayPathRaw)}`

    const realKey = realPath ? `${ownerBucket}::${realPath}` : ''
    const existingByReal = realKey ? byOwnerRealPath.get(realKey) : undefined
    if (existingByReal) {
      if (!existingByReal.mirrors.includes(mirror)) {
        existingByReal.mirrors.push(mirror)
      }
      if (prefixedPath !== existingByReal.canonicalPath) {
        const mp = existingByReal.mirrorPaths ?? []
        if (!mp.includes(prefixedPath)) {
          existingByReal.mirrorPaths = [...mp, prefixedPath]
        }
      }
      continue
    }

    const md = parseSkillMarkdown(head, entryName)
    const normName = md.name.toLowerCase()
    const nameKey = `${ownerBucket}::${normName}`
    const existingByName = byOwnerNormName.get(nameKey)
    if (existingByName) {
      if (!existingByName.mirrors.includes(mirror)) {
        existingByName.mirrors.push(mirror)
      }
      if (prefixedPath !== existingByName.canonicalPath) {
        const mp = existingByName.mirrorPaths ?? []
        if (!mp.includes(prefixedPath)) {
          existingByName.mirrorPaths = [...mp, prefixedPath]
        }
      }
      if (realKey) byOwnerRealPath.set(realKey, existingByName)
      continue
    }

    const item: SkillItem = {
      id: projName ? `gpu3:project:${projName.toLowerCase()}:${normName}` : `gpu3:${normName}`,
      name: md.name,
      description: md.description,
      scope: 'gpu3',
      ...(projName ? { projectName: projName } : {}),
      canonicalPath: prefixedPath,
      dirPath: prefixedDir,
      mirrors: [mirror],
      remoteCommand: buildRemoteViewCommand(prefixedPath, connectedVia || 'gpu3_ali')
    }
    items.push(item)
    if (realKey) byOwnerRealPath.set(realKey, item)
    byOwnerNormName.set(nameKey, item)
  }

  items.sort((a, b) => a.name.localeCompare(b.name))
  return items
}

function summarizeRemoteError(err: unknown): string {
  const raw = err instanceof Error ? err.message : String(err)
  const firstLine = raw
    .split(/\r?\n/)
    .map((l) => l.trim())
    .find(Boolean)
  if (!firstLine) return 'SSH 连接失败'
  if (/timed out|ETIMEDOUT|killed|SIGTERM/i.test(raw)) return 'SSH 超时（≤5s）'
  if (/Operation timed out|Connection timed out/i.test(raw)) return 'SSH 连接超时'
  if (/Could not resolve hostname/i.test(raw)) return '主机域名无法解析'
  if (/Permission denied/i.test(raw)) return 'SSH 认证失败'
  if (/Connection refused|Connection closed|No route to host/i.test(raw)) return '远端主机不可达'
  return clampText(firstLine, 96)
}

async function defaultCommandRunner(
  file: string,
  args: string[],
  options: { timeout?: number; maxBuffer?: number; input?: string }
): Promise<{ stdout: string; stderr: string }> {
  return new Promise((resolvePromise, rejectPromise) => {
    const child = execFile(
      file,
      args,
      {
        timeout: options.timeout,
        maxBuffer: options.maxBuffer ?? 2 * 1024 * 1024,
        encoding: 'utf8'
      },
      (err, stdout, stderr) => {
        if (err) {
          const msg = stderr && stderr.trim() ? `${err.message}: ${stderr.trim()}` : err.message
          rejectPromise(new Error(msg))
          return
        }
        resolvePromise({ stdout: String(stdout || ''), stderr: String(stderr || '') })
      }
    )
    if (options.input && child.stdin) {
      child.stdin.on('error', () => {
        // ignore EPIPE if SSH exits early
      })
      child.stdin.end(options.input, 'utf8')
    }
  })
}

export async function scanRemoteGpu3Skills(
  opts: RemoteGpu3ScanOptions = {}
): Promise<RemoteGpu3ScanResult> {
  const nowFn = opts.now ?? (() => Date.now())
  const hosts = opts.hosts && opts.hosts.length > 0 ? opts.hosts : ['gpu3_ali', 'gpu3']
  const totalBudgetMs = Math.max(500, Math.min(SKILLS_REMOTE_TOTAL_TIMEOUT_MS, opts.totalTimeoutMs ?? SKILLS_REMOTE_TOTAL_TIMEOUT_MS))
  const startedAt = nowFn()
  const runner = opts.runner ?? defaultCommandRunner

  const cmDir = opts.disableControlMaster
    ? null
    : opts.controlMasterDir !== undefined
      ? opts.controlMasterDir
      : ensureControlMasterDir(getSshControlMasterDir())

  const errors: string[] = []

  for (let i = 0; i < hosts.length; i += 1) {
    const host = hosts[i]
    if (!host || !/^[A-Za-z0-9._-]+$/.test(host)) continue
    const elapsed = nowFn() - startedAt
    const remaining = totalBudgetMs - elapsed
    if (remaining < 350) {
      errors.push(`${host}: 超出总超时预算`)
      break
    }

    const perHostCap =
      i === 0
        ? Math.min(remaining, hosts.length > 1 ? SKILLS_REMOTE_PRIMARY_TIMEOUT_MS : remaining)
        : Math.min(remaining, SKILLS_REMOTE_FALLBACK_TIMEOUT_MS)
    const connectTimeoutSec = Math.max(1, Math.min(3, Math.floor(perHostCap / 1000)))
    const args = buildGpu3SshArgs(host, connectTimeoutSec, cmDir)

    try {
      const { stdout } = await runner('ssh', args, {
        timeout: perHostCap,
        maxBuffer: 2 * 1024 * 1024,
        input: REMOTE_GPU3_SCAN_PYTHON
      })
      const skills = parseRemoteGpu3ScanOutput(stdout, host)
      return {
        ok: true,
        skills,
        connectedVia: host,
        fetchedAt: nowFn(),
        error: null
      }
    } catch (err) {
      errors.push(`${host}: ${summarizeRemoteError(err)}`)
    }
  }

  return {
    ok: false,
    skills: [],
    connectedVia: null,
    fetchedAt: null,
    error: errors.length > 0 ? errors.join('；') : 'gpu3 不可达'
  }
}

// ---------------------------------------------------------------------------
// Snapshot builder, cross-machine matching, fail-closed sizing & disk cache
// ---------------------------------------------------------------------------

export function buildSkillsSnapshot(params: {
  botSkills: SkillItem[]
  globalSkills: SkillItem[]
  projectSkills: SkillItem[]
  bots: SkillsBotSummary[]
  gpu3Skills: SkillItem[]
  remote: SkillsRemoteStatus
  localScannedAt?: number
  updatedAt?: number
  note?: string | null
}): SkillsSnapshot {
  const now = params.updatedAt ?? Date.now()
  const localScannedAt = params.localScannedAt ?? now

  const remoteNameSet = new Set(params.gpu3Skills.map((s) => s.name.toLowerCase()))
  const localGlobalSet = new Set(params.globalSkills.map((s) => s.name.toLowerCase()))
  const localProjectSet = new Set(params.projectSkills.map((s) => s.name.toLowerCase()))
  const localBotMap = new Map<string, string[]>()
  for (const s of params.botSkills) {
    const key = s.name.toLowerCase()
    const list = localBotMap.get(key) ?? []
    const label = s.botName || s.botDirName || 'Bot'
    if (!list.includes(label)) list.push(label)
    localBotMap.set(key, list)
  }

  const annotateLocal = (items: SkillItem[]): SkillItem[] =>
    items.map((item) => {
      const onGpu3 = remoteNameSet.has(item.name.toLowerCase())
      return {
        ...item,
        alsoOnGpu3: onGpu3
      }
    })

  const annotatedBot = annotateLocal(params.botSkills)
  const annotatedGlobal = annotateLocal(params.globalSkills)
  const annotatedProject = annotateLocal(params.projectSkills)

  const annotatedGpu3: SkillItem[] = params.gpu3Skills.map((item) => {
    const key = item.name.toLowerCase()
    const sharedScopes: string[] = []
    const botOwners = localBotMap.get(key)
    if (botOwners && botOwners.length > 0) {
      sharedScopes.push(...botOwners)
    }
    if (localGlobalSet.has(key)) {
      sharedScopes.push('全局')
    }
    if (localProjectSet.has(key)) {
      sharedScopes.push('项目')
    }
    const isGpu3Only = sharedScopes.length === 0
    return {
      ...item,
      scope: 'gpu3',
      gpu3Only: isGpu3Only,
      ...(sharedScopes.length > 0 ? { sharedWithLocalScopes: sharedScopes } : {}),
      remoteCommand:
        item.remoteCommand ||
        buildRemoteViewCommand(item.canonicalPath, params.remote.connectedVia || 'gpu3_ali')
    }
  })

  const gpu3OnlyCount = annotatedGpu3.filter((s) => s.gpu3Only).length
  const allSkills: SkillItem[] = [
    ...annotatedBot,
    ...annotatedProject,
    ...annotatedGpu3,
    ...annotatedGlobal
  ]

  return {
    version: 1,
    updatedAt: now,
    localScannedAt,
    bots: params.bots,
    skills: allSkills,
    counts: {
      total: annotatedBot.length + annotatedGlobal.length + annotatedProject.length + gpu3OnlyCount,
      scopeTotal:
        annotatedBot.length +
        annotatedGlobal.length +
        annotatedProject.length +
        annotatedGpu3.length,
      bot: annotatedBot.length,
      global: annotatedGlobal.length,
      project: annotatedProject.length,
      gpu3: annotatedGpu3.length,
      gpu3Only: gpu3OnlyCount
    },
    remote: { ...params.remote },
    note: params.note ?? null
  }
}

export function extractCachedGpu3State(
  previous: SkillsSnapshot | null | undefined
): { skills: SkillItem[]; fetchedAt: number | null; connectedVia: string | null } {
  if (!previous || !Array.isArray(previous.skills)) {
    return { skills: [], fetchedAt: null, connectedVia: null }
  }
  const gpu3Skills = previous.skills.filter((s) => s && s.scope === 'gpu3')
  const fetchedAt =
    previous.remote &&
    typeof previous.remote.fetchedAt === 'number' &&
    Number.isFinite(previous.remote.fetchedAt)
      ? previous.remote.fetchedAt
      : gpu3Skills.length > 0 && typeof previous.updatedAt === 'number'
        ? previous.updatedAt
        : null
  const connectedVia =
    previous.remote && typeof previous.remote.connectedVia === 'string'
      ? previous.remote.connectedVia
      : null
  return { skills: gpu3Skills, fetchedAt, connectedVia }
}

export function buildDegradedRemoteStatus(params: {
  previousFetchedAt: number | null
  previousConnectedVia: string | null
  hasCachedRemoteSkills: boolean
  error: string
  attemptAt: number
}): SkillsRemoteStatus {
  return {
    host: 'gpu3',
    connectedVia: params.previousConnectedVia,
    status: params.hasCachedRemoteSkills ? 'degraded' : 'offline',
    fetchedAt: params.previousFetchedAt,
    lastAttemptAt: params.attemptAt,
    error: params.error,
    fromCache: params.hasCachedRemoteSkills
  }
}

function toStrictJsonClone<T>(val: T): T {
  return JSON.parse(JSON.stringify(val)) as T
}

export function fitSkillsSnapshotForTransport(
  snapshot: SkillsSnapshot,
  maxBytes = MAX_SKILLS_SNAPSHOT_BYTES
): SkillsSnapshot {
  const clean = toStrictJsonClone(snapshot)
  const byteSize = (s: SkillsSnapshot): number => Buffer.byteLength(JSON.stringify(s), 'utf8')
  if (byteSize(clean) <= maxBytes) return clean

  // Pass 1: tighten descriptions to 120 chars and drop mirrorPaths
  let trimmed: SkillsSnapshot = {
    ...clean,
    skills: clean.skills.map((item) => {
      const next: SkillItem = {
        ...item,
        description: clampText(item.description, 120)
      }
      delete next.mirrorPaths
      return next
    })
  }
  if (byteSize(trimmed) <= maxBytes) return toStrictJsonClone(trimmed)

  // Pass 2: tighten descriptions to 60 chars and drop remoteCommand (panel can reconstruct)
  trimmed = {
    ...trimmed,
    skills: trimmed.skills.map((item) => {
      const next: SkillItem = {
        ...item,
        description: clampText(item.description, 60),
        mirrors: item.mirrors.slice(0, 3)
      }
      delete next.remoteCommand
      return next
    })
  }
  if (byteSize(trimmed) <= maxBytes) return toStrictJsonClone(trimmed)

  // Pass 3 (fail-closed): prioritize bot -> project -> gpu3Only -> gpu3 -> global and truncate to guarantee < maxBytes
  const priority = (s: SkillItem): number => {
    if (s.scope === 'bot') return 0
    if (s.scope === 'project') return 1
    if (s.scope === 'gpu3' && s.gpu3Only) return 2
    if (s.scope === 'gpu3') return 3
    return 4
  }
  const ordered = [...trimmed.skills].sort((a, b) => priority(a) - priority(b) || a.name.localeCompare(b.name))
  let lo = 0
  let hi = ordered.length
  while (lo < hi) {
    const mid = Math.ceil((lo + hi) / 2)
    const candidate: SkillsSnapshot = {
      ...trimmed,
      skills: ordered.slice(0, mid),
      note: `快照超过体积上限，已安全截断保留前 ${mid}/${ordered.length} 条技能`
    }
    if (byteSize(candidate) <= maxBytes) {
      lo = mid
    } else {
      hi = mid - 1
    }
  }
  const finalKept = ordered.slice(0, lo)
  let finalSnap: SkillsSnapshot = {
    ...trimmed,
    skills: finalKept,
    note:
      lo < ordered.length
        ? `快照超过体积上限，已安全截断保留前 ${lo}/${ordered.length} 条技能`
        : trimmed.note
  }
  if (byteSize(finalSnap) > maxBytes) {
    finalSnap = {
      ...finalSnap,
      bots: finalSnap.bots.slice(0, 24).map((b) => ({
        botName: clampText(b.botName, 48),
        botDirName: clampText(b.botDirName, 48),
        count: b.count
      })),
      remote: {
        ...finalSnap.remote,
        error: finalSnap.remote.error ? clampText(finalSnap.remote.error, 96) : null
      }
    }
    while (finalSnap.skills.length > 0 && byteSize(finalSnap) > maxBytes) {
      finalSnap.skills = finalSnap.skills.slice(0, Math.floor(finalSnap.skills.length * 0.7))
    }
  }
  return toStrictJsonClone(finalSnap)
}

export function getDefaultSkillsDiskCachePath(homeDir?: string): string {
  return join(homeDir || homedir(), '.cache', 'orca-bot-projects-board', 'skills-snapshot-v1.json')
}

export function readDiskSkillsSnapshot(
  filePath: string
): { snapshot: SkillsSnapshot; savedAt: number } | null {
  try {
    const raw = readFileSync(filePath, 'utf8')
    const parsed = JSON.parse(raw) as Record<string, unknown> | null
    if (!parsed || typeof parsed !== 'object') return null
    const snap =
      parsed.version === 1 && parsed.snapshot && typeof parsed.snapshot === 'object'
        ? (parsed.snapshot as SkillsSnapshot)
        : parsed.version === 1 && Array.isArray(parsed.skills)
          ? (parsed as unknown as SkillsSnapshot)
          : null
    if (!snap || !Array.isArray(snap.skills) || !snap.counts || typeof snap.counts !== 'object') {
      return null
    }
    const savedAt =
      typeof parsed.savedAt === 'number' && Number.isFinite(parsed.savedAt)
        ? parsed.savedAt
        : typeof snap.updatedAt === 'number'
          ? snap.updatedAt
          : 0
    return { snapshot: toStrictJsonClone(snap), savedAt }
  } catch {
    return null
  }
}

export function writeDiskSkillsSnapshot(filePath: string, snapshot: SkillsSnapshot): boolean {
  try {
    mkdirSync(dirname(filePath), { recursive: true })
    const envelopeOverhead = 256
    const fitted = fitSkillsSnapshotForTransport(
      snapshot,
      Math.max(4096, MAX_SKILLS_SNAPSHOT_BYTES - envelopeOverhead)
    )
    const payloadStr = JSON.stringify({
      version: 1,
      savedAt: Date.now(),
      snapshot: fitted
    })
    if (Buffer.byteLength(payloadStr, 'utf8') > MAX_SKILLS_SNAPSHOT_BYTES) {
      return false
    }
    const tmpPath = `${filePath}.tmp.${process.pid}.${Date.now()}`
    writeFileSync(tmpPath, payloadStr, 'utf8')
    renameSync(tmpPath, filePath)
    return true
  } catch {
    return false
  }
}

// ---------------------------------------------------------------------------
// Strict allowlist validation & safe local file/dir opener (zero new permissions)
// ---------------------------------------------------------------------------

function collectAllowedLocalSkillRootReals(opts: ValidateOpenTargetOptions): Set<string> {
  const homeDir = resolve(opts.homeDir || homedir())
  const botsDir = resolve(opts.botsDir || join(homeDir, '.orca', 'bots'))
  const candidates: string[] = [
    join(homeDir, '.agents', 'skills'),
    join(homeDir, '.claude', 'skills'),
    join(homeDir, '.gemini', 'config', 'skills')
  ]

  if (existsSync(botsDir)) {
    try {
      for (const folder of readdirSync(botsDir)) {
        if (!folder || folder.startsWith('.')) continue
        const botPath = join(botsDir, folder)
        try {
          if (!statSync(botPath).isDirectory()) continue
        } catch {
          continue
        }
        candidates.push(
          join(botPath, 'skills'),
          join(botPath, '.agents', 'skills'),
          join(botPath, '.claude', 'skills')
        )
      }
    } catch {
      // ignore unreadable bots dir
    }
  }

  for (const repo of opts.projectRepos || []) {
    if (!repo || !repo.path) continue
    const repoAbs = resolve(repo.path)
    candidates.push(join(repoAbs, '.agents', 'skills'), join(repoAbs, '.claude', 'skills'))
  }

  const allowedReals = new Set<string>()
  for (const c of candidates) {
    if (!existsSync(c)) continue
    try {
      if (statSync(c).isDirectory()) {
        allowedReals.add(realpathSync(c))
      }
    } catch {
      // ignore broken symlink or unreadable root
    }
  }
  return allowedReals
}

export function validateLocalSkillOpenTarget(
  requestedPath: string,
  mode: 'file' | 'dir',
  opts: ValidateOpenTargetOptions = {}
): ValidatedOpenTarget {
  if (typeof requestedPath !== 'string' || !requestedPath.trim()) {
    return { ok: false, resolvedPath: null, message: '路径不能为空' }
  }
  const raw = requestedPath.trim()
  if (/[\x00-\x1f\x7f]/.test(raw)) {
    return { ok: false, resolvedPath: null, message: '拒绝包含非法控制字符的路径' }
  }
  if (raw.startsWith('gpu3:')) {
    return {
      ok: false,
      resolvedPath: null,
      message: '远端 gpu3 技能不支持本地打开，请点击「复制查看命令」'
    }
  }
  if (mode !== 'file' && mode !== 'dir') {
    return { ok: false, resolvedPath: null, message: '不支持的打开模式' }
  }

  const homeDir = resolve(opts.homeDir || homedir())
  // Reject explicit traversal segments before resolution
  const segments = raw.replace(/\\/g, '/').split('/')
  if (segments.includes('..')) {
    return { ok: false, resolvedPath: null, message: '拒绝路径穿越（不允许包含 ..）' }
  }

  const expanded = raw.startsWith('~/')
    ? join(homeDir, raw.slice(2))
    : raw === '~'
      ? homeDir
      : raw
  const normalizedTarget = resolve(expanded)

  let skillEntryDir: string
  if (mode === 'file') {
    if (basename(normalizedTarget) !== 'SKILL.md') {
      return { ok: false, resolvedPath: null, message: '仅允许打开允许技能目录下的 SKILL.md 文件' }
    }
    skillEntryDir = dirname(normalizedTarget)
  } else {
    skillEntryDir = normalizedTarget
  }

  const skillEntryName = basename(skillEntryDir)
  if (!skillEntryName || skillEntryName.startsWith('.')) {
    return { ok: false, resolvedPath: null, message: '非法技能目录名' }
  }

  const parentRootDir = dirname(skillEntryDir)
  if (!existsSync(parentRootDir)) {
    return { ok: false, resolvedPath: null, message: '目标路径不在允许的本机技能根目录内' }
  }

  let parentRootReal: string
  try {
    parentRootReal = realpathSync(parentRootDir)
  } catch {
    return { ok: false, resolvedPath: null, message: '无法校验技能根目录真实路径' }
  }

  const allowedRoots = collectAllowedLocalSkillRootReals(opts)
  if (!allowedRoots.has(parentRootReal)) {
    return { ok: false, resolvedPath: null, message: '路径超出本机技能白名单目录，已拦截' }
  }

  // Ensure entry itself exists under parentRootDir and resolves cleanly
  try {
    lstatSync(skillEntryDir)
  } catch {
    return { ok: false, resolvedPath: null, message: '技能目录不存在' }
  }

  let realTarget: string
  try {
    realTarget = realpathSync(normalizedTarget)
  } catch {
    return { ok: false, resolvedPath: null, message: '目标文件或目录不存在' }
  }

  try {
    const st = statSync(realTarget)
    if (mode === 'file') {
      if (!st.isFile() || basename(realTarget) !== 'SKILL.md') {
        return { ok: false, resolvedPath: null, message: '目标不是合法的 SKILL.md 文件' }
      }
    } else {
      if (!st.isDirectory()) {
        return { ok: false, resolvedPath: null, message: '目标不是合法的技能目录' }
      }
      const mdInside = join(realTarget, 'SKILL.md')
      if (!existsSync(mdInside) || !statSync(mdInside).isFile()) {
        return { ok: false, resolvedPath: null, message: '目标目录缺少 SKILL.md，已拦截' }
      }
    }
  } catch {
    return { ok: false, resolvedPath: null, message: '无法校验目标文件类型' }
  }

  return { ok: true, resolvedPath: realTarget, message: 'ok' }
}

export async function openLocalSkillTarget(
  requestedPath: string,
  mode: 'file' | 'dir',
  opts: OpenLocalSkillOptions = {}
): Promise<SkillsOpenOutput> {
  const validated = validateLocalSkillOpenTarget(requestedPath, mode, opts)
  if (!validated.ok || !validated.resolvedPath) {
    return {
      ok: false,
      resolvedPath: null,
      message: validated.message
    }
  }

  const target = validated.resolvedPath
  const platform = opts.platform ?? process.platform
  const runOpen =
    opts.openRunner ??
    (async (file: string, args: string[]) => {
      await execFileAsync(file, args, { timeout: 5000 })
    })

  try {
    if (platform === 'darwin') {
      await runOpen('open', [target])
    } else if (platform === 'win32') {
      await runOpen('cmd', ['/c', 'start', '', target])
    } else {
      await runOpen('xdg-open', [target])
    }
    return {
      ok: true,
      resolvedPath: target,
      message: mode === 'file' ? '已在系统默认应用打开 SKILL.md' : '已在文件管理器打开技能目录'
    }
  } catch (err) {
    return {
      ok: false,
      resolvedPath: target,
      message: `打开失败：${err instanceof Error ? err.message : String(err)}`
    }
  }
}
