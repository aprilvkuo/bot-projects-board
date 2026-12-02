// Worker for Bot Projects Board: combines Orca host workspace.list / workspace.readContext
// with `orca worktree ps --json` (including launched Agent Sessions) and per-bot board configs.
import { execFile } from 'node:child_process'
import { access, readFile } from 'node:fs/promises'
import { homedir } from 'node:os'
import { join } from 'node:path'
import { promisify } from 'node:util'
import type { OrcaWorkerApi } from 'orca/worker'
import type {
  AgentBucket,
  AgentSessionState,
  BoardAgentSession,
  BoardSnapshot,
  BoardTone,
  BoardWorktree,
  BotBoardConfig,
  BotBoardItem,
  BotBoardMetric,
  BotBoardSection,
  BotGroup,
  SessionStats,
  WorkspaceState
} from './protocol'

const execFileAsync = promisify(execFile)

export interface CliAgentRow {
  paneKey?: string | null
  address?: string | null
  orcaSessionId?: string | null
  parentPaneKey?: string | null
  state?: string | null
  agentType?: string | null
  prompt?: string | null
  taskTitle?: string | null
  displayName?: string | null
  conversationName?: string | null
  lastAssistantMessage?: string | null
  toolName?: string | null
  interrupted?: boolean | null
  stateStartedAt?: number | null
  updatedAt?: number | null
  children?: CliAgentRow[] | null
  mainAgent?: {
    state?: string | null
    outcome?: string | null
    stateStartedAt?: number | null
  } | null
}

export interface CliWorktreeRow {
  workspaceKind?: string
  worktreeId?: string
  repo?: string | null
  path?: string
  branch?: string | null
  displayName?: string
  bot?: string | null
  botHome?: boolean | null
  status?: string | null
  hostId?: string | null
  unread?: boolean
  lastActivityAt?: number | null
  agents?: CliAgentRow[] | null
  parent?: {
    selector?: string | null
    address?: { worktree?: string | null } | null
  } | null
  workspaceLineage?: {
    parentWorkspaceKey?: string | null
  } | null
}

export interface HostWorkspaceRow {
  id: string
  kind: 'worktree' | 'folder'
  name: string
  project?: string | null
  path: string
  branch: string | null
  hostId: string | null
  status?: {
    state: 'working' | 'permission' | 'done' | 'active' | 'inactive'
    unread: boolean
    lastActivityAt: number | null
  }
}

interface FocusedContext {
  workspaceId?: string
  displayName?: string
  branch?: string
}

interface AgentParentContext {
  botName: string | null
  worktreeId: string
  worktreeName: string
  repo: string
  branch: string | null
  path: string
  isBotHome: boolean
}

const VALID_TONES = new Set<BoardTone>(['neutral', 'accent', 'success', 'warning', 'danger'])
const VALID_ICONS = new Set<NonNullable<BotBoardItem['icon']>>([
  'link',
  'folder',
  'branch',
  'terminal',
  'file',
  'bot',
  'rocket',
  'activity',
  'star'
])
const MAX_AGENT_DEPTH = 8

function normalizeBranch(branch: string | null | undefined): string | null {
  if (!branch) return null
  return branch.replace(/^refs\/heads\//, '')
}

function normalizeState(raw: string | null | undefined): WorkspaceState {
  switch (raw) {
    case 'working':
    case 'permission':
    case 'done':
    case 'active':
    case 'inactive':
      return raw
    default:
      return 'unknown'
  }
}

export function normalizeSessionState(raw: string | null | undefined): AgentSessionState {
  const normalized = (raw || '').trim().toLowerCase()
  switch (normalized) {
    case 'working':
    case 'running':
      return 'working'
    case 'permission':
    case 'blocked':
    case 'waiting':
      return 'permission'
    case 'done':
    case 'completed':
    case 'finished':
      return 'done'
    case 'idle':
      return 'idle'
    case 'active':
      return 'active'
    case 'inactive':
      return 'inactive'
    default:
      return 'unknown'
  }
}

export function normalizeAgentBucket(raw: string | null | undefined): AgentBucket {
  const normalized = (raw || '').trim().toLowerCase()
  if (!normalized) return 'other'
  if (normalized === 'agy' || normalized.includes('antigravity')) return 'agy'
  if (normalized.includes('claude')) return 'claude'
  if (normalized.includes('codex')) return 'codex'
  return 'other'
}

export function agentDisplayLabel(raw: string | null | undefined, bucket: AgentBucket): string {
  if (bucket === 'agy') return 'agy'
  if (bucket === 'claude') return 'claude'
  if (bucket === 'codex') return 'codex'
  const trimmed = (raw || '').trim()
  return trimmed || 'other'
}

function cleanOptionalText(raw: string | null | undefined): string | null {
  if (typeof raw !== 'string') return null
  const trimmed = raw.trim()
  return trimmed ? trimmed : null
}

function cleanTimestamp(raw: number | null | undefined): number | null {
  return typeof raw === 'number' && Number.isFinite(raw) ? raw : null
}

function truncateSingleLine(text: string, maxLen: number): string {
  const oneLine = text.replace(/\s+/g, ' ').trim()
  if (oneLine.length <= maxLen) return oneLine
  return `${oneLine.slice(0, Math.max(1, maxLen - 1)).trimEnd()}…`
}

function resolveSessionTitle(
  row: CliAgentRow,
  agentLabel: string,
  id: string
): string {
  const direct =
    cleanOptionalText(row.taskTitle) ||
    cleanOptionalText(row.displayName) ||
    cleanOptionalText(row.conversationName)
  if (direct) return truncateSingleLine(direct, 100)

  const prompt = cleanOptionalText(row.prompt)
  if (prompt) return truncateSingleLine(prompt, 80)

  const shortId = id.length > 8 ? id.slice(0, 8) : id
  return `${agentLabel} (${shortId})`
}

function sortSessions(items: BoardAgentSession[]): BoardAgentSession[] {
  return [...items].sort((a, b) => {
    const aTime = a.updatedAt ?? a.stateStartedAt ?? 0
    const bTime = b.updatedAt ?? b.stateStartedAt ?? 0
    if (bTime !== aTime) return bTime - aTime
    return a.id.localeCompare(b.id)
  })
}

export function parseAgentRows(
  rawAgents: CliAgentRow[] | null | undefined,
  context: AgentParentContext,
  depth = 0
): BoardAgentSession[] {
  if (!Array.isArray(rawAgents) || rawAgents.length === 0 || depth > MAX_AGENT_DEPTH) {
    return []
  }

  const parsed: BoardAgentSession[] = []
  for (let i = 0; i < rawAgents.length; i += 1) {
    const row = rawAgents[i]
    if (!row || typeof row !== 'object') continue

    const orcaSessionId = cleanOptionalText(row.orcaSessionId)
    const address = cleanOptionalText(row.address)
    const paneKey = cleanOptionalText(row.paneKey)
    const parentPaneKey = cleanOptionalText(row.parentPaneKey)
    const id =
      orcaSessionId || paneKey || address || `${context.worktreeId}#agent-${depth}-${i}`

    const rawAgentType = cleanOptionalText(row.agentType) || 'unknown'
    const agentBucket = normalizeAgentBucket(rawAgentType)
    const agentLabel = agentDisplayLabel(rawAgentType, agentBucket)
    const state = normalizeSessionState(row.state ?? row.mainAgent?.state)
    const stateStartedAt = cleanTimestamp(row.stateStartedAt ?? row.mainAgent?.stateStartedAt)
    const updatedAt = cleanTimestamp(row.updatedAt) ?? stateStartedAt
    const prompt = cleanOptionalText(row.prompt)
    const lastAssistantMessage = cleanOptionalText(row.lastAssistantMessage)
    const toolName = cleanOptionalText(row.toolName)
    const children = parseAgentRows(row.children, context, depth + 1)
    const subagentCount = children.reduce((sum, child) => sum + 1 + child.subagentCount, 0)

    parsed.push({
      id,
      orcaSessionId,
      address,
      paneKey,
      parentPaneKey,
      agentType: rawAgentType,
      agentBucket,
      agentLabel,
      state,
      interrupted: Boolean(row.interrupted),
      title: resolveSessionTitle(row, agentLabel, id),
      prompt,
      lastAssistantMessage,
      toolName,
      stateStartedAt,
      updatedAt,
      subagentCount,
      children,
      botName: context.botName,
      worktreeId: context.worktreeId,
      worktreeName: context.worktreeName,
      repo: context.repo,
      branch: context.branch,
      path: context.path,
      isBotHome: context.isBotHome
    })
  }

  return sortSessions(parsed)
}

export function emptySessionStats(): SessionStats {
  return {
    total: 0,
    working: 0,
    subagents: 0,
    byBucket: {
      agy: 0,
      claude: 0,
      codex: 0,
      other: 0
    }
  }
}

export function computeSessionStats(sessions: BoardAgentSession[]): SessionStats {
  const stats = emptySessionStats()
  for (const session of sessions) {
    stats.total += 1
    if (session.state === 'working' || session.state === 'permission') {
      stats.working += 1
    }
    stats.subagents += session.subagentCount
    stats.byBucket[session.agentBucket] += 1
  }
  return stats
}

function sortWorktrees(items: BoardWorktree[]): BoardWorktree[] {
  return [...items].sort((a, b) => {
    const repoCmp = a.repo.localeCompare(b.repo)
    if (repoCmp !== 0) return repoCmp
    return a.name.localeCompare(b.name)
  })
}

export function sanitizeBotConfig(raw: unknown): BotBoardConfig | null {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null
  const obj = raw as Record<string, unknown>
  const cfg: BotBoardConfig = {}

  if (typeof obj.title === 'string' && obj.title.trim()) cfg.title = obj.title.trim()
  if (typeof obj.subtitle === 'string' && obj.subtitle.trim()) cfg.subtitle = obj.subtitle.trim()
  if (typeof obj.showProjects === 'boolean') cfg.showProjects = obj.showProjects

  if (Array.isArray(obj.metrics)) {
    const metrics: BotBoardMetric[] = []
    for (const m of obj.metrics) {
      if (!m || typeof m !== 'object') continue
      const row = m as Record<string, unknown>
      if (typeof row.label !== 'string' || typeof row.value !== 'string') continue
      const tone =
        typeof row.tone === 'string' && VALID_TONES.has(row.tone as BoardTone)
          ? (row.tone as BoardTone)
          : undefined
      metrics.push({ label: row.label, value: row.value, tone })
    }
    if (metrics.length > 0) cfg.metrics = metrics
  }

  if (Array.isArray(obj.sections)) {
    const sections: BotBoardSection[] = []
    for (const s of obj.sections) {
      if (!s || typeof s !== 'object') continue
      const sec = s as Record<string, unknown>
      if (typeof sec.title !== 'string' || !Array.isArray(sec.items)) continue
      const items: BotBoardItem[] = []
      for (const it of sec.items) {
        if (!it || typeof it !== 'object') continue
        const item = it as Record<string, unknown>
        if (typeof item.title !== 'string' || !item.title.trim()) continue
        items.push({
          title: item.title.trim(),
          description: typeof item.description === 'string' ? item.description : undefined,
          url: typeof item.url === 'string' && item.url.trim() ? item.url.trim() : undefined,
          workspaceId:
            typeof item.workspaceId === 'string' && item.workspaceId.trim()
              ? item.workspaceId.trim()
              : undefined,
          icon:
            typeof item.icon === 'string' &&
            VALID_ICONS.has(item.icon as NonNullable<BotBoardItem['icon']>)
              ? (item.icon as NonNullable<BotBoardItem['icon']>)
              : undefined
        })
      }
      sections.push({
        title: sec.title,
        description: typeof sec.description === 'string' ? sec.description : undefined,
        items
      })
    }
    if (sections.length > 0) cfg.sections = sections
  }

  return Object.keys(cfg).length > 0 ? cfg : null
}

export function resolveActiveBotName(
  bots: BotGroup[],
  focused: FocusedContext | null
): string | null {
  if (!focused) return null
  const focusedId = focused.workspaceId?.trim() || null
  const focusedName = focused.displayName?.trim() || null

  if (focusedId) {
    for (const bot of bots) {
      if (bot.workspaceId === focusedId) return bot.name
      if (bot.projects.some((p) => p.id === focusedId)) return bot.name
    }
  }
  if (focusedName) {
    for (const bot of bots) {
      if (bot.name === focusedName) return bot.name
      if (bot.projects.some((p) => p.name === focusedName)) return bot.name
    }
  }
  return null
}

export function buildSnapshotFromCliRows(
  rows: CliWorktreeRow[],
  hostById: Map<string, HostWorkspaceRow>,
  showUnassigned: boolean,
  focused: FocusedContext | null = null,
  configsByBot: Record<string, BotBoardConfig> = {},
  note: string | null = null
): BoardSnapshot {
  const botsByName = new Map<string, BotGroup>()
  const botNameByHomeId = new Map<string, string>()

  for (const row of rows) {
    if (!row.botHome) continue
    const botName = (row.bot || row.displayName || '').trim()
    if (!botName) continue
    const id = row.worktreeId || null
    const hostRow = id ? hostById.get(id) : undefined
    const status = hostRow?.status?.state ?? normalizeState(row.status)
    const lastActivityAt = hostRow?.status?.lastActivityAt ?? row.lastActivityAt ?? null
    const path = row.path || hostRow?.path || ''
    const homeSessions = parseAgentRows(row.agents, {
      botName,
      worktreeId: id || `bot:${botName}`,
      worktreeName: botName,
      repo: row.repo || 'Bots',
      branch: null,
      path,
      isBotHome: true
    })

    if (id) botNameByHomeId.set(id, botName)
    const existing = botsByName.get(botName)
    if (!existing) {
      botsByName.set(botName, {
        name: botName,
        workspaceId: id,
        path: path || null,
        hostId: row.hostId || hostRow?.hostId || 'local',
        status,
        lastActivityAt,
        projects: [],
        homeSessions,
        sessionStats: emptySessionStats(),
        config: configsByBot[botName] ?? null
      })
    } else if (homeSessions.length > 0) {
      existing.homeSessions = sortSessions([...existing.homeSessions, ...homeSessions])
    }
  }

  const unassigned: BoardWorktree[] = []

  for (const row of rows) {
    if (row.botHome) continue
    const id = row.worktreeId || row.path || row.displayName || ''
    if (!id) continue
    const hostRow = hostById.get(id)

    const parentKey =
      row.parent?.selector ||
      row.parent?.address?.worktree ||
      row.workspaceLineage?.parentWorkspaceKey ||
      null
    const ownerBot =
      (row.bot && row.bot.trim()) || (parentKey ? botNameByHomeId.get(parentKey) : undefined) || null

    const name = row.displayName || hostRow?.name || id
    const repo = row.repo || hostRow?.project || 'Workspace'
    const branch = normalizeBranch(row.branch ?? hostRow?.branch)
    const path = row.path || hostRow?.path || ''

    const sessions = parseAgentRows(row.agents, {
      botName: ownerBot,
      worktreeId: id,
      worktreeName: name,
      repo,
      branch,
      path,
      isBotHome: false
    })

    const item: BoardWorktree = {
      id,
      name,
      repo,
      branch,
      path,
      hostId: row.hostId || hostRow?.hostId || 'local',
      kind: row.workspaceKind === 'folder-workspace' ? 'folder' : 'worktree',
      status: hostRow?.status?.state ?? normalizeState(row.status),
      unread: Boolean(hostRow?.status?.unread ?? row.unread),
      lastActivityAt: hostRow?.status?.lastActivityAt ?? row.lastActivityAt ?? null,
      sessions
    }

    if (ownerBot) {
      let group = botsByName.get(ownerBot)
      if (!group) {
        group = {
          name: ownerBot,
          workspaceId: parentKey,
          path: null,
          hostId: item.hostId,
          status: 'unknown',
          lastActivityAt: item.lastActivityAt,
          projects: [],
          homeSessions: [],
          sessionStats: emptySessionStats(),
          config: configsByBot[ownerBot] ?? null
        }
        botsByName.set(ownerBot, group)
      }
      group.projects.push(item)
    } else {
      unassigned.push(item)
    }
  }

  const bots = [...botsByName.values()]
    .map((group) => {
      const projects = sortWorktrees(group.projects)
      const homeSessions = sortSessions(group.homeSessions)
      const botSessions = [...homeSessions, ...projects.flatMap((p) => p.sessions)]
      return {
        ...group,
        projects,
        homeSessions,
        sessionStats: computeSessionStats(botSessions)
      }
    })
    .sort((a, b) => {
      if (b.projects.length !== a.projects.length) return b.projects.length - a.projects.length
      if (b.sessionStats.total !== a.sessionStats.total) {
        return b.sessionStats.total - a.sessionStats.total
      }
      return a.name.localeCompare(b.name)
    })

  const sortedUnassigned = sortWorktrees(unassigned)
  const allSessions = sortSessions([
    ...bots.flatMap((b) => [...b.homeSessions, ...b.projects.flatMap((p) => p.sessions)]),
    ...sortedUnassigned.flatMap((w) => w.sessions)
  ])

  return {
    bots,
    unassigned: sortedUnassigned,
    sessions: allSessions,
    sessionStats: computeSessionStats(allSessions),
    activeBotName: resolveActiveBotName(bots, focused),
    focusedWorkspaceId: focused?.workspaceId ?? null,
    showUnassigned,
    source: 'cli+host',
    note,
    updatedAt: Date.now()
  }
}

export function buildSnapshotFromHostOnly(
  hostRows: HostWorkspaceRow[],
  showUnassigned: boolean,
  focused: FocusedContext | null,
  configsByBot: Record<string, BotBoardConfig>,
  note: string
): BoardSnapshot {
  const bots: BotGroup[] = []
  const unassigned: BoardWorktree[] = []

  for (const row of hostRows) {
    const isBotHome =
      row.kind === 'folder' &&
      (row.project === 'Bots' ||
        row.path.includes('/.orca/bots/') ||
        row.path.includes('\\.orca\\bots\\'))
    if (isBotHome) {
      bots.push({
        name: row.name,
        workspaceId: row.id,
        path: row.path,
        hostId: row.hostId || 'local',
        status: row.status?.state ?? 'unknown',
        lastActivityAt: row.status?.lastActivityAt ?? null,
        projects: [],
        homeSessions: [],
        sessionStats: emptySessionStats(),
        config: configsByBot[row.name] ?? null
      })
    } else {
      unassigned.push({
        id: row.id,
        name: row.name,
        repo: row.project || 'Workspace',
        branch: normalizeBranch(row.branch),
        path: row.path,
        hostId: row.hostId || 'local',
        kind: row.kind,
        status: row.status?.state ?? 'unknown',
        unread: Boolean(row.status?.unread),
        lastActivityAt: row.status?.lastActivityAt ?? null,
        sessions: []
      })
    }
  }

  bots.sort((a, b) => a.name.localeCompare(b.name))
  return {
    bots,
    unassigned: sortWorktrees(unassigned),
    sessions: [],
    sessionStats: emptySessionStats(),
    activeBotName: resolveActiveBotName(bots, focused),
    focusedWorkspaceId: focused?.workspaceId ?? null,
    showUnassigned,
    source: 'host-only',
    note,
    updatedAt: Date.now()
  }
}

async function readLocalBotBoardJson(botPath: string | null): Promise<BotBoardConfig | null> {
  if (!botPath) return null
  try {
    const raw = await readFile(join(botPath, 'board.json'), 'utf8')
    return sanitizeBotConfig(JSON.parse(raw))
  } catch {
    return null
  }
}

async function enrichLocalBotConfigs(bots: BotGroup[]): Promise<void> {
  await Promise.all(
    bots.map(async (bot) => {
      if (bot.hostId !== 'local' || !bot.path) return
      const fileConfig = await readLocalBotBoardJson(bot.path)
      if (!fileConfig) return
      // Settings config overrides file config field-by-field if both exist.
      bot.config = bot.config ? { ...fileConfig, ...bot.config } : fileConfig
    })
  )
}

function parseSettingsBotConfigs(raw: string): {
  configs: Record<string, BotBoardConfig>
  warning: string | null
} {
  if (!raw.trim()) return { configs: {}, warning: null }
  try {
    const parsed = JSON.parse(raw) as unknown
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
      return { configs: {}, warning: '插件设置中的 Per-bot custom board config 必须是 JSON 对象。' }
    }
    const configs: Record<string, BotBoardConfig> = {}
    for (const [botName, value] of Object.entries(parsed as Record<string, unknown>)) {
      const cfg = sanitizeBotConfig(value)
      if (cfg) configs[botName] = cfg
    }
    return { configs, warning: null }
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err)
    return { configs: {}, warning: `Per-bot custom board config JSON 解析失败：${msg}` }
  }
}

async function readSettings(orca: OrcaWorkerApi): Promise<{
  showUnassigned: boolean
  environment: string
  orcaCliPath: string
  botConfigsJson: string
}> {
  try {
    const [showUnassigned, environment, orcaCliPath, botConfigsJson] = await Promise.all([
      orca.settings.get('showUnassigned'),
      orca.settings.get('environment'),
      orca.settings.get('orcaCliPath'),
      orca.settings.get('botConfigsJson')
    ])
    return {
      showUnassigned: typeof showUnassigned === 'boolean' ? showUnassigned : true,
      environment: typeof environment === 'string' ? environment.trim() : '',
      orcaCliPath: typeof orcaCliPath === 'string' ? orcaCliPath.trim() : '',
      botConfigsJson: typeof botConfigsJson === 'string' ? botConfigsJson : ''
    }
  } catch {
    return { showUnassigned: true, environment: '', orcaCliPath: '', botConfigsJson: '' }
  }
}

async function loadHostWorkspaces(orca: OrcaWorkerApi): Promise<HostWorkspaceRow[]> {
  try {
    const res = await orca.host.call('workspace.list', { includeStatus: true })
    return Array.isArray(res?.workspaces) ? (res.workspaces as HostWorkspaceRow[]) : []
  } catch {
    return []
  }
}

async function loadFocusedContext(orca: OrcaWorkerApi): Promise<FocusedContext | null> {
  try {
    const ctx = await orca.host.call('workspace.readContext')
    return ctx ? (ctx as FocusedContext) : null
  } catch {
    return null
  }
}

async function resolveOrcaBinary(configuredPath: string): Promise<string> {
  if (configuredPath) return configuredPath
  if (process.env.ORCA_CLI_COMMAND) return process.env.ORCA_CLI_COMMAND

  const home = homedir()
  const candidates = [
    join(home, '.orca', 'cli', 'bin', 'orca'),
    join(home, '.local', 'bin', 'orca'),
    join(home, '.orca', 'bin', 'orca'),
    '/opt/homebrew/bin/orca',
    '/usr/local/bin/orca',
    '/Applications/Orca.app/Contents/Resources/bin/orca',
    '/Applications/Orca.app/Contents/MacOS/orca'
  ]
  for (const candidate of candidates) {
    try {
      await access(candidate)
      return candidate
    } catch {
      // try next candidate
    }
  }
  return 'orca'
}

function buildCliEnv(): NodeJS.ProcessEnv {
  const home = homedir()
  const extraPaths = [
    join(home, '.orca', 'cli', 'bin'),
    join(home, '.local', 'bin'),
    join(home, '.orca', 'bin'),
    '/opt/homebrew/bin',
    '/usr/local/bin',
    '/usr/bin',
    '/bin'
  ]
  const existing = process.env.PATH ? process.env.PATH.split(':') : []
  const merged = [...new Set([...extraPaths, ...existing])].join(':')
  return { ...process.env, PATH: merged }
}

interface SavedEnvironmentRow {
  id?: string
  environmentId?: string
  name?: string
  displayName?: string
}

async function listSavedEnvironments(bin: string, env: NodeJS.ProcessEnv): Promise<{ id: string; label: string }[]> {
  try {
    const { stdout } = await execFileAsync(bin, ['environment', 'list', '--json'], {
      timeout: 10000,
      maxBuffer: 2 * 1024 * 1024,
      env
    })
    const parsed = JSON.parse(stdout) as {
      ok?: boolean
      result?: { environments?: SavedEnvironmentRow[] }
    }
    const list = Array.isArray(parsed.result?.environments) ? parsed.result.environments : []
    const out: { id: string; label: string }[] = []
    const seen = new Set<string>()
    for (const item of list) {
      const selector = (item.name || item.id || item.environmentId || '').trim()
      if (!selector || selector === 'local' || seen.has(selector)) continue
      seen.add(selector)
      const label = (item.displayName || item.name || item.id || selector).trim()
      out.push({ id: selector, label })
    }
    return out
  } catch {
    return []
  }
}

async function querySingleEnvWorktrees(
  bin: string,
  env: NodeJS.ProcessEnv,
  environment: string | null,
  hostLabel: string | null
): Promise<{ rows: CliWorktreeRow[] } | { error: string }> {
  const args = ['worktree', 'ps', '--json', '--limit', '200']
  if (environment) {
    args.push('--environment', environment)
  }
  try {
    const { stdout } = await execFileAsync(bin, args, {
      timeout: 15000,
      maxBuffer: 8 * 1024 * 1024,
      env
    })
    const parsed = JSON.parse(stdout) as {
      ok?: boolean
      result?: { worktrees?: CliWorktreeRow[] }
      error?: { message?: string }
    }
    if (parsed.ok === false) {
      return { error: parsed.error?.message || 'orca worktree ps returned an error' }
    }
    const rawRows = Array.isArray(parsed.result?.worktrees) ? parsed.result.worktrees : []
    const rows = rawRows.map((row) => {
      if (hostLabel && (!row.hostId || row.hostId === 'local')) {
        return { ...row, hostId: hostLabel }
      }
      return row
    })
    return { rows }
  } catch (err) {
    const e = err as Error & { stderr?: string; stdout?: string; code?: string | number }
    const detail = (e.stderr || e.stdout || '').trim().split('\n').slice(0, 3).join(' | ')
    const base = detail || e.message || String(err)
    return { error: `[${bin}${environment ? ` --environment ${environment}` : ''}] ${base}` }
  }
}

export function mergeCliWorktreeRows(rowGroups: CliWorktreeRow[][]): CliWorktreeRow[] {
  const merged: CliWorktreeRow[] = []
  const seen = new Set<string>()
  for (const group of rowGroups) {
    for (const row of group) {
      const key = `${row.hostId || 'local'}::${row.worktreeId || row.path || row.displayName || ''}`
      if (seen.has(key)) continue
      seen.add(key)
      merged.push(row)
    }
  }
  return merged
}

async function queryCliWorktrees(
  cliPath: string,
  environmentSetting: string
): Promise<{ rows: CliWorktreeRow[]; partialNote: string | null } | { error: string }> {
  const bin = await resolveOrcaBinary(cliPath)
  const env = buildCliEnv()

  const explicitTargets = environmentSetting
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean)

  if (explicitTargets.length > 0) {
    const results = await Promise.all(
      explicitTargets.map((target) =>
        querySingleEnvWorktrees(
          bin,
          env,
          target === 'local' ? null : target,
          target === 'local' ? null : target
        )
      )
    )
    const okGroups: CliWorktreeRow[][] = []
    const errors: string[] = []
    for (const res of results) {
      if ('rows' in res) okGroups.push(res.rows)
      else errors.push(res.error)
    }
    if (okGroups.length === 0) {
      return {
        error: `${errors.join('；')}（提示：也可把 Target Orca environment 留空以自动汇总本机及所有配对服务器）`
      }
    }
    return {
      rows: mergeCliWorktreeRows(okGroups),
      partialNote: errors.length > 0 ? `部分环境查询失败：${errors.join('；')}` : null
    }
  }

  // Default (blank environment): query local AND all saved paired environments in parallel.
  const [localRes, savedEnvs] = await Promise.all([
    querySingleEnvWorktrees(bin, env, null, null),
    listSavedEnvironments(bin, env)
  ])

  const remoteResults = await Promise.all(
    savedEnvs.map(async (target) => ({
      target,
      res: await querySingleEnvWorktrees(bin, env, target.id, target.label)
    }))
  )

  const okGroups: CliWorktreeRow[][] = []
  const errors: string[] = []

  if ('rows' in localRes) okGroups.push(localRes.rows)
  else errors.push(localRes.error)

  for (const { target, res } of remoteResults) {
    if ('rows' in res) okGroups.push(res.rows)
    else errors.push(`${target.label}: ${res.error}`)
  }

  if (okGroups.length === 0) {
    return { error: errors.join('；') || 'orca worktree ps failed' }
  }

  return {
    rows: mergeCliWorktreeRows(okGroups),
    partialNote: errors.length > 0 ? `部分配对主机暂不可达：${errors.join('；')}` : null
  }
}

export async function collectBoardSnapshot(orca: OrcaWorkerApi): Promise<BoardSnapshot> {
  const settings = await readSettings(orca)
  const { configs, warning } = parseSettingsBotConfigs(settings.botConfigsJson)
  const [hostRows, focused] = await Promise.all([
    loadHostWorkspaces(orca),
    loadFocusedContext(orca)
  ])
  const hostById = new Map<string, HostWorkspaceRow>(hostRows.map((w) => [w.id, w]))

  const cliResult = await queryCliWorktrees(settings.orcaCliPath, settings.environment)
  let snapshot: BoardSnapshot
  if ('rows' in cliResult) {
    const combinedNote = [warning, cliResult.partialNote].filter(Boolean).join('；') || null
    snapshot = buildSnapshotFromCliRows(
      cliResult.rows,
      hostById,
      settings.showUnassigned,
      focused,
      configs,
      combinedNote
    )
  } else {
    const cliNote = `未能通过 orca CLI 读取 Bot 归属与 Agent 会话（可在插件设置里填写 Orca CLI 路径）：${cliResult.error}`
    snapshot = buildSnapshotFromHostOnly(
      hostRows,
      settings.showUnassigned,
      focused,
      configs,
      warning ? `${warning}；${cliNote}` : cliNote
    )
  }

  await enrichLocalBotConfigs(snapshot.bots)
  return snapshot
}

export default function activate(orca: OrcaWorkerApi): void {
  let refreshTimer: ReturnType<typeof setTimeout> | null = null

  const scheduleBroadcast = () => {
    if (refreshTimer) clearTimeout(refreshTimer)
    refreshTimer = setTimeout(() => {
      refreshTimer = null
      void collectBoardSnapshot(orca).then((snapshot) => {
        orca.panels.post('board.updated', snapshot)
      })
    }, 250)
  }

  orca.panels.handle('board.get', async () => collectBoardSnapshot(orca))

  orca.panels.handle('board.open', async ({ workspaceId }) => {
    await orca.host.call('workspace.open', { workspaceId })
    return { ok: true }
  })

  orca.panels.handle('board.focusSession', async ({ workspaceId, paneKey }) => {
    let focusedTerminal = false
    if (paneKey && orca.host.has('terminal.focus')) {
      try {
        const res = await orca.host.call('terminal.focus', { terminalId: paneKey })
        focusedTerminal = Boolean(res?.focused)
      } catch {
        focusedTerminal = false
      }
    }
    if (!focusedTerminal && workspaceId) {
      await orca.host.call('workspace.open', { workspaceId })
    }
    return { ok: true, focusedTerminal }
  })

  orca.events.on('workspace.created', scheduleBroadcast)
  orca.events.on('workspace.removed', scheduleBroadcast)
  orca.events.on('workspace.changed', scheduleBroadcast)
  orca.settings.onDidChange(() => scheduleBroadcast())
}
