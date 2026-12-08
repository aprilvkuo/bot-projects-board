import type {
  DagDueInfo,
  DagNode,
  DagNodeStatus,
  DueUrgency,
  ItemPriority,
  PlanningGroupBy,
  PlanningProjectSource,
  PlanningProjectSummary,
  PlanningSortMode
} from './protocol'

export interface ItemPlanningTextInput {
  title?: string | null
  description?: string | null
  doneMeans?: string | null
  botName?: string | null
}

export interface ParsedProjectMeta {
  project: string
  projectSource: PlanningProjectSource
  track: string | null
}

export interface ItemPlanningMeta {
  project: string
  projectSource: PlanningProjectSource
  track: string | null
  priority: ItemPriority | null
  due: DagDueInfo | null
}

const PRIORITY_RANK_MAP: Record<ItemPriority, number> = {
  P0: 0,
  P1: 1,
  P2: 2,
  P3: 3
}

const PLANNING_STATUS_RANK: Record<DagNodeStatus, number> = {
  needs_you: 0,
  working: 1,
  ready: 2,
  blocked: 3,
  waiting: 4,
  done: 5,
  cancelled: 6
}

const SENTINEL_PROJECT_VALUES = new Set([
  '',
  'none',
  'null',
  'nil',
  'n/a',
  'na',
  '-',
  '—',
  '无',
  '未分组',
  'default',
  'all'
])

const ASCII_TOKEN_RE = /^[A-Za-z0-9][A-Za-z0-9._-]{0,39}$/

function cleanMetaValue(raw: string | null | undefined, maxLen = 40): string | null {
  if (typeof raw !== 'string') return null
  const stripped = raw
    .replace(/[`'"“”‘’]/g, '')
    .replace(/\s+/g, ' ')
    .trim()
  if (!stripped) return null
  if (SENTINEL_PROJECT_VALUES.has(stripped.toLowerCase())) return null
  if (stripped.length <= maxLen) return stripped
  return stripped.slice(0, maxLen).trim()
}

function normalizeTrackLabel(raw: string): string {
  // Unify pure ASCII track tokens (e.g. `RSI` / `rsi` -> `rsi`) so items don't split across case variants.
  if (ASCII_TOKEN_RE.test(raw)) {
    return raw.toLowerCase()
  }
  return raw
}

function normalizePriorityToken(raw: string | null | undefined): ItemPriority | null {
  if (typeof raw !== 'string') return null
  const up = raw.trim().toUpperCase()
  if (up === 'P0' || up === 'P1' || up === 'P2' || up === 'P3') {
    return up
  }
  return null
}

/**
 * Extracts explicit metadata lines from the top of an item's description (first 4 non-empty lines),
 * plus any line-leading structured directives.
 */
function extractMetadataHeader(description: string | null | undefined): string {
  if (typeof description !== 'string' || !description.trim()) return ''
  const lines = description
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter(Boolean)
  return lines.slice(0, 4).join('\n')
}

const PROJECT_DIRECTIVE_RE =
  /(?:^|[\n|;；])\s*(?:project|项目)\s*[:：=]\s*([^\|\n,，;；]+?)(?=\s*(?:[\n|;；,，]|$))/i
const TRACK_DIRECTIVE_RE =
  /(?:^|[\n|;；])\s*track\s*[:：=]\s*([^\|\n,，;；]+?)(?=\s*(?:[\n|;；,，]|$))/i
const TITLE_PRIO_TRACK_RE =
  /^\s*[\[\(【]\s*(P[0-3])\s*[·•|/／\-–—:]\s*([^\[\]\(\)【】]+?)\s*[\]\)】]/i
const TITLE_TRACK_PRIO_RE =
  /^\s*[\[\(【]\s*([^\[\]\(\)【】·•|/／\-–—:]+?)\s*[·•|/／\-–—:]\s*(P[0-3])\s*[\]\)】]/i
const TITLE_KEYED_PROJECT_RE =
  /^\s*[\[\(【]\s*(project|track)\s*[:：=]\s*([^\[\]\(\)【】]+?)\s*[\]\)】]/i

/**
 * Resolves the Project / Track classification for an Orca Item.
 * Precedence:
 * 1. `project: <name>` in description metadata header
 * 2. `track: <name>` in description metadata header
 * 3. Title prefix `[P0 · rsi]` / `[rsi · P0]` / `[track: rsi]` / `[project: foo]`
 * 4. Owning Bot name fallback (e.g. `egg`, `dashboard`, `rsi-kaggle`)
 * 5. `未分组`
 */
export function parseProjectAndTrack(input: ItemPlanningTextInput): ParsedProjectMeta {
  const header = extractMetadataHeader(input.description)
  const title = typeof input.title === 'string' ? input.title.trim() : ''

  let explicitProject: string | null = null
  let explicitTrack: string | null = null

  if (header) {
    const pm = PROJECT_DIRECTIVE_RE.exec(header)
    if (pm) explicitProject = cleanMetaValue(pm[1])
    const tm = TRACK_DIRECTIVE_RE.exec(header)
    if (tm) {
      const cleaned = cleanMetaValue(tm[1])
      if (cleaned) explicitTrack = normalizeTrackLabel(cleaned)
    }
  }

  if (!explicitProject && !explicitTrack && title) {
    const keyed = TITLE_KEYED_PROJECT_RE.exec(title)
    if (keyed) {
      const kind = keyed[1].toLowerCase()
      const val = cleanMetaValue(keyed[2])
      if (val) {
        if (kind === 'project') explicitProject = val
        else explicitTrack = normalizeTrackLabel(val)
      }
    } else {
      const pt = TITLE_PRIO_TRACK_RE.exec(title)
      if (pt) {
        const val = cleanMetaValue(pt[2])
        if (val) explicitTrack = normalizeTrackLabel(val)
      } else {
        const tp = TITLE_TRACK_PRIO_RE.exec(title)
        if (tp) {
          const val = cleanMetaValue(tp[1])
          if (val) explicitTrack = normalizeTrackLabel(val)
        }
      }
    }
  }

  if (explicitProject) {
    return {
      project: explicitProject,
      projectSource: 'project',
      track: explicitTrack
    }
  }

  if (explicitTrack) {
    return {
      project: explicitTrack,
      projectSource: 'track',
      track: explicitTrack
    }
  }

  const botFallback = cleanMetaValue(input.botName, 48)
  if (botFallback) {
    return {
      project: botFallback,
      projectSource: 'bot',
      track: null
    }
  }

  return {
    project: '未分组',
    projectSource: 'ungrouped',
    track: null
  }
}

const PRIORITY_DIRECTIVE_RE =
  /(?:^|[\s|;,，；(（\[【])(?:priority|prio|优先级)\s*[:：=]\s*(P[0-3])(?![A-Za-z0-9_])/i
const TITLE_STANDALONE_PRIO_RE = /^\s*[\[\(【]\s*(P[0-3])\s*[\]\)】]/i
const TITLE_LEADING_PRIO_RE = /^\s*(P[0-3])\s*[:：\-·•]\s+/i

/**
 * Parses normalized item priority (`P0` | `P1` | `P2` | `P3`) from description metadata or title prefix.
 */
export function parsePriority(input: Pick<ItemPlanningTextInput, 'title' | 'description'>): ItemPriority | null {
  const header = extractMetadataHeader(input.description)
  if (header) {
    const m = PRIORITY_DIRECTIVE_RE.exec(header)
    if (m) return normalizePriorityToken(m[1])
  }

  const title = typeof input.title === 'string' ? input.title.trim() : ''
  if (title) {
    const pt = TITLE_PRIO_TRACK_RE.exec(title)
    if (pt) return normalizePriorityToken(pt[1])
    const tp = TITLE_TRACK_PRIO_RE.exec(title)
    if (tp) return normalizePriorityToken(tp[2])
    const sp = TITLE_STANDALONE_PRIO_RE.exec(title)
    if (sp) return normalizePriorityToken(sp[1])
    const lp = TITLE_LEADING_PRIO_RE.exec(title)
    if (lp) return normalizePriorityToken(lp[1])
    const tm = PRIORITY_DIRECTIVE_RE.exec(title)
    if (tm) return normalizePriorityToken(tm[1])
  }

  if (typeof input.description === 'string' && input.description.trim()) {
    const m = PRIORITY_DIRECTIVE_RE.exec(input.description)
    if (m) return normalizePriorityToken(m[1])
  }

  return null
}

function toDateObj(now?: Date | number): Date {
  if (now instanceof Date) return now
  if (typeof now === 'number' && Number.isFinite(now)) return new Date(now)
  return new Date()
}

function daysInMonth(year: number, month: number): number {
  return new Date(year, month, 0).getDate()
}

function formatIsoDate(year: number, month: number, day: number): string | null {
  if (!Number.isInteger(year) || !Number.isInteger(month) || !Number.isInteger(day)) return null
  if (year < 2000 || year > 2100) return null
  if (month < 1 || month > 12) return null
  if (day < 1 || day > daysInMonth(year, month)) return null
  return `${String(year).padStart(4, '0')}-${String(month).padStart(2, '0')}-${String(day).padStart(2, '0')}`
}

function resolveYearForMonthDay(month: number, nowDate: Date): number {
  const currentYear = nowDate.getFullYear()
  const currentMonth = nowDate.getMonth() + 1
  // Year-end rollover: in Oct-Dec, a Jan-Mar deadline refers to next year
  if (currentMonth >= 10 && month <= 3) {
    return currentYear + 1
  }
  return currentYear
}

// Tier 1: explicit structured key-value directives (`due: YYYY-MM-DD`, `deadline: 2026-12-14`, `截止: 12-14`)
const DUE_KV_FULL_RE =
  /(?:^|[\s|;,，；(（\[【])(?:due[\s_-]*date|due|deadline|ddl|截止日期|截止日|截止时间|截止)\s*[:：=]\s*(\d{4})[-/.年](\d{1,2})[-/.月](\d{1,2})[日号]?(?!\d)/i
const DUE_KV_MD_RE =
  /(?:^|[\s|;,，；(（\[【])(?:due[\s_-]*date|due|deadline|ddl|截止日期|截止日|截止时间|截止)\s*[:：=]\s*(\d{1,2})(?:[-/]|月)(\d{1,2})[日号]?(?!\d)/i

// Tier 2: contextual deadline phrases (`12-14 截止`, `2026-12-14 倒计时`, `截止至 12-14`, `DDL 12-14`)
const DUE_CTX_AFTER_FULL_RE =
  /(?<!\d)(\d{4})[-/年](\d{1,2})[-/月](\d{1,2})[日号]?\s*(?:前\s*)?(?:截止|倒计时|DDL|deadline|结赛|封榜)/i
const DUE_CTX_AFTER_MD_RE =
  /(?<![\d./-])(\d{1,2})(?:[-/]|月)(\d{1,2})[日号]?\s*(?:前\s*)?(?:截止|倒计时|DDL|deadline|结赛|封榜)/i
const DUE_CTX_BEFORE_FULL_RE =
  /(?:截止(?:日期|日|时间|至|到|于)?|倒计时(?:至|到)?|DDL|deadline)\s*(?:至|到)?\s*(\d{4})[-/年](\d{1,2})[-/月](\d{1,2})[日号]?(?!\d)/i
const DUE_CTX_BEFORE_MD_RE =
  /(?:(?:截止|倒计时)\s*(?:至|到)\s*|(?:DDL|deadline|截止)\s+)(\d{1,2})(?:[-/]|月)(\d{1,2})[日号]?(?!\d)/i

function extractIsoDateFromText(text: string, nowDate: Date, tier: 'kv' | 'ctx'): string | null {
  if (!text || !text.trim()) return null
  const normalized = text.replace(/`/g, '')

  if (tier === 'kv') {
    const kvFull = DUE_KV_FULL_RE.exec(normalized)
    if (kvFull) {
      const iso = formatIsoDate(
        Number.parseInt(kvFull[1], 10),
        Number.parseInt(kvFull[2], 10),
        Number.parseInt(kvFull[3], 10)
      )
      if (iso) return iso
    }
    const kvMd = DUE_KV_MD_RE.exec(normalized)
    if (kvMd) {
      const m = Number.parseInt(kvMd[1], 10)
      const d = Number.parseInt(kvMd[2], 10)
      const iso = formatIsoDate(resolveYearForMonthDay(m, nowDate), m, d)
      if (iso) return iso
    }
    return null
  }

  const afterFull = DUE_CTX_AFTER_FULL_RE.exec(normalized)
  if (afterFull) {
    const iso = formatIsoDate(
      Number.parseInt(afterFull[1], 10),
      Number.parseInt(afterFull[2], 10),
      Number.parseInt(afterFull[3], 10)
    )
    if (iso) return iso
  }

  const beforeFull = DUE_CTX_BEFORE_FULL_RE.exec(normalized)
  if (beforeFull) {
    const iso = formatIsoDate(
      Number.parseInt(beforeFull[1], 10),
      Number.parseInt(beforeFull[2], 10),
      Number.parseInt(beforeFull[3], 10)
    )
    if (iso) return iso
  }

  const afterMd = DUE_CTX_AFTER_MD_RE.exec(normalized)
  if (afterMd) {
    const m = Number.parseInt(afterMd[1], 10)
    const d = Number.parseInt(afterMd[2], 10)
    const iso = formatIsoDate(resolveYearForMonthDay(m, nowDate), m, d)
    if (iso) return iso
  }

  const beforeMd = DUE_CTX_BEFORE_MD_RE.exec(normalized)
  if (beforeMd) {
    const m = Number.parseInt(beforeMd[1], 10)
    const d = Number.parseInt(beforeMd[2], 10)
    const iso = formatIsoDate(resolveYearForMonthDay(m, nowDate), m, d)
    if (iso) return iso
  }

  return null
}

/**
 * Parses a strict `YYYY-MM-DD` due date from item text while ignoring log timestamps,
 * version strings (`v0.5.8`, `0.531`), and non-deadline dates (`暂停至 12-15`).
 */
export function parseDueDate(
  input: Pick<ItemPlanningTextInput, 'title' | 'description' | 'doneMeans'>,
  now?: Date | number
): string | null {
  const nowDate = toDateObj(now)
  const sources = [input.description || '', input.title || '', input.doneMeans || ''].filter(Boolean)

  // Pass 1: explicit `due:` / `deadline:` / `截止:` directives take top precedence across all fields
  for (const text of sources) {
    const iso = extractIsoDateFromText(text, nowDate, 'kv')
    if (iso) return iso
  }

  // Pass 2: contextual deadline phrases (`12-14 截止`, `12-14 倒计时`, `DDL 12-14`)
  for (const text of sources) {
    const iso = extractIsoDateFromText(text, nowDate, 'ctx')
    if (iso) return iso
  }

  return null
}

/**
 * Computes relative local-timezone countdown & urgency metadata for a `YYYY-MM-DD` due date.
 */
export function computeDueInfo(dateStr: string, now?: Date | number): DagDueInfo | null {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(dateStr.trim())
  if (!m) return null
  const year = Number.parseInt(m[1], 10)
  const month = Number.parseInt(m[2], 10)
  const day = Number.parseInt(m[3], 10)
  const iso = formatIsoDate(year, month, day)
  if (!iso) return null

  const nowDate = toDateObj(now)
  const todayLocal = new Date(nowDate.getFullYear(), nowDate.getMonth(), nowDate.getDate())
  const dueLocal = new Date(year, month - 1, day)
  const daysRemaining = Math.round((dueLocal.getTime() - todayLocal.getTime()) / 86_400_000)
  const shortDate = `${String(month).padStart(2, '0')}-${String(day).padStart(2, '0')}`

  let urgency: DueUrgency
  let label: string
  if (daysRemaining < 0) {
    urgency = 'overdue'
    label = `逾期 ${Math.abs(daysRemaining)} 天`
  } else if (daysRemaining === 0) {
    urgency = 'today'
    label = '今天截止'
  } else if (daysRemaining <= 7) {
    urgency = 'urgent'
    label = `剩 ${daysRemaining} 天 · ${shortDate}`
  } else {
    urgency = 'normal'
    label = `剩 ${daysRemaining} 天 · ${shortDate}`
  }

  return {
    date: iso,
    shortDate,
    daysRemaining,
    urgency,
    label
  }
}

/**
 * Extracts all planning metadata (project, track, priority, due countdown) for a single Orca Item.
 */
export function extractItemPlanningMeta(
  input: ItemPlanningTextInput,
  now?: Date | number
): ItemPlanningMeta {
  const { project, projectSource, track } = parseProjectAndTrack(input)
  const priority = parsePriority(input)
  const dueIso = parseDueDate(input, now)
  const due = dueIso ? computeDueInfo(dueIso, now) : null
  return {
    project,
    projectSource,
    track,
    priority,
    due
  }
}

export function priorityRank(priority: ItemPriority | null | undefined): number {
  if (!priority) return 4
  return PRIORITY_RANK_MAP[priority] ?? 4
}

function isTerminalNode(node: Pick<DagNode, 'dagStatus'>): boolean {
  return node.dagStatus === 'done' || node.dagStatus === 'cancelled'
}

function latestActivityMs(node: DagNode): number {
  let ts = Math.max(node.updatedAt ?? 0, node.createdAt ?? 0, node.closedAt ?? 0)
  if (Array.isArray(node.activeWorkers)) {
    for (const w of node.activeWorkers) {
      if (w && typeof w.startedAt === 'number' && w.startedAt > ts) {
        ts = w.startedAt
      }
    }
  }
  return ts
}

/**
 * Deterministically sorts DAG nodes for Planning View according to the chosen sort mode.
 * Always keeps active items ahead of terminal (`done` / `cancelled`) items.
 */
export function sortPlanningNodes(
  nodes: readonly DagNode[],
  sortMode: PlanningSortMode = 'priority'
): DagNode[] {
  return [...nodes].sort((a, b) => {
    const aTerm = isTerminalNode(a) ? 1 : 0
    const bTerm = isTerminalNode(b) ? 1 : 0
    if (aTerm !== bTerm) return aTerm - bTerm

    const aPrio = priorityRank(a.priority)
    const bPrio = priorityRank(b.priority)
    const aDue = a.due ? a.due.daysRemaining : Number.POSITIVE_INFINITY
    const bDue = b.due ? b.due.daysRemaining : Number.POSITIVE_INFINITY
    const aStat = PLANNING_STATUS_RANK[a.dagStatus] ?? 9
    const bStat = PLANNING_STATUS_RANK[b.dagStatus] ?? 9
    const aAct = latestActivityMs(a)
    const bAct = latestActivityMs(b)

    if (sortMode === 'due') {
      if (aDue !== bDue) return aDue - bDue
      if (aPrio !== bPrio) return aPrio - bPrio
      if (aStat !== bStat) return aStat - bStat
      if (aAct !== bAct) return bAct - aAct
      return b.number - a.number
    }

    if (sortMode === 'recent') {
      if (aAct !== bAct) return bAct - aAct
      if (aPrio !== bPrio) return aPrio - bPrio
      if (aDue !== bDue) return aDue - bDue
      return b.number - a.number
    }

    // Default: 'priority' (P0 -> P1 -> P2 -> P3 -> unspecified)
    if (aPrio !== bPrio) return aPrio - bPrio
    if (aDue !== bDue) return aDue - bDue
    if (aStat !== bStat) return aStat - bStat
    if (aAct !== bAct) return bAct - aAct
    return b.number - a.number
  })
}

const SOURCE_PRECEDENCE: Record<PlanningProjectSource, number> = {
  project: 0,
  track: 1,
  bot: 2,
  ungrouped: 3
}

/**
 * Aggregates Project/Track or Bot completion rates and live status counters across all items
 * (including Done items in `done / total`, excluding Cancelled items from denominator).
 * Emits strict JSON objects with NO `undefined` keys.
 */
export function buildPlanningSummaries(
  nodes: readonly DagNode[],
  groupBy: PlanningGroupBy = 'project'
): PlanningProjectSummary[] {
  interface Bucket {
    key: string
    label: string
    source: PlanningProjectSource
    done: number
    open: number
    inProgress: number
    needsYou: number
    blocked: number
    waiting: number
    ready: number
    overdueOrUrgent: number
    topPriority: ItemPriority | null
    nextDue: DagDueInfo | null
  }

  const buckets = new Map<string, Bucket>()

  for (const node of nodes) {
    // Cancelled/dropped items do not dilute completion progress
    if (node.dagStatus === 'cancelled') continue

    let rawLabel: string
    let source: PlanningProjectSource
    if (groupBy === 'bot') {
      rawLabel = (node.botName || '').trim() || '未分组'
      source = rawLabel === '未分组' ? 'ungrouped' : 'bot'
    } else {
      rawLabel = (node.project || node.botName || '').trim() || '未分组'
      source = node.projectSource || (node.botName ? 'bot' : 'ungrouped')
    }

    const key = rawLabel.toLowerCase()
    let b = buckets.get(key)
    if (!b) {
      b = {
        key,
        label: rawLabel,
        source,
        done: 0,
        open: 0,
        inProgress: 0,
        needsYou: 0,
        blocked: 0,
        waiting: 0,
        ready: 0,
        overdueOrUrgent: 0,
        topPriority: null,
        nextDue: null
      }
      buckets.set(key, b)
    } else if (SOURCE_PRECEDENCE[source] < SOURCE_PRECEDENCE[b.source]) {
      b.source = source
      b.label = rawLabel
    }

    if (node.dagStatus === 'done') {
      b.done += 1
      continue
    }

    b.open += 1
    if (node.dagStatus === 'working') b.inProgress += 1
    else if (node.dagStatus === 'needs_you') b.needsYou += 1
    else if (node.dagStatus === 'blocked') b.blocked += 1
    else if (node.dagStatus === 'waiting') b.waiting += 1
    else b.ready += 1

    if (node.priority) {
      if (!b.topPriority || priorityRank(node.priority) < priorityRank(b.topPriority)) {
        b.topPriority = node.priority
      }
    }

    if (node.due) {
      if (node.due.daysRemaining <= 7) {
        b.overdueOrUrgent += 1
      }
      if (!b.nextDue || node.due.daysRemaining < b.nextDue.daysRemaining) {
        b.nextDue = node.due
      }
    }
  }

  const summaries: PlanningProjectSummary[] = []
  for (const b of buckets.values()) {
    const total = b.done + b.open
    const completionPct = total > 0 ? Math.round((b.done / total) * 100) : 0
    summaries.push({
      key: b.key,
      label: b.label,
      source: b.source,
      done: b.done,
      total,
      open: b.open,
      completionPct,
      inProgress: b.inProgress,
      needsYou: b.needsYou,
      blocked: b.blocked,
      waiting: b.waiting,
      ready: b.ready,
      overdueOrUrgent: b.overdueOrUrgent,
      ...(b.topPriority ? { topPriority: b.topPriority } : {}),
      ...(b.nextDue ? { nextDue: b.nextDue } : {})
    })
  }

  summaries.sort((a, b) => {
    // Active projects first, 100%-done projects after
    const aHasOpen = a.open > 0 ? 0 : 1
    const bHasOpen = b.open > 0 ? 0 : 1
    if (aHasOpen !== bHasOpen) return aHasOpen - bHasOpen

    // Projects with urgent/overdue items rise to the top
    const aUrg = a.overdueOrUrgent > 0 ? 0 : 1
    const bUrg = b.overdueOrUrgent > 0 ? 0 : 1
    if (aUrg !== bUrg) return aUrg - bUrg

    // Earliest upcoming deadline among urgent projects
    const aDue = a.nextDue ? a.nextDue.daysRemaining : Number.POSITIVE_INFINITY
    const bDue = b.nextDue ? b.nextDue.daysRemaining : Number.POSITIVE_INFINITY
    if (aUrg === 0 && aDue !== bDue) return aDue - bDue

    // Highest priority (P0 first)
    const aPrio = priorityRank(a.topPriority)
    const bPrio = priorityRank(b.topPriority)
    if (aPrio !== bPrio) return aPrio - bPrio

    // More active work first
    const aHot = a.inProgress + a.needsYou
    const bHot = b.inProgress + b.needsYou
    if (aHot !== bHot) return bHot - aHot

    if (a.open !== b.open) return b.open - a.open
    if (a.total !== b.total) return b.total - a.total
    return a.label.localeCompare(b.label)
  })

  return summaries
}
