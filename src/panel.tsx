// Right-sidebar panel: auto-follows the active Orca bot, displays mounted projects/worktrees
// and both Orca-managed & external (agy/claude/codex) Agent Sessions, with one-click takeover,
// auto/manual classification, group-by views, and structured JSON export.
import {
  atom,
  Badge,
  Button,
  Card,
  Code,
  CodeView,
  Collapsible,
  derived,
  EmptyState,
  files,
  Heading,
  IconButton,
  Input,
  KeyValue,
  List,
  ListItem,
  plugin,
  read,
  RelativeTime,
  Row,
  Select,
  Separator,
  set,
  shell,
  Spinner,
  Stack,
  Tab,
  Tabs,
  Text,
  type PanelContext
} from 'orca'
import type {
  AgentBucket,
  AgentSessionState,
  BoardAgentSession,
  BoardSnapshot,
  BoardTone,
  BoardWorktree,
  BotBoardItem,
  BotGroup,
  ExternalAgentBucket,
  SessionAnalysisRecord,
  SessionCategoryDef,
  SessionSource,
  SessionStats,
  WorkspaceState
} from './protocol'

type PanelTab = 'current' | 'sessions' | 'all'
type SessionScope = 'current' | 'all'
type SourceFilter = 'all' | SessionSource
type AgentFilter = 'all' | AgentBucket
type StateFilter = 'all' | 'working' | 'done'
type GroupByMode = 'category' | 'project' | 'agent' | 'source' | 'none'

const FALLBACK_CATEGORIES: SessionCategoryDef[] = [
  { id: 'dev', label: '开发实现', tone: 'accent', builtin: true },
  { id: 'debug', label: '排查修复', tone: 'danger', builtin: true },
  { id: 'review', label: '评审审查', tone: 'warning', builtin: true },
  { id: 'research', label: '调研分析', tone: 'neutral', builtin: true },
  { id: 'ops', label: '运维监控', tone: 'success', builtin: true },
  { id: 'inbox', label: '待接管', tone: 'warning', builtin: true },
  { id: 'archive', label: '已归档', tone: 'neutral', builtin: true }
]

const snapshot = atom<BoardSnapshot | null>(null)
const loading = atom(false)
const busyAction = atom(false)
const errorText = atom<string | null>(null)
const actionNotice = atom<string | null>(null)
const activeTab = atom<PanelTab>('tab', 'current', { persist: 'plugin' })
const manualBot = atom<string>('manualBot', '', { persist: 'plugin' })
const query = atom('query', '', { persist: 'plugin' })
const sessionScope = atom<SessionScope>('sessionScope', 'all', { persist: 'plugin' })
const sessionQuery = atom('sessionQuery', '', { persist: 'plugin' })
const sessionSourceFilter = atom<SourceFilter>('sessionSourceFilter', 'all', { persist: 'plugin' })
const sessionAgentFilter = atom<AgentFilter>('sessionAgentFilter', 'all', { persist: 'plugin' })
const sessionStateFilter = atom<StateFilter>('sessionStateFilter', 'all', { persist: 'plugin' })
const sessionCategoryFilter = atom<string>('sessionCategoryFilter', 'all', { persist: 'plugin' })
const sessionGroupBy = atom<GroupByMode>('sessionGroupBy', 'category', { persist: 'plugin' })
const inspectedSessionKey = atom<string | null>(null)
const takeoverTargetBot = atom<string>('')
const customCategoryDraft = atom<string>('')
const tagsDraft = atom<string>('')
const noteDraft = atom<string>('')
const showBulkJson = atom(false)
const exportNotice = atom<string | null>(null)
const sessionVisibleLimit = atom(60)

const MAX_LABEL_PROP_CHARS = 240
const MAX_TEXT_CHARS = 4000
const MAX_CODE_VIEW_CHARS = 60_000
const SESSION_PAGE_SIZE = 60

function clipProp(text: string | null | undefined, maxLen = MAX_LABEL_PROP_CHARS): string {
  if (!text) return ''
  const oneLine = text.replace(/\s+/g, ' ').trim()
  if (oneLine.length <= maxLen) return oneLine
  return `${oneLine.slice(0, Math.max(1, maxLen - 1)).trimEnd()}…`
}

function clipOptionalProp(
  text: string | null | undefined,
  maxLen = MAX_LABEL_PROP_CHARS
): string | undefined {
  const clipped = clipProp(text, maxLen)
  return clipped ? clipped : undefined
}

function clipCodeView(code: string): string {
  if (code.length <= MAX_CODE_VIEW_CHARS) return code
  return `${code.slice(0, MAX_CODE_VIEW_CHARS - 80)}\n/* ... 已截断以符合面板展示上限，完整数据请点击「导出分析 JSON」 ... */`
}

function statusLabel(state: WorkspaceState): string {
  switch (state) {
    case 'working':
      return '运行中'
    case 'permission':
      return '待确认'
    case 'active':
      return '活跃'
    case 'done':
      return '已完成'
    case 'inactive':
      return '空闲'
    default:
      return '未知'
  }
}

function statusTone(state: WorkspaceState): 'accent' | 'warning' | 'success' | 'neutral' {
  switch (state) {
    case 'working':
      return 'accent'
    case 'permission':
      return 'warning'
    case 'active':
    case 'done':
      return 'success'
    default:
      return 'neutral'
  }
}

export function sessionStateLabel(state: AgentSessionState): string {
  switch (state) {
    case 'working':
      return '运行中'
    case 'permission':
      return '待确认'
    case 'active':
      return '活跃'
    case 'done':
      return '已完成'
    case 'idle':
    case 'inactive':
      return '空闲'
    default:
      return '未知'
  }
}

export function sessionStateTone(state: AgentSessionState): BoardTone {
  switch (state) {
    case 'working':
      return 'accent'
    case 'permission':
      return 'warning'
    case 'active':
    case 'done':
      return 'success'
    default:
      return 'neutral'
  }
}

export function agentBucketTone(bucket: AgentBucket): BoardTone {
  switch (bucket) {
    case 'agy':
      return 'accent'
    case 'claude':
      return 'warning'
    case 'codex':
      return 'success'
    default:
      return 'neutral'
  }
}

export function agentBucketLabel(bucket: AgentBucket): string {
  switch (bucket) {
    case 'agy':
      return 'agy'
    case 'claude':
      return 'claude'
    case 'codex':
      return 'codex'
    default:
      return '其他'
  }
}

export function sourceLabel(source: SessionSource): string {
  return source === 'external' ? '外部待接管' : 'Orca 托管'
}

export function sourceTone(source: SessionSource): BoardTone {
  return source === 'external' ? 'warning' : 'accent'
}

export function getCategories(data: BoardSnapshot | null): SessionCategoryDef[] {
  return data?.categories && data.categories.length > 0 ? data.categories : FALLBACK_CATEGORIES
}

export function findCategoryDef(
  categoryId: string,
  categories: SessionCategoryDef[]
): SessionCategoryDef {
  const found = categories.find((c) => c.id === categoryId)
  if (found) return found
  return { id: categoryId, label: categoryId || '未分类', tone: 'neutral', builtin: false }
}

export function canonicalSessionKey(session: BoardAgentSession): string {
  return session.orcaSessionId || session.externalSessionId || session.id
}

export function shortSessionId(session: BoardAgentSession): string {
  const raw = session.orcaSessionId || session.externalSessionId || session.id
  if (!raw) return '-'
  return raw.length > 8 ? raw.slice(0, 8) : raw
}

function sessionCompositeKey(session: BoardAgentSession): string {
  return `${session.source}::${session.worktreeId}::${session.id}`
}

function truncateText(text: string | null | undefined, maxLen: number): string | null {
  if (!text) return null
  const oneLine = text.replace(/\s+/g, ' ').trim()
  if (!oneLine) return null
  if (oneLine.length <= maxLen) return oneLine
  return `${oneLine.slice(0, Math.max(1, maxLen - 1)).trimEnd()}…`
}

function matchesFilter(needle: string, text: string | null | undefined): boolean {
  if (!needle) return true
  return (text || '').toLowerCase().includes(needle)
}

function matchesSessionText(session: BoardAgentSession, needle: string): boolean {
  if (!needle) return true
  if (
    matchesFilter(needle, session.id) ||
    matchesFilter(needle, session.orcaSessionId) ||
    matchesFilter(needle, session.externalSessionId) ||
    matchesFilter(needle, session.address) ||
    matchesFilter(needle, session.paneKey) ||
    matchesFilter(needle, session.title) ||
    matchesFilter(needle, session.prompt) ||
    matchesFilter(needle, session.lastAssistantMessage) ||
    matchesFilter(needle, session.toolName) ||
    matchesFilter(needle, session.agentType) ||
    matchesFilter(needle, session.agentLabel) ||
    matchesFilter(needle, session.agentBucket) ||
    matchesFilter(needle, session.category) ||
    matchesFilter(needle, session.note) ||
    matchesFilter(needle, session.resumeCommand) ||
    matchesFilter(needle, session.cwd) ||
    matchesFilter(needle, session.botName) ||
    matchesFilter(needle, session.matchedBotName) ||
    matchesFilter(needle, session.repo) ||
    matchesFilter(needle, session.matchedRepo) ||
    matchesFilter(needle, session.worktreeName) ||
    matchesFilter(needle, session.branch) ||
    matchesFilter(needle, session.path) ||
    session.tags.some((t) => matchesFilter(needle, t))
  ) {
    return true
  }
  return session.children.some((child) => matchesSessionText(child, needle))
}

export function matchesSessionFilter(
  session: BoardAgentSession,
  opts: {
    sourceFilter?: SourceFilter
    bucket: AgentFilter
    stateFilter: StateFilter
    categoryFilter?: string
    query: string
  }
): boolean {
  if (opts.sourceFilter && opts.sourceFilter !== 'all' && session.source !== opts.sourceFilter) {
    return false
  }
  if (opts.bucket !== 'all' && session.agentBucket !== opts.bucket) {
    return false
  }
  if (
    opts.categoryFilter &&
    opts.categoryFilter !== 'all' &&
    session.category !== opts.categoryFilter
  ) {
    return false
  }
  if (opts.stateFilter === 'working') {
    if (
      session.state !== 'working' &&
      session.state !== 'permission' &&
      session.state !== 'active'
    ) {
      return false
    }
  } else if (opts.stateFilter === 'done') {
    if (
      session.state !== 'done' &&
      session.state !== 'idle' &&
      session.state !== 'inactive'
    ) {
      return false
    }
  }
  const needle = opts.query.trim().toLowerCase()
  if (!needle) return true
  return matchesSessionText(session, needle)
}

export function summarizeSessions(sessions: BoardAgentSession[]): SessionStats {
  const stats: SessionStats = {
    total: 0,
    working: 0,
    subagents: 0,
    orca: 0,
    external: 0,
    byBucket: { agy: 0, claude: 0, codex: 0, other: 0 },
    byCategory: {}
  }
  for (const s of sessions) {
    stats.total += 1
    if (s.state === 'working' || s.state === 'permission') {
      stats.working += 1
    }
    if (s.source === 'external') stats.external += 1
    else stats.orca += 1
    stats.subagents += s.subagentCount
    stats.byBucket[s.agentBucket] += 1
    stats.byCategory[s.category] = (stats.byCategory[s.category] || 0) + 1
  }
  return stats
}

export interface SessionGroupBucket {
  key: string
  title: string
  description?: string
  tone?: BoardTone
  sessions: BoardAgentSession[]
}

export function groupSessions(
  sessions: BoardAgentSession[],
  groupBy: GroupByMode,
  categories: SessionCategoryDef[]
): SessionGroupBucket[] {
  if (groupBy === 'none') {
    return [{ key: 'all', title: `全部会话`, sessions }]
  }

  const map = new Map<string, SessionGroupBucket>()

  if (groupBy === 'category') {
    // Preserve canonical category order first
    for (const cat of categories) {
      map.set(cat.id, {
        key: cat.id,
        title: cat.label,
        tone: cat.tone,
        sessions: []
      })
    }
    for (const s of sessions) {
      let bucket = map.get(s.category)
      if (!bucket) {
        const def = findCategoryDef(s.category, categories)
        bucket = { key: def.id, title: def.label, tone: def.tone, sessions: [] }
        map.set(def.id, bucket)
      }
      bucket.sessions.push(s)
    }
    return [...map.values()].filter((g) => g.sessions.length > 0)
  }

  if (groupBy === 'agent') {
    const order: AgentBucket[] = ['agy', 'claude', 'codex', 'other']
    for (const b of order) {
      map.set(b, {
        key: b,
        title: agentBucketLabel(b),
        tone: agentBucketTone(b),
        sessions: []
      })
    }
    for (const s of sessions) {
      map.get(s.agentBucket)!.sessions.push(s)
    }
    return [...map.values()].filter((g) => g.sessions.length > 0)
  }

  if (groupBy === 'source') {
    map.set('orca', { key: 'orca', title: 'Orca 托管会话', tone: 'accent', sessions: [] })
    map.set('external', { key: 'external', title: '外部待接管会话', tone: 'warning', sessions: [] })
    for (const s of sessions) {
      map.get(s.source)!.sessions.push(s)
    }
    return [...map.values()].filter((g) => g.sessions.length > 0)
  }

  // groupBy === 'project'
  for (const s of sessions) {
    const repoKey = s.isBotHome
      ? `Bot: ${s.botName || s.worktreeName}`
      : s.matchedRepo || s.repo || 'External'
    let bucket = map.get(repoKey)
    if (!bucket) {
      bucket = {
        key: repoKey,
        title: repoKey,
        description: s.botName ? `Bot: ${s.botName}` : undefined,
        sessions: []
      }
      map.set(repoKey, bucket)
    }
    bucket.sessions.push(s)
  }
  return [...map.values()].sort((a, b) => b.sessions.length - a.sessions.length)
}

export function buildSessionAnalysisRecord(session: BoardAgentSession): SessionAnalysisRecord {
  const record: SessionAnalysisRecord = {
    source: session.source,
    category: session.category,
    categorySource: session.categorySource,
    tags: session.tags,
    note: session.note,
    assignedBot: session.assignedBot,
    sessionId: canonicalSessionKey(session),
    orcaSessionId: session.orcaSessionId,
    externalSessionId: session.externalSessionId,
    bot: session.botName,
    botName: session.botName,
    repo: session.repo,
    matchedRepo: session.matchedRepo,
    matchedWorktreeId: session.matchedWorktreeId,
    worktree: session.worktreeName,
    worktreeId: session.worktreeId,
    cwd: session.cwd,
    path: session.path,
    branch: session.branch,
    isBotHome: session.isBotHome,
    agentType: session.agentType,
    agentBucket: session.agentBucket,
    address: session.address,
    paneKey: session.paneKey,
    takeoverCommand: session.resumeCommand,
    state: session.state,
    interrupted: session.interrupted,
    title: session.title,
    toolName: session.toolName,
    subagentCount: session.subagentCount,
    stateStartedAt: session.stateStartedAt,
    updatedAt: session.updatedAt,
    prompt: session.prompt,
    lastAssistantMessage: session.lastAssistantMessage
  }
  if (session.children.length > 0) {
    record.children = session.children.map((child) => buildSessionAnalysisRecord(child))
  }
  return record
}

export function buildSessionsAnalysisPayload(
  sessions: BoardAgentSession[],
  scopeLabel: string
): {
  exportedAt: string
  scope: string
  count: number
  stats: SessionStats
  sessions: SessionAnalysisRecord[]
} {
  return {
    exportedAt: new Date().toISOString(),
    scope: scopeLabel,
    count: sessions.length,
    stats: summarizeSessions(sessions),
    sessions: sessions.map((s) => buildSessionAnalysisRecord(s))
  }
}

function filterWorktrees(items: BoardWorktree[], needle: string): BoardWorktree[] {
  if (!needle) return items
  return items.filter(
    (w) =>
      matchesFilter(needle, w.name) ||
      matchesFilter(needle, w.repo) ||
      matchesFilter(needle, w.branch) ||
      matchesFilter(needle, w.hostId) ||
      w.sessions.some((s) => matchesSessionText(s, needle))
  )
}

const selectedBot = derived<BotGroup | null>(() => {
  const data = read(snapshot)
  if (!data || data.bots.length === 0) return null
  if (data.activeBotName) {
    const matched = data.bots.find((b) => b.name === data.activeBotName)
    if (matched) return matched
  }
  const picked = read(manualBot)
  if (picked) {
    const matched = data.bots.find((b) => b.name === picked)
    if (matched) return matched
  }
  return data.bots[0]
})

const filteredBots = derived<BotGroup[]>(() => {
  const data = read(snapshot)
  if (!data) return []
  const needle = read(query).trim().toLowerCase()
  if (!needle) return data.bots
  const out: BotGroup[] = []
  for (const bot of data.bots) {
    if (
      matchesFilter(needle, bot.name) ||
      bot.homeSessions.some((s) => matchesSessionText(s, needle))
    ) {
      out.push(bot)
      continue
    }
    const matching = filterWorktrees(bot.projects, needle)
    if (matching.length > 0) {
      out.push({ ...bot, projects: matching })
    }
  }
  return out
})

const filteredUnassigned = derived<BoardWorktree[]>(() => {
  const data = read(snapshot)
  if (!data || !data.showUnassigned) return []
  return filterWorktrees(data.unassigned, read(query).trim().toLowerCase())
})

const scopedSessions = derived<BoardAgentSession[]>(() => {
  const data = read(snapshot)
  if (!data) return []
  const scope = read(sessionScope)
  const current = read(selectedBot)
  if (scope === 'current' && current) {
    return data.sessions.filter(
      (s) =>
        s.botName === current.name ||
        s.matchedBotName === current.name ||
        s.assignedBot === current.name
    )
  }
  if (!data.showUnassigned) {
    return data.sessions.filter(
      (s) => s.source === 'external' || s.botName !== null
    )
  }
  return data.sessions
})

const sessionsBeforeCategoryFilter = derived<BoardAgentSession[]>(() => {
  const base = read(scopedSessions)
  const sourceFilter = read(sessionSourceFilter)
  const bucket = read(sessionAgentFilter)
  const stateFilter = read(sessionStateFilter)
  const q = read(sessionQuery)
  return base.filter((s) =>
    matchesSessionFilter(s, { sourceFilter, bucket, stateFilter, query: q })
  )
})

const filteredSessions = derived<BoardAgentSession[]>(() => {
  const base = read(sessionsBeforeCategoryFilter)
  const categoryFilter = read(sessionCategoryFilter)
  if (categoryFilter === 'all') return base
  return base.filter((s) => s.category === categoryFilter)
})

const inspectedSession = derived<BoardAgentSession | null>(() => {
  const key = read(inspectedSessionKey)
  if (!key) return null
  const data = read(snapshot)
  if (!data) return null
  return data.sessions.find((s) => sessionCompositeKey(s) === key) ?? null
})

function syncDraftsForSession(session: BoardAgentSession | null): void {
  set(customCategoryDraft, '')
  set(tagsDraft, session ? session.tags.join(', ') : '')
  set(noteDraft, session?.note || '')
}

const BOARD_GET_TIMEOUT_MS = 10_000

async function refresh(): Promise<void> {
  set(loading, true)
  set(errorText, null)
  let timer: ReturnType<typeof setTimeout> | null = null
  try {
    const req = plugin.request('board.get')
    const next =
      typeof setTimeout === 'function'
        ? await Promise.race([
            req,
            new Promise<never>((_, reject) => {
              timer = setTimeout(
                () =>
                  reject(
                    new Error('读取看板超时（10s），请点击重试或检查 Orca CLI / 远端环境连接')
                  ),
                BOARD_GET_TIMEOUT_MS
              )
            })
          ])
        : await req
    set(snapshot, next)
    if (next.activeBotName) {
      set(manualBot, next.activeBotName)
    }
  } catch (err) {
    set(errorText, err instanceof Error ? err.message : String(err))
  } finally {
    if (timer && typeof clearTimeout === 'function') clearTimeout(timer)
    set(loading, false)
  }
}

async function openWorkspace(workspaceId: string | null): Promise<void> {
  if (!workspaceId) return
  try {
    await plugin.request('board.open', { workspaceId })
  } catch (err) {
    set(errorText, err instanceof Error ? err.message : String(err))
  }
}

async function focusSession(session: BoardAgentSession): Promise<void> {
  if (session.source === 'external') {
    set(inspectedSessionKey, sessionCompositeKey(session))
    syncDraftsForSession(session)
    set(activeTab, 'sessions')
    return
  }
  try {
    await plugin.request('board.focusSession', {
      workspaceId: session.worktreeId,
      paneKey: session.paneKey
    })
  } catch (err) {
    set(errorText, err instanceof Error ? err.message : String(err))
  }
}

async function takeoverWorktree(worktreeId: string, targetBotName: string): Promise<void> {
  set(busyAction, true)
  set(actionNotice, null)
  set(errorText, null)
  try {
    const res = await plugin.request('board.takeoverWorktree', {
      worktreeId,
      targetBotName
    })
    if (res.snapshot) set(snapshot, res.snapshot)
    set(actionNotice, res.message)
    if (!res.ok) set(errorText, res.message)
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err)
    set(errorText, msg)
  } finally {
    set(busyAction, false)
  }
}

async function takeoverOrcaSession(
  session: BoardAgentSession,
  opts: { adoptToBotName?: string | null; handoffPrompt?: string | null }
): Promise<void> {
  set(busyAction, true)
  set(actionNotice, null)
  set(errorText, null)
  try {
    const res = await plugin.request('board.takeoverSession', {
      workspaceId: session.worktreeId,
      paneKey: session.paneKey,
      address: session.address,
      targetBotName: opts.adoptToBotName ?? null,
      adoptWorktree: Boolean(opts.adoptToBotName),
      handoffPrompt: opts.handoffPrompt ?? null
    })
    if (res.snapshot) set(snapshot, res.snapshot)
    set(actionNotice, res.message)
    if (!res.ok) set(errorText, res.message)
  } catch (err) {
    set(errorText, err instanceof Error ? err.message : String(err))
  } finally {
    set(busyAction, false)
  }
}

async function takeoverExternalSession(
  session: BoardAgentSession,
  opts: { targetBotName?: string | null; adoptWorktree?: boolean }
): Promise<void> {
  if (
    session.agentBucket !== 'agy' &&
    session.agentBucket !== 'claude' &&
    session.agentBucket !== 'codex'
  ) {
    set(actionNotice, `暂不支持接管类型 ${session.agentType}`)
    return
  }
  const extId = session.externalSessionId || session.id
  set(busyAction, true)
  set(actionNotice, null)
  set(errorText, null)
  try {
    const res = await plugin.request('board.takeoverExternalSession', {
      sessionId: extId,
      agentBucket: session.agentBucket as ExternalAgentBucket,
      cwd: session.cwd,
      targetWorktreeId: session.matchedWorktreeId,
      targetBotName: opts.targetBotName ?? session.matchedBotName ?? null,
      adoptWorktree: Boolean(opts.adoptWorktree),
      category: session.categorySource === 'manual' ? session.category : null
    })
    if (res.snapshot) set(snapshot, res.snapshot)
    set(actionNotice, res.message)
    if (!res.ok) set(errorText, res.message)
  } catch (err) {
    set(errorText, err instanceof Error ? err.message : String(err))
  } finally {
    set(busyAction, false)
  }
}

async function setSessionCategory(
  session: BoardAgentSession,
  category: string | null,
  extra?: {
    tags?: string[]
    note?: string | null
    assignedBot?: string | null
    customCategoryLabel?: string | null
  }
): Promise<void> {
  set(busyAction, true)
  set(actionNotice, null)
  set(errorText, null)
  try {
    const payload: Record<string, unknown> = {
      sessionKey: canonicalSessionKey(session),
      category
    }
    if (extra?.tags !== undefined) payload.tags = extra.tags
    if (extra?.note !== undefined) payload.note = extra.note
    if (extra?.assignedBot !== undefined) payload.assignedBot = extra.assignedBot
    if (extra?.customCategoryLabel !== undefined) {
      payload.customCategoryLabel = extra.customCategoryLabel
    }
    const res = await plugin.request('board.setSessionCategory', payload as any)
    if (res.snapshot) set(snapshot, res.snapshot)
    set(actionNotice, res.message)
    if (!res.ok) set(errorText, res.message)
  } catch (err) {
    set(errorText, err instanceof Error ? err.message : String(err))
  } finally {
    set(busyAction, false)
  }
}

async function triggerCustomItem(item: BotBoardItem): Promise<void> {
  if (item.workspaceId) {
    await openWorkspace(item.workspaceId)
    return
  }
  if (item.url) {
    try {
      await shell.openExternal(item.url)
    } catch (err) {
      set(errorText, err instanceof Error ? err.message : String(err))
    }
  }
}

async function exportSessionsJson(
  sessions: BoardAgentSession[],
  scopeLabel: string
): Promise<void> {
  set(exportNotice, null)
  try {
    const payload = buildSessionsAnalysisPayload(sessions, scopeLabel)
    const slug = scopeLabel.replace(/[^a-zA-Z0-9_-]+/g, '-').replace(/^-|-$/g, '') || 'all'
    const res = await files.saveAs({
      suggestedName: `orca-sessions-${slug}.json`,
      mimeType: 'application/json',
      data: JSON.stringify(payload, null, 2)
    })
    set(
      exportNotice,
      res.status === 'saved'
        ? `已导出 ${sessions.length} 条会话分析数据 (JSON)`
        : '已取消导出'
    )
  } catch (err) {
    set(
      exportNotice,
      `导出失败：${err instanceof Error ? err.message : String(err)}`
    )
  }
}

async function exportSingleSessionJson(session: BoardAgentSession): Promise<void> {
  set(exportNotice, null)
  try {
    const record = buildSessionAnalysisRecord(session)
    const res = await files.saveAs({
      suggestedName: `orca-session-${shortSessionId(session)}.json`,
      mimeType: 'application/json',
      data: JSON.stringify(record, null, 2)
    })
    set(
      exportNotice,
      res.status === 'saved'
        ? `已导出会话 ${shortSessionId(session)} 元数据`
        : '已取消导出'
    )
  } catch (err) {
    set(
      exportNotice,
      `导出失败：${err instanceof Error ? err.message : String(err)}`
    )
  }
}

export function setup(ctx: PanelContext): void {
  ctx.subscriptions.push(
    plugin.on('board.updated', (next) => {
      set(snapshot, next)
      if (next.activeBotName && next.activeBotName !== read(manualBot)) {
        set(manualBot, next.activeBotName)
      }
      set(errorText, null)
      set(loading, false)
    })
  )
  void refresh()
}

export function isWorktreeActive(item: BoardWorktree): boolean {
  if (
    item.status === 'working' ||
    item.status === 'permission' ||
    item.status === 'active' ||
    item.unread
  ) {
    return true
  }
  return item.sessions.some(
    (s) => s.state === 'working' || s.state === 'permission' || s.state === 'active'
  )
}

export function compareWorktreesStable(a: BoardWorktree, b: BoardWorktree): number {
  const repoCmp = a.repo.localeCompare(b.repo)
  if (repoCmp !== 0) return repoCmp
  const nameCmp = a.name.localeCompare(b.name)
  if (nameCmp !== 0) return nameCmp
  return a.id.localeCompare(b.id)
}

export interface BotRepoGroup {
  repo: string
  worktrees: BoardWorktree[]
  activeWorktrees: BoardWorktree[]
  idleWorktrees: BoardWorktree[]
  sessionCount: number
  workingSessionCount: number
}

export function groupBotProjects(worktrees: BoardWorktree[]): BotRepoGroup[] {
  const sorted = [...worktrees].sort(compareWorktreesStable)
  const map = new Map<string, BotRepoGroup>()
  for (const item of sorted) {
    let group = map.get(item.repo)
    if (!group) {
      group = {
        repo: item.repo,
        worktrees: [],
        activeWorktrees: [],
        idleWorktrees: [],
        sessionCount: 0,
        workingSessionCount: 0
      }
      map.set(item.repo, group)
    }
    group.worktrees.push(item)
    if (isWorktreeActive(item)) group.activeWorktrees.push(item)
    else group.idleWorktrees.push(item)
    group.sessionCount += item.sessions.length
    group.workingSessionCount += item.sessions.filter(
      (s) => s.state === 'working' || s.state === 'permission'
    ).length
  }
  return [...map.values()].sort((a, b) => a.repo.localeCompare(b.repo))
}

export function partitionBotWorktrees(worktrees: BoardWorktree[]): {
  uniqueRepoCount: number
  repoGroups: BotRepoGroup[]
  active: BoardWorktree[]
  idle: BoardWorktree[]
} {
  const sorted = [...worktrees].sort(compareWorktreesStable)
  const repoGroups = groupBotProjects(sorted)
  const active: BoardWorktree[] = []
  const idle: BoardWorktree[] = []
  for (const item of sorted) {
    if (isWorktreeActive(item)) active.push(item)
    else idle.push(item)
  }
  return {
    uniqueRepoCount: repoGroups.length,
    repoGroups,
    active,
    idle
  }
}

export function countUniqueRepos(worktrees: BoardWorktree[]): number {
  return new Set(worktrees.map((w) => w.repo)).size
}

function compactWorktreeTitle(item: BoardWorktree): string {
  if (!item.repo || item.repo === 'Workspace' || item.name === item.repo) {
    return item.name
  }
  return `${item.repo} / ${item.name}`
}

function worktreeDescription(item: BoardWorktree): string {
  const parts: string[] = []
  if (item.branch && item.branch !== item.name) parts.push(item.branch)
  parts.push(statusLabel(item.status))
  if (item.sessions.length > 0) parts.push(`${item.sessions.length} 会话`)
  if (item.hostId && item.hostId !== 'local') parts.push(item.hostId)
  return parts.join(' · ')
}

function formatSessionDescription(
  session: BoardAgentSession,
  categories: SessionCategoryDef[],
  includeContext: boolean
): string {
  const parts: string[] = []
  const catDef = findCategoryDef(session.category, categories)
  parts.push(catDef.label)
  if (session.source === 'external') {
    parts.push('外部可接管')
  }
  if (includeContext) {
    const scopePrefix = session.botName ? `${session.botName} / ` : '未归属 / '
    const target = session.isBotHome
      ? 'Bot 主目录'
      : session.repo && session.repo !== session.worktreeName
        ? `${session.repo} (${session.worktreeName})`
        : session.worktreeName
    parts.push(`${scopePrefix}${target}`)
  }
  if (session.source === 'orca') {
    parts.push(sessionStateLabel(session.state))
  }
  if (session.interrupted) parts.push('已中断')
  if (session.toolName) parts.push(`工具: ${session.toolName}`)
  if (session.subagentCount > 0) parts.push(`+${session.subagentCount} 子代理`)
  parts.push(`#${shortSessionId(session)}`)
  const promptPreview = truncateText(session.prompt, 64)
  if (promptPreview && promptPreview !== session.title) {
    parts.push(promptPreview)
  }
  return parts.join(' · ')
}

function formatBucketBreakdown(stats: SessionStats): string {
  const parts: string[] = []
  if (stats.byBucket.agy > 0) parts.push(`agy ${stats.byBucket.agy}`)
  if (stats.byBucket.claude > 0) parts.push(`claude ${stats.byBucket.claude}`)
  if (stats.byBucket.codex > 0) parts.push(`codex ${stats.byBucket.codex}`)
  if (stats.byBucket.other > 0) parts.push(`其他 ${stats.byBucket.other}`)
  return parts.join(' · ')
}

function renderBucketBadges(stats: SessionStats) {
  const buckets: AgentBucket[] = ['agy', 'claude', 'codex', 'other']
  const nonZero = buckets.filter((b) => stats.byBucket[b] > 0)
  if (nonZero.length === 0 && stats.subagents === 0) return null

  return (
    <Row gap="xs" align="center" wrap>
      {nonZero.map((bucket) => (
        <Badge tone={agentBucketTone(bucket)}>
          {agentBucketLabel(bucket)}: {stats.byBucket[bucket]}
        </Badge>
      ))}
      {stats.subagents > 0 ? <Badge tone="neutral">子代理: {stats.subagents}</Badge> : null}
    </Row>
  )
}

function renderCategoryBadges(stats: SessionStats, categories: SessionCategoryDef[]) {
  const active = categories.filter((c) => (stats.byCategory[c.id] || 0) > 0)
  if (active.length === 0) return null
  return (
    <Row gap="xs" align="center" wrap>
      {active.map((cat) => (
        <Badge tone={cat.tone}>
          {cat.label}: {stats.byCategory[cat.id]}
        </Badge>
      ))}
    </Row>
  )
}

function renderSessionItem(
  session: BoardAgentSession,
  categories: SessionCategoryDef[],
  opts: {
    includeContext: boolean
    current?: boolean
    onPress: () => void | Promise<void>
  }
) {
  const catDef = findCategoryDef(session.category, categories)
  return (
    <ListItem
      title={clipProp(`[${session.agentLabel}] ${session.title}`)}
      description={clipOptionalProp(formatSessionDescription(session, categories, opts.includeContext))}
      icon={session.source === 'external' ? 'terminal' : 'agent'}
      current={opts.current}
      onPress={opts.onPress}
    >
      <Row gap="xs" align="center" wrap>
        {session.source === 'external' ? (
          <Badge tone="warning">外部</Badge>
        ) : (
          <Badge tone={sessionStateTone(session.state)}>{sessionStateLabel(session.state)}</Badge>
        )}
        <Badge tone={agentBucketTone(session.agentBucket)}>{session.agentLabel}</Badge>
        <Badge tone={catDef.tone}>{catDef.label}</Badge>
        {session.subagentCount > 0 ? (
          <Badge tone="neutral">+{session.subagentCount}</Badge>
        ) : null}
        <Code>{shortSessionId(session)}</Code>
      </Row>
    </ListItem>
  )
}

function renderSessionInspector(
  session: BoardAgentSession,
  data: BoardSnapshot,
  currentBot: BotGroup | null,
  categories: SessionCategoryDef[]
) {
  const isBusy = read(busyAction)
  const targetBotSel = read(takeoverTargetBot) || currentBot?.name || data.bots[0]?.name || ''
  const customCatInput = read(customCategoryDraft)
  const tagsInput = read(tagsDraft)
  const noteInput = read(noteDraft)
  const catDef = findCategoryDef(session.category, categories)
  const analysisJson = JSON.stringify(buildSessionAnalysisRecord(session), null, 2)

  const canAdoptOrcaWorktree =
    session.source === 'orca' &&
    !session.isBotHome &&
    Boolean(currentBot) &&
    session.botName !== currentBot?.name

  const matchedUnassigned =
    session.source === 'external' &&
    Boolean(session.matchedWorktreeId) &&
    data.unassigned.some((u) => u.id === session.matchedWorktreeId && u.kind === 'worktree')

  const kvItems: {
    label: string
    value: string | number | boolean | null
    tone?: BoardTone
    code?: boolean
  }[] = [
    { label: '来源', value: sourceLabel(session.source), tone: sourceTone(session.source) },
    {
      label: '分类',
      value: clipProp(`${catDef.label} (${session.categorySource === 'manual' ? '手动' : '自动'})`),
      tone: catDef.tone
    },
    { label: 'Bot', value: clipProp(session.botName || session.matchedBotName || '未归属') },
    {
      label: '位置',
      value: clipProp(
        session.isBotHome
          ? 'Bot 主目录'
          : `${session.matchedRepo || session.repo} / ${session.worktreeName}`
      )
    },
    {
      label: 'Agent',
      value: clipProp(`${session.agentLabel} (${session.agentType})`),
      tone: agentBucketTone(session.agentBucket)
    },
    {
      label: '状态',
      value: `${sessionStateLabel(session.state)}${session.interrupted ? ' (已中断)' : ''}`,
      tone: sessionStateTone(session.state)
    },
    { label: 'Session ID', value: clipProp(canonicalSessionKey(session)), code: true },
    { label: 'CWD / Path', value: clipProp(session.cwd || session.path || '-'), code: true },
    { label: 'Branch', value: clipProp(session.branch || '-'), code: true },
    ...(session.resumeCommand
      ? [{ label: '接管命令', value: clipProp(session.resumeCommand), code: true }]
      : []),
    ...(session.tags.length > 0
      ? [{ label: '标签', value: clipProp(session.tags.join(', ')) }]
      : []),
    ...(session.note ? [{ label: '备注', value: clipProp(session.note) }] : []),
    { label: 'Tool', value: clipProp(session.toolName || '-') },
    { label: '子代理数', value: session.subagentCount },
    {
      label: '更新时间',
      value: session.updatedAt ? new Date(session.updatedAt).toISOString() : '-',
      code: true
    }
  ]

  return (
    <Card
      title={clipProp(`会话详情 · ${session.title}`)}
      description={clipOptionalProp(
        `${sourceLabel(session.source)} · ${session.agentLabel} · ${catDef.label} · #${shortSessionId(session)}`
      )}
    >
      <Stack gap="sm">
        <Row justify="between" align="center" wrap>
          <Row gap="xs" align="center" wrap>
            {session.source === 'external' ? (
              <>
                <Button
                  size="xs"
                  variant="solid"
                  tone="accent"
                  icon="play"
                  disabled={isBusy}
                  onPress={() =>
                    takeoverExternalSession(session, {
                      targetBotName: targetBotSel || null,
                      adoptWorktree: false
                    })
                  }
                >
                  在 Orca 中接管 (Resume)
                </Button>
                {matchedUnassigned && targetBotSel ? (
                  <Button
                    size="xs"
                    variant="outline"
                    tone="success"
                    icon="upload"
                    disabled={isBusy}
                    onPress={() =>
                      takeoverExternalSession(session, {
                        targetBotName: targetBotSel,
                        adoptWorktree: true
                      })
                    }
                  >
                    接管并挂载到 {targetBotSel}
                  </Button>
                ) : null}
              </>
            ) : (
              <>
                <Button
                  size="xs"
                  variant="solid"
                  tone="accent"
                  icon="open-external"
                  disabled={isBusy}
                  onPress={() => focusSession(session)}
                >
                  跳转会话/工作区
                </Button>
                {canAdoptOrcaWorktree && currentBot ? (
                  <Button
                    size="xs"
                    variant="outline"
                    tone="success"
                    icon="upload"
                    disabled={isBusy}
                    onPress={() =>
                      takeoverOrcaSession(session, { adoptToBotName: currentBot.name })
                    }
                  >
                    接管到当前 Bot
                  </Button>
                ) : null}
                {session.address ? (
                  <Button
                    size="xs"
                    variant="ghost"
                    icon="terminal"
                    disabled={isBusy}
                    onPress={() =>
                      takeoverOrcaSession(session, {
                        handoffPrompt: '请汇报当前进展与待办，现由当前看板接管后续任务。'
                      })
                    }
                  >
                    发送接管提示
                  </Button>
                ) : null}
              </>
            )}
            <Button
              size="xs"
              variant="outline"
              icon="download"
              onPress={() => exportSingleSessionJson(session)}
            >
              导出此会话 JSON
            </Button>
          </Row>
          <IconButton
            icon="close"
            label="关闭会话详情"
            variant="ghost"
            size="xs"
            onPress={() => set(inspectedSessionKey, null)}
          />
        </Row>

        {session.source === 'external' && data.bots.length > 1 ? (
          <Select
            label="接管目标 Bot"
            value={targetBotSel}
            options={data.bots.map((b) => ({
              value: b.name,
              label: `目标 Bot：${b.name}${data.activeBotName === b.name ? ' (当前)' : ''}`
            }))}
            onChange={(value) => set(takeoverTargetBot, value)}
          />
        ) : null}

        <Stack gap="xs">
          <Row justify="between" align="center" wrap>
            <Text size="xs" weight="semibold">
              快速分类 ({session.categorySource === 'manual' ? '手动设置' : '自动识别'})
            </Text>
            {session.categorySource === 'manual' ? (
              <Button
                size="xs"
                variant="ghost"
                icon="refresh"
                disabled={isBusy}
                onPress={() => setSessionCategory(session, null)}
              >
                恢复自动分类
              </Button>
            ) : null}
          </Row>
          <Row gap="xs" wrap>
            {categories.map((cat) => {
              const active = session.category === cat.id
              return (
                <Button
                  size="xs"
                  variant={active ? 'solid' : 'outline'}
                  tone={cat.tone}
                  disabled={isBusy}
                  onPress={() => setSessionCategory(session, cat.id)}
                >
                  {cat.label}
                </Button>
              )
            })}
          </Row>
        </Stack>

        <Collapsible title="自定义分类 / 标签 / 备注" defaultOpen={false}>
          <Stack gap="xs">
            <Input
              label="自定义分类名"
              value={customCatInput}
              placeholder="输入新分类名称（如：Kaggle 实验）"
              onChange={(value) => set(customCategoryDraft, value)}
            />
            <Input
              label="标签（逗号分隔）"
              value={tagsInput}
              placeholder="例如：urgent, gpu, v0.4"
              onChange={(value) => set(tagsDraft, value)}
            />
            <Input
              label="备注"
              value={noteInput}
              placeholder="记录交接说明或分析笔记..."
              onChange={(value) => set(noteDraft, value)}
            />
            <Row gap="xs" wrap>
              <Button
                size="xs"
                variant="solid"
                tone="accent"
                icon="check"
                disabled={isBusy}
                onPress={() => {
                  const customName = customCatInput.trim()
                  const parsedTags = tagsInput
                    .split(/[,，]/)
                    .map((t) => t.trim())
                    .filter(Boolean)
                  return setSessionCategory(
                    session,
                    customName || session.category,
                    {
                      customCategoryLabel: customName || undefined,
                      tags: parsedTags,
                      note: noteInput.trim() || null
                    }
                  )
                }}
              >
                保存分类与元数据
              </Button>
            </Row>
          </Stack>
        </Collapsible>

        <KeyValue label="会话元数据" items={kvItems} />

        {session.prompt ? (
          <Stack gap="xs">
            <Text size="xs" weight="semibold">
              Prompt
            </Text>
            <Text size="xs" muted>
              {truncateText(session.prompt, 400)}
            </Text>
          </Stack>
        ) : null}

        {session.lastAssistantMessage ? (
          <Stack gap="xs">
            <Text size="xs" weight="semibold">
              最近回复摘要
            </Text>
            <Text size="xs" muted>
              {truncateText(session.lastAssistantMessage, 400)}
            </Text>
          </Stack>
        ) : null}

        {session.children.length > 0 ? (
          <Collapsible title={`子代理会话 (${session.subagentCount})`} defaultOpen>
            <List label="子代理会话">
              {session.children.map((child) =>
                renderSessionItem(child, categories, {
                  includeContext: false,
                  onPress: () => focusSession(child)
                })
              )}
            </List>
          </Collapsible>
        ) : null}

        <CodeView
          code={clipCodeView(analysisJson)}
          language="json"
          label="结构化分析元数据 (JSON)"
          wrap
          maxHeight="md"
        />
      </Stack>
    </Card>
  )
}

function uniqueWorktreeAgentBuckets(item: BoardWorktree): AgentBucket[] {
  const seen = new Set<AgentBucket>()
  const order: AgentBucket[] = ['agy', 'claude', 'codex', 'other']
  for (const s of item.sessions) {
    seen.add(s.agentBucket)
  }
  return order.filter((b) => seen.has(b))
}

function renderWorktreeListItem(item: BoardWorktree, focusedWorkspaceId: string | null) {
  const agentBuckets = uniqueWorktreeAgentBuckets(item)
  return (
    <ListItem
      title={clipProp(compactWorktreeTitle(item))}
      description={clipOptionalProp(worktreeDescription(item))}
      icon={item.kind === 'folder' ? 'folder' : 'branch'}
      current={focusedWorkspaceId === item.id}
      onPress={() => openWorkspace(item.id)}
    >
      <Row gap="xs" align="center">
        <Badge tone={statusTone(item.status)}>{statusLabel(item.status)}</Badge>
        {agentBuckets.map((bucket) => (
          <Badge tone={agentBucketTone(bucket)}>{agentBucketLabel(bucket)}</Badge>
        ))}
      </Row>
    </ListItem>
  )
}

function renderSingleBotView(data: BoardSnapshot, bot: BotGroup) {
  const cfg = bot.config
  const isAutoFollowed = data.activeBotName === bot.name
  const showProjects = cfg?.showProjects !== false
  const { uniqueRepoCount, active, idle } = partitionBotWorktrees(bot.projects)

  const headerSubtitle =
    cfg?.subtitle ||
    [
      statusLabel(bot.status),
      bot.hostId && bot.hostId !== 'local' ? bot.hostId : null,
      isAutoFollowed ? '自动跟随' : null
    ]
      .filter(Boolean)
      .join(' · ')

  return (
    <Stack gap="md">
      {data.bots.length > 1 ? (
        <Select
          label="切换 Bot 看板"
          value={bot.name}
          options={data.bots.map((b) => ({
            value: b.name,
            label: `${b.name} (${countUniqueRepos(b.projects)} 项目 · ${b.sessionStats.total} 会话)${data.activeBotName === b.name ? ' · 当前' : ''}`
          }))}
          onChange={(value) => set(manualBot, value)}
        />
      ) : null}

      <Card title={cfg?.title || bot.name} description={headerSubtitle}>
        <Stack gap="xs">
          <Row justify="between" align="center" wrap>
            <Row gap="xs" align="center" wrap>
              <Badge tone={active.length > 0 ? 'accent' : 'neutral'}>
                {active.length} 活跃
              </Badge>
              <Badge tone="neutral">{uniqueRepoCount} 项目</Badge>
              <Badge tone="neutral">{idle.length} 空闲</Badge>
            </Row>
            <Row gap="xs" align="center">
              <Button
                size="xs"
                variant="ghost"
                icon="activity"
                onPress={() => {
                  set(sessionScope, 'current')
                  set(activeTab, 'sessions')
                }}
              >
                会话 ({bot.sessionStats.total})
              </Button>
              {bot.workspaceId ? (
                <Button
                  size="xs"
                  variant="ghost"
                  icon="open-external"
                  onPress={() => openWorkspace(bot.workspaceId)}
                >
                  打开 Bot
                </Button>
              ) : null}
            </Row>
          </Row>

          {cfg?.metrics && cfg.metrics.length > 0 ? (
            <Row gap="xs" wrap>
              {cfg.metrics.map((m) => (
                <Badge tone={m.tone || 'neutral'}>
                  {m.label}: {m.value}
                </Badge>
              ))}
            </Row>
          ) : null}
        </Stack>
      </Card>

      {showProjects ? (
        <Stack gap="sm">
          <Heading level={3}>活跃工作区 ({active.length})</Heading>

          {bot.projects.length === 0 ? (
            <EmptyState
              icon="branch"
              title="暂未挂载项目 worktree"
              description="在聊天里告诉该 Bot 挂入 git worktree，或在「全部 Bot」中一键接管未归属工作区。"
            />
          ) : (
            <Stack gap="sm">
              {active.length > 0 ? (
                <List label={`${bot.name} 活跃工作区`}>
                  {active.map((item) => renderWorktreeListItem(item, data.focusedWorkspaceId))}
                </List>
              ) : (
                <Text muted size="xs">
                  当前暂无活跃工作区，可在下方展开空闲 / 历史工作区。
                </Text>
              )}

              {idle.length > 0 ? (
                <Collapsible
                  title={`空闲 / 历史工作区 (${idle.length})`}
                  description="空闲或已完成的历史 worktree"
                  defaultOpen={false}
                >
                  <List label={`${bot.name} 空闲与历史工作区`}>
                    {idle.map((item) => renderWorktreeListItem(item, data.focusedWorkspaceId))}
                  </List>
                </Collapsible>
              ) : null}
            </Stack>
          )}
        </Stack>
      ) : null}

      {cfg?.sections && cfg.sections.length > 0
        ? cfg.sections.map((section) => (
            <Collapsible title={section.title} description={section.description} defaultOpen={false}>
              <List label={section.title}>
                {section.items.map((item) => (
                  <ListItem
                    title={item.title}
                    description={item.description || item.url}
                    icon={item.icon || (item.url ? 'link' : 'star')}
                    onPress={item.url || item.workspaceId ? () => triggerCustomItem(item) : undefined}
                  />
                ))}
              </List>
            </Collapsible>
          ))
        : null}
    </Stack>
  )
}

function renderSessionsAnalysisView(
  data: BoardSnapshot,
  currentBot: BotGroup | null,
  preCategorySessions: BoardAgentSession[],
  sessions: BoardAgentSession[],
  inspected: BoardAgentSession | null
) {
  const categories = getCategories(data)
  const scope = read(sessionScope)
  const search = read(sessionQuery)
  const sourceFilter = read(sessionSourceFilter)
  const agentFilter = read(sessionAgentFilter)
  const stateFilter = read(sessionStateFilter)
  const categoryFilter = read(sessionCategoryFilter)
  const groupBy = read(sessionGroupBy)
  const bulkJsonOpen = read(showBulkJson)
  const notice = read(exportNotice)
  const visibleLimit = read(sessionVisibleLimit)

  const effectiveScope: SessionScope = scope === 'current' && currentBot ? 'current' : 'all'
  const scopeLabel = effectiveScope === 'current' && currentBot ? currentBot.name : 'all-bots'
  const scopeDisplay =
    effectiveScope === 'current' && currentBot
      ? `当前 Bot：${currentBot.name}`
      : '范围：全部 Bot（含外部会话）'

  const preCategoryStats = summarizeSessions(preCategorySessions)
  const filteredStats = summarizeSessions(sessions)
  const visibleSessions = sessions.slice(0, visibleLimit)
  const remainingSessions = Math.max(0, sessions.length - visibleSessions.length)
  const grouped = groupSessions(visibleSessions, groupBy, categories)

  const categoryOptions = [
    { value: 'all', label: `全部分类 (${preCategoryStats.total})` },
    ...categories.map((cat) => ({
      value: cat.id,
      label: `${cat.label} (${preCategoryStats.byCategory[cat.id] || 0})`
    }))
  ]

  const hasActiveFilter =
    Boolean(search) ||
    sourceFilter !== 'all' ||
    agentFilter !== 'all' ||
    stateFilter !== 'all' ||
    categoryFilter !== 'all'

  return (
    <Stack gap="md">
      <Stack gap="xs">
        {currentBot ? (
          <Select
            label="会话范围"
            value={effectiveScope}
            options={[
              {
                value: 'all',
                label: `全部 Bot 与外部会话 (${data.sessionStats.total})`
              },
              {
                value: 'current',
                label: `当前 Bot：${currentBot.name}`
              }
            ]}
            onChange={(value) => set(sessionScope, value === 'current' ? 'current' : 'all')}
          />
        ) : null}

        <Input
          label="搜索会话"
          labelHidden
          type="search"
          value={search}
          placeholder="搜索 Session ID、Prompt、分类、标签、目录、项目或工具..."
          onChange={(value) => set(sessionQuery, value)}
        />

        <Row gap="xs" wrap>
          <Select
            label="来源筛选"
            value={sourceFilter}
            options={[
              { value: 'all', label: '来源: 全部' },
              { value: 'orca', label: '来源: Orca 托管' },
              { value: 'external', label: '来源: 外部待接管' }
            ]}
            onChange={(value) => {
              if (value === 'orca' || value === 'external') set(sessionSourceFilter, value)
              else set(sessionSourceFilter, 'all')
            }}
          />

          <Select
            label="Agent 类型"
            value={agentFilter}
            options={[
              { value: 'all', label: 'Agent: 全部' },
              { value: 'agy', label: 'Agent: agy' },
              { value: 'claude', label: 'Agent: claude' },
              { value: 'codex', label: 'Agent: codex' },
              { value: 'other', label: 'Agent: 其他' }
            ]}
            onChange={(value) => {
              if (
                value === 'agy' ||
                value === 'claude' ||
                value === 'codex' ||
                value === 'other'
              ) {
                set(sessionAgentFilter, value)
              } else {
                set(sessionAgentFilter, 'all')
              }
            }}
          />
        </Row>

        <Row gap="xs" wrap>
          <Select
            label="分类筛选"
            value={categoryFilter}
            options={categoryOptions}
            onChange={(value) => set(sessionCategoryFilter, value || 'all')}
          />

          <Select
            label="分组视图"
            value={groupBy}
            options={[
              { value: 'category', label: '分组: 按分类' },
              { value: 'project', label: '分组: 按项目' },
              { value: 'agent', label: '分组: 按 Agent' },
              { value: 'source', label: '分组: 按来源' },
              { value: 'none', label: '分组: 不分组' }
            ]}
            onChange={(value) => {
              if (
                value === 'category' ||
                value === 'project' ||
                value === 'agent' ||
                value === 'source' ||
                value === 'none'
              ) {
                set(sessionGroupBy, value)
              }
            }}
          />

          <Select
            label="会话状态"
            value={stateFilter}
            options={[
              { value: 'all', label: '状态: 全部' },
              { value: 'working', label: '状态: 运行中' },
              { value: 'done', label: '状态: 已完成' }
            ]}
            onChange={(value) => {
              if (value === 'working' || value === 'done') {
                set(sessionStateFilter, value)
              } else {
                set(sessionStateFilter, 'all')
              }
            }}
          />
        </Row>
      </Stack>

      <Card title="会话分布汇总" description={scopeDisplay}>
        <Stack gap="sm">
          <Row gap="xs" align="center" wrap>
            <Badge tone="neutral">匹配 {filteredStats.total} 个会话</Badge>
            <Badge tone="accent">Orca 托管: {filteredStats.orca}</Badge>
            <Badge tone="warning">外部待接管: {filteredStats.external}</Badge>
            {filteredStats.working > 0 ? (
              <Badge tone="success">{filteredStats.working} 运行中</Badge>
            ) : null}
            {filteredStats.subagents > 0 ? (
              <Badge tone="neutral">{filteredStats.subagents} 子代理</Badge>
            ) : null}
          </Row>

          {renderBucketBadges(filteredStats)}
          {renderCategoryBadges(filteredStats, categories)}

          <Row gap="xs" wrap>
            <Button
              size="xs"
              variant="outline"
              icon="download"
              disabled={sessions.length === 0}
              onPress={() => exportSessionsJson(sessions, scopeLabel)}
            >
              导出分析 JSON
            </Button>
            <Button
              size="xs"
              variant="ghost"
              icon="code"
              disabled={sessions.length === 0}
              onPress={() => set(showBulkJson, !bulkJsonOpen)}
            >
              {bulkJsonOpen ? '收起汇总 JSON' : '查看汇总 JSON'}
            </Button>
            {hasActiveFilter ? (
              <Button
                size="xs"
                variant="ghost"
                icon="close"
                onPress={() => {
                  set(sessionQuery, '')
                  set(sessionSourceFilter, 'all')
                  set(sessionAgentFilter, 'all')
                  set(sessionStateFilter, 'all')
                  set(sessionCategoryFilter, 'all')
                }}
              >
                重置筛选
              </Button>
            ) : null}
          </Row>

          {notice ? (
            <Text muted size="xs">
              {notice}
            </Text>
          ) : null}

          {bulkJsonOpen && sessions.length > 0 ? (
            <CodeView
              code={clipCodeView(
                JSON.stringify(buildSessionsAnalysisPayload(sessions, scopeLabel), null, 2)
              )}
              language="json"
              label="会话分析汇总 (JSON)"
              wrap
              maxHeight="md"
            />
          ) : null}
        </Stack>
      </Card>

      {inspected ? renderSessionInspector(inspected, data, currentBot, categories) : null}

      {sessions.length === 0 ? (
        <EmptyState
          icon="agent"
          title={
            hasActiveFilter
              ? '没有匹配的 Agent 会话'
              : data.source === 'host-only' && data.externalSessionCount === 0
                ? 'Host 降级模式下暂无法读取 Orca 会话'
                : '当前范围内暂无 Agent 会话'
          }
          description={
            hasActiveFilter
              ? '试试清空搜索关键词或放宽来源 / Agent / 分类筛选。'
              : effectiveScope === 'current'
                ? '可切换到「全部 Bot 与外部会话」查看未归属的本地 agy / claude / codex 会话。'
                : '在 Bot 或本地启动 Antigravity / Claude / Codex 后点击刷新。'
          }
        />
      ) : (
        <Stack gap="sm">
          <Heading level={3}>会话列表 ({sessions.length})</Heading>
          <Text muted size="xs">
            点击任意会话打开详情面板，支持一键分类、Orca 内接管（Resume）及结构化 JSON 导出。
          </Text>

          {groupBy === 'none' ? (
            <List label="Agent 会话分析列表">
              {visibleSessions.map((session) => {
                const key = sessionCompositeKey(session)
                const isSelected =
                  inspected !== null && sessionCompositeKey(inspected) === key
                return renderSessionItem(session, categories, {
                  includeContext: true,
                  current: isSelected,
                  onPress: () => {
                    const nextKey = isSelected ? null : key
                    set(inspectedSessionKey, nextKey)
                    syncDraftsForSession(isSelected ? null : session)
                  }
                })
              })}
            </List>
          ) : (
            grouped.map((group) => (
              <Collapsible
                title={clipProp(`${group.title} (${group.sessions.length})`)}
                description={clipOptionalProp(group.description)}
                defaultOpen
              >
                <List label={clipProp(group.title)}>
                  {group.sessions.map((session) => {
                    const key = sessionCompositeKey(session)
                    const isSelected =
                      inspected !== null && sessionCompositeKey(inspected) === key
                    return renderSessionItem(session, categories, {
                      includeContext: true,
                      current: isSelected,
                      onPress: () => {
                        const nextKey = isSelected ? null : key
                        set(inspectedSessionKey, nextKey)
                        syncDraftsForSession(isSelected ? null : session)
                      }
                    })
                  })}
                </List>
              </Collapsible>
            ))
          )}

          {remainingSessions > 0 ? (
            <Row justify="between" align="center" wrap>
              <Text muted size="xs">
                已显示前 {visibleSessions.length} / {sessions.length} 条会话
              </Text>
              <Button
                size="xs"
                variant="outline"
                onPress={() => set(sessionVisibleLimit, visibleLimit + SESSION_PAGE_SIZE)}
              >
                加载更多（剩余 {remainingSessions}）
              </Button>
            </Row>
          ) : null}
        </Stack>
      )}
    </Stack>
  )
}

function renderAllBotsView(
  data: BoardSnapshot,
  currentBot: BotGroup | null,
  bots: BotGroup[],
  unassigned: BoardWorktree[]
) {
  const search = read(query)
  const isBusy = read(busyAction)

  return (
    <Stack gap="md">
      <Input
        label="筛选"
        labelHidden
        type="search"
        value={search}
        placeholder="筛选 Bot、项目、分支或 Agent 会话..."
        onChange={(value) => set(query, value)}
      />

      {bots.length === 0 && unassigned.length === 0 ? (
        <EmptyState
          icon="bot"
          title={search ? '没有匹配的项目或 Bot' : '未发现 Bot'}
          description={search ? '试试清空筛选关键词。' : '创建 Bot 或挂载 git worktree 后点击刷新。'}
        />
      ) : null}

      {bots.map((bot) => {
        const repoCount = countUniqueRepos(bot.projects)
        return (
          <Collapsible
            title={`${bot.config?.title || bot.name} (${repoCount} 项目 · ${bot.projects.length} 工作区)`}
            description={`${statusLabel(bot.status)} · ${bot.sessionStats.total} 会话${data.activeBotName === bot.name ? ' · 当前' : ''}`}
            defaultOpen
          >
            <Stack gap="xs">
              <Row justify="between" align="center" wrap>
                <Row gap="xs" align="center" wrap>
                  <Badge tone={statusTone(bot.status)}>{statusLabel(bot.status)}</Badge>
                  <Badge tone="neutral">{bot.sessionStats.total} 会话</Badge>
                </Row>
                {bot.workspaceId ? (
                  <Button
                    size="xs"
                    variant="ghost"
                    icon="open-external"
                    onPress={() => openWorkspace(bot.workspaceId)}
                  >
                    打开 Bot
                  </Button>
                ) : null}
              </Row>

              {bot.projects.length === 0 ? (
                <Text muted size="xs">
                  暂未挂载项目 worktree
                </Text>
              ) : (
                <List label={clipProp(`${bot.name} 名下项目`)}>
                  {[...bot.projects].sort(compareWorktreesStable).map((item) => {
                    const canTakeover =
                      Boolean(currentBot) &&
                      currentBot!.name !== bot.name &&
                      item.kind === 'worktree'
                    if (canTakeover && currentBot) {
                      return (
                        <ListItem
                          title={clipProp(compactWorktreeTitle(item))}
                          description={clipOptionalProp(worktreeDescription(item))}
                          icon={item.kind === 'folder' ? 'folder' : 'branch'}
                          current={data.focusedWorkspaceId === item.id}
                        >
                          <Row gap="xs" align="center" wrap>
                            <Button
                              size="xs"
                              variant="ghost"
                              icon="open-external"
                              onPress={() => openWorkspace(item.id)}
                            >
                              打开
                            </Button>
                            <Button
                              size="xs"
                              variant="outline"
                              icon="upload"
                              disabled={isBusy}
                              onPress={() => takeoverWorktree(item.id, currentBot.name)}
                            >
                              接管到 {currentBot.name}
                            </Button>
                          </Row>
                        </ListItem>
                      )
                    }
                    return (
                      <ListItem
                        title={clipProp(compactWorktreeTitle(item))}
                        description={clipOptionalProp(worktreeDescription(item))}
                        icon={item.kind === 'folder' ? 'folder' : 'branch'}
                        current={data.focusedWorkspaceId === item.id}
                        onPress={() => openWorkspace(item.id)}
                      />
                    )
                  })}
                </List>
              )}
            </Stack>
          </Collapsible>
        )
      })}

      {data.showUnassigned && unassigned.length > 0 ? (
        <>
          <Separator />
          <Collapsible
            title={`未归属 Bot 的工作区 (${unassigned.length})`}
            defaultOpen={bots.length === 0}
          >
            <List label="未归属工作区">
              {[...unassigned].sort(compareWorktreesStable).map((item) => {
                const canTakeover = Boolean(currentBot) && item.kind === 'worktree'
                if (canTakeover && currentBot) {
                  return (
                    <ListItem
                      title={clipProp(compactWorktreeTitle(item))}
                      description={clipOptionalProp(worktreeDescription(item))}
                      icon={item.kind === 'folder' ? 'folder' : 'branch'}
                      current={data.focusedWorkspaceId === item.id}
                    >
                      <Row gap="xs" align="center" wrap>
                        <Button
                          size="xs"
                          variant="ghost"
                          icon="open-external"
                          onPress={() => openWorkspace(item.id)}
                        >
                          打开
                        </Button>
                        <Button
                          size="xs"
                          variant="outline"
                          tone="accent"
                          icon="upload"
                          disabled={isBusy}
                          onPress={() => takeoverWorktree(item.id, currentBot.name)}
                        >
                          接管到当前 Bot
                        </Button>
                      </Row>
                    </ListItem>
                  )
                }
                return (
                  <ListItem
                    title={clipProp(compactWorktreeTitle(item))}
                    description={clipOptionalProp(worktreeDescription(item))}
                    icon={item.kind === 'folder' ? 'folder' : 'branch'}
                    current={data.focusedWorkspaceId === item.id}
                    onPress={() => openWorkspace(item.id)}
                  />
                )
              })}
            </List>
          </Collapsible>
        </>
      ) : null}
    </Stack>
  )
}

export default function Panel() {
  const data = read(snapshot)
  const isLoading = read(loading)
  const err = read(errorText)
  const feedback = read(actionNotice)
  const tab = read(activeTab)
  const currentBot = read(selectedBot)
  const bots = read(filteredBots)
  const unassigned = read(filteredUnassigned)
  const preCatSessions = read(sessionsBeforeCategoryFilter)
  const sessions = read(filteredSessions)
  const inspected = read(inspectedSession)

  const totalUniqueRepos = data
    ? data.bots.reduce((sum, b) => sum + countUniqueRepos(b.projects), 0)
    : 0

  return (
    <Stack gap="md">
      <Row justify="between" align="center" wrap>
        <Row gap="xs" align="center" wrap>
          <Heading level={2}>Bot 项目看板</Heading>
          {data ? (
            <Badge tone="accent">
              {data.bots.length} Bot · {totalUniqueRepos} 项目 · {data.sessionStats.total} 会话
            </Badge>
          ) : null}
        </Row>
        <IconButton
          icon="refresh"
          label="刷新看板"
          tooltip="刷新 Bot、项目、Orca 与外部 Agent 会话列表"
          variant="ghost"
          size="sm"
          disabled={isLoading}
          onPress={refresh}
        />
      </Row>

      {err ? (
        <Text tone="danger" size="xs">
          操作提示：{clipProp(err, MAX_TEXT_CHARS)}
        </Text>
      ) : null}
      {feedback && !err ? (
        <Text tone="success" size="xs">
          {clipProp(feedback, MAX_TEXT_CHARS)}
        </Text>
      ) : null}
      {data?.note ? (
        <Text tone="warning" size="xs">
          {clipProp(data.note, MAX_TEXT_CHARS)}
        </Text>
      ) : null}

      {!data && isLoading ? (
        <Row gap="xs" align="center">
          <Spinner label="正在读取 Bot 项目与会话列表" />
          <Text muted size="sm">
            正在读取 Bot、项目与 Agent 会话...
          </Text>
        </Row>
      ) : null}

      {!data && !isLoading && err ? (
        <Row gap="xs" align="center">
          <Button size="xs" variant="solid" tone="accent" icon="refresh" onPress={refresh}>
            重试加载
          </Button>
        </Row>
      ) : null}

      {data ? (
        <Tabs
          label="看板模式"
          value={tab}
          onChange={(value) => {
            if (value === 'all' || value === 'sessions') {
              set(activeTab, value)
            } else {
              set(activeTab, 'current')
            }
          }}
        >
          <Tab value="current" label="当前 Bot" icon="bot">
            {tab === 'current' ? (
              currentBot ? (
                renderSingleBotView(data, currentBot)
              ) : (
                <EmptyState
                  icon="bot"
                  title="未发现 Bot"
                  description="创建 Bot 后即可在此自动切换对应看板。"
                />
              )
            ) : null}
          </Tab>
          <Tab value="sessions" label="会话分析" icon="activity">
            {tab === 'sessions'
              ? renderSessionsAnalysisView(data, currentBot, preCatSessions, sessions, inspected)
              : null}
          </Tab>
          <Tab value="all" label="全部 Bot" icon="layers">
            {tab === 'all' ? renderAllBotsView(data, currentBot, bots, unassigned) : null}
          </Tab>
        </Tabs>
      ) : null}

      {data ? (
        <Row justify="between" align="center">
          <Text muted size="xs">
            更新于 <RelativeTime at={data.updatedAt} />
          </Text>
          <Text muted size="xs">
            {data.source === 'cli+host' ? 'CLI + Host' : 'Host'}
            {data.externalDiscoveryEnabled ? ` · 外部 ${data.externalSessionCount}` : ''}
          </Text>
        </Row>
      ) : null}
    </Stack>
  )
}
