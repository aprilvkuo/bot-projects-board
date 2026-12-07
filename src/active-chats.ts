import type { ActiveChatState, ActiveChatSummary, BotChatStats, ChatStats } from './protocol'
import { isActiveWorkerState, type CliBotWorkRow } from './dag'
import { parseJsonSafe, type DagCliRunner } from './dag-collector'
import type { BotWorkerRecord } from './status-bar'

const BOT_CHATS_CACHE_TTL_MS = 15_000
const BOT_CHATS_TIMEOUT_MS = 3000
const AGENTS_LIST_TIMEOUT_MS = 2500

const WORKER_PROMPT_PATTERNS = [
  /you are working inside orca,\s*a multi-agent ide/i,
  /your task id is:\s*task_[a-z0-9_-]+/i,
  /--dispatch-id\s+ctx_[a-z0-9_-]+/i
]

export interface HostAgentListItem {
  terminalId?: string | null
  title?: string | null
  agent?: string | null
  state?: string | null
  stateStartedAt?: number | null
  sessionId?: string | null
  task?: { title?: string | null } | null
}

export interface HostWorkspaceLike {
  id: string
  kind: 'worktree' | 'folder'
  name: string
  project?: string | null
  path: string
  branch?: string | null
  hostId?: string | null
  status?: {
    state?: string | null
    unread?: boolean
    lastActivityAt?: number | null
  } | null
}

export interface CliAgentLike {
  paneKey?: string | null
  orcaSessionId?: string | null
  parentPaneKey?: string | null
  state?: string | null
  agentType?: string | null
  prompt?: string | null
  taskTitle?: string | null
  displayName?: string | null
  conversationName?: string | null
  stateStartedAt?: number | null
  activity?: {
    title?: string | null
    status?: string | null
  } | null
}

export interface CliWorktreeLike {
  worktreeId?: string | null
  repo?: string | null
  path?: string | null
  displayName?: string | null
  bot?: string | null
  botHome?: boolean | null
  status?: string | null
  agents?: CliAgentLike[] | null
}

export interface WorkspaceAgentsEntry {
  botId: string
  workspaceId: string
  agents: readonly HostAgentListItem[]
}

export interface ActiveChatCandidate {
  botId: string
  workspaceId: string
  sessionId: string | null
  terminalId: string | null
  title: string | null
  agent: string | null
  state: string
  stateStartedAt: number | null
  hasTask: boolean
  taskTitle: string | null
  prompt: string | null
  source: 'host' | 'cli'
}

interface BotChatCacheEntry {
  expiresAt: number
  titlesById: Map<string, string>
}

const botChatsCache = new Map<string, BotChatCacheEntry>()

export function clearActiveChatsCaches(): void {
  botChatsCache.clear()
}

export function emptyBotChatStats(): BotChatStats {
  return { running: 0, items: [] }
}

export function emptyChatStats(): ChatStats {
  return {
    running: 0,
    items: [],
    globalRunning: 0,
    globalItems: [],
    byBot: {}
  }
}

export function isBotHomeWorkspace(ws: HostWorkspaceLike, knownBotNames?: ReadonlySet<string>): boolean {
  if (ws.kind !== 'folder') return false
  if (ws.project === 'Bots') return true
  if (typeof ws.path === 'string' && (ws.path.includes('/.orca/bots/') || ws.path.includes('\\.orca\\bots\\'))) {
    return true
  }
  if (knownBotNames && ws.name && knownBotNames.has(ws.name.trim())) {
    return true
  }
  return false
}

function normalizeTextKey(raw: string | null | undefined): string {
  if (typeof raw !== 'string') return ''
  return raw
    .replace(/\s+/g, ' ')
    .trim()
    .toLowerCase()
}

function stripEllipsis(raw: string): string {
  return raw.replace(/(?:\.{3}|…)+\s*$/, '').trim()
}

function titlesMatch(aRaw: string | null | undefined, bRaw: string | null | undefined): boolean {
  const a = normalizeTextKey(aRaw)
  const b = normalizeTextKey(bRaw)
  if (!a || !b) return false
  if (a === b) return true
  const aTrim = stripEllipsis(a)
  const bTrim = stripEllipsis(b)
  if (!aTrim || !bTrim) return false
  if (aTrim === bTrim) return true
  // Tolerate truncation on either side (e.g. "任务：取消 ops.egguo.com..." vs full title)
  const minLen = Math.min(aTrim.length, bTrim.length)
  if (minLen >= 12) {
    if (a.startsWith(bTrim) || b.startsWith(aTrim)) return true
  }
  // Match same "Item <N>:" prefix
  const itemA = aTrim.match(/^item\s*#?(\d+)\s*[:：-]/)
  const itemB = bTrim.match(/^item\s*#?(\d+)\s*[:：-]/)
  if (itemA && itemB && itemA[1] === itemB[1]) return true
  return false
}

export function isWorkerPromptPreamble(prompt: string | null | undefined): boolean {
  if (typeof prompt !== 'string' || !prompt.trim()) return false
  return WORKER_PROMPT_PATTERNS.some((re) => re.test(prompt))
}

function normalizeActiveChatState(raw: string | null | undefined): ActiveChatState | null {
  const s = (raw || '').trim().toLowerCase()
  if (s === 'working' || s === 'running') return 'working'
  if (s === 'blocked' || s === 'permission') return 'blocked'
  if (s === 'waiting') return 'waiting'
  return null
}

function extractSessionIdFromPaneKey(paneKey: string | null | undefined): string | null {
  if (typeof paneKey !== 'string') return null
  const m = paneKey.match(/structured-agent-session-([0-9a-f-]{8,})/i)
  return m ? m[1] : null
}

interface WorkerMatchIndex {
  byBot: Map<string, CliBotWorkRow[]>
  all: CliBotWorkRow[]
  activeIds: Set<string>
  allIds: Set<string>
}

function buildWorkerMatchIndex(allWorkers: readonly BotWorkerRecord[]): WorkerMatchIndex {
  const byBot = new Map<string, CliBotWorkRow[]>()
  const all: CliBotWorkRow[] = []
  const activeIds = new Set<string>()
  const allIds = new Set<string>()

  for (const rec of allWorkers) {
    const w = rec?.worker
    if (!w || typeof w !== 'object') continue
    all.push(w)
    const botKey = normalizeTextKey(rec.botName)
    if (botKey) {
      if (!byBot.has(botKey)) byBot.set(botKey, [])
      byBot.get(botKey)!.push(w)
    }
    const active = isActiveWorkerState(w.state)
    const id = typeof w.id === 'string' ? w.id.trim() : ''
    const dispatchId = typeof w.dispatchId === 'string' ? w.dispatchId.trim() : ''
    if (id) {
      allIds.add(id)
      if (active) activeIds.add(id)
    }
    if (dispatchId) {
      allIds.add(dispatchId)
      if (active) activeIds.add(dispatchId)
    }
  }

  return { byBot, all, activeIds, allIds }
}

function idMatchesSet(value: string | null, ids: ReadonlySet<string>): boolean {
  if (!value) return false
  const trimmed = value.trim()
  if (!trimmed) return false
  if (ids.has(trimmed)) return true
  for (const id of ids) {
    if (id.length >= 8 && trimmed.includes(id)) return true
  }
  return false
}

/**
 * Strictly determines whether a candidate agent session represents a dispatched background Worker
 * (and therefore MUST NOT be double-counted as a running interactive Chat).
 */
export function isDispatchedWorkerCandidate(
  candidate: ActiveChatCandidate,
  workerIndex: WorkerMatchIndex
): boolean {
  // 1) Host API explicit task object (`agents.list` -> `task: { title }`)
  if (candidate.hasTask) return true
  // 2) CLI `worktree ps` explicit taskTitle
  if (candidate.taskTitle && candidate.taskTitle.trim().length > 0) return true
  // 3) Dispatched worker prompt preamble ("You are working inside Orca, a multi-agent IDE...")
  if (isWorkerPromptPreamble(candidate.prompt)) return true

  // 4) Exact ID / terminal / paneKey match against known workers from `orca bot work list`
  if (
    idMatchesSet(candidate.sessionId, workerIndex.allIds) ||
    idMatchesSet(candidate.terminalId, workerIndex.allIds)
  ) {
    return true
  }

  // 5) Title match against active workers (and exact title match against same-bot workers).
  //    CRITICAL: Never compare against `worker.source.title` — that's the coordinator chat!
  if (candidate.title && candidate.title.trim()) {
    const botKey = normalizeTextKey(candidate.botId)
    const scopedWorkers = (botKey && workerIndex.byBot.get(botKey)) || workerIndex.all
    for (const w of scopedWorkers) {
      if (!w.title) continue
      if (isActiveWorkerState(w.state)) {
        if (titlesMatch(candidate.title, w.title)) return true
      } else {
        // For non-active rows (e.g. just-settled worker while agent state catches up), require exact normalized title
        if (normalizeTextKey(candidate.title) === normalizeTextKey(w.title)) return true
      }
    }
    // Also check global active workers if bot attribution differed (e.g., worktree worker)
    if (scopedWorkers !== workerIndex.all) {
      for (const w of workerIndex.all) {
        if (isActiveWorkerState(w.state) && w.title && titlesMatch(candidate.title, w.title)) {
          return true
        }
      }
    }
  }

  return false
}

function cleanChatTitle(
  rawTitle: string | null | undefined,
  botId: string,
  sessionId: string | null,
  chatTitlesByBot?: ReadonlyMap<string, ReadonlyMap<string, string>>
): string {
  // Prefer authoritative chat tab title from `orca bot chats` when available
  if (sessionId && chatTitlesByBot) {
    const botMap = chatTitlesByBot.get(botId)
    const fromChats = botMap?.get(sessionId)
    if (fromChats && fromChats.trim()) {
      return fromChats.trim()
    }
  }
  if (typeof rawTitle === 'string' && rawTitle.trim()) {
    return rawTitle.replace(/\s+/g, ' ').trim()
  }
  return '未命名对话'
}

function isGenericTitle(title: string | null | undefined, botId: string): boolean {
  if (!title || !title.trim()) return true
  const norm = normalizeTextKey(title)
  if (!norm || norm === '未命名对话' || norm === 'agent' || norm === 'chat') return true
  if (norm === normalizeTextKey(botId)) return true
  return false
}

/**
 * Pure extraction & deduplication engine combining Host `agents.list` results and optional
 * CLI `worktree ps` rows against `orca bot work list` (`allWorkers`).
 */
export function extractActiveChatsFromSources(input: {
  hostAgents?: readonly WorkspaceAgentsEntry[]
  cliWorktrees?: readonly CliWorktreeLike[]
  allWorkers?: readonly BotWorkerRecord[]
  chatTitlesByBot?: ReadonlyMap<string, ReadonlyMap<string, string>>
  knownBotNames?: readonly string[]
}): ChatStats {
  const workerIndex = buildWorkerMatchIndex(input.allWorkers ?? [])
  const candidates: ActiveChatCandidate[] = []

  // Track authoritative non-active states from live Host `agents.list` so stale CLI cache never ghosts
  const hostNonActiveBySession = new Set<string>()
  const hostNonActiveByTerminal = new Set<string>()

  // 1) Ingest Host API `agents.list({ workspaceId })`
  for (const entry of input.hostAgents ?? []) {
    const botId = (entry.botId || '').trim() || 'workspace'
    const workspaceId = (entry.workspaceId || '').trim()
    if (!workspaceId) continue
    for (const a of entry.agents ?? []) {
      if (!a || typeof a !== 'object') continue
      const sessionId = typeof a.sessionId === 'string' && a.sessionId.trim() ? a.sessionId.trim() : null
      const terminalId =
        typeof a.terminalId === 'string' && a.terminalId.trim() ? a.terminalId.trim() : null
      const rawState = typeof a.state === 'string' ? a.state.trim().toLowerCase() : ''
      const normalized = normalizeActiveChatState(rawState)
      if (!normalized) {
        if (sessionId) hostNonActiveBySession.add(sessionId)
        if (terminalId) hostNonActiveByTerminal.add(terminalId)
        continue
      }
      const taskTitle =
        a.task && typeof a.task === 'object' && typeof a.task.title === 'string' && a.task.title.trim()
          ? a.task.title.trim()
          : null
      const hasTask = Boolean(a.task && typeof a.task === 'object')
      const title = typeof a.title === 'string' && a.title.trim() ? a.title.trim() : taskTitle
      const agent = typeof a.agent === 'string' && a.agent.trim() ? a.agent.trim() : null
      const stateStartedAt =
        typeof a.stateStartedAt === 'number' && Number.isFinite(a.stateStartedAt) && a.stateStartedAt > 0
          ? a.stateStartedAt
          : null
      candidates.push({
        botId,
        workspaceId,
        sessionId,
        terminalId,
        title,
        agent,
        state: normalized,
        stateStartedAt,
        hasTask,
        taskTitle,
        prompt: null,
        source: 'host'
      })
    }
  }

  // 2) Ingest CLI `worktree ps` top-level agents (fills in structured bot chats & fallback when host API unavailable)
  for (const wt of input.cliWorktrees ?? []) {
    if (!wt || typeof wt !== 'object') continue
    const workspaceId = (typeof wt.worktreeId === 'string' ? wt.worktreeId.trim() : '') || ''
    if (!workspaceId) continue
    const botId =
      (typeof wt.bot === 'string' && wt.bot.trim()) ||
      (wt.botHome && typeof wt.displayName === 'string' && wt.displayName.trim()) ||
      (typeof wt.repo === 'string' && wt.repo.trim()) ||
      (typeof wt.displayName === 'string' && wt.displayName.trim()) ||
      'workspace'

    for (const row of wt.agents ?? []) {
      if (!row || typeof row !== 'object') continue
      // Ignore child subagents — only top-level chat sessions
      if (row.parentPaneKey) continue
      const normalized = normalizeActiveChatState(row.state)
      if (!normalized) continue

      const paneKey = typeof row.paneKey === 'string' && row.paneKey.trim() ? row.paneKey.trim() : null
      const sessionId =
        (typeof row.orcaSessionId === 'string' && row.orcaSessionId.trim()) ||
        extractSessionIdFromPaneKey(paneKey) ||
        null

      // If live Host `agents.list` explicitly reported this session as done/idle, skip stale CLI row
      if (
        (sessionId && hostNonActiveBySession.has(sessionId)) ||
        (paneKey && hostNonActiveByTerminal.has(paneKey))
      ) {
        continue
      }

      const taskTitle =
        typeof row.taskTitle === 'string' && row.taskTitle.trim() ? row.taskTitle.trim() : null
      const activityTitle =
        row.activity && typeof row.activity.title === 'string' && row.activity.title.trim()
          ? row.activity.title.trim()
          : null
      const displayName =
        typeof row.displayName === 'string' && row.displayName.trim() ? row.displayName.trim() : null
      const prompt = typeof row.prompt === 'string' && row.prompt.trim() ? row.prompt.trim() : null
      const title =
        taskTitle ||
        activityTitle ||
        displayName ||
        (prompt ? prompt.replace(/\s+/g, ' ').slice(0, 60) : null)
      const agent = typeof row.agentType === 'string' && row.agentType.trim() ? row.agentType.trim() : null
      const stateStartedAt =
        typeof row.stateStartedAt === 'number' && Number.isFinite(row.stateStartedAt) && row.stateStartedAt > 0
          ? row.stateStartedAt
          : null

      candidates.push({
        botId,
        workspaceId,
        sessionId,
        terminalId: paneKey,
        title,
        agent,
        state: normalized,
        stateStartedAt,
        hasTask: Boolean(taskTitle),
        taskTitle,
        prompt,
        source: 'cli'
      })
    }
  }

  // 3) Deduplicate across Host + CLI sources (preserving worker signals from either source!)
  const merged: Array<ActiveChatCandidate & { isWorker: boolean }> = []
  const bySessionIdx = new Map<string, number>()
  const byTerminalIdx = new Map<string, number>()
  const byScopeTitleIdx = new Map<string, number>()

  for (const cand of candidates) {
    const isWorker = isDispatchedWorkerCandidate(cand, workerIndex)
    const scopeTitleKey =
      cand.title && !isGenericTitle(cand.title, cand.botId)
        ? `${normalizeTextKey(cand.botId)}::${cand.workspaceId}::${normalizeTextKey(cand.title)}`
        : ''

    let existingIdx: number | undefined
    if (cand.sessionId && bySessionIdx.has(cand.sessionId)) {
      existingIdx = bySessionIdx.get(cand.sessionId)
    } else if (cand.terminalId && byTerminalIdx.has(cand.terminalId)) {
      existingIdx = byTerminalIdx.get(cand.terminalId)
    } else if (scopeTitleKey && byScopeTitleIdx.has(scopeTitleKey)) {
      existingIdx = byScopeTitleIdx.get(scopeTitleKey)
    }

    if (existingIdx !== undefined) {
      const prev = merged[existingIdx]
      prev.isWorker = prev.isWorker || isWorker
      prev.hasTask = prev.hasTask || cand.hasTask
      if (!prev.taskTitle && cand.taskTitle) prev.taskTitle = cand.taskTitle
      if (!prev.prompt && cand.prompt) prev.prompt = cand.prompt
      if (!prev.sessionId && cand.sessionId) prev.sessionId = cand.sessionId
      if (!prev.terminalId && cand.terminalId) prev.terminalId = cand.terminalId
      if (!prev.agent && cand.agent) prev.agent = cand.agent
      if (!prev.stateStartedAt && cand.stateStartedAt) prev.stateStartedAt = cand.stateStartedAt
      // Prefer a non-generic title (e.g. CLI activity.title when Host title was null/botName)
      if (isGenericTitle(prev.title, prev.botId) && cand.title && !isGenericTitle(cand.title, cand.botId)) {
        prev.title = cand.title
      }
      if (prev.sessionId) bySessionIdx.set(prev.sessionId, existingIdx)
      if (prev.terminalId) byTerminalIdx.set(prev.terminalId, existingIdx)
    } else {
      const idx = merged.length
      merged.push({ ...cand, isWorker })
      if (cand.sessionId) bySessionIdx.set(cand.sessionId, idx)
      if (cand.terminalId) byTerminalIdx.set(cand.terminalId, idx)
      if (scopeTitleKey) byScopeTitleIdx.set(scopeTitleKey, idx)
    }
  }

  // 4) Filter out dispatched workers and keep actively running (`state === 'working'`) chats
  const runningItems: ActiveChatSummary[] = []
  for (const item of merged) {
    if (item.isWorker) continue
    if (item.state !== 'working') continue
    runningItems.push({
      botId: item.botId,
      workspaceId: item.workspaceId,
      sessionId: item.sessionId,
      terminalId: item.terminalId,
      title: cleanChatTitle(item.title, item.botId, item.sessionId, input.chatTitlesByBot),
      agent: item.agent,
      state: 'working',
      stateStartedAt: item.stateStartedAt
    })
  }

  // Deterministic ordering: newest started first, then botId, then title
  runningItems.sort((a, b) => {
    const tDiff = (b.stateStartedAt ?? 0) - (a.stateStartedAt ?? 0)
    if (tDiff !== 0) return tDiff
    const botCmp = a.botId.localeCompare(b.botId)
    if (botCmp !== 0) return botCmp
    return a.title.localeCompare(b.title)
  })

  // 5) Aggregate per-bot stats
  const byBot: Record<string, BotChatStats> = {}
  for (const name of input.knownBotNames ?? []) {
    const trimmed = name.trim()
    if (trimmed && !byBot[trimmed]) {
      byBot[trimmed] = emptyBotChatStats()
    }
  }
  for (const chat of runningItems) {
    if (!byBot[chat.botId]) {
      byBot[chat.botId] = emptyBotChatStats()
    }
    byBot[chat.botId].items.push(chat)
    byBot[chat.botId].running = byBot[chat.botId].items.length
  }

  return {
    running: runningItems.length,
    items: runningItems,
    globalRunning: runningItems.length,
    globalItems: runningItems,
    byBot
  }
}

/**
 * Produces a bot-scoped ChatStats view while preserving globalRunning, globalItems, and byBot.
 */
export function scopeChatStatsForBot(
  globalStats: ChatStats | null | undefined,
  selectedBot: string
): ChatStats {
  const base = globalStats ?? emptyChatStats()
  const globalItems = Array.isArray(base.globalItems) ? base.globalItems : base.items || []
  const globalRunning =
    typeof base.globalRunning === 'number' ? base.globalRunning : globalItems.length
  const byBot = base.byBot ?? {}

  if (!selectedBot || selectedBot === 'all') {
    return {
      running: globalRunning,
      items: globalItems,
      globalRunning,
      globalItems,
      byBot
    }
  }

  const scoped = byBot[selectedBot]
  const scopedItems = scoped ? scoped.items : globalItems.filter((c) => c.botId === selectedBot)
  return {
    running: scopedItems.length,
    items: scopedItems,
    globalRunning,
    globalItems,
    byBot
  }
}

async function withSoftTimeout<T>(promise: Promise<T>, ms: number, fallback: T): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | null = null
  try {
    return await Promise.race([
      promise,
      new Promise<T>((resolve) => {
        timer = setTimeout(() => resolve(fallback), ms)
      })
    ])
  } finally {
    if (timer) clearTimeout(timer)
  }
}

export async function queryBotChatTitles(opts: {
  orcaBin: string
  botName: string
  env: NodeJS.ProcessEnv
  runner: DagCliRunner
  force?: boolean
}): Promise<Map<string, string>> {
  const cacheKey = `${opts.orcaBin}::${opts.botName}`
  const cached = !opts.force ? botChatsCache.get(cacheKey) : undefined
  if (cached && cached.expiresAt > Date.now()) {
    return cached.titlesById
  }

  const titlesById = new Map<string, string>()
  try {
    const { stdout } = await opts.runner(
      opts.orcaBin,
      ['bot', 'chats', '--bot', opts.botName, '--json'],
      { timeout: BOT_CHATS_TIMEOUT_MS, maxBuffer: 4 * 1024 * 1024, env: opts.env }
    )
    const parsed = parseJsonSafe(stdout)
    const result = parsed?.result as
      | { chats?: Array<{ id?: string | null; title?: string | null }> }
      | undefined
    const chats = Array.isArray(result?.chats) ? result.chats : []
    for (const c of chats) {
      const id = typeof c?.id === 'string' ? c.id.trim() : ''
      const title = typeof c?.title === 'string' ? c.title.trim() : ''
      if (id && title) {
        titlesById.set(id, title)
      }
    }
    if (parsed && parsed.ok !== false) {
      botChatsCache.set(cacheKey, {
        expiresAt: Date.now() + BOT_CHATS_CACHE_TTL_MS,
        titlesById
      })
    }
  } catch {
    // Non-fatal: single bot chat list failure never breaks active-chat refresh
  }
  return titlesById
}

export interface HostApiForActiveChats {
  call: (method: string, params?: Record<string, unknown>) => Promise<unknown>
  has?: (method: string) => boolean
}

/**
 * Collects live running chats across discovered Bot workspaces and active Orca workspaces,
 * strictly deduplicating against dispatched Workers (`allWorkers`).
 * Single-workspace / single-bot failures are isolated and never crash the caller.
 */
export async function collectActiveChats(opts: {
  host?: HostApiForActiveChats | null
  hostWorkspaces: readonly HostWorkspaceLike[]
  cliWorktrees?: readonly CliWorktreeLike[]
  allWorkers: readonly BotWorkerRecord[]
  knownBotNames?: readonly string[]
  workspaceBotMap?: ReadonlyMap<string, string>
  orcaBin?: string
  env?: NodeJS.ProcessEnv
  runner?: DagCliRunner
  force?: boolean
}): Promise<ChatStats> {
  const knownBotSet = new Set<string>()
  for (const name of opts.knownBotNames ?? []) {
    const t = name.trim()
    if (t) knownBotSet.add(t)
  }
  for (const rec of opts.allWorkers) {
    if (rec?.botName?.trim()) knownBotSet.add(rec.botName.trim())
  }

  // Build target workspaces to query via Host `agents.list({ workspaceId })`:
  // all Bot home workspaces + any workspace whose status is currently active/working/permission
  const targetWorkspaces: Array<{ workspaceId: string; botId: string }> = []
  const seenWs = new Set<string>()

  for (const ws of opts.hostWorkspaces) {
    if (!ws || !ws.id || seenWs.has(ws.id)) continue
    const isHome = isBotHomeWorkspace(ws, knownBotSet)
    const st = (ws.status?.state || '').toLowerCase()
    const isActiveWs = st === 'working' || st === 'permission' || st === 'active'
    if (!isHome && !isActiveWs) continue

    seenWs.add(ws.id)
    const botId = isHome
      ? ws.name.trim()
      : opts.workspaceBotMap?.get(ws.id) || ws.project?.trim() || ws.name.trim() || 'workspace'
    targetWorkspaces.push({ workspaceId: ws.id, botId })
    if (isHome && ws.name.trim()) knownBotSet.add(ws.name.trim())
  }

  const hostAgents: WorkspaceAgentsEntry[] = []
  const canCallAgentsList =
    Boolean(opts.host && typeof opts.host.call === 'function') &&
    (!opts.host?.has || opts.host.has('agents.list'))

  if (canCallAgentsList && targetWorkspaces.length > 0) {
    const perWs = await Promise.all(
      targetWorkspaces.map(async (target) => {
        try {
          const raw = (await withSoftTimeout(
            opts.host!.call('agents.list', { workspaceId: target.workspaceId }),
            AGENTS_LIST_TIMEOUT_MS,
            null
          )) as { agents?: HostAgentListItem[] } | null
          const agents = Array.isArray(raw?.agents) ? raw.agents : []
          return {
            botId: target.botId,
            workspaceId: target.workspaceId,
            agents
          }
        } catch {
          // Single workspace failure must never break overall refresh
          return {
            botId: target.botId,
            workspaceId: target.workspaceId,
            agents: [] as HostAgentListItem[]
          }
        }
      })
    )
    hostAgents.push(...perWs)
  }

  // First pass without chat title lookup so we only query `orca bot chats` for bots that
  // actually have a running chat with a missing/generic title (or to resolve exact tab name).
  const initialStats = extractActiveChatsFromSources({
    hostAgents,
    cliWorktrees: opts.cliWorktrees,
    allWorkers: opts.allWorkers,
    knownBotNames: [...knownBotSet]
  })

  if (initialStats.running === 0 || !opts.orcaBin || !opts.runner || !opts.env) {
    return initialStats
  }

  // Enrich titles from `orca bot chats --bot <name> --json` for bots that have running chats
  // with a sessionId so we always display the exact Orca chat tab title (cached 15s, isolated per bot).
  const botsNeedingTitles = new Set<string>()
  for (const chat of initialStats.items) {
    if (chat.sessionId && knownBotSet.has(chat.botId)) {
      botsNeedingTitles.add(chat.botId)
    }
  }
  if (botsNeedingTitles.size === 0) {
    return initialStats
  }

  const chatTitlesByBot = new Map<string, Map<string, string>>()
  await Promise.all(
    [...botsNeedingTitles].map(async (botName) => {
      const titles = await queryBotChatTitles({
        orcaBin: opts.orcaBin!,
        botName,
        env: opts.env!,
        runner: opts.runner!,
        force: opts.force
      })
      if (titles.size > 0) {
        chatTitlesByBot.set(botName, titles)
      }
    })
  )

  if (chatTitlesByBot.size === 0) {
    return initialStats
  }

  return extractActiveChatsFromSources({
    hostAgents,
    cliWorktrees: opts.cliWorktrees,
    allWorkers: opts.allWorkers,
    chatTitlesByBot,
    knownBotNames: [...knownBotSet]
  })
}
