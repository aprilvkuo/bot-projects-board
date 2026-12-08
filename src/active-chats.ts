import type { ActiveChatState, ActiveChatSummary, BotChatStats, ChatStats } from './protocol'
import { isActiveWorkerState, type CliBotWorkRow } from './dag'
import {
  normalizeEnvironmentSelector,
  parseJsonSafe,
  withEnvironmentArgs,
  type DagCliRunner
} from './dag-collector'
import type { BotWorkerRecord } from './status-bar'

const BOT_CHATS_CACHE_TTL_MS = 15_000
const BOT_CHATS_TIMEOUT_MS = 3000
const REMOTE_BOT_CHATS_TIMEOUT_MS = 7000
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
  workingMode?: string | null
  parentPaneKey?: string | null
  address?: string | null
  orcaSessionId?: string | null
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
  address?: string | null
  orcaSessionId?: string | null
  parentPaneKey?: string | null
  state?: string | null
  workingMode?: string | null
  agentType?: string | null
  prompt?: string | null
  taskTitle?: string | null
  displayName?: string | null
  conversationName?: string | null
  stateStartedAt?: number | null
  children?: CliAgentLike[] | null
  mainAgent?: {
    state?: string | null
  } | null
  activity?: {
    title?: string | null
    status?: string | null
    childOf?: string | null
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
  paneKey?: string | null
  address?: string | null
  orcaSessionId?: string | null
  parentPaneKey?: string | null
  workingMode?: string | null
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

const UUID_GLOBAL_RE = /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/gi
const STRUCTURED_SESSION_PREFIX = 'structured-agent-session-'
const ORCA_SESSION_PREFIX = 'orca_session_id:'

export interface CanonicalIdFields {
  sessionId?: string | null
  terminalId?: string | null
  paneKey?: string | null
  address?: string | null
  orcaSessionId?: string | null
}

/**
 * Extracts all canonical session/pane identifiers (full IDs, prefix-stripped IDs,
 * structured-agent-session segments, and bare UUIDs) so Host `agents.list` and CLI
 * `worktree ps` entries for the same chat strictly deduplicate across format differences.
 */
export function extractCanonicalIds(fields: CanonicalIdFields): Set<string> {
  const ids = new Set<string>()
  const rawValues = [
    fields.orcaSessionId,
    fields.sessionId,
    fields.address,
    fields.paneKey,
    fields.terminalId
  ]

  for (const rawVal of rawValues) {
    if (typeof rawVal !== 'string') continue
    const trimmed = rawVal.trim()
    if (!trimmed) continue
    const lower = trimmed.toLowerCase()
    ids.add(lower)

    if (lower.startsWith(ORCA_SESSION_PREFIX)) {
      const rest = lower.slice(ORCA_SESSION_PREFIX.length).trim()
      if (rest) ids.add(rest)
    }

    if (lower.startsWith(STRUCTURED_SESSION_PREFIX)) {
      const rest = lower.slice(STRUCTURED_SESSION_PREFIX.length).trim()
      if (rest) {
        ids.add(rest)
        const parts = rest.split(':')
        for (const p of parts) {
          const seg = p.trim()
          if (seg.length >= 6) ids.add(seg)
        }
      }
    }

    const uuids = lower.match(UUID_GLOBAL_RE)
    if (uuids) {
      for (const u of uuids) {
        ids.add(u)
      }
    }
  }

  return ids
}

function stripSessionPrefix(raw: string | null | undefined): string | null {
  if (typeof raw !== 'string') return null
  const trimmed = raw.trim()
  if (!trimmed) return null
  if (trimmed.toLowerCase().startsWith(ORCA_SESSION_PREFIX)) {
    const rest = trimmed.slice(ORCA_SESSION_PREFIX.length).trim()
    return rest || null
  }
  if (trimmed.toLowerCase().startsWith(STRUCTURED_SESSION_PREFIX)) {
    const rest = trimmed.slice(STRUCTURED_SESSION_PREFIX.length).trim()
    const first = rest.split(':')[0]?.trim()
    return first || null
  }
  return trimmed
}

function extractPrimarySessionId(fields: CanonicalIdFields): string | null {
  const fromOrca = stripSessionPrefix(fields.orcaSessionId)
  if (fromOrca) return fromOrca

  const fromAddress = stripSessionPrefix(fields.address)
  if (fromAddress) return fromAddress

  for (const candidate of [fields.paneKey, fields.terminalId, fields.sessionId]) {
    if (typeof candidate === 'string' && candidate.trim().toLowerCase().startsWith(STRUCTURED_SESSION_PREFIX)) {
      const extracted = stripSessionPrefix(candidate)
      if (extracted) return extracted
    }
  }

  return stripSessionPrefix(fields.sessionId)
}

function hasAnyCanonicalId(ids: ReadonlySet<string>, target: ReadonlySet<string>): boolean {
  if (ids.size === 0 || target.size === 0) return false
  for (const id of ids) {
    if (target.has(id)) return true
  }
  return false
}

function isMonitoringMode(value: string | null | undefined): boolean {
  return typeof value === 'string' && value.trim().toLowerCase() === 'monitoring'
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
  const m = paneKey.match(/structured-agent-session-([^:\s]+)/i)
  return m && m[1].length >= 6 ? m[1] : null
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
      allIds.add(id.toLowerCase())
      if (active) {
        activeIds.add(id)
        activeIds.add(id.toLowerCase())
      }
    }
    if (dispatchId) {
      allIds.add(dispatchId)
      allIds.add(dispatchId.toLowerCase())
      if (active) {
        activeIds.add(dispatchId)
        activeIds.add(dispatchId.toLowerCase())
      }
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

  // 3.5) Child Worker spawned from a parent chat (`parentPaneKey != null`)
  if (candidate.parentPaneKey && candidate.parentPaneKey.trim().length > 0) return true

  // 4) Exact / canonical ID / terminal / paneKey match against known workers from `orca bot work list`
  if (
    idMatchesSet(candidate.sessionId, workerIndex.allIds) ||
    idMatchesSet(candidate.terminalId, workerIndex.allIds)
  ) {
    return true
  }
  const candIds = extractCanonicalIds(candidate)
  if (hasAnyCanonicalId(candIds, workerIndex.allIds)) {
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
  chatTitlesByBot?: ReadonlyMap<string, ReadonlyMap<string, string>>,
  canonicalIds?: ReadonlySet<string>
): string {
  // Prefer authoritative chat tab title from `orca bot chats` when available
  if (chatTitlesByBot) {
    const botMap = chatTitlesByBot.get(botId)
    if (botMap) {
      if (sessionId) {
        const fromChats = botMap.get(sessionId) ?? botMap.get(sessionId.toLowerCase())
        if (fromChats && fromChats.trim()) {
          return fromChats.trim()
        }
      }
      if (canonicalIds) {
        for (const cid of canonicalIds) {
          const fromChats = botMap.get(cid)
          if (fromChats && fromChats.trim()) {
            return fromChats.trim()
          }
        }
      }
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

function normalizeAgentKey(agent: string | null | undefined): string {
  const raw = (agent || '').trim().toLowerCase()
  if (!raw) return ''
  if (raw === 'claude-code' || raw === 'claude_code') return 'claude'
  if (raw === 'agy') return 'antigravity'
  return raw
}

function buildStateFingerprint(
  workspaceId: string,
  agent: string | null | undefined,
  stateStartedAt: number | null | undefined
): string {
  if (
    !workspaceId ||
    typeof stateStartedAt !== 'number' ||
    !Number.isFinite(stateStartedAt) ||
    stateStartedAt <= 0
  ) {
    return ''
  }
  return `${workspaceId}::${normalizeAgentKey(agent)}::${Math.trunc(stateStartedAt)}`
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
  const hostNonActiveIds = new Set<string>()
  // Track workspaces covered by CLI `worktree ps` plus authoritative monitoring / child-worker
  // canonical IDs AND (workspaceId, agent, stateStartedAt) fingerprints.
  // NOTE: Orca's Host `agents.list` reports structured bot chats with `terminalId: null`, `title: null`,
  // and provider resume `sessionId` (different from `orcaSessionId`), while sharing exact `stateStartedAt`.
  const cliCoveredWorkspaces = new Set<string>()
  const cliMonitoringIds = new Set<string>()
  const cliSubagentIds = new Set<string>()
  const cliMonitoringFingerprints = new Set<string>()
  const cliSubagentFingerprints = new Set<string>()

  const markCliChildrenRecursive = (
    workspaceId: string,
    children: readonly CliAgentLike[] | null | undefined
  ): void => {
    if (!Array.isArray(children)) return
    for (const child of children) {
      if (!child || typeof child !== 'object') continue
      for (const cid of extractCanonicalIds({
        orcaSessionId: child.orcaSessionId,
        address: child.address,
        paneKey: child.paneKey
      })) {
        cliSubagentIds.add(cid)
      }
      const fp = buildStateFingerprint(workspaceId, child.agentType, child.stateStartedAt)
      if (fp) cliSubagentFingerprints.add(fp)
      if (child.children) markCliChildrenRecursive(workspaceId, child.children)
    }
  }

  // 1) Ingest Host API `agents.list({ workspaceId })`
  for (const entry of input.hostAgents ?? []) {
    const botId = (entry.botId || '').trim() || 'workspace'
    const workspaceId = (entry.workspaceId || '').trim()
    if (!workspaceId) continue
    for (const a of entry.agents ?? []) {
      if (!a || typeof a !== 'object') continue
      const rawSessionId = typeof a.sessionId === 'string' && a.sessionId.trim() ? a.sessionId.trim() : null
      const terminalId =
        typeof a.terminalId === 'string' && a.terminalId.trim() ? a.terminalId.trim() : null
      const address = typeof a.address === 'string' && a.address.trim() ? a.address.trim() : null
      const orcaSessionId =
        typeof a.orcaSessionId === 'string' && a.orcaSessionId.trim() ? a.orcaSessionId.trim() : null
      const parentPaneKey =
        typeof a.parentPaneKey === 'string' && a.parentPaneKey.trim() ? a.parentPaneKey.trim() : null
      const workingMode =
        typeof a.workingMode === 'string' && a.workingMode.trim() ? a.workingMode.trim() : null
      const hostCanonIds = extractCanonicalIds({
        sessionId: rawSessionId,
        terminalId,
        address,
        orcaSessionId
      })
      const sessionId =
        extractPrimarySessionId({
          orcaSessionId,
          address,
          terminalId,
          sessionId: rawSessionId
        }) || rawSessionId
      const rawState = typeof a.state === 'string' ? a.state.trim().toLowerCase() : ''
      const normalized = normalizeActiveChatState(rawState)
      if (!normalized) {
        for (const cid of hostCanonIds) hostNonActiveIds.add(cid)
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
        paneKey: terminalId,
        address,
        orcaSessionId,
        parentPaneKey,
        workingMode,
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
    cliCoveredWorkspaces.add(workspaceId)
    const botId =
      (typeof wt.bot === 'string' && wt.bot.trim()) ||
      (wt.botHome && typeof wt.displayName === 'string' && wt.displayName.trim()) ||
      (typeof wt.repo === 'string' && wt.repo.trim()) ||
      (typeof wt.displayName === 'string' && wt.displayName.trim()) ||
      'workspace'

    for (const row of wt.agents ?? []) {
      if (!row || typeof row !== 'object') continue
      if (row.children) markCliChildrenRecursive(workspaceId, row.children)

      const paneKey = typeof row.paneKey === 'string' && row.paneKey.trim() ? row.paneKey.trim() : null
      const address = typeof row.address === 'string' && row.address.trim() ? row.address.trim() : null
      const orcaSessionId =
        typeof row.orcaSessionId === 'string' && row.orcaSessionId.trim() ? row.orcaSessionId.trim() : null
      const parentPaneKey =
        (typeof row.parentPaneKey === 'string' && row.parentPaneKey.trim() ? row.parentPaneKey.trim() : null) ||
        (typeof row.activity?.childOf === 'string' && row.activity.childOf.trim()
          ? row.activity.childOf.trim()
          : null)
      const workingMode =
        (typeof row.workingMode === 'string' && row.workingMode.trim() ? row.workingMode.trim() : null) ||
        (isMonitoringMode(row.activity?.status) ? 'monitoring' : null)
      const agent = typeof row.agentType === 'string' && row.agentType.trim() ? row.agentType.trim() : null
      const stateStartedAt =
        typeof row.stateStartedAt === 'number' && Number.isFinite(row.stateStartedAt) && row.stateStartedAt > 0
          ? row.stateStartedAt
          : null
      const cliFingerprint = buildStateFingerprint(workspaceId, agent, stateStartedAt)

      const cliCanonIds = extractCanonicalIds({
        orcaSessionId,
        address,
        paneKey
      })

      // Record child workers (`parentPaneKey != null`) across sources so Host cannot re-admit them as chats
      if (parentPaneKey) {
        for (const cid of cliCanonIds) cliSubagentIds.add(cid)
        if (cliFingerprint) cliSubagentFingerprints.add(cliFingerprint)
        continue
      }

      // Record `workingMode === "monitoring"` coordinator sessions across sources so Host cannot re-admit them
      if (isMonitoringMode(workingMode)) {
        for (const cid of cliCanonIds) cliMonitoringIds.add(cid)
        if (cliFingerprint) cliMonitoringFingerprints.add(cliFingerprint)
      }

      const normalized = normalizeActiveChatState(row.state)
      if (!normalized) continue

      const sessionId =
        extractPrimarySessionId({
          orcaSessionId,
          address,
          paneKey
        }) ||
        extractSessionIdFromPaneKey(paneKey) ||
        null

      // If live Host `agents.list` explicitly reported this session as done/idle, skip stale CLI row
      if (hasAnyCanonicalId(cliCanonIds, hostNonActiveIds)) {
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

      candidates.push({
        botId,
        workspaceId,
        sessionId,
        terminalId: paneKey,
        paneKey,
        address,
        orcaSessionId,
        parentPaneKey: null,
        workingMode,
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

  // 3) Deduplicate across Host + CLI sources via canonical IDs, state fingerprint, or scope+title
  interface MergedChatEntry extends ActiveChatCandidate {
    canonicalIds: Set<string>
    fingerprint: string
    seenCli: boolean
    isWorker: boolean
    isMonitoring: boolean
    isChildWorker: boolean
  }
  const merged: MergedChatEntry[] = []
  const byCanonicalIdIdx = new Map<string, number>()
  const byFingerprintIdx = new Map<string, number>()
  const byScopeTitleIdx = new Map<string, number>()

  for (const cand of candidates) {
    const candIds = extractCanonicalIds(cand)
    const fingerprint = buildStateFingerprint(cand.workspaceId, cand.agent, cand.stateStartedAt)
    const isWorker = isDispatchedWorkerCandidate(cand, workerIndex)
    const isMonitoring =
      isMonitoringMode(cand.workingMode) ||
      hasAnyCanonicalId(candIds, cliMonitoringIds) ||
      Boolean(fingerprint && cliMonitoringFingerprints.has(fingerprint))
    const isChildWorker =
      Boolean(cand.parentPaneKey && cand.parentPaneKey.trim()) ||
      hasAnyCanonicalId(candIds, cliSubagentIds) ||
      Boolean(fingerprint && cliSubagentFingerprints.has(fingerprint))
    const scopeTitleKey =
      cand.title && !isGenericTitle(cand.title, cand.botId)
        ? `${normalizeTextKey(cand.botId)}::${cand.workspaceId}::${normalizeTextKey(cand.title)}`
        : ''

    let existingIdx: number | undefined
    for (const cid of candIds) {
      if (byCanonicalIdIdx.has(cid)) {
        existingIdx = byCanonicalIdIdx.get(cid)
        break
      }
    }
    if (existingIdx === undefined && fingerprint && byFingerprintIdx.has(fingerprint)) {
      existingIdx = byFingerprintIdx.get(fingerprint)
    }
    if (existingIdx === undefined && scopeTitleKey && byScopeTitleIdx.has(scopeTitleKey)) {
      existingIdx = byScopeTitleIdx.get(scopeTitleKey)
    }

    if (existingIdx !== undefined) {
      const prev = merged[existingIdx]
      prev.seenCli = prev.seenCli || cand.source === 'cli'
      prev.isWorker = prev.isWorker || isWorker
      prev.isMonitoring = prev.isMonitoring || isMonitoring
      prev.isChildWorker = prev.isChildWorker || isChildWorker
      prev.hasTask = prev.hasTask || cand.hasTask
      if (!prev.workingMode && cand.workingMode) prev.workingMode = cand.workingMode
      if (isMonitoringMode(cand.workingMode)) prev.workingMode = 'monitoring'
      if (!prev.parentPaneKey && cand.parentPaneKey) prev.parentPaneKey = cand.parentPaneKey
      if (!prev.taskTitle && cand.taskTitle) prev.taskTitle = cand.taskTitle
      if (!prev.prompt && cand.prompt) prev.prompt = cand.prompt
      if (!prev.orcaSessionId && cand.orcaSessionId) prev.orcaSessionId = cand.orcaSessionId
      if (!prev.address && cand.address) prev.address = cand.address
      if (!prev.paneKey && cand.paneKey) prev.paneKey = cand.paneKey
      if (!prev.terminalId && cand.terminalId) prev.terminalId = cand.terminalId
      const mergedPrimarySession = extractPrimarySessionId({
        orcaSessionId: prev.orcaSessionId || cand.orcaSessionId,
        address: prev.address || cand.address,
        paneKey: prev.paneKey || cand.paneKey,
        terminalId: prev.terminalId || cand.terminalId,
        sessionId: prev.sessionId || cand.sessionId
      })
      if (mergedPrimarySession) prev.sessionId = mergedPrimarySession
      if (!prev.agent && cand.agent) prev.agent = cand.agent
      if (!prev.stateStartedAt && cand.stateStartedAt) prev.stateStartedAt = cand.stateStartedAt
      if (!prev.fingerprint && fingerprint) prev.fingerprint = fingerprint
      // Prefer a non-generic title (e.g. CLI activity.title when Host title was null/botName/未命名对话)
      if (isGenericTitle(prev.title, prev.botId) && cand.title && !isGenericTitle(cand.title, prev.botId)) {
        prev.title = cand.title
      }
      for (const cid of candIds) {
        prev.canonicalIds.add(cid)
        byCanonicalIdIdx.set(cid, existingIdx)
      }
      if (fingerprint) byFingerprintIdx.set(fingerprint, existingIdx)
      if (scopeTitleKey) byScopeTitleIdx.set(scopeTitleKey, existingIdx)
    } else {
      const idx = merged.length
      merged.push({
        ...cand,
        canonicalIds: new Set(candIds),
        fingerprint,
        seenCli: cand.source === 'cli',
        isWorker,
        isMonitoring,
        isChildWorker
      })
      for (const cid of candIds) {
        byCanonicalIdIdx.set(cid, idx)
      }
      if (fingerprint) byFingerprintIdx.set(fingerprint, idx)
      if (scopeTitleKey) byScopeTitleIdx.set(scopeTitleKey, idx)
    }
  }

  // 4) Filter out dispatched workers, child workers, `monitoring` coordinators, and unmatched anonymous Host shadows
  const runningItems: ActiveChatSummary[] = []
  for (const item of merged) {
    if (item.isWorker) continue
    if (item.isChildWorker) continue
    if (item.isMonitoring || isMonitoringMode(item.workingMode)) continue
    if (hasAnyCanonicalId(item.canonicalIds, cliMonitoringIds)) continue
    if (hasAnyCanonicalId(item.canonicalIds, cliSubagentIds)) continue
    if (item.fingerprint && cliMonitoringFingerprints.has(item.fingerprint)) continue
    if (item.fingerprint && cliSubagentFingerprints.has(item.fingerprint)) continue
    if (item.state !== 'working') continue
    // When CLI `worktree ps` already covered this workspace, suppress unmatched anonymous Host
    // structured-session shadows (`terminalId === null` & generic/null title): real structured
    // chats are already present from CLI with full metadata, whereas unmatched anonymous Host rows
    // are transient monitoring/child-worker ticks whose provider sessionId cannot be matched.
    if (
      !item.seenCli &&
      item.source === 'host' &&
      cliCoveredWorkspaces.has(item.workspaceId) &&
      !item.terminalId &&
      isGenericTitle(item.title, item.botId)
    ) {
      continue
    }
    runningItems.push({
      botId: item.botId,
      workspaceId: item.workspaceId,
      sessionId: item.sessionId,
      terminalId: item.terminalId,
      title: cleanChatTitle(item.title, item.botId, item.sessionId, input.chatTitlesByBot, item.canonicalIds),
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
  environment?: string | null
  env: NodeJS.ProcessEnv
  runner: DagCliRunner
  force?: boolean
}): Promise<Map<string, string>> {
  const envSel = normalizeEnvironmentSelector(opts.environment)
  const cacheKey = `${opts.orcaBin}::${envSel ?? 'local'}::${opts.botName}`
  const cached = !opts.force ? botChatsCache.get(cacheKey) : undefined
  if (cached && cached.expiresAt > Date.now()) {
    return cached.titlesById
  }

  const titlesById = new Map<string, string>()
  try {
    const args = withEnvironmentArgs(['bot', 'chats', '--bot', opts.botName, '--json'], envSel)
    const { stdout } = await opts.runner(opts.orcaBin, args, {
      timeout: envSel ? REMOTE_BOT_CHATS_TIMEOUT_MS : BOT_CHATS_TIMEOUT_MS,
      maxBuffer: 4 * 1024 * 1024,
      env: opts.env
    })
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
        titlesById.set(id.toLowerCase(), title)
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
  botEnvironmentMap?: ReadonlyMap<string, string | null>
  botRawNameMap?: ReadonlyMap<string, string>
  botHostLabelMap?: ReadonlyMap<string, string | null>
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

  const attachChatHostMeta = (stats: ChatStats): ChatStats => {
    if (!opts.botEnvironmentMap && !opts.botHostLabelMap) return stats
    const tagItem = (item: ActiveChatSummary): ActiveChatSummary => {
      const envSel = normalizeEnvironmentSelector(opts.botEnvironmentMap?.get(item.botId))
      const hostLabel = opts.botHostLabelMap?.get(item.botId) || null
      if (!envSel && !hostLabel) return item
      return {
        ...item,
        ...(envSel ? { environment: envSel } : {}),
        ...(hostLabel ? { hostLabel } : {})
      }
    }
    const items = stats.items.map(tagItem)
    const globalItems = (stats.globalItems ?? stats.items).map(tagItem)
    const byBot: Record<string, BotChatStats> = {}
    if (stats.byBot) {
      for (const [k, v] of Object.entries(stats.byBot)) {
        byBot[k] = { running: v.running, items: v.items.map(tagItem) }
      }
    }
    return {
      ...stats,
      items,
      globalItems,
      byBot
    }
  }

  if (initialStats.running === 0 || !opts.orcaBin || !opts.runner || !opts.env) {
    return attachChatHostMeta(initialStats)
  }

  // Enrich titles from `orca bot chats --bot <name> [--environment <env>] --json` for bots that have running chats
  // with a sessionId so we always display the exact Orca chat tab title (cached 15s, isolated per bot).
  const botsNeedingTitles = new Set<string>()
  for (const chat of initialStats.items) {
    if ((chat.sessionId || chat.terminalId) && knownBotSet.has(chat.botId)) {
      botsNeedingTitles.add(chat.botId)
    }
  }
  if (botsNeedingTitles.size === 0) {
    return attachChatHostMeta(initialStats)
  }

  const chatTitlesByBot = new Map<string, Map<string, string>>()
  await Promise.all(
    [...botsNeedingTitles].map(async (botName) => {
      const rawName = opts.botRawNameMap?.get(botName) || botName
      const botEnv = opts.botEnvironmentMap?.get(botName) ?? null
      const titles = await queryBotChatTitles({
        orcaBin: opts.orcaBin!,
        botName: rawName,
        environment: botEnv,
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
    return attachChatHostMeta(initialStats)
  }

  return attachChatHostMeta(
    extractActiveChatsFromSources({
      hostAgents,
      cliWorktrees: opts.cliWorktrees,
      allWorkers: opts.allWorkers,
      chatTitlesByBot,
      knownBotNames: [...knownBotSet]
    })
  )
}
