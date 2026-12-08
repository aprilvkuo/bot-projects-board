import type {
  DagBotSummary,
  DagEdge,
  DagHostInfo,
  DagItemComment,
  DagLinearIssue,
  DagLinkedWorker,
  DagNode,
  DagNodeStatus,
  DagQuestionDecision,
  DagQuestionReply,
  DagRawItemStatus,
  DagSnapshot,
  DagStats,
  WorkerStats
} from './protocol'
import { buildPlanningSummaries, extractItemPlanningMeta } from './planning'
import { isScheduledWaitingNode, resolveItemAutoWake, type CliAutomationRow } from './auto-wake'

export interface CliBotItemLink {
  kind?: string
  ref?: string
  url?: string | null
  href?: string | null
  title?: string | null
  state?: string | null
  host?: string | null
  startedAt?: number | null
  settledAt?: number | null
  report?: string | null
  reason?: string | null
  pr?: string | null
}

export interface CliBotItemRow {
  uid?: string
  number: number
  owner?: { botId?: string; name?: string } | null
  title?: string
  description?: string | null
  doneMeans?: string | null
  status?: string | null
  chat?: { id?: string; kind?: string; title?: string | null } | null
  question?: unknown
  closeNote?: string | null
  wait?: { note?: string | null; text?: string | null; reason?: string | null; until?: number | null; at?: number | null } | string | null
  links?: Array<CliBotItemLink | string> | null
  lastEventId?: string | null
  createdAt?: number | null
  updatedAt?: number | null
  closedAt?: number | null
  comments?: DagItemComment[]
  /** Internal paired-server routing metadata attached by dag-collector. */
  _environment?: string | null
  _hostLabel?: string | null
}

export interface CliBotWorkRow {
  id?: string
  title?: string | null
  agent?: string | null
  state?: string | null
  dispatchId?: string | null
  workspace?: string | null
  server?: string | null
  pr?: string | null
  startedAt?: number | null
  source?: { source?: string; title?: string | null } | null
}

export interface DagLayoutNode {
  number: number
  layer: number
  order: number
  x: number
  y: number
  width: number
  height: number
}

export interface DagLayoutEdge {
  id: string
  from: number
  to: number
  state: DagEdge['state']
  isCycle: boolean
  path: string
  startX: number
  startY: number
  endX: number
  endY: number
}

export interface DagLayoutResult {
  direction: 'LR' | 'TB'
  width: number
  height: number
  layerCount: number
  nodes: Record<number, DagLayoutNode>
  edges: DagLayoutEdge[]
}

export interface DagLayoutOptions {
  direction?: 'LR' | 'TB'
  nodeWidth?: number
  nodeHeight?: number
  layerGap?: number
  siblingGap?: number
  paddingX?: number
  paddingY?: number
}

const MAX_SHORT_TITLE_CHARS = 54
const MAX_STORED_TEXT_CHARS = 1200
const MAX_COMMENTS_PER_NODE = 6

export function normalizeRawItemStatus(raw: string | null | undefined): DagRawItemStatus {
  const s = (raw || '').trim().toLowerCase().replace(/[\s-]+/g, '_')
  if (s === 'in_progress' || s === 'inprogress' || s === 'working' || s === 'active') {
    return 'in_progress'
  }
  if (s === 'planned' || s === 'todo' || s === 'open' || s === 'backlog') {
    return 'planned'
  }
  if (s === 'needs_you' || s === 'needsyou' || s === 'needs_approval' || s === 'approval') {
    return 'needs_you'
  }
  if (s === 'waiting' || s === 'blocked' || s === 'snoozed') {
    return 'waiting'
  }
  if (s === 'done' || s === 'completed' || s === 'closed' || s === 'merged') {
    return 'done'
  }
  if (s === 'cancelled' || s === 'canceled' || s === 'dropped') {
    return 'cancelled'
  }
  return 'unknown'
}

export function isTerminalItemStatus(status: DagRawItemStatus): boolean {
  return status === 'done' || status === 'cancelled'
}

export function isActiveWorkerState(state: string | null | undefined): boolean {
  const s = (state || '').trim().toLowerCase()
  return s === 'working' || s === 'running' || s === 'active' || s === 'starting' || s === 'waiting'
}

export function emptyWorkerStats(): WorkerStats {
  return { active: 0, finished: 0, total: 0 }
}

/**
 * Summarizes raw CLI worker rows into deduplicated active / finished / total counts.
 */
export function summarizeWorkers(workers: readonly CliBotWorkRow[]): WorkerStats {
  const byKey = new Map<string, boolean>()
  for (let i = 0; i < workers.length; i += 1) {
    const w = workers[i]
    if (!w || typeof w !== 'object') continue
    const key =
      (typeof w.dispatchId === 'string' && w.dispatchId.trim()) ||
      (typeof w.id === 'string' && w.id.trim()) ||
      `row:${i}`
    const isActive = isActiveWorkerState(w.state)
    const prev = byKey.get(key)
    if (prev === undefined) {
      byKey.set(key, isActive)
    } else if (isActive) {
      byKey.set(key, true)
    }
  }
  let active = 0
  for (const isAct of byKey.values()) {
    if (isAct) active += 1
  }
  const total = byKey.size
  return { active, finished: Math.max(0, total - active), total }
}

function cleanText(raw: string | null | undefined, maxLen = MAX_STORED_TEXT_CHARS): string | null {
  if (typeof raw !== 'string') return null
  const trimmed = raw.trim()
  if (!trimmed) return null
  if (trimmed.length <= maxLen) return trimmed
  return `${trimmed.slice(0, Math.max(1, maxLen - 1)).trimEnd()}…`
}

export function buildShortTitle(title: string, maxLen = MAX_SHORT_TITLE_CHARS): string {
  const cleaned = title.replace(/\s+/g, ' ').trim()
  if (cleaned.length <= maxLen) return cleaned
  return `${cleaned.slice(0, Math.max(1, maxLen - 1)).trimEnd()}…`
}

const LINEAR_ISSUE_URL_RE =
  /^https?:\/\/linear\.app\/([A-Za-z0-9_-]{1,64})\/issue\/([A-Za-z][A-Za-z0-9]{0,9}-\d+)(?:\/[^?#\s]*)?(?:[?#][^\s]*)?$/i
const LINEAR_ISSUE_IN_TEXT_RE =
  /https?:\/\/linear\.app\/([A-Za-z0-9_-]{1,64})\/issue\/([A-Za-z][A-Za-z0-9]{0,9}-\d+)(?![A-Za-z0-9_-])(?:\/[^\s<>"')\]`]+)?/gi

/**
 * Parses a Linear Issue URL (`https://linear.app/<workspace>/issue/<KEY>` with optional slug/query/hash)
 * into a normalized `{ key, url }` pair, or returns `null` for any non-Linear / malformed URL.
 */
export function parseLinearIssueFromUrl(rawUrl: string | null | undefined): DagLinearIssue | null {
  if (typeof rawUrl !== 'string') return null
  const trimmed = rawUrl.trim()
  if (!trimmed) return null
  const match = LINEAR_ISSUE_URL_RE.exec(trimmed)
  if (!match) return null
  const workspace = match[1]
  const key = match[2].toUpperCase()
  return {
    key,
    url: `https://linear.app/${workspace}/issue/${key}`
  }
}

/**
 * Extracts the first valid Linear Issue URL embedded in free-form text (e.g. item description).
 */
export function parseLinearIssueFromText(text: string | null | undefined): DagLinearIssue | null {
  if (typeof text !== 'string' || !text.trim()) return null
  LINEAR_ISSUE_IN_TEXT_RE.lastIndex = 0
  let match: RegExpExecArray | null
  while ((match = LINEAR_ISSUE_IN_TEXT_RE.exec(text)) !== null) {
    const workspace = match[1]
    const key = match[2].toUpperCase()
    if (workspace && key) {
      return {
        key,
        url: `https://linear.app/${workspace}/issue/${key}`
      }
    }
  }
  return null
}

/**
 * Extracts a deduplicated, normalized Linear Issue reference from an Orca item.
 * Priority: first valid Linear URL in `item.links` (`ref` / `url` / `href` / string),
 * falling back to `item.description` when `links` has none.
 */
export function extractLinearIssue(
  item: Pick<CliBotItemRow, 'links' | 'description'> | null | undefined
): DagLinearIssue | null {
  if (!item || typeof item !== 'object') return null
  if (Array.isArray(item.links)) {
    for (const link of item.links) {
      if (typeof link === 'string') {
        const parsed = parseLinearIssueFromUrl(link)
        if (parsed) return parsed
        continue
      }
      if (!link || typeof link !== 'object') continue
      const candidates = [link.ref, link.url, link.href]
      for (const candidate of candidates) {
        const parsed = parseLinearIssueFromUrl(candidate)
        if (parsed) return parsed
      }
    }
  }
  return parseLinearIssueFromText(item.description)
}

function extractNumbersFromListChunk(chunk: string): number[] {
  const nums: number[] = []
  const re = /(?:item\s*:\s*|item\s+|#)?(\d+)/gi
  let m: RegExpExecArray | null
  while ((m = re.exec(chunk)) !== null) {
    const val = Number.parseInt(m[1], 10)
    if (Number.isInteger(val) && val > 0) {
      nums.push(val)
    }
  }
  return nums
}

/**
 * Extracts upstream item dependency numbers from free-form Chinese/English text.
 * Supports:
 * - `depends_on: #98`, `depends_on: item:98`, `depends_on: 98`, `depends_on: [98, 99]`
 * - `blocked by #98`, `blocked_by: [98, 99]`, `requires #98`
 * - `依赖 Item 98`, `依赖 #98`, `依赖 item:98`, `依赖 Item 98、99`
 * - `排在 Item 98`, `排在 #98`, `阻塞于 Item 98`, `前置 Item 98`, `前置依赖：#98`
 * - `待 Item 98 ... 合入/收口/完成/之后/后`, `等待 Item 98`
 * - Explicit `item:98` references
 * Always deduplicates, sorts ascending, and removes self-loops (`selfNumber`).
 */
export function parseDependenciesFromText(
  text: string,
  selfNumber: number,
  knownNumbers?: ReadonlySet<number>
): number[] {
  if (!text || !text.trim()) return []
  // Remove markdown backticks so ``排在 `Item 98` 之后`` or ``depends_on: `item:98` `` matches cleanly.
  const normalized = text.replace(/`/g, '')
  const found = new Set<number>()

  const add = (n: number) => {
    if (!Number.isInteger(n) || n <= 0 || n === selfNumber) return
    if (knownNumbers && !knownNumbers.has(n)) return
    found.add(n)
  }

  // 1) English structured directives: depends_on / depends on / blocked_by / blocked by / requires / prerequisite(s)
  const enDirectiveRe =
    /(?:depends[\s_-]*on|blocked[\s_-]*by|requires|prerequisites?)\s*(?::|：|=|\s)\s*(\[[^\]]+\]|(?:(?:item\s*:\s*|item\s+|#)?\d+(?:\s*(?:,|、|\/|&|\+|\band\b|和|与)\s*(?:item\s*:\s*|item\s+|#)?\d+)*))/gi
  let match: RegExpExecArray | null
  while ((match = enDirectiveRe.exec(normalized)) !== null) {
    for (const n of extractNumbersFromListChunk(match[1])) add(n)
  }

  // 2) Chinese explicit dependency phrases: 依赖 / 排在 / 阻塞于 / 前置 / 等待
  // Guard against matching unrelated numbers by requiring Item/item:/# prefix OR a dependency-context suffix.
  const zhDirectiveRe =
    /(?:依赖(?:于)?|排在|阻塞于|前置(?:依赖|任务|项)?(?:\s*[:：])?|等待)\s*((?:(?:item\s*:\s*|item\s+|#)\d+|\d+(?=\s*(?:号|收口|完成|合入|上线|之后|后|、|,|和|与)))(?:\s*(?:,|、|\/|&|\+|和|与)\s*(?:item\s*:\s*|item\s+|#)?\d+)*)/gi
  while ((match = zhDirectiveRe.exec(normalized)) !== null) {
    for (const n of extractNumbersFromListChunk(match[1])) add(n)
  }

  // 3) Chinese "待 Item N ... 合入/收口/完成/之后/后" relay phrasing
  const zhAwaitRe =
    /待\s*((?:item\s*:\s*|item\s+|#)\d+(?:\s*(?:,|、|\/|&|\+|和|与)\s*(?:item\s*:\s*|item\s+|#)?\d+)*)[^。；;\n]{0,64}?(?:之后|后|收口|合入|完成|结束|通过|上线)/gi
  while ((match = zhAwaitRe.exec(normalized)) !== null) {
    for (const n of extractNumbersFromListChunk(match[1])) add(n)
  }

  // 4) Explicit Orca item links: `item:98` (not preceded by word chars)
  const itemLinkRe = /(?<![a-zA-Z0-9_])item:(\d+)(?!\d)/gi
  while ((match = itemLinkRe.exec(normalized)) !== null) {
    const val = Number.parseInt(match[1], 10)
    add(val)
  }

  return Array.from(found).sort((a, b) => a - b)
}

export function extractWaitNote(wait: CliBotItemRow['wait']): string | null {
  if (!wait) return null
  if (typeof wait === 'string') return cleanText(wait, 400)
  if (typeof wait === 'object') {
    if (typeof wait.note === 'string' && wait.note.trim()) return cleanText(wait.note, 400)
    if (typeof wait.text === 'string' && wait.text.trim()) return cleanText(wait.text, 400)
    if (typeof wait.reason === 'string' && wait.reason.trim()) return cleanText(wait.reason, 400)
  }
  return null
}

export function extractQuestionText(question: unknown): string | null {
  if (!question) return null
  if (typeof question === 'string') return cleanText(question, 1000)
  if (typeof question === 'object') {
    const q = question as Record<string, unknown>
    if (typeof q.text === 'string') return cleanText(q.text, 1000)
    if (typeof q.ask === 'string') return cleanText(q.ask, 1000)
    if (typeof q.gist === 'string') return cleanText(q.gist, 1000)
    if (Array.isArray(q.questions) && q.questions.length > 0) {
      const first = q.questions[0] as Record<string, unknown>
      if (typeof first?.ask === 'string') return cleanText(first.ask, 1000)
      if (typeof first?.text === 'string') return cleanText(first.text, 1000)
    }
  }
  return null
}

export function extractQuestionGist(question: unknown): string | null {
  if (!question || typeof question !== 'object') return null
  const q = question as Record<string, unknown>
  if (typeof q.gist === 'string') return cleanText(q.gist, 500)
  return null
}

export function extractQuestionDecisions(question: unknown): DagQuestionDecision[] {
  if (!question || typeof question !== 'object') return []
  const q = question as Record<string, unknown>
  const rawList = Array.isArray(q.decisions)
    ? q.decisions
    : Array.isArray(q.questions)
      ? q.questions
      : []
  const decisions: DagQuestionDecision[] = []
  for (const raw of rawList) {
    if (!raw || typeof raw !== 'object') continue
    const item = raw as Record<string, unknown>
    const qText =
      cleanText(typeof item.question === 'string' ? item.question : null, 300) ||
      cleanText(typeof item.ask === 'string' ? item.ask : null, 300) ||
      cleanText(typeof item.text === 'string' ? item.text : null, 300)
    if (!qText) continue
    const rawReplies = Array.isArray(item.replies)
      ? item.replies
      : Array.isArray(item.options)
        ? item.options
        : []
    const replies: DagQuestionReply[] = []
    for (const r of rawReplies) {
      if (typeof r === 'string') {
        const label = cleanText(r, 160)
        if (label) replies.push({ label, detail: null, recommended: false })
        continue
      }
      if (!r || typeof r !== 'object') continue
      const rep = r as Record<string, unknown>
      const label = cleanText(
        typeof rep.label === 'string'
          ? rep.label
          : typeof rep.text === 'string'
            ? rep.text
            : null,
        160
      )
      if (!label) continue
      replies.push({
        label,
        detail: cleanText(typeof rep.detail === 'string' ? rep.detail : null, 200),
        recommended: Boolean(rep.recommended)
      })
    }
    decisions.push({
      question: qText,
      replies,
      multi: Boolean(item.multi)
    })
  }
  return decisions
}

export function parseItemDependencies(
  item: CliBotItemRow,
  knownNumbers?: ReadonlySet<number>
): number[] {
  const parts: string[] = []
  if (item.title) parts.push(item.title)
  if (item.description) parts.push(item.description)
  if (item.doneMeans) parts.push(item.doneMeans)
  const waitNote = extractWaitNote(item.wait)
  if (waitNote) parts.push(waitNote)
  const questionText = extractQuestionText(item.question)
  if (questionText) parts.push(questionText)
  if (Array.isArray(item.comments)) {
    for (const c of item.comments) {
      if (c && typeof c.text === 'string' && c.text.trim()) {
        parts.push(c.text)
      }
    }
  }
  const combined = parts.join('\n')
  return parseDependenciesFromText(combined, item.number, knownNumbers)
}

/**
 * Resolves the effective DAG command deck status for an item.
 */
export function resolveDagNodeStatus(input: {
  rawStatus: DagRawItemStatus
  hasWorkingWorker: boolean
  activeBlockerCount: number
}): DagNodeStatus {
  if (input.rawStatus === 'done') return 'done'
  if (input.rawStatus === 'cancelled') return 'cancelled'
  if (input.rawStatus === 'needs_you') return 'needs_you'
  if (input.rawStatus === 'in_progress' || input.hasWorkingWorker) return 'working'
  if (input.activeBlockerCount > 0) return 'blocked'
  if (input.rawStatus === 'waiting') return 'waiting'
  return 'ready'
}

/**
 * Detects directed cycles in edges (from -> to) using deterministic 3-color DFS
 * and splits edges into acyclic DAG edges + back-edges (`cycleEdges`).
 * Guarantees topological layering can NEVER enter an infinite loop.
 */
export function partitionAcyclicEdges(
  nodeNumbers: readonly number[],
  edges: ReadonlyArray<{ from: number; to: number }>
): {
  acyclicEdges: Array<{ from: number; to: number }>
  cycleEdges: Array<{ from: number; to: number }>
} {
  const sortedNodes = [...nodeNumbers].sort((a, b) => a - b)
  const adj = new Map<number, number[]>()
  for (const n of sortedNodes) adj.set(n, [])

  const uniqueEdges: Array<{ from: number; to: number }> = []
  const seen = new Set<string>()
  for (const e of edges) {
    if (e.from === e.to) continue
    if (!adj.has(e.from) || !adj.has(e.to)) continue
    const key = `${e.from}->${e.to}`
    if (seen.has(key)) continue
    seen.add(key)
    uniqueEdges.push({ from: e.from, to: e.to })
    adj.get(e.from)!.push(e.to)
  }
  for (const list of adj.values()) list.sort((a, b) => a - b)

  // 0 = unvisited, 1 = visiting (on stack), 2 = visited
  const color = new Map<number, 0 | 1 | 2>()
  const backEdgeKeys = new Set<string>()

  const dfs = (u: number) => {
    color.set(u, 1)
    for (const v of adj.get(u) || []) {
      const c = color.get(v) ?? 0
      if (c === 1) {
        backEdgeKeys.add(`${u}->${v}`)
      } else if (c === 0) {
        dfs(v)
      }
    }
    color.set(u, 2)
  }

  for (const n of sortedNodes) {
    if ((color.get(n) ?? 0) === 0) dfs(n)
  }

  const acyclicEdges: Array<{ from: number; to: number }> = []
  const cycleEdges: Array<{ from: number; to: number }> = []
  for (const e of uniqueEdges) {
    if (backEdgeKeys.has(`${e.from}->${e.to}`)) {
      cycleEdges.push(e)
    } else {
      acyclicEdges.push(e)
    }
  }
  return { acyclicEdges, cycleEdges }
}

/**
 * Computes longest-path topological layer (`layer = 0` for roots, `max(parent.layer) + 1` for dependents)
 * and connected component IDs on an acyclic edge set.
 */
export function computeTopologicalLayers(
  nodeNumbers: readonly number[],
  acyclicEdges: ReadonlyArray<{ from: number; to: number }>
): {
  layers: Map<number, number>
  laneOrder: Map<number, number>
  componentIds: Map<number, number>
} {
  const sortedNodes = [...nodeNumbers].sort((a, b) => a - b)
  const inDegree = new Map<number, number>()
  const outAdj = new Map<number, number[]>()
  const inAdj = new Map<number, number[]>()
  const undirected = new Map<number, number[]>()

  for (const n of sortedNodes) {
    inDegree.set(n, 0)
    outAdj.set(n, [])
    inAdj.set(n, [])
    undirected.set(n, [])
  }

  for (const e of acyclicEdges) {
    if (!outAdj.has(e.from) || !outAdj.has(e.to)) continue
    outAdj.get(e.from)!.push(e.to)
    inAdj.get(e.to)!.push(e.from)
    inDegree.set(e.to, (inDegree.get(e.to) ?? 0) + 1)
    undirected.get(e.from)!.push(e.to)
    undirected.get(e.to)!.push(e.from)
  }

  // Kahn's topological sort + longest-path layer assignment
  const layers = new Map<number, number>()
  const queue: number[] = []
  for (const n of sortedNodes) {
    layers.set(n, 0)
    if ((inDegree.get(n) ?? 0) === 0) {
      queue.push(n)
    }
  }

  let head = 0
  while (head < queue.length) {
    const u = queue[head++]
    const uLayer = layers.get(u) ?? 0
    for (const v of outAdj.get(u) || []) {
      const nextLayer = uLayer + 1
      if (nextLayer > (layers.get(v) ?? 0)) {
        layers.set(v, nextLayer)
      }
      const nextIn = (inDegree.get(v) ?? 1) - 1
      inDegree.set(v, nextIn)
      if (nextIn === 0) {
        queue.push(v)
      }
    }
  }

  // Connected components (deterministic order: highest item number component first so newer work is on top)
  const componentIds = new Map<number, number>()
  const visited = new Set<number>()
  let compIdx = 0
  for (const n of [...sortedNodes].reverse()) {
    if (visited.has(n)) continue
    const stack = [n]
    visited.add(n)
    while (stack.length > 0) {
      const curr = stack.pop()!
      componentIds.set(curr, compIdx)
      for (const nxt of undirected.get(curr) || []) {
        if (!visited.has(nxt)) {
          visited.add(nxt)
          stack.push(nxt)
        }
      }
    }
    compIdx++
  }

  // Deterministic barycenter lane ordering within each layer to reduce edge crossings
  const byLayer = new Map<number, number[]>()
  for (const n of sortedNodes) {
    const l = layers.get(n) ?? 0
    if (!byLayer.has(l)) byLayer.set(l, [])
    byLayer.get(l)!.push(n)
  }

  const laneOrder = new Map<number, number>()
  const layerKeys = Array.from(byLayer.keys()).sort((a, b) => a - b)
  for (const l of layerKeys) {
    const group = byLayer.get(l)!
    group.sort((a, b) => {
      if (l > 0) {
        const parentsA = inAdj.get(a) || []
        const parentsB = inAdj.get(b) || []
        const avgA =
          parentsA.length > 0
            ? parentsA.reduce((s, p) => s + (laneOrder.get(p) ?? 0), 0) / parentsA.length
            : Number.MAX_SAFE_INTEGER
        const avgB =
          parentsB.length > 0
            ? parentsB.reduce((s, p) => s + (laneOrder.get(p) ?? 0), 0) / parentsB.length
            : Number.MAX_SAFE_INTEGER
        if (avgA !== avgB) return avgA - avgB
      }
      const compA = componentIds.get(a) ?? 0
      const compB = componentIds.get(b) ?? 0
      if (compA !== compB) return compA - compB
      return b - a
    })
    group.forEach((n, idx) => laneOrder.set(n, idx))
  }

  return { layers, laneOrder, componentIds }
}

function linkWorkersForItem(
  item: CliBotItemRow,
  allWorkers: readonly CliBotWorkRow[]
): DagLinkedWorker[] {
  const workersByDispatch = new Map<string, CliBotWorkRow>()
  for (const w of allWorkers) {
    if (w.dispatchId) {
      workersByDispatch.set(w.dispatchId, w)
    }
  }

  const merged = new Map<string, DagLinkedWorker>()

  // 1) Explicit dispatch links on item
  for (const link of item.links || []) {
    if (!link || typeof link !== 'object') continue
    if (link.kind !== 'dispatch' || !link.ref) continue
    const live = workersByDispatch.get(link.ref)
    const dispatchId = link.ref
    merged.set(dispatchId, {
      id: live?.id ?? null,
      dispatchId,
      title: live?.title || link.title || `Worker ${dispatchId}`,
      agent: live?.agent ?? null,
      state: live?.state || link.state || 'unknown',
      startedAt: live?.startedAt ?? link.startedAt ?? null,
      pr: live?.pr ?? link.pr ?? null,
      sourceTitle: live?.source?.title ?? null
    })
  }

  // 2) Fallback title match (`Item <N>`) for live working workers not yet linked
  const itemTagRe = new RegExp(`(?:^|[^0-9])item\\s*#?\\s*${item.number}(?:$|[^0-9])`, 'i')
  for (const w of allWorkers) {
    if (!w.dispatchId || merged.has(w.dispatchId)) continue
    if (!isActiveWorkerState(w.state)) continue
    if (w.title && itemTagRe.test(w.title)) {
      merged.set(w.dispatchId, {
        id: w.id ?? null,
        dispatchId: w.dispatchId,
        title: w.title,
        agent: w.agent ?? null,
        state: w.state || 'working',
        startedAt: w.startedAt ?? null,
        pr: w.pr ?? null,
        sourceTitle: w.source?.title ?? null
      })
    }
  }

  const list = Array.from(merged.values())
  list.sort((a, b) => {
    const aAct = isActiveWorkerState(a.state) ? 0 : 1
    const bAct = isActiveWorkerState(b.state) ? 0 : 1
    if (aAct !== bAct) return aAct - bAct
    return (b.startedAt ?? 0) - (a.startedAt ?? 0)
  })
  return list
}

const STATUS_SORT_WEIGHT: Record<DagNodeStatus, number> = {
  working: 0,
  needs_you: 1,
  ready: 2,
  blocked: 3,
  waiting: 4,
  done: 5,
  cancelled: 6
}

/**
 * Builds a complete, layout-ready DagSnapshot from raw Orca CLI item + worker rows.
 */
export function buildDagSnapshot(input: {
  selectedBot: string
  selectedHost?: string
  activeBotName: string | null
  hosts?: DagHostInfo[]
  bots: DagBotSummary[]
  items: readonly CliBotItemRow[]
  workers: readonly CliBotWorkRow[]
  automations?: readonly CliAutomationRow[]
  note?: string | null
  updatedAt?: number
  tzOffsetMinutes?: number
}): DagSnapshot {
  const updatedAt = input.updatedAt ?? Date.now()
  const dedupedItems = new Map<number, CliBotItemRow>()
  for (const raw of input.items) {
    if (!raw || !Number.isInteger(raw.number) || raw.number <= 0) continue
    if (!dedupedItems.has(raw.number)) {
      dedupedItems.set(raw.number, raw)
    }
  }

  const knownNumbersByHost = new Map<string, Set<number>>()
  for (const [num, item] of dedupedItems.entries()) {
    const hostKey = item._environment || 'local'
    let set = knownNumbersByHost.get(hostKey)
    if (!set) {
      set = new Set<number>()
      knownNumbersByHost.set(hostKey, set)
    }
    set.add(num)
  }

  const rawStatusByNumber = new Map<number, DagRawItemStatus>()
  const depsByNumber = new Map<number, number[]>()

  for (const [num, item] of dedupedItems.entries()) {
    rawStatusByNumber.set(num, normalizeRawItemStatus(item.status))
    const hostNumbers = knownNumbersByHost.get(item._environment || 'local')
    depsByNumber.set(num, parseItemDependencies(item, hostNumbers))
  }

  const allRawEdges: Array<{ from: number; to: number }> = []
  for (const [num, deps] of depsByNumber.entries()) {
    for (const dep of deps) {
      allRawEdges.push({ from: dep, to: num })
    }
  }

  const nodeNumbers = Array.from(dedupedItems.keys())
  const { acyclicEdges, cycleEdges } = partitionAcyclicEdges(nodeNumbers, allRawEdges)
  const { layers, laneOrder, componentIds } = computeTopologicalLayers(nodeNumbers, acyclicEdges)

  const cycleDepsByNumber = new Map<number, number[]>()
  for (const ce of cycleEdges) {
    if (!cycleDepsByNumber.has(ce.to)) cycleDepsByNumber.set(ce.to, [])
    cycleDepsByNumber.get(ce.to)!.push(ce.from)
  }

  const dependentsByNumber = new Map<number, number[]>()
  for (const e of allRawEdges) {
    if (!dependentsByNumber.has(e.from)) dependentsByNumber.set(e.from, [])
    dependentsByNumber.get(e.from)!.push(e.to)
  }
  for (const list of dependentsByNumber.values()) list.sort((a, b) => a - b)

  const nodes: DagNode[] = []
  for (const [num, item] of dedupedItems.entries()) {
    const rawStatus = rawStatusByNumber.get(num) ?? 'unknown'
    const dependsOn = depsByNumber.get(num) ?? []
    const activeBlockers = dependsOn.filter((dep) => {
      const depStatus = rawStatusByNumber.get(dep) ?? 'unknown'
      return !isTerminalItemStatus(depStatus)
    })
    const workers = linkWorkersForItem(item, input.workers)
    const activeWorkers = workers.filter((w) => isActiveWorkerState(w.state))
    const dagStatus = resolveDagNodeStatus({
      rawStatus,
      hasWorkingWorker: activeWorkers.length > 0,
      activeBlockerCount: activeBlockers.length
    })
    const dependents = dependentsByNumber.get(num) ?? []
    const cycleDependsOn = (cycleDepsByNumber.get(num) ?? []).sort((a, b) => a - b)
    const title = (item.title || `Item #${num}`).trim()
    const comments: DagItemComment[] = (item.comments || [])
      .filter((c) => c && typeof c.text === 'string' && c.text.trim())
      .slice(-MAX_COMMENTS_PER_NODE)
      .map((c) => ({
        id: c.id || '',
        at: typeof c.at === 'number' ? c.at : null,
        text: cleanText(c.text, 600) || ''
      }))

    const linearIssue = extractLinearIssue(item)
    const ownerBotName = item.owner?.name || input.selectedBot
    const planning = extractItemPlanningMeta(
      {
        title,
        description: item.description,
        doneMeans: item.doneMeans,
        botName: ownerBotName === 'all' ? null : ownerBotName
      },
      updatedAt
    )
    const itemEnv =
      typeof item._environment === 'string' && item._environment.trim()
        ? item._environment.trim()
        : null
    const itemHostLabel =
      typeof item._hostLabel === 'string' && item._hostLabel.trim()
        ? item._hostLabel.trim()
        : null
    const waitNote = extractWaitNote(item.wait)
    const autoWake =
      dagStatus === 'waiting'
        ? resolveItemAutoWake({
            itemNumber: num,
            waitNote,
            environment: itemEnv,
            ownerBotId: item.owner?.botId ?? null,
            automations: input.automations,
            now: updatedAt,
            tzOffsetMinutes: input.tzOffsetMinutes
          })
        : undefined
    const node: DagNode = {
      number: num,
      uid: item.uid || `item-${num}`,
      botName: ownerBotName,
      ...(itemEnv ? { environment: itemEnv } : {}),
      ...(itemHostLabel ? { hostLabel: itemHostLabel } : {}),
      title,
      shortTitle: buildShortTitle(title),
      description: cleanText(item.description, MAX_STORED_TEXT_CHARS),
      doneMeans: cleanText(item.doneMeans, MAX_STORED_TEXT_CHARS),
      rawStatus,
      dagStatus,
      chatId: typeof item.chat?.id === 'string' && item.chat.id.trim() ? item.chat.id.trim() : null,
      chatTitle: item.chat?.title ?? null,
      chatKind: item.chat?.kind ?? null,
      waitNote,
      ...(autoWake ? { autoWake } : {}),
      questionText: extractQuestionText(item.question),
      questionGist: extractQuestionGist(item.question),
      questionDecisions: extractQuestionDecisions(item.question),
      closeNote: cleanText(item.closeNote, 400),
      ...(linearIssue ? { linearIssue } : {}),
      project: planning.project,
      projectSource: planning.projectSource,
      ...(planning.track ? { track: planning.track } : {}),
      ...(planning.priority ? { priority: planning.priority } : {}),
      ...(planning.due ? { due: planning.due } : {}),
      dependsOn,
      activeBlockers,
      dependents,
      cycleDependsOn,
      layer: layers.get(num) ?? 0,
      laneIndex: laneOrder.get(num) ?? 0,
      componentId: componentIds.get(num) ?? 0,
      isInChain: dependsOn.length > 0 || dependents.length > 0,
      workers,
      activeWorkers,
      comments,
      createdAt: typeof item.createdAt === 'number' ? item.createdAt : null,
      updatedAt: typeof item.updatedAt === 'number' ? item.updatedAt : null,
      closedAt: typeof item.closedAt === 'number' ? item.closedAt : null
    }
    nodes.push(node)
  }

  nodes.sort((a, b) => {
    const wa = STATUS_SORT_WEIGHT[a.dagStatus] ?? 9
    const wb = STATUS_SORT_WEIGHT[b.dagStatus] ?? 9
    if (wa !== wb) return wa - wb
    if (a.layer !== b.layer) return a.layer - b.layer
    return b.number - a.number
  })

  const nodeByNumber = new Map(nodes.map((n) => [n.number, n]))
  const edges: DagEdge[] = []
  const cycleKeySet = new Set(cycleEdges.map((e) => `${e.from}->${e.to}`))

  for (const e of allRawEdges) {
    const id = `${e.from}->${e.to}`
    const isCycle = cycleKeySet.has(id)
    const fromNode = nodeByNumber.get(e.from)
    let state: DagEdge['state'] = 'blocked'
    if (isCycle) {
      state = 'cycle'
    } else if (!fromNode || isTerminalItemStatus(fromNode.rawStatus)) {
      state = 'done'
    } else if (fromNode.dagStatus === 'working') {
      state = 'active'
    } else {
      state = 'blocked'
    }
    edges.push({ id, from: e.from, to: e.to, state, isCycle })
  }

  const stats: DagStats = {
    totalOpen: 0,
    totalAll: nodes.length,
    working: 0,
    ready: 0,
    blocked: 0,
    needsYou: 0,
    globalNeedsYou: 0,
    waiting: 0,
    waitingScheduled: 0,
    waitingUnscheduled: 0,
    done: 0,
    cancelled: 0,
    activeWorkers: 0,
    finishedWorkers: 0,
    totalWorkers: 0,
    globalActiveWorkers: 0,
    globalFinishedWorkers: 0,
    globalTotalWorkers: 0,
    runningChats: 0,
    globalRunningChats: 0,
    linearLinkedCount: 0,
    overdueOrUrgent: 0,
    p0Count: 0,
    edgeCount: edges.length,
    cycleEdgeCount: cycleEdges.length
  }

  // Track unique workers in the selected scope from canonical CLI `bot work list` rows.
  // Only fall back to historical item-linked dispatches when CLI work list is empty,
  // while still folding in any active item-linked worker so live activity is never missed.
  const hasCliWorkers = input.workers.length > 0
  const scopedWorkers = new Map<string, boolean>()
  for (let i = 0; i < input.workers.length; i += 1) {
    const w = input.workers[i]
    if (!w || typeof w !== 'object') continue
    const key =
      (typeof w.dispatchId === 'string' && w.dispatchId.trim()) ||
      (typeof w.id === 'string' && w.id.trim()) ||
      `cli:${i}`
    const isAct = isActiveWorkerState(w.state)
    if (!scopedWorkers.has(key) || isAct) {
      scopedWorkers.set(key, isAct)
    }
  }

  for (const n of nodes) {
    if (n.dagStatus === 'done') stats.done++
    else if (n.dagStatus === 'cancelled') stats.cancelled++
    else {
      stats.totalOpen++
      if (n.linearIssue) stats.linearLinkedCount = (stats.linearLinkedCount ?? 0) + 1
      if (n.priority === 'P0') stats.p0Count = (stats.p0Count ?? 0) + 1
      if (n.due && n.due.daysRemaining <= 7) {
        stats.overdueOrUrgent = (stats.overdueOrUrgent ?? 0) + 1
      }
      if (n.dagStatus === 'working') stats.working++
      else if (n.dagStatus === 'ready') stats.ready++
      else if (n.dagStatus === 'blocked') stats.blocked++
      else if (n.dagStatus === 'needs_you') stats.needsYou++
      else if (n.dagStatus === 'waiting') {
        stats.waiting++
        if (isScheduledWaitingNode(n)) {
          stats.waitingScheduled = (stats.waitingScheduled ?? 0) + 1
        } else {
          stats.waitingUnscheduled = (stats.waitingUnscheduled ?? 0) + 1
        }
      }
    }
    for (const w of n.workers) {
      if (!w.dispatchId) continue
      const isAct = isActiveWorkerState(w.state)
      if (!hasCliWorkers || isAct) {
        if (!scopedWorkers.has(w.dispatchId) || isAct) {
          scopedWorkers.set(w.dispatchId, isAct)
        }
      }
    }
  }

  let activeCount = 0
  for (const isAct of scopedWorkers.values()) {
    if (isAct) activeCount++
  }
  stats.activeWorkers = activeCount
  stats.totalWorkers = scopedWorkers.size
  stats.finishedWorkers = Math.max(0, stats.totalWorkers - stats.activeWorkers)

  if (input.bots.length > 0) {
    let gActive = 0
    let gTotal = 0
    let gNeeds = 0
    let gChats = 0
    for (const b of input.bots) {
      gActive += Math.max(0, b.activeWorkerCount || 0)
      gTotal += Math.max(0, b.totalWorkerCount || 0)
      gNeeds += Math.max(0, b.needsYouCount || 0)
      gChats += Math.max(0, b.runningChatCount || 0)
    }
    stats.globalActiveWorkers = Math.max(gActive, stats.activeWorkers)
    stats.globalTotalWorkers = Math.max(gTotal, stats.totalWorkers, stats.globalActiveWorkers)
    stats.globalFinishedWorkers = Math.max(0, stats.globalTotalWorkers - stats.globalActiveWorkers)
    stats.globalNeedsYou = Math.max(gNeeds, stats.needsYou)
    stats.globalRunningChats = Math.max(gChats, stats.runningChats || 0)
  } else {
    stats.globalActiveWorkers = stats.activeWorkers
    stats.globalTotalWorkers = stats.totalWorkers
    stats.globalFinishedWorkers = stats.finishedWorkers
    stats.globalNeedsYou = stats.needsYou
    stats.globalRunningChats = stats.runningChats || 0
  }

  const projects = buildPlanningSummaries(nodes, 'project')
  const botProjects = buildPlanningSummaries(nodes, 'bot')

  return {
    selectedBot: input.selectedBot,
    ...(input.selectedHost ? { selectedHost: input.selectedHost } : {}),
    activeBotName: input.activeBotName,
    ...(input.hosts && input.hosts.length > 0 ? { hosts: input.hosts } : {}),
    bots: input.bots,
    nodes,
    edges,
    projects,
    botProjects,
    globalNeedsYouItems: nodes.filter((n) => n.dagStatus === 'needs_you'),
    chatStats: {
      running: 0,
      items: [],
      globalRunning: 0,
      globalItems: [],
      byBot: {}
    },
    stats,
    note: input.note ?? null,
    updatedAt
  }
}

/**
 * Computes exact coordinates and smooth SVG cubic Bezier curve paths for a visible subset of DAG nodes/edges.
 * Re-computes compact relative layers on the visible subset so hidden Done nodes don't leave empty columns.
 */
export function computeDagLayout(
  visibleNodes: readonly DagNode[],
  visibleEdges: readonly DagEdge[],
  options: DagLayoutOptions = {}
): DagLayoutResult {
  const direction = options.direction ?? 'LR'
  const nodeWidth = options.nodeWidth ?? 232
  const nodeHeight = options.nodeHeight ?? 116
  const layerGap = options.layerGap ?? (direction === 'LR' ? 76 : 64)
  const siblingGap = options.siblingGap ?? (direction === 'LR' ? 22 : 24)
  const paddingX = options.paddingX ?? 20
  const paddingY = options.paddingY ?? 24

  if (visibleNodes.length === 0) {
    return {
      direction,
      width: paddingX * 2,
      height: paddingY * 2,
      layerCount: 0,
      nodes: {},
      edges: []
    }
  }

  const visibleSet = new Set(visibleNodes.map((n) => n.number))
  const filteredEdges = visibleEdges.filter((e) => visibleSet.has(e.from) && visibleSet.has(e.to))
  const acyclic = filteredEdges.filter((e) => !e.isCycle)

  const { layers, laneOrder } = computeTopologicalLayers(
    visibleNodes.map((n) => n.number),
    acyclic
  )

  const byLayer = new Map<number, DagNode[]>()
  let maxLayer = 0
  for (const n of visibleNodes) {
    const l = layers.get(n.number) ?? 0
    if (l > maxLayer) maxLayer = l
    if (!byLayer.has(l)) byLayer.set(l, [])
    byLayer.get(l)!.push(n)
  }

  let maxNodesInAnyLayer = 1
  for (const group of byLayer.values()) {
    group.sort((a, b) => (laneOrder.get(a.number) ?? 0) - (laneOrder.get(b.number) ?? 0))
    if (group.length > maxNodesInAnyLayer) maxNodesInAnyLayer = group.length
  }

  const layerCount = maxLayer + 1
  const nodesPos: Record<number, DagLayoutNode> = {}

  if (direction === 'LR') {
    const maxColHeight =
      maxNodesInAnyLayer * nodeHeight + Math.max(0, maxNodesInAnyLayer - 1) * siblingGap
    for (let l = 0; l < layerCount; l++) {
      const group = byLayer.get(l) || []
      const colHeight = group.length * nodeHeight + Math.max(0, group.length - 1) * siblingGap
      const startY = paddingY + Math.round((maxColHeight - colHeight) / 2)
      const x = paddingX + l * (nodeWidth + layerGap)
      group.forEach((n, idx) => {
        nodesPos[n.number] = {
          number: n.number,
          layer: l,
          order: idx,
          x,
          y: startY + idx * (nodeHeight + siblingGap),
          width: nodeWidth,
          height: nodeHeight
        }
      })
    }
    const width = paddingX * 2 + layerCount * nodeWidth + Math.max(0, layerCount - 1) * layerGap
    const height = paddingY * 2 + maxColHeight
    const layoutEdges = buildBezierEdges(filteredEdges, nodesPos, 'LR')
    return { direction: 'LR', width, height, layerCount, nodes: nodesPos, edges: layoutEdges }
  } else {
    const maxRowWidth =
      maxNodesInAnyLayer * nodeWidth + Math.max(0, maxNodesInAnyLayer - 1) * siblingGap
    for (let l = 0; l < layerCount; l++) {
      const group = byLayer.get(l) || []
      const rowWidth = group.length * nodeWidth + Math.max(0, group.length - 1) * siblingGap
      const startX = paddingX + Math.round((maxRowWidth - rowWidth) / 2)
      const y = paddingY + l * (nodeHeight + layerGap)
      group.forEach((n, idx) => {
        nodesPos[n.number] = {
          number: n.number,
          layer: l,
          order: idx,
          x: startX + idx * (nodeWidth + siblingGap),
          y,
          width: nodeWidth,
          height: nodeHeight
        }
      })
    }
    const width = paddingX * 2 + maxRowWidth
    const height = paddingY * 2 + layerCount * nodeHeight + Math.max(0, layerCount - 1) * layerGap
    const layoutEdges = buildBezierEdges(filteredEdges, nodesPos, 'TB')
    return { direction: 'TB', width, height, layerCount, nodes: nodesPos, edges: layoutEdges }
  }
}

function buildBezierEdges(
  edges: readonly DagEdge[],
  pos: Record<number, DagLayoutNode>,
  direction: 'LR' | 'TB'
): DagLayoutEdge[] {
  const result: DagLayoutEdge[] = []
  for (const e of edges) {
    const src = pos[e.from]
    const dst = pos[e.to]
    if (!src || !dst) continue

    if (direction === 'LR') {
      const startX = src.x + src.width
      const startY = src.y + Math.round(src.height / 2)
      const endX = dst.x
      const endY = dst.y + Math.round(dst.height / 2)
      let path: string
      if (e.isCycle || endX <= startX) {
        // Loop-back smooth arc over the top
        const arcY = Math.min(src.y, dst.y) - 34
        path = `M ${startX} ${startY} C ${startX + 42} ${arcY}, ${endX - 42} ${arcY}, ${endX} ${endY}`
      } else {
        const dx = Math.max(36, Math.round((endX - startX) * 0.5))
        path = `M ${startX} ${startY} C ${startX + dx} ${startY}, ${endX - dx} ${endY}, ${endX} ${endY}`
      }
      result.push({
        id: e.id,
        from: e.from,
        to: e.to,
        state: e.state,
        isCycle: e.isCycle,
        path,
        startX,
        startY,
        endX,
        endY
      })
    } else {
      const startX = src.x + Math.round(src.width / 2)
      const startY = src.y + src.height
      const endX = dst.x + Math.round(dst.width / 2)
      const endY = dst.y
      let path: string
      if (e.isCycle || endY <= startY) {
        const arcX = Math.max(src.x + src.width, dst.x + dst.width) + 38
        path = `M ${startX} ${startY} C ${arcX} ${startY + 24}, ${arcX} ${endY - 24}, ${endX} ${endY}`
      } else {
        const dy = Math.max(30, Math.round((endY - startY) * 0.5))
        path = `M ${startX} ${startY} C ${startX} ${startY + dy}, ${endX} ${endY - dy}, ${endX} ${endY}`
      }
      result.push({
        id: e.id,
        from: e.from,
        to: e.to,
        state: e.state,
        isCycle: e.isCycle,
        path,
        startX,
        startY,
        endX,
        endY
      })
    }
  }
  return result
}
