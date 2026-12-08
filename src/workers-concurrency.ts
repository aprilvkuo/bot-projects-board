import type {
  ActiveChatSummary,
  BoardWorkerItem,
  BotConcurrencySummary,
  ChatStats,
  ConcurrencySummary,
  DagEdge,
  DagNode,
  LiveExecutionTopology,
  LiveTopologyEdge,
  LiveTopologyNode,
  WorkerLifecycleBucket
} from './protocol'
import {
  buildShortTitle,
  isActiveWorkerState,
  type CliBotItemRow,
  type CliBotWorkRow
} from './dag'
import type { CliWorktreeLike, HostWorkspaceLike } from './active-chats'
import { extractCanonicalIds } from './active-chats'
import type { BotWorkerRecord } from './status-bar'

export interface OrchestrationWorkerRow {
  dispatchId: string
  taskId?: string | null
  state?: string | null
  outcome?: string | null
  liveness?: string | null
  agent?: string | null
  terminal?: string | null
  terminalState?: string | null
  workspace?: string | null
  host?: string | null
  asOf?: string | null
  environment?: string | null
  hostLabel?: string | null
}

export interface BotMetaEntry {
  name: string
  rawName?: string | null
  environment?: string | null
  hostLabel?: string | null
}

const DEFAULT_MAX_FINISHED_WORKERS = 60
const RECENT_FAILURE_WINDOW_MS = 24 * 60 * 60 * 1000
const STALE_FOREIGN_ASOF_MS = 30 * 60 * 1000

const RUNNING_STATES = new Set(['working', 'running', 'active', 'starting', 'in_progress'])
const WAITING_STATES = new Set(['waiting', 'pending', 'queued', 'paused', 'blocked'])
const COMPLETED_STATES = new Set(['completed', 'succeeded', 'done', 'finished', 'merged'])
const FAILED_STATES = new Set([
  'failed',
  'error',
  'cancelled',
  'canceled',
  'stopped',
  'aborted',
  'unverifiable',
  'out_of_contact',
  'unreachable',
  'lost',
  'stalled',
  'orphaned',
  'disconnected',
  'crashed',
  'abandoned',
  'fenced'
])

function normalizeStateToken(raw: string | null | undefined): string {
  return (raw || '').trim().toLowerCase().replace(/[\s-]+/g, '_')
}

function parseTimestampMs(raw: string | number | null | undefined): number | null {
  if (typeof raw === 'number' && Number.isFinite(raw) && raw > 0) return Math.trunc(raw)
  if (typeof raw === 'string' && raw.trim()) {
    const parsed = Date.parse(raw.trim())
    if (Number.isFinite(parsed) && parsed > 0) return Math.trunc(parsed)
  }
  return null
}

/**
 * Splits a combined agent/model string (e.g. `antigravity/gemini-4-neon` or `claude/claude-opus-4-6`)
 * into normalized `{ agent, model, display }` fields.
 */
export function parseAgentAndModel(
  rawAgent: string | null | undefined,
  fallbackAgent?: string | null | undefined
): { agent: string | null; model: string | null; display: string | null } {
  const primary = typeof rawAgent === 'string' ? rawAgent.trim() : ''
  const fallback = typeof fallbackAgent === 'string' ? fallbackAgent.trim() : ''
  const chosen = primary || fallback
  if (!chosen) return { agent: null, model: null, display: null }

  const slashIdx = chosen.indexOf('/')
  if (slashIdx > 0 && slashIdx < chosen.length - 1) {
    const agent = chosen.slice(0, slashIdx).trim()
    const model = chosen.slice(slashIdx + 1).trim()
    return {
      agent: agent || null,
      model: model || null,
      display: agent && model ? `${agent}/${model}` : agent || model || null
    }
  }

  return {
    agent: chosen,
    model: null,
    display: chosen
  }
}

/**
 * Detects historical foreign-host orchestration rows (such as `host: "gpu3_ali (pairing re-made)"`)
 * that have no live liveness/terminal/outcome signal and therefore must never be counted as live workers.
 */
export function isStaleForeignOrchestrationRow(
  row: OrchestrationWorkerRow | null | undefined,
  now = Date.now()
): boolean {
  if (!row || typeof row !== 'object') return true
  const liveness = normalizeStateToken(row.liveness)
  const termState = normalizeStateToken(row.terminalState)
  const outcome = normalizeStateToken(row.outcome)
  if (liveness === 'live' || termState === 'active' || outcome === 'in_progress') {
    return false
  }
  const host = (row.host || '').trim().toLowerCase()
  if (host.includes('pairing re-made') || host.includes('re-made') || host.includes('stale')) {
    return true
  }
  const asOfMs = parseTimestampMs(row.asOf)
  if (asOfMs !== null && now - asOfMs > STALE_FOREIGN_ASOF_MS && !liveness && !termState) {
    return true
  }
  return false
}

/**
 * Classifies a worker into one of the four UI lifecycle buckets:
 * `running` | `waiting` | `completed` | `failed`.
 */
export function classifyWorkerLifecycle(
  rawState: string | null | undefined,
  orchRow?: OrchestrationWorkerRow | null,
  now = Date.now()
): WorkerLifecycleBucket {
  const rawNorm = normalizeStateToken(rawState)
  const orch = orchRow && !isStaleForeignOrchestrationRow(orchRow, now) ? orchRow : null
  const orchState = normalizeStateToken(orch?.state)
  const orchOutcome = normalizeStateToken(orch?.outcome)
  const orchLiveness = normalizeStateToken(orch?.liveness)
  const orchTermState = normalizeStateToken(orch?.terminalState)

  // Authoritative exited/released orchestration signal overrides stale "working"
  if (orch && (orchLiveness === 'exited' || orchTermState === 'released')) {
    if (COMPLETED_STATES.has(orchState) || COMPLETED_STATES.has(rawNorm)) return 'completed'
    if (FAILED_STATES.has(orchState) || FAILED_STATES.has(rawNorm)) return 'failed'
    if (orchOutcome === 'succeeded' || orchOutcome === 'completed') return 'completed'
    if (orchOutcome === 'failed' || orchOutcome === 'cancelled') return 'failed'
  }

  // Authoritative live orchestration signal
  if (orch && (orchLiveness === 'live' || orchTermState === 'active' || orchOutcome === 'in_progress')) {
    if (WAITING_STATES.has(rawNorm) || WAITING_STATES.has(orchState)) return 'waiting'
    return 'running'
  }

  // Raw bot-work state classification
  if (WAITING_STATES.has(rawNorm)) return 'waiting'
  if (RUNNING_STATES.has(rawNorm)) return 'running'
  if (COMPLETED_STATES.has(rawNorm)) return 'completed'
  if (FAILED_STATES.has(rawNorm)) return 'failed'

  // Fallback to orchestration state when raw bot-work state is absent/unknown
  if (orch) {
    if (WAITING_STATES.has(orchState)) return 'waiting'
    if (RUNNING_STATES.has(orchState) || orchState === 'ready') {
      return orchLiveness === 'live' || orchTermState === 'active' ? 'running' : 'completed'
    }
    if (COMPLETED_STATES.has(orchState)) return 'completed'
    if (FAILED_STATES.has(orchState)) return 'failed'
  }

  // Historical stale orchestration row
  if (orchRow && COMPLETED_STATES.has(normalizeStateToken(orchRow.state))) {
    return 'completed'
  }

  return 'failed'
}

/**
 * Enriches `BotWorkerRecord[]` with live terminal handles (`structworker_...`) from
 * `orca orchestration worker-list`, improving active-chat deduplication accuracy.
 */
export function enrichBotWorkerRecordsWithOrchestration(
  allWorkers: readonly BotWorkerRecord[],
  orchWorkers: readonly OrchestrationWorkerRow[],
  workspaceBotMap?: ReadonlyMap<string, string>,
  now = Date.now()
): BotWorkerRecord[] {
  const orchByDispatch = new Map<string, OrchestrationWorkerRow>()
  for (const row of orchWorkers) {
    if (!row?.dispatchId) continue
    orchByDispatch.set(row.dispatchId.trim(), row)
  }

  const seenDispatches = new Set<string>()
  const out: BotWorkerRecord[] = []

  for (const rec of allWorkers) {
    const w = rec?.worker
    if (!w) continue
    const dispatchId = typeof w.dispatchId === 'string' ? w.dispatchId.trim() : ''
    const orch = dispatchId ? orchByDispatch.get(dispatchId) : undefined
    if (dispatchId) seenDispatches.add(dispatchId)

    const mergedWorker: CliBotWorkRow & { terminalId?: string | null; taskId?: string | null } = {
      ...w
    }
    if (orch) {
      if (orch.terminal && !mergedWorker.terminalId) mergedWorker.terminalId = orch.terminal
      if (orch.taskId && !mergedWorker.taskId) mergedWorker.taskId = orch.taskId
      if (orch.workspace && !mergedWorker.workspace) mergedWorker.workspace = orch.workspace
      if (orch.agent && (!mergedWorker.agent || !mergedWorker.agent.includes('/'))) {
        mergedWorker.agent = orch.agent
      }
      // If bot-work row has unknown state but orchestration confirms live, reflect working
      const bucket = classifyWorkerLifecycle(w.state, orch, now)
      if (!w.state && bucket === 'running') {
        mergedWorker.state = 'working'
      }
    }
    out.push({ botName: rec.botName, worker: mergedWorker })
  }

  // Add live orchestration workers not present in any `bot work list` response
  for (const orch of orchWorkers) {
    const dispatchId = typeof orch?.dispatchId === 'string' ? orch.dispatchId.trim() : ''
    if (!dispatchId || seenDispatches.has(dispatchId)) continue
    if (isStaleForeignOrchestrationRow(orch, now)) continue
    const bucket = classifyWorkerLifecycle(null, orch, now)
    if (bucket !== 'running' && bucket !== 'waiting') continue

    const botName =
      (orch.workspace && workspaceBotMap?.get(orch.workspace)) ||
      (orch.hostLabel ? `未归属@${orch.hostLabel}` : '未归属')
    const synth: CliBotWorkRow & { terminalId?: string | null; taskId?: string | null } = {
      id: orch.taskId || dispatchId,
      dispatchId,
      title: `Worker ${dispatchId}`,
      agent: orch.agent ?? null,
      state: bucket === 'waiting' ? 'waiting' : 'working',
      workspace: orch.workspace ?? null,
      startedAt: parseTimestampMs(orch.asOf),
      terminalId: orch.terminal ?? null,
      taskId: orch.taskId ?? null
    }
    seenDispatches.add(dispatchId)
    out.push({ botName, worker: synth })
  }

  return out
}

interface WorkspaceMeta {
  id: string
  name: string
  repo: string | null
  branch: string | null
  botName: string | null
}

function buildWorkspaceMetaMap(
  hostWorkspaces: readonly HostWorkspaceLike[] = [],
  cliWorktrees: readonly CliWorktreeLike[] = [],
  workspaceBotMap?: ReadonlyMap<string, string>
): Map<string, WorkspaceMeta> {
  const map = new Map<string, WorkspaceMeta>()
  for (const ws of hostWorkspaces) {
    if (!ws?.id) continue
    map.set(ws.id, {
      id: ws.id,
      name: ws.name || ws.id,
      repo: ws.project ?? null,
      branch: ws.branch ?? null,
      botName: workspaceBotMap?.get(ws.id) ?? null
    })
  }
  for (const wt of cliWorktrees) {
    const id = wt?.worktreeId?.trim()
    if (!id) continue
    const prev = map.get(id)
    const name = wt.displayName?.trim() || prev?.name || id
    const repo = wt.repo?.trim() || prev?.repo || null
    const botName = wt.bot?.trim() || workspaceBotMap?.get(id) || prev?.botName || null
    map.set(id, {
      id,
      name,
      repo,
      branch: prev?.branch ?? null,
      botName
    })
  }
  return map
}

interface ItemLinkMeta {
  itemNumber: number
  itemTitle: string
  itemStatus: DagNode['dagStatus'] | null
  botName: string
  chatId: string | null
  settledAt: number | null
  startedAt: number | null
  reportSubject: string | null
}

function buildItemLinkMap(
  items: readonly CliBotItemRow[] = [],
  dagNodes: readonly DagNode[] = []
): {
  byDispatch: Map<string, ItemLinkMeta>
  byNumber: Map<number, { item: CliBotItemRow; node?: DagNode }>
} {
  const nodeByNum = new Map<number, DagNode>()
  for (const n of dagNodes) {
    if (Number.isInteger(n.number)) nodeByNum.set(n.number, n)
  }

  const byDispatch = new Map<string, ItemLinkMeta>()
  const byNumber = new Map<number, { item: CliBotItemRow; node?: DagNode }>()

  for (const item of items) {
    if (!item || !Number.isInteger(item.number)) continue
    const node = nodeByNum.get(item.number)
    byNumber.set(item.number, { item, node })
    const botName = node?.botName || item.owner?.name || ''
    const chatId =
      node?.chatId ||
      (typeof item.chat?.id === 'string' && item.chat.id.trim() ? item.chat.id.trim() : null)

    for (const link of item.links || []) {
      if (!link || link.kind !== 'dispatch' || !link.ref) continue
      const dispatchId = link.ref.trim()
      if (!dispatchId) continue
      const rawLink = link as unknown as Record<string, unknown>
      const settledAt = parseTimestampMs(rawLink.settledAt as number | string | null | undefined)
      const startedAt = parseTimestampMs(link.startedAt)
      const reportObj = rawLink.report as { subject?: string | null } | null | undefined
      const reportSubject =
        typeof reportObj?.subject === 'string' && reportObj.subject.trim()
          ? reportObj.subject.trim()
          : null

      if (!byDispatch.has(dispatchId)) {
        byDispatch.set(dispatchId, {
          itemNumber: item.number,
          itemTitle: (item.title || `Item #${item.number}`).trim(),
          itemStatus: node?.dagStatus ?? null,
          botName,
          chatId,
          settledAt,
          startedAt,
          reportSubject
        })
      }
    }
  }

  // Also ensure links present only on DagNode.workers (e.g. unit tests constructing DagSnapshot directly)
  for (const node of dagNodes) {
    for (const w of node.workers || []) {
      if (!w?.dispatchId || byDispatch.has(w.dispatchId)) continue
      byDispatch.set(w.dispatchId, {
        itemNumber: node.number,
        itemTitle: node.title,
        itemStatus: node.dagStatus,
        botName: node.botName,
        chatId: node.chatId,
        settledAt: null,
        startedAt: w.startedAt,
        reportSubject: null
      })
    }
  }

  return { byDispatch, byNumber }
}

function extractItemNumberFromTitle(title: string | null | undefined): number | null {
  if (!title) return null
  const m = /(?:^|[^0-9a-zA-Z])(?:item\s*#?\s*|#)(\d{1,6})(?:$|[^0-9])/i.exec(title)
  if (!m) return null
  const n = Number(m[1])
  return Number.isInteger(n) && n > 0 ? n : null
}

function sortWorkersPriority(a: BoardWorkerItem, b: BoardWorkerItem, now: number): number {
  const rank = (w: BoardWorkerItem): number => {
    if (w.status === 'running') return 0
    if (w.status === 'waiting') return 1
    if (w.status === 'failed') {
      const ts = w.endedAt ?? w.startedAt ?? 0
      return ts > 0 && now - ts <= RECENT_FAILURE_WINDOW_MS ? 2 : 4
    }
    return 3
  }
  const ra = rank(a)
  const rb = rank(b)
  if (ra !== rb) return ra - rb
  const ta = a.startedAt ?? a.endedAt ?? 0
  const tb = b.startedAt ?? b.endedAt ?? 0
  if (ta !== tb) return tb - ta
  return a.dispatchId.localeCompare(b.dispatchId)
}

/**
 * Merges multi-source Worker data (`bot work list`, `orchestration worker-list`,
 * `bot item list` links, and workspace metadata) into enriched, deduplicated,
 * priority-sorted `BoardWorkerItem[]`.
 */
export function buildBoardWorkers(input: {
  allWorkers: readonly BotWorkerRecord[]
  orchestrationWorkers?: readonly OrchestrationWorkerRow[]
  items?: readonly CliBotItemRow[]
  dagNodes?: readonly DagNode[]
  botsMeta?: readonly BotMetaEntry[]
  hostWorkspaces?: readonly HostWorkspaceLike[]
  cliWorktrees?: readonly CliWorktreeLike[]
  workspaceBotMap?: ReadonlyMap<string, string>
  selectedHost?: string
  selectedBot?: string
  maxFinished?: number
  now?: number
}): BoardWorkerItem[] {
  const now = input.now ?? Date.now()
  const maxFinished = input.maxFinished ?? DEFAULT_MAX_FINISHED_WORKERS

  const botMetaMap = new Map<string, BotMetaEntry>()
  for (const b of input.botsMeta ?? []) {
    if (b?.name) botMetaMap.set(b.name, b)
  }

  const orchByDispatch = new Map<string, OrchestrationWorkerRow>()
  for (const row of input.orchestrationWorkers ?? []) {
    const did = typeof row?.dispatchId === 'string' ? row.dispatchId.trim() : ''
    if (!did) continue
    if (!orchByDispatch.has(did)) orchByDispatch.set(did, row)
  }

  const wsMap = buildWorkspaceMetaMap(
    input.hostWorkspaces,
    input.cliWorktrees,
    input.workspaceBotMap
  )
  const { byDispatch: itemLinkByDispatch, byNumber: itemByNumber } = buildItemLinkMap(
    input.items,
    input.dagNodes
  )

  const byKey = new Map<string, BoardWorkerItem>()

  const upsert = (item: BoardWorkerItem): void => {
    const existing = byKey.get(item.id)
    if (!existing) {
      byKey.set(item.id, item)
      return
    }
    // Prefer active/running status and richer metadata
    const existingActive = existing.status === 'running' || existing.status === 'waiting'
    const nextActive = item.status === 'running' || item.status === 'waiting'
    byKey.set(item.id, {
      ...existing,
      status: nextActive && !existingActive ? item.status : existing.status,
      rawState: nextActive && !existingActive ? item.rawState : existing.rawState,
      model: existing.model || item.model,
      agent: existing.agent || item.agent,
      agentDisplay: existing.agentDisplay || item.agentDisplay,
      terminalId: existing.terminalId || item.terminalId,
      terminalState: existing.terminalState || item.terminalState,
      liveness: existing.liveness || item.liveness,
      workspaceId: existing.workspaceId || item.workspaceId,
      workspaceName: existing.workspaceName || item.workspaceName,
      repo: existing.repo || item.repo,
      branch: existing.branch || item.branch,
      itemNumber: existing.itemNumber ?? item.itemNumber,
      itemTitle: existing.itemTitle || item.itemTitle,
      itemStatus: existing.itemStatus ?? item.itemStatus,
      chatId: existing.chatId || item.chatId,
      endedAt: existing.endedAt ?? item.endedAt,
      startedAt: existing.startedAt ?? item.startedAt,
      reportSubject: existing.reportSubject || item.reportSubject
    })
  }

  // 1) Ingest `bot work list` records
  for (let i = 0; i < input.allWorkers.length; i += 1) {
    const rec = input.allWorkers[i]
    const w = rec?.worker
    if (!w || typeof w !== 'object') continue

    const dispatchId =
      (typeof w.dispatchId === 'string' && w.dispatchId.trim()) ||
      (typeof w.id === 'string' && w.id.trim()) ||
      `worker-${rec.botName}-${i}`
    const orch = orchByDispatch.get(dispatchId) ?? null
    const linkMeta = itemLinkByDispatch.get(dispatchId) ?? null

    // Fallback Item #N lookup from worker title if not explicitly linked
    let matchedItemNumber = linkMeta?.itemNumber ?? null
    let matchedItemTitle = linkMeta?.itemTitle ?? null
    let matchedItemStatus = linkMeta?.itemStatus ?? null
    let matchedChatId = linkMeta?.chatId ?? null
    if (matchedItemNumber === null) {
      const guessed = extractItemNumberFromTitle(w.title)
      if (guessed !== null && itemByNumber.has(guessed)) {
        const found = itemByNumber.get(guessed)!
        matchedItemNumber = guessed
        matchedItemTitle = (found.item.title || `Item #${guessed}`).trim()
        matchedItemStatus = found.node?.dagStatus ?? null
        matchedChatId = found.node?.chatId ?? found.item.chat?.id ?? null
      }
    }

    const botMeta = botMetaMap.get(rec.botName)
    const environment = botMeta?.environment ?? orch?.environment ?? null
    const hostLabel = botMeta?.hostLabel ?? orch?.hostLabel ?? null
    const rawBotName =
      botMeta?.rawName ||
      (rec.botName.includes('@') ? rec.botName.slice(0, rec.botName.indexOf('@')) : rec.botName)

    const status = classifyWorkerLifecycle(w.state, orch, now)
    const agentInfo = parseAgentAndModel(orch?.agent, w.agent)

    const workspaceId =
      (typeof orch?.workspace === 'string' && orch.workspace.trim()) ||
      (typeof w.workspace === 'string' && w.workspace.trim()) ||
      null
    const wsMeta = workspaceId ? wsMap.get(workspaceId) : undefined

    const rawTitle = (w.title || matchedItemTitle || `Worker ${dispatchId}`).trim()
    const rawWorkerExtra = w as unknown as { terminalId?: string | null; taskId?: string | null }
    const terminalId =
      (typeof orch?.terminal === 'string' && orch.terminal.trim()) ||
      (typeof rawWorkerExtra.terminalId === 'string' && rawWorkerExtra.terminalId.trim()) ||
      null
    const taskId =
      (typeof orch?.taskId === 'string' && orch.taskId.trim()) ||
      (typeof rawWorkerExtra.taskId === 'string' && rawWorkerExtra.taskId.trim()) ||
      null

    const startedAt = parseTimestampMs(w.startedAt) ?? linkMeta?.startedAt ?? null
    const endedAt =
      status === 'running' || status === 'waiting'
        ? null
        : linkMeta?.settledAt ?? parseTimestampMs(orch?.asOf) ?? null

    upsert({
      id: dispatchId,
      dispatchId,
      taskId,
      botName: rec.botName,
      rawBotName,
      ...(environment ? { environment } : {}),
      ...(hostLabel ? { hostLabel } : {}),
      title: rawTitle,
      shortTitle: buildShortTitle(rawTitle, 64),
      rawState: (w.state || orch?.state || 'unknown').trim(),
      status,
      agent: agentInfo.agent,
      model: agentInfo.model,
      agentDisplay: agentInfo.display,
      itemNumber: matchedItemNumber,
      itemTitle: matchedItemTitle,
      itemStatus: matchedItemStatus,
      chatId: matchedChatId,
      sourceTitle: w.source?.title?.trim() || null,
      terminalId,
      terminalState: orch?.terminalState?.trim() || null,
      liveness: orch?.liveness?.trim() || null,
      workspaceId,
      workspaceName: wsMeta?.name ?? null,
      repo: wsMeta?.repo ?? null,
      branch: wsMeta?.branch ?? null,
      pr: w.pr?.trim() || null,
      startedAt,
      endedAt,
      reportSubject: linkMeta?.reportSubject ?? null
    })
  }

  // 2) Ingest orchestration workers that were missing from `bot work list`
  for (const orch of input.orchestrationWorkers ?? []) {
    const dispatchId = typeof orch?.dispatchId === 'string' ? orch.dispatchId.trim() : ''
    if (!dispatchId || byKey.has(dispatchId)) continue
    if (isStaleForeignOrchestrationRow(orch, now)) continue

    const status = classifyWorkerLifecycle(null, orch, now)
    const linkMeta = itemLinkByDispatch.get(dispatchId) ?? null
    const workspaceId = typeof orch.workspace === 'string' && orch.workspace.trim() ? orch.workspace.trim() : null
    const wsMeta = workspaceId ? wsMap.get(workspaceId) : undefined
    const botName =
      linkMeta?.botName ||
      wsMeta?.botName ||
      (orch.hostLabel ? `未归属@${orch.hostLabel}` : '未归属')
    const botMeta = botMetaMap.get(botName)
    const environment = botMeta?.environment ?? orch.environment ?? null
    const hostLabel = botMeta?.hostLabel ?? orch.hostLabel ?? null
    const rawBotName =
      botMeta?.rawName ||
      (botName.includes('@') ? botName.slice(0, botName.indexOf('@')) : botName)
    const agentInfo = parseAgentAndModel(orch.agent)
    const rawTitle = (linkMeta?.itemTitle || `Worker ${dispatchId}`).trim()

    upsert({
      id: dispatchId,
      dispatchId,
      taskId: orch.taskId?.trim() || null,
      botName,
      rawBotName,
      ...(environment ? { environment } : {}),
      ...(hostLabel ? { hostLabel } : {}),
      title: rawTitle,
      shortTitle: buildShortTitle(rawTitle, 64),
      rawState: (orch.state || 'unknown').trim(),
      status,
      agent: agentInfo.agent,
      model: agentInfo.model,
      agentDisplay: agentInfo.display,
      itemNumber: linkMeta?.itemNumber ?? null,
      itemTitle: linkMeta?.itemTitle ?? null,
      itemStatus: linkMeta?.itemStatus ?? null,
      chatId: linkMeta?.chatId ?? null,
      sourceTitle: null,
      terminalId: orch.terminal?.trim() || null,
      terminalState: orch.terminalState?.trim() || null,
      liveness: orch.liveness?.trim() || null,
      workspaceId,
      workspaceName: wsMeta?.name ?? null,
      repo: wsMeta?.repo ?? null,
      branch: wsMeta?.branch ?? null,
      pr: null,
      startedAt: linkMeta?.startedAt ?? parseTimestampMs(orch.asOf),
      endedAt: status === 'running' || status === 'waiting' ? null : linkMeta?.settledAt ?? parseTimestampMs(orch.asOf),
      reportSubject: linkMeta?.reportSubject ?? null
    })
  }

  // Filter by selectedHost and selectedBot when provided
  let list = Array.from(byKey.values())
  if (input.selectedHost && input.selectedHost !== 'all') {
    list = list.filter((w) => (w.environment ?? 'local') === input.selectedHost)
  }
  if (input.selectedBot && input.selectedBot !== 'all') {
    list = list.filter((w) => w.botName === input.selectedBot)
  }

  list.sort((a, b) => sortWorkersPriority(a, b, now))

  // Always keep ALL running and waiting workers; cap historical completed/failed rows
  const live: BoardWorkerItem[] = []
  const historical: BoardWorkerItem[] = []
  for (const w of list) {
    if (w.status === 'running' || w.status === 'waiting') live.push(w)
    else historical.push(w)
  }
  return [...live, ...historical.slice(0, Math.max(0, maxFinished))]
}

function collectLiveWorkerCanonicalIds(workers: readonly BoardWorkerItem[]): Set<string> {
  const ids = new Set<string>()
  for (const w of workers) {
    if (w.status !== 'running' && w.status !== 'waiting') continue
    for (const raw of [w.dispatchId, w.id, w.taskId, w.terminalId]) {
      if (!raw) continue
      const trimmed = raw.trim()
      if (!trimmed) continue
      ids.add(trimmed)
      ids.add(trimmed.toLowerCase())
      for (const cid of extractCanonicalIds({ sessionId: trimmed, terminalId: trimmed })) {
        ids.add(cid)
      }
    }
  }
  return ids
}

function chatOverlapsLiveWorker(
  chat: ActiveChatSummary,
  liveWorkerIds: ReadonlySet<string>
): boolean {
  if (liveWorkerIds.size === 0) return false
  for (const raw of [chat.sessionId, chat.terminalId]) {
    if (!raw) continue
    const trimmed = raw.trim()
    if (!trimmed) continue
    if (liveWorkerIds.has(trimmed) || liveWorkerIds.has(trimmed.toLowerCase())) return true
    for (const cid of extractCanonicalIds({ sessionId: trimmed, terminalId: trimmed })) {
      if (liveWorkerIds.has(cid)) return true
    }
  }
  return false
}

/**
 * Computes strictly deduplicated real concurrency metrics:
 * `totalConcurrency = runningWorkers + deduplicatedActiveWorkingChats`.
 */
export function computeConcurrencySummary(input: {
  workers: readonly BoardWorkerItem[]
  globalWorkers?: readonly BoardWorkerItem[]
  chatStats?: ChatStats | null
  selectedBot?: string
}): ConcurrencySummary {
  const scopedWorkers = input.workers
  const globalWorkers = input.globalWorkers ?? scopedWorkers
  const selectedBot = input.selectedBot || 'all'

  const liveWorkerIds = collectLiveWorkerCanonicalIds(globalWorkers)
  const rawGlobalChats = input.chatStats
    ? Array.isArray(input.chatStats.globalItems)
      ? input.chatStats.globalItems
      : Array.isArray(input.chatStats.items)
        ? input.chatStats.items
        : []
    : []

  // Only count actively executing/thinking chats (state === 'working'), strictly deduplicated
  const dedupedGlobalChats: ActiveChatSummary[] = []
  let globalOverlap = 0
  const seenChatKeys = new Set<string>()
  for (const c of rawGlobalChats) {
    if (!c || c.state !== 'working') continue
    const key = `${c.botId}::${c.sessionId || c.terminalId || c.title}`
    if (seenChatKeys.has(key)) continue
    seenChatKeys.add(key)
    if (chatOverlapsLiveWorker(c, liveWorkerIds)) {
      globalOverlap += 1
      continue
    }
    dedupedGlobalChats.push(c)
  }

  const scopedChats =
    selectedBot === 'all'
      ? dedupedGlobalChats
      : dedupedGlobalChats.filter((c) => c.botId === selectedBot)

  // Compute global per-bot breakdown
  const byBot: Record<string, BotConcurrencySummary> = {}
  const ensureBot = (botName: string): BotConcurrencySummary => {
    let entry = byBot[botName]
    if (!entry) {
      entry = {
        runningWorkers: 0,
        waitingWorkers: 0,
        activeChats: 0,
        totalConcurrency: 0,
        dedupedOverlapCount: 0
      }
      byBot[botName] = entry
    }
    return entry
  }

  let globalRunningWorkers = 0
  let globalWaitingWorkers = 0
  for (const w of globalWorkers) {
    const entry = ensureBot(w.botName)
    if (w.status === 'running') {
      entry.runningWorkers += 1
      globalRunningWorkers += 1
    } else if (w.status === 'waiting') {
      entry.waitingWorkers += 1
      globalWaitingWorkers += 1
    }
  }
  for (const c of dedupedGlobalChats) {
    const entry = ensureBot(c.botId)
    entry.activeChats += 1
  }
  for (const entry of Object.values(byBot)) {
    entry.totalConcurrency = entry.runningWorkers + entry.activeChats
  }

  let runningWorkers = 0
  let waitingWorkers = 0
  let completedWorkers = 0
  let failedWorkers = 0
  for (const w of scopedWorkers) {
    if (w.status === 'running') runningWorkers += 1
    else if (w.status === 'waiting') waitingWorkers += 1
    else if (w.status === 'completed') completedWorkers += 1
    else failedWorkers += 1
  }

  const activeChats = scopedChats.length
  const totalConcurrency = runningWorkers + activeChats
  const globalActiveChats = dedupedGlobalChats.length
  const globalTotalConcurrency = globalRunningWorkers + globalActiveChats

  const overlapNote =
    globalOverlap > 0 ? `已排除 ${globalOverlap} 项重叠会话` : '已与 Worker 严格去重'
  const waitingNote = waitingWorkers > 0 ? ` · 另有 ${waitingWorkers} 等待中 Worker` : ''
  const formula = `真实总并发 ${totalConcurrency} = ${runningWorkers} 运行中 Worker + ${activeChats} 活跃对话（${overlapNote}）${waitingNote}`

  return {
    runningWorkers,
    waitingWorkers,
    completedWorkers,
    failedWorkers,
    totalWorkers: scopedWorkers.length,
    activeChats,
    totalConcurrency,
    dedupedOverlapCount: globalOverlap,
    formula,
    byBot,
    globalRunningWorkers,
    globalWaitingWorkers,
    globalActiveChats,
    globalTotalConcurrency
  }
}

/**
 * Builds the 3-tier Live Execution Topology graph (`Bot -> 运行中 Item (含依赖边) -> 运行中 Worker / 活跃对话`)
 * so the "运行中" view always renders an interactive topology canvas even when running items have
 * `depends_on: none` (zero explicit item-to-item dependency edges).
 */
export function buildLiveExecutionTopology(input: {
  nodes: readonly DagNode[]
  edges: readonly DagEdge[]
  workers: readonly BoardWorkerItem[]
  activeChats: readonly ActiveChatSummary[]
  concurrency?: ConcurrencySummary | null
}): LiveExecutionTopology {
  const liveWorkers = input.workers.filter((w) => w.status === 'running' || w.status === 'waiting')
  const workingChats = input.activeChats.filter((c) => c && c.state === 'working')

  // Deduplicate chats against live workers before placing into topology
  const liveIds = collectLiveWorkerCanonicalIds(liveWorkers)
  const dedupedChats = workingChats.filter((c) => !chatOverlapsLiveWorker(c, liveIds))

  // Running items: dagStatus === 'working' OR referenced by a live worker
  const liveWorkerItemNums = new Set<number>()
  for (const w of liveWorkers) {
    if (typeof w.itemNumber === 'number' && Number.isInteger(w.itemNumber)) {
      liveWorkerItemNums.add(w.itemNumber)
    }
  }
  const runningItems = input.nodes.filter(
    (n) => n.dagStatus === 'working' || liveWorkerItemNums.has(n.number)
  )
  const runningItemSet = new Set(runningItems.map((n) => n.number))

  // Collect all active bots participating in any running item, live worker, or active chat
  const activeBotMap = new Map<
    string,
    {
      botName: string
      hostLabel: string | null
      runningItems: number
      runningWorkers: number
      waitingWorkers: number
      activeChats: number
    }
  >()
  const touchBot = (botName: string, hostLabel?: string | null) => {
    const key = (botName || '未归属').trim() || '未归属'
    let rec = activeBotMap.get(key)
    if (!rec) {
      rec = {
        botName: key,
        hostLabel: hostLabel || null,
        runningItems: 0,
        runningWorkers: 0,
        waitingWorkers: 0,
        activeChats: 0
      }
      activeBotMap.set(key, rec)
    } else if (!rec.hostLabel && hostLabel) {
      rec.hostLabel = hostLabel
    }
    return rec
  }

  for (const item of runningItems) {
    touchBot(item.botName, item.hostLabel).runningItems += 1
  }
  for (const w of liveWorkers) {
    const rec = touchBot(w.botName, w.hostLabel)
    if (w.status === 'running') rec.runningWorkers += 1
    else if (w.status === 'waiting') rec.waitingWorkers += 1
  }
  for (const c of dedupedChats) {
    touchBot(c.botId, c.hostLabel).activeChats += 1
  }

  const topoNodes: LiveTopologyNode[] = []
  const topoEdges: LiveTopologyEdge[] = []
  const seenEdge = new Set<string>()
  const addEdge = (edge: LiveTopologyEdge) => {
    if (seenEdge.has(edge.id)) return
    seenEdge.add(edge.id)
    topoEdges.push(edge)
  }

  // Sort active bots by concurrency descending
  const sortedBots = Array.from(activeBotMap.values()).sort((a, b) => {
    const ca = a.runningWorkers + a.activeChats
    const cb = b.runningWorkers + b.activeChats
    if (ca !== cb) return cb - ca
    return a.botName.localeCompare(b.botName)
  })

  for (const bot of sortedBots) {
    const totalConc = bot.runningWorkers + bot.activeChats
    const parts: string[] = []
    if (bot.runningWorkers > 0) parts.push(`${bot.runningWorkers}W`)
    if (bot.waitingWorkers > 0) parts.push(`${bot.waitingWorkers}等待W`)
    if (bot.activeChats > 0) parts.push(`${bot.activeChats}对话`)
    if (bot.runningItems > 0) parts.push(`${bot.runningItems}任务`)
    topoNodes.push({
      id: `bot:${bot.botName}`,
      kind: 'bot',
      column: 0,
      botName: bot.botName,
      hostLabel: bot.hostLabel,
      title: bot.botName,
      subtitle: parts.join(' · ') || '活跃中',
      status: totalConc > 0 ? 'working' : 'waiting',
      badge: `并发 ${totalConc}`,
      runningWorkers: bot.runningWorkers,
      activeChats: bot.activeChats,
      totalConcurrency: totalConc
    })
  }

  // Order column 1 (Items) and column 2 (Workers/Chats) by Column 0 Bot order to eliminate edge crossings
  const botOrder = new Map<string, number>()
  sortedBots.forEach((b, idx) => botOrder.set(b.botName, idx))
  const getBotRank = (name: string) => botOrder.get(name) ?? 9999

  // Add running Item nodes (column 1) + bot -> item edges
  const sortedItems = [...runningItems].sort((a, b) => {
    const rankDiff = getBotRank(a.botName) - getBotRank(b.botName)
    if (rankDiff !== 0) return rankDiff
    return a.number - b.number
  })

  for (const item of sortedItems) {
    const itemNodeId = `item:${item.botName}:${item.number}`
    const botNodeId = `bot:${item.botName}`
    const linkedLiveCount = liveWorkers.filter(
      (w) => w.itemNumber === item.number && (w.botName === item.botName || !item.botName)
    ).length
    topoNodes.push({
      id: itemNodeId,
      kind: 'item',
      column: 1,
      botName: item.botName,
      hostLabel: item.hostLabel ?? null,
      title: `#${item.number} ${item.shortTitle || item.title}`,
      subtitle: item.project || item.chatTitle || item.botName,
      status: item.dagStatus,
      badge: linkedLiveCount > 0 ? `${linkedLiveCount}W 运行` : '进行中',
      priority: item.priority ?? null,
      itemNumber: item.number,
      chatId: item.chatId,
      runningWorkers: linkedLiveCount
    })
    addEdge({
      id: `owns:${botNodeId}->${itemNodeId}`,
      from: botNodeId,
      to: itemNodeId,
      kind: 'owns'
    })
  }

  // Preserve Item -> Item explicit dependency edges among running items
  let itemDependencyEdges = 0
  const itemIdByNumber = new Map<number, string>()
  for (const item of sortedItems) {
    if (!itemIdByNumber.has(item.number)) {
      itemIdByNumber.set(item.number, `item:${item.botName}:${item.number}`)
    }
  }
  for (const e of input.edges) {
    if (runningItemSet.has(e.from) && runningItemSet.has(e.to)) {
      const fromId = itemIdByNumber.get(e.from)
      const toId = itemIdByNumber.get(e.to)
      if (fromId && toId && fromId !== toId) {
        addEdge({
          id: `dep:${fromId}->${toId}`,
          from: fromId,
          to: toId,
          kind: 'depends',
          label: '依赖'
        })
        itemDependencyEdges += 1
      }
    }
  }

  // Add live Worker nodes (column 2) aligned with their owning Bot & Item order
  const itemOrder = new Map<string, number>()
  sortedItems.forEach((it, idx) => itemOrder.set(`${it.botName}:${it.number}`, idx))
  const sortedLiveWorkers = [...liveWorkers].sort((a, b) => {
    const br = getBotRank(a.botName) - getBotRank(b.botName)
    if (br !== 0) return br
    const ia = a.itemNumber != null ? (itemOrder.get(`${a.botName}:${a.itemNumber}`) ?? 9999) : 9999
    const ib = b.itemNumber != null ? (itemOrder.get(`${b.botName}:${b.itemNumber}`) ?? 9999) : 9999
    if (ia !== ib) return ia - ib
    return (b.startedAt ?? 0) - (a.startedAt ?? 0)
  })
  for (const w of sortedLiveWorkers) {
    const workerNodeId = `worker:${w.dispatchId}`
    const botNodeId = `bot:${w.botName}`
    const matchedItemId =
      w.itemNumber !== null && runningItemSet.has(w.itemNumber)
        ? `item:${w.botName}:${w.itemNumber}`
        : null
    const parentId =
      matchedItemId && topoNodes.some((n) => n.id === matchedItemId) ? matchedItemId : botNodeId

    topoNodes.push({
      id: workerNodeId,
      kind: 'worker',
      column: 2,
      botName: w.botName,
      hostLabel: w.hostLabel ?? null,
      title: w.shortTitle || w.title,
      subtitle: w.agentDisplay || w.agent || w.dispatchId,
      status: w.status,
      badge: w.status === 'waiting' ? '等待中' : '运行中',
      itemNumber: w.itemNumber,
      dispatchId: w.dispatchId,
      terminalId: w.terminalId,
      workspaceId: w.workspaceId,
      chatId: w.chatId,
      agentDisplay: w.agentDisplay,
      startedAt: w.startedAt
    })

    addEdge({
      id: `exec:${parentId}->${workerNodeId}`,
      from: parentId,
      to: workerNodeId,
      kind: 'executes'
    })
  }

  // Add active interactive Chat nodes (column 2) aligned with their owning Bot order
  const sortedDedupedChats = [...dedupedChats].sort(
    (a, b) => getBotRank(a.botId) - getBotRank(b.botId)
  )
  for (let i = 0; i < sortedDedupedChats.length; i += 1) {
    const c = sortedDedupedChats[i]
    const chatKey = c.sessionId || c.terminalId || `${c.botId}-${i}`
    const chatNodeId = `chat:${chatKey}`
    const botNodeId = `bot:${c.botId}`

    topoNodes.push({
      id: chatNodeId,
      kind: 'chat',
      column: 2,
      botName: c.botId,
      hostLabel: c.hostLabel ?? null,
      title: c.title || '活跃对话',
      subtitle: c.agent || '对话窗口',
      status: c.state,
      badge: '💬 对话',
      terminalId: c.terminalId,
      workspaceId: c.workspaceId,
      chatId: c.sessionId,
      agentDisplay: c.agent,
      startedAt: c.stateStartedAt
    })

    addEdge({
      id: `chat:${botNodeId}->${chatNodeId}`,
      from: botNodeId,
      to: chatNodeId,
      kind: 'chat'
    })
  }

  const runningWorkerCount = liveWorkers.filter((w) => w.status === 'running').length
  const waitingWorkerCount = liveWorkers.filter((w) => w.status === 'waiting').length
  const activeChatCount = dedupedChats.length

  return {
    nodes: topoNodes,
    edges: topoEdges,
    summary: {
      activeBots: sortedBots.length,
      runningItems: sortedItems.length,
      runningWorkers: runningWorkerCount,
      waitingWorkers: waitingWorkerCount,
      activeChats: activeChatCount,
      totalConcurrency: runningWorkerCount + activeChatCount,
      itemDependencyEdges
    }
  }
}

export function isLiveWorkerBucket(status: WorkerLifecycleBucket): boolean {
  return status === 'running' || status === 'waiting'
}

export function isActiveWorkerLegacyCompatible(state: string | null | undefined): boolean {
  return isActiveWorkerState(state)
}
