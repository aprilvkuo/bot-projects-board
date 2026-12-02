// Worker for Bot Projects Board: combines Orca host workspace.list / workspace.readContext
// with `orca worktree ps --json` and per-bot board configs (board.json or plugin settings).
import { execFile } from 'node:child_process'
import { access, readFile } from 'node:fs/promises'
import { homedir } from 'node:os'
import { join } from 'node:path'
import { promisify } from 'node:util'
import type { OrcaWorkerApi } from 'orca/worker'
import type {
  BoardSnapshot,
  BoardTone,
  BoardWorktree,
  BotBoardConfig,
  BotBoardItem,
  BotBoardMetric,
  BotBoardSection,
  BotGroup,
  WorkspaceState
} from './protocol'

const execFileAsync = promisify(execFile)

interface CliWorktreeRow {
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
  parent?: {
    selector?: string | null
    address?: { worktree?: string | null } | null
  } | null
  workspaceLineage?: {
    parentWorkspaceKey?: string | null
  } | null
}

interface HostWorkspaceRow {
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

    if (id) botNameByHomeId.set(id, botName)
    if (!botsByName.has(botName)) {
      botsByName.set(botName, {
        name: botName,
        workspaceId: id,
        path: row.path || hostRow?.path || null,
        hostId: row.hostId || hostRow?.hostId || 'local',
        status,
        lastActivityAt,
        projects: [],
        config: configsByBot[botName] ?? null
      })
    }
  }

  const unassigned: BoardWorktree[] = []

  for (const row of rows) {
    if (row.botHome) continue
    const id = row.worktreeId || row.path || row.displayName || ''
    if (!id) continue
    const hostRow = hostById.get(id)
    const item: BoardWorktree = {
      id,
      name: row.displayName || hostRow?.name || id,
      repo: row.repo || hostRow?.project || 'Workspace',
      branch: normalizeBranch(row.branch ?? hostRow?.branch),
      path: row.path || hostRow?.path || '',
      hostId: row.hostId || hostRow?.hostId || 'local',
      kind: row.workspaceKind === 'folder-workspace' ? 'folder' : 'worktree',
      status: hostRow?.status?.state ?? normalizeState(row.status),
      unread: Boolean(hostRow?.status?.unread ?? row.unread),
      lastActivityAt: hostRow?.status?.lastActivityAt ?? row.lastActivityAt ?? null
    }

    const parentKey =
      row.parent?.selector ||
      row.parent?.address?.worktree ||
      row.workspaceLineage?.parentWorkspaceKey ||
      null
    const ownerBot =
      (row.bot && row.bot.trim()) || (parentKey ? botNameByHomeId.get(parentKey) : undefined)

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
    .map((group) => ({ ...group, projects: sortWorktrees(group.projects) }))
    .sort((a, b) => {
      if (b.projects.length !== a.projects.length) return b.projects.length - a.projects.length
      return a.name.localeCompare(b.name)
    })

  return {
    bots,
    unassigned: sortWorktrees(unassigned),
    activeBotName: resolveActiveBotName(bots, focused),
    focusedWorkspaceId: focused?.workspaceId ?? null,
    showUnassigned,
    source: 'cli+host',
    note,
    updatedAt: Date.now()
  }
}

function buildSnapshotFromHostOnly(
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
        lastActivityAt: row.status?.lastActivityAt ?? null
      })
    }
  }

  bots.sort((a, b) => a.name.localeCompare(b.name))
  return {
    bots,
    unassigned: sortWorktrees(unassigned),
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

async function queryCliWorktrees(
  cliPath: string,
  environment: string
): Promise<{ rows: CliWorktreeRow[] } | { error: string }> {
  const bin = await resolveOrcaBinary(cliPath)
  const args = ['worktree', 'ps', '--json', '--limit', '200']
  if (environment) {
    args.push('--environment', environment)
  }
  try {
    const { stdout } = await execFileAsync(bin, args, {
      timeout: 15000,
      maxBuffer: 4 * 1024 * 1024,
      env: buildCliEnv()
    })
    const parsed = JSON.parse(stdout) as {
      ok?: boolean
      result?: { worktrees?: CliWorktreeRow[] }
      error?: { message?: string }
    }
    if (parsed.ok === false) {
      return { error: parsed.error?.message || 'orca worktree ps returned an error' }
    }
    return { rows: Array.isArray(parsed.result?.worktrees) ? parsed.result.worktrees : [] }
  } catch (err) {
    const e = err as Error & { stderr?: string; stdout?: string; code?: string | number }
    const detail = (e.stderr || e.stdout || '').trim().split('\n').slice(0, 3).join(' | ')
    const base = detail || e.message || String(err)
    const hint = environment ? '（提示：也可把 Target Orca environment 留空试试）' : ''
    return { error: `[${bin}] ${base}${hint}` }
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
    snapshot = buildSnapshotFromCliRows(
      cliResult.rows,
      hostById,
      settings.showUnassigned,
      focused,
      configs,
      warning
    )
  } else {
    const cliNote = `未能通过 orca CLI 读取 Bot 归属（可在插件设置里填写 Orca CLI 路径）：${cliResult.error}`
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

  orca.events.on('workspace.created', scheduleBroadcast)
  orca.events.on('workspace.removed', scheduleBroadcast)
  orca.events.on('workspace.changed', scheduleBroadcast)
  orca.settings.onDidChange(() => scheduleBroadcast())
}
