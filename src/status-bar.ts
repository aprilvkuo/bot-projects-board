import type { ActiveChatSummary, ChatStats, DagBotSummary, DagNode, DagSnapshot } from './protocol'
import { isScheduledWaitingNode } from './auto-wake'
import { isActiveWorkerState, isTerminalItemStatus, type CliBotWorkRow } from './dag'
import type { OrchestrationWorkerRow } from './workers-concurrency'

export const STATUS_BAR_ITEM_ID = 'bot-board-status'
export const OPEN_PANEL_COMMAND_ID = 'bot-projects-board.openPanel'
export const MAX_STATUS_BAR_TEXT_CHARS = 60
export const MAX_STATUS_BAR_TOOLTIP_CHARS = 256
export const OUT_OF_CONTACT_MAX_AGE_MS = 7 * 24 * 60 * 60 * 1000
export const DEFAULT_STATUS_BAR_POLL_SECONDS = 15
export const MIN_STATUS_BAR_POLL_SECONDS = 10
export const MAX_STATUS_BAR_POLL_SECONDS = 300

export type StatusBarTone = 'neutral' | 'accent' | 'success' | 'warning' | 'danger'
export type StatusBarIcon = 'bot' | 'warning'

export interface BotWorkerRecord {
  botName: string
  worker: CliBotWorkRow
}

export interface StatusBarOutOfContactWorker {
  key: string
  botName: string
  title: string
  state: string
  startedAt: number | null
}

export interface StatusBarSummary {
  workingWorkers: number
  totalWorkers: number
  runningChats: ActiveChatSummary[]
  totalConcurrency: number
  dedupedOverlapCount: number
  inProgressItems: number
  readyItems: number
  needsYouItems: DagNode[]
  outOfContactWorkers: StatusBarOutOfContactWorker[]
  blockedItems: DagNode[]
  waitingItems: DagNode[]
  scheduledWaitingItems: DagNode[]
  unscheduledWaitingItems: DagNode[]
  runningItems: DagNode[]
  runningWorkers: Array<{ botName: string; title: string; dispatchId: string }>
  perBot: DagBotSummary[]
}

export interface StatusBarPayload {
  id: string
  text: string
  icon: StatusBarIcon
  tone: StatusBarTone
  tooltip: string
  visible: boolean
}

const OUT_OF_CONTACT_STATES = new Set([
  'unverifiable',
  'out_of_contact',
  'unreachable',
  'lost',
  'stalled',
  'orphaned',
  'disconnected',
  'crashed'
])

export function isOutOfContactWorkerState(state: string | null | undefined): boolean {
  if (!state) return false
  const normalized = state.trim().toLowerCase().replace(/[\s-]+/g, '_')
  return OUT_OF_CONTACT_STATES.has(normalized)
}

function clampText(text: string, maxLen: number): string {
  const cleaned = text.replace(/\s+/g, ' ').trim()
  if (cleaned.length <= maxLen) return cleaned
  return `${cleaned.slice(0, Math.max(1, maxLen - 1)).trimEnd()}…`
}

function compactTitle(raw: string | null | undefined, maxLen: number): string {
  if (!raw) return ''
  // Strip verbose bracketed prefixes like "[P1 · rsi2] " so tooltip shows the meaningful subject first
  const stripped = raw
    .replace(/^\[[^\]]{1,24}\]\s*/, '')
    .replace(/^Item\s*#?\d+\s*[:：-]\s*/i, '')
    .replace(/\s+/g, ' ')
    .trim()
  const base = stripped || raw.replace(/\s+/g, ' ').trim()
  return clampText(base, maxLen)
}

function normalizeStateToken(raw: string | null | undefined): string {
  return (raw || '').trim().toLowerCase().replace(/[\s-]+/g, '_')
}

function normalizeDispatchId(raw: string | null | undefined): string {
  if (typeof raw !== 'string') return ''
  return raw.trim().replace(/^dispatch:/i, '').trim()
}

/**
 * Extracts dispatch IDs belonging to retired/removed foreign-host pairings
 * (e.g. `host: "gpu3_ali (pairing re-made)"`) that are no longer live/active/in_progress.
 * Normal temporarily-offline paired hosts are NOT included so genuine disconnect alerts stay active.
 */
export function extractRetiredForeignDispatchIds(
  orchestrationWorkers: readonly OrchestrationWorkerRow[] | null | undefined
): Set<string> {
  const retired = new Set<string>()
  if (!Array.isArray(orchestrationWorkers) || orchestrationWorkers.length === 0) {
    return retired
  }
  for (const row of orchestrationWorkers) {
    if (!row || typeof row !== 'object') continue
    const dispatchId = normalizeDispatchId(row.dispatchId)
    if (!dispatchId) continue

    const liveness = normalizeStateToken(row.liveness)
    const terminalState = normalizeStateToken(row.terminalState)
    const outcome = normalizeStateToken(row.outcome)
    if (liveness === 'live' || terminalState === 'active' || outcome === 'in_progress') {
      continue
    }

    const host = typeof row.host === 'string' ? row.host.trim().toLowerCase() : ''
    if (!host) continue
    if (
      host.includes('pairing re-made') ||
      host.includes('re-made') ||
      host.includes('removed')
    ) {
      retired.add(dispatchId)
    }
  }
  return retired
}

/**
 * Extracts active out-of-contact / abnormal workers while filtering out:
 * - workers linked exclusively to already-closed (`done` / `cancelled`) items
 * - workers belonging to retired/removed foreign-host pairings (unless linked to an open item)
 * - stale historical workers older than `maxAgeMs` (default 7 days)
 */
export function extractOutOfContactWorkers(input: {
  nodes: readonly DagNode[]
  allWorkers: readonly BotWorkerRecord[]
  closedDispatchIds?: ReadonlySet<string>
  retiredForeignDispatchIds?: ReadonlySet<string>
  now?: number
  maxAgeMs?: number
}): StatusBarOutOfContactWorker[] {
  const now = input.now ?? Date.now()
  const maxAgeMs = input.maxAgeMs ?? OUT_OF_CONTACT_MAX_AGE_MS

  const openDispatchIds = new Set<string>()
  const closedDispatchIds = new Set<string>()
  for (const node of input.nodes) {
    const terminal = isTerminalItemStatus(node.rawStatus)
    for (const w of node.workers) {
      const dispatchId = normalizeDispatchId(w.dispatchId)
      if (!dispatchId) continue
      if (terminal) closedDispatchIds.add(dispatchId)
      else openDispatchIds.add(dispatchId)
    }
  }
  if (input.closedDispatchIds) {
    for (const rawId of input.closedDispatchIds) {
      const id = normalizeDispatchId(rawId)
      if (id) closedDispatchIds.add(id)
    }
  }

  let retiredForeignDispatchIds: Set<string> | null = null
  if (input.retiredForeignDispatchIds && input.retiredForeignDispatchIds.size > 0) {
    retiredForeignDispatchIds = new Set<string>()
    for (const rawId of input.retiredForeignDispatchIds) {
      const id = normalizeDispatchId(rawId)
      if (id) retiredForeignDispatchIds.add(id)
    }
  }

  const deduped = new Map<string, StatusBarOutOfContactWorker>()
  for (let i = 0; i < input.allWorkers.length; i += 1) {
    const rec = input.allWorkers[i]
    const w = rec?.worker
    if (!w || typeof w !== 'object') continue
    if (!isOutOfContactWorkerState(w.state)) continue

    const dispatchId = normalizeDispatchId(w.dispatchId)
    const id = typeof w.id === 'string' ? w.id.trim() : ''
    const key = dispatchId || id || `${rec.botName}:row:${i}`

    // Skip archived workers belonging only to closed (done/cancelled) items
    if (dispatchId && closedDispatchIds.has(dispatchId) && !openDispatchIds.has(dispatchId)) {
      continue
    }

    // Skip retired/removed foreign-host pairing workers unless still linked to an open item
    if (
      dispatchId &&
      retiredForeignDispatchIds?.has(dispatchId) &&
      !openDispatchIds.has(dispatchId)
    ) {
      continue
    }

    // Skip ancient stale workers older than maxAgeMs
    const startedAt =
      typeof w.startedAt === 'number' && Number.isFinite(w.startedAt) && w.startedAt > 0
        ? w.startedAt
        : null
    if (startedAt !== null && now - startedAt > maxAgeMs) {
      continue
    }

    if (!deduped.has(key)) {
      deduped.set(key, {
        key,
        botName: rec.botName,
        title: (w.title || `Worker ${key}`).trim(),
        state: (w.state || 'unverifiable').trim(),
        startedAt
      })
    }
  }

  return Array.from(deduped.values()).sort((a, b) => (b.startedAt ?? 0) - (a.startedAt ?? 0))
}

/**
 * Aggregates global running counts and prioritized bottlenecks from a global DagSnapshot
 * plus raw per-bot worker lists.
 */
export function summarizeStatusBar(input: {
  dag: DagSnapshot
  allWorkers?: readonly BotWorkerRecord[]
  chatStats?: ChatStats | null
  closedDispatchIds?: ReadonlySet<string>
  retiredForeignDispatchIds?: ReadonlySet<string>
  now?: number
  maxOutOfContactAgeMs?: number
}): StatusBarSummary {
  const { dag } = input
  const allWorkers = input.allWorkers ?? []
  const effectiveChatStats = input.chatStats ?? dag.chatStats ?? null
  const rawChats = effectiveChatStats
    ? Array.isArray(effectiveChatStats.globalItems)
      ? effectiveChatStats.globalItems
      : Array.isArray(effectiveChatStats.items)
        ? effectiveChatStats.items
        : []
    : []
  // Collect active worker IDs so status bar never double-counts a session that is also a live Worker
  const activeWorkerIdSet = new Set<string>()
  for (const rec of allWorkers) {
    const w = rec?.worker as (CliBotWorkRow & { terminalId?: string | null; taskId?: string | null }) | undefined
    if (!w || !isActiveWorkerState(w.state)) continue
    for (const rawId of [w.dispatchId, w.id, w.terminalId, w.taskId]) {
      if (typeof rawId === 'string' && rawId.trim()) {
        activeWorkerIdSet.add(rawId.trim().toLowerCase())
      }
    }
  }
  let dedupedOverlapCount = 0
  const runningChats = rawChats.filter((c) => {
    if (!c || c.state !== 'working') return false
    const sid = typeof c.sessionId === 'string' ? c.sessionId.trim().toLowerCase() : ''
    const tid = typeof c.terminalId === 'string' ? c.terminalId.trim().toLowerCase() : ''
    if ((sid && activeWorkerIdSet.has(sid)) || (tid && activeWorkerIdSet.has(tid))) {
      dedupedOverlapCount += 1
      return false
    }
    return true
  })

  const needsYouItems: DagNode[] = []
  const blockedItems: DagNode[] = []
  const waitingItems: DagNode[] = []
  const scheduledWaitingItems: DagNode[] = []
  const unscheduledWaitingItems: DagNode[] = []
  const runningItems: DagNode[] = []
  let readyItems = 0

  for (const node of dag.nodes) {
    if (node.dagStatus === 'needs_you') needsYouItems.push(node)
    else if (node.dagStatus === 'blocked') blockedItems.push(node)
    else if (node.dagStatus === 'waiting') {
      waitingItems.push(node)
      if (isScheduledWaitingNode(node)) scheduledWaitingItems.push(node)
      else unscheduledWaitingItems.push(node)
    }
    else if (node.dagStatus === 'working') runningItems.push(node)
    else if (node.dagStatus === 'ready') readyItems += 1
  }
  scheduledWaitingItems.sort(
    (a, b) =>
      (a.autoWake?.nextRunAtMs ?? Number.POSITIVE_INFINITY) -
      (b.autoWake?.nextRunAtMs ?? Number.POSITIVE_INFINITY)
  )

  const outOfContactWorkers = extractOutOfContactWorkers({
    nodes: dag.nodes,
    allWorkers,
    closedDispatchIds: input.closedDispatchIds,
    retiredForeignDispatchIds: input.retiredForeignDispatchIds,
    now: input.now,
    maxAgeMs: input.maxOutOfContactAgeMs
  })

  // Collect deduplicated live working workers for tooltip fallback when running items lack titles
  const seenRunning = new Set<string>()
  const runningWorkers: Array<{ botName: string; title: string; dispatchId: string }> = []
  for (const rec of allWorkers) {
    const w = rec?.worker
    if (!w || !isActiveWorkerState(w.state)) continue
    const key =
      (typeof w.dispatchId === 'string' && w.dispatchId.trim()) ||
      (typeof w.id === 'string' && w.id.trim()) ||
      ''
    if (key && seenRunning.has(key)) continue
    if (key) seenRunning.add(key)
    runningWorkers.push({
      botName: rec.botName,
      title: (w.title || `Worker ${key || 'active'}`).trim(),
      dispatchId: key
    })
  }

  const workingWorkers = Math.max(
    dag.stats.globalActiveWorkers || 0,
    dag.stats.activeWorkers || 0,
    runningWorkers.length
  )
  const totalWorkers = Math.max(
    dag.stats.globalTotalWorkers || 0,
    dag.stats.totalWorkers || 0,
    workingWorkers
  )

  const totalConcurrency = workingWorkers + runningChats.length

  return {
    workingWorkers,
    totalWorkers,
    runningChats,
    totalConcurrency,
    dedupedOverlapCount,
    inProgressItems: runningItems.length,
    readyItems,
    needsYouItems,
    outOfContactWorkers,
    blockedItems,
    waitingItems,
    scheduledWaitingItems,
    unscheduledWaitingItems,
    runningItems,
    runningWorkers,
    perBot: dag.bots
  }
}

function buildCompactText(summary: StatusBarSummary): {
  text: string
  tone: StatusBarTone
  icon: StatusBarIcon
} {
  const nNeeds = summary.needsYouItems.length
  const nLost = summary.outOfContactWorkers.length
  const nBlocked = summary.blockedItems.length
  const nUnscheduledWait = summary.unscheduledWaitingItems.length
  const nScheduledWait = summary.scheduledWaitingItems.length
  // Healthy auto-wake waiting items do NOT trigger warning alerts or yellow noise.
  const nAlertBlockers = nNeeds + nLost + nBlocked + nUnscheduledWait
  const nWorkers = summary.workingWorkers
  const nChats = summary.runningChats.length
  const hasRunning = nWorkers > 0 || nChats > 0 || summary.inProgressItems > 0

  let runLabel = ''
  const nTotal = summary.totalConcurrency ?? nWorkers + nChats
  if (nWorkers > 0 && nChats > 0) {
    runLabel = `并发 ${nTotal} (${nWorkers}W+${nChats}对话)`
  } else if (nWorkers > 0) {
    runLabel = `运行 ${nWorkers}W`
  } else if (nChats > 0) {
    runLabel = `运行 ${nChats}对话`
  } else if (summary.inProgressItems > 0) {
    runLabel = `进行 ${summary.inProgressItems}项`
  }

  if (nNeeds > 0) {
    const otherBlockers: string[] = []
    if (nLost > 0) otherBlockers.push(`${nLost}失联W`)
    if (nBlocked > 0) otherBlockers.push(`${nBlocked}阻塞`)
    if (nUnscheduledWait > 0) otherBlockers.push(`${nUnscheduledWait}等待`)

    let text: string
    if (otherBlockers.length === 0) {
      text = runLabel
        ? `${runLabel} · 卡点 ${nNeeds} 待拍板`
        : `卡点 ${nNeeds} 待拍板`
    } else {
      const parts = [runLabel, `${nNeeds}待拍板`, ...otherBlockers].filter(Boolean)
      text = parts.join(' · ')
    }
    return {
      text: clampText(text, MAX_STATUS_BAR_TEXT_CHARS),
      tone: 'danger',
      icon: 'warning'
    }
  }

  if (nAlertBlockers > 0) {
    const blockerParts: string[] = []
    if (nLost > 0) blockerParts.push(`${nLost}失联W`)
    if (nBlocked > 0) blockerParts.push(`${nBlocked}阻塞`)
    if (nUnscheduledWait > 0) blockerParts.push(`${nUnscheduledWait}等待`)
    const parts = [runLabel || '空闲', ...blockerParts]
    return {
      text: clampText(parts.join(' · '), MAX_STATUS_BAR_TEXT_CHARS),
      tone: 'warning',
      icon: nLost > 0 ? 'warning' : 'bot'
    }
  }

  if (hasRunning) {
    const parts = [runLabel]
    if (summary.readyItems > 0) parts.push(`${summary.readyItems}可并发`)
    return {
      text: clampText(parts.join(' · '), MAX_STATUS_BAR_TEXT_CHARS),
      tone: 'success',
      icon: 'bot'
    }
  }

  if (summary.readyItems > 0) {
    return {
      text: clampText(`空闲 · ${summary.readyItems}可并发`, MAX_STATUS_BAR_TEXT_CHARS),
      tone: 'neutral',
      icon: 'bot'
    }
  }

  if (nScheduledWait > 0) {
    return {
      text: clampText(`空闲 · ${nScheduledWait}定时待启`, MAX_STATUS_BAR_TEXT_CHARS),
      tone: 'neutral',
      icon: 'bot'
    }
  }

  return {
    text: '全部空闲',
    tone: 'neutral',
    icon: 'bot'
  }
}

function formatItemEntry(node: DagNode, titleMax: number, withBlockers = false): string {
  const short = compactTitle(node.title, titleMax)
  if (withBlockers && node.activeBlockers.length > 0) {
    const deps = node.activeBlockers
      .slice(0, 2)
      .map((n) => `#${n}`)
      .join(',')
    const more = node.activeBlockers.length > 2 ? '+' : ''
    return `#${node.number} ${short}(等${deps}${more})`
  }
  return `#${node.number} ${short}`
}

function formatChatEntry(chat: ActiveChatSummary, titleMax: number): string {
  const short = compactTitle(chat.title, titleMax)
  return `${chat.botId}/${short}`
}

function formatBotHeader(summary: StatusBarSummary): string {
  const nTotal = summary.totalConcurrency ?? summary.workingWorkers + summary.runningChats.length
  const concPrefix =
    nTotal > 0 && summary.runningChats.length > 0
      ? `并发${nTotal}(${summary.workingWorkers}W+${summary.runningChats.length}对话) · `
      : ''
  if (summary.perBot.length === 0) {
    const chatPart = summary.runningChats.length > 0 ? ` · ${summary.runningChats.length}对话` : ''
    return `${concPrefix}总计: ${summary.workingWorkers}/${summary.totalWorkers}W${chatPart} · 可并发${summary.readyItems}`
  }
  const activeOrOpen = summary.perBot.filter(
    (b) =>
      b.activeWorkerCount > 0 ||
      b.openCount > 0 ||
      b.totalWorkerCount > 0 ||
      (b.runningChatCount ?? 0) > 0
  )
  const list = activeOrOpen.length > 0 ? activeOrOpen : summary.perBot
  const botChunks = list
    .slice(0, 3)
    .map((b) => `${b.name}: ${b.activeWorkerCount}/${b.totalWorkerCount}W`)
  if (list.length > 3) botChunks.push(`+${list.length - 3}`)
  return `${concPrefix}${botChunks.join(' | ')}`
}

/**
 * Builds a structured multiline tooltip guaranteed to stay <= MAX_STATUS_BAR_TOOLTIP_CHARS (256),
 * because Orca rejects `statusBar.update` calls whose tooltip exceeds 256 characters.
 */
export function buildStatusBarTooltip(summary: StatusBarSummary): string {
  const footer = '点击打开机器人任务拓扑工坊'
  const header = formatBotHeader(summary)

  const assemble = (
    titleLen: number,
    maxPerSection: number,
    includeRunningWorkers: boolean,
    includeRunningChats: boolean
  ): string => {
    const lines: string[] = [header]

    if (summary.needsYouItems.length > 0) {
      const shown = summary.needsYouItems
        .slice(0, maxPerSection)
        .map((n) => formatItemEntry(n, titleLen))
      const extra =
        summary.needsYouItems.length > shown.length
          ? ` +${summary.needsYouItems.length - shown.length}`
          : ''
      lines.push(`🟡 待拍板(${summary.needsYouItems.length}): ${shown.join('; ')}${extra}`)
    }

    if (summary.outOfContactWorkers.length > 0) {
      const shown = summary.outOfContactWorkers
        .slice(0, maxPerSection)
        .map((w) => compactTitle(w.title, titleLen))
      const extra =
        summary.outOfContactWorkers.length > shown.length
          ? ` +${summary.outOfContactWorkers.length - shown.length}`
          : ''
      lines.push(`🔴 失联W(${summary.outOfContactWorkers.length}): ${shown.join('; ')}${extra}`)
    }

    if (summary.blockedItems.length > 0) {
      const shown = summary.blockedItems
        .slice(0, maxPerSection)
        .map((n) => formatItemEntry(n, titleLen, true))
      const extra =
        summary.blockedItems.length > shown.length
          ? ` +${summary.blockedItems.length - shown.length}`
          : ''
      lines.push(`⏳ 阻塞(${summary.blockedItems.length}): ${shown.join('; ')}${extra}`)
    }

    if (summary.unscheduledWaitingItems.length > 0) {
      const shown = summary.unscheduledWaitingItems
        .slice(0, maxPerSection)
        .map((n) => formatItemEntry(n, titleLen))
      const extra =
        summary.unscheduledWaitingItems.length > shown.length
          ? ` +${summary.unscheduledWaitingItems.length - shown.length}`
          : ''
      lines.push(
        `🕒 等待(${summary.unscheduledWaitingItems.length}): ${shown.join('; ')}${extra}`
      )
    }

    if (summary.scheduledWaitingItems.length > 0) {
      const shown = summary.scheduledWaitingItems.slice(0, maxPerSection).map((n) => {
        const wakeShort = (n.autoWake?.label || '')
          .replace(/^⏰\s*/, '')
          .replace(/\s*自动启动$/, '')
          .trim()
        return wakeShort ? `#${n.number}(${wakeShort})` : formatItemEntry(n, titleLen)
      })
      const extra =
        summary.scheduledWaitingItems.length > shown.length
          ? ` +${summary.scheduledWaitingItems.length - shown.length}`
          : ''
      lines.push(
        `⏰ 定时等待(${summary.scheduledWaitingItems.length}): ${shown.join('; ')}${extra}`
      )
    }

    if (includeRunningChats && summary.runningChats.length > 0) {
      const shown = summary.runningChats
        .slice(0, maxPerSection)
        .map((c) => formatChatEntry(c, titleLen))
      const extra =
        summary.runningChats.length > shown.length
          ? ` +${summary.runningChats.length - shown.length}`
          : ''
      lines.push(`💬 对话(${summary.runningChats.length}): ${shown.join('; ')}${extra}`)
    }

    if (includeRunningWorkers) {
      if (summary.runningItems.length > 0) {
        const shown = summary.runningItems
          .slice(0, maxPerSection)
          .map((n) => formatItemEntry(n, titleLen))
        const extra =
          summary.runningItems.length > shown.length
            ? ` +${summary.runningItems.length - shown.length}`
            : ''
        lines.push(`▶ 运行(${summary.workingWorkers}W): ${shown.join('; ')}${extra}`)
      } else if (summary.runningWorkers.length > 0) {
        const shown = summary.runningWorkers
          .slice(0, maxPerSection)
          .map((w) => compactTitle(w.title, titleLen))
        const extra =
          summary.runningWorkers.length > shown.length
            ? ` +${summary.runningWorkers.length - shown.length}`
            : ''
        lines.push(`▶ 运行(${summary.workingWorkers}W): ${shown.join('; ')}${extra}`)
      }
    }

    if (lines.length === 1) {
      lines.push(
        summary.readyItems > 0
          ? `⚡ 当前无卡点 · ${summary.readyItems} 项可立刻并发`
          : '✅ 当前无运行中任务与卡点'
      )
    }

    lines.push(footer)
    return lines.join('\n')
  }

  // Try progressively tighter packing presets to preserve structure and never exceed 256 chars
  const presets: Array<[number, number, boolean, boolean]> = [
    [18, 3, true, true],
    [14, 2, true, true],
    [10, 2, true, true],
    [10, 1, true, true],
    [8, 1, true, true],
    [8, 1, false, true],
    [10, 1, false, false],
    [6, 1, false, false]
  ]
  for (const [titleLen, maxPerSection, includeRunningWorkers, includeRunningChats] of presets) {
    const candidate = assemble(titleLen, maxPerSection, includeRunningWorkers, includeRunningChats)
    if (candidate.length <= MAX_STATUS_BAR_TOOLTIP_CHARS) return candidate
  }

  // Ultra-compact guaranteed fallback
  const counts: string[] = []
  if (summary.needsYouItems.length > 0) counts.push(`🟡待拍板${summary.needsYouItems.length}`)
  if (summary.outOfContactWorkers.length > 0) counts.push(`🔴失联W${summary.outOfContactWorkers.length}`)
  if (summary.blockedItems.length > 0) counts.push(`⏳阻塞${summary.blockedItems.length}`)
  if (summary.unscheduledWaitingItems.length > 0) counts.push(`🕒等待${summary.unscheduledWaitingItems.length}`)
  if (summary.scheduledWaitingItems.length > 0) counts.push(`⏰定时${summary.scheduledWaitingItems.length}`)
  if (summary.runningChats.length > 0) counts.push(`💬对话${summary.runningChats.length}`)
  if (summary.workingWorkers > 0) counts.push(`▶${summary.workingWorkers}W`)
  const fallbackLines = [
    clampText(header, 80),
    counts.length > 0 ? counts.join(' · ') : `运行 ${summary.workingWorkers}W · 可并发 ${summary.readyItems}`,
    footer
  ]
  const raw = fallbackLines.join('\n')
  return raw.length <= MAX_STATUS_BAR_TOOLTIP_CHARS
    ? raw
    : raw.slice(0, MAX_STATUS_BAR_TOOLTIP_CHARS - 1) + '…'
}

export function buildStatusBarPayload(input: {
  dag: DagSnapshot
  allWorkers?: readonly BotWorkerRecord[]
  chatStats?: ChatStats | null
  closedDispatchIds?: ReadonlySet<string>
  retiredForeignDispatchIds?: ReadonlySet<string>
  visible?: boolean
  now?: number
  maxOutOfContactAgeMs?: number
}): StatusBarPayload {
  const visible = input.visible !== false
  if (input.dag.bots.length === 0 && input.dag.nodes.length === 0 && input.dag.note) {
    return buildDegradedStatusBarPayload(input.dag.note, visible)
  }
  const summary = summarizeStatusBar({
    dag: input.dag,
    allWorkers: input.allWorkers,
    chatStats: input.chatStats,
    closedDispatchIds: input.closedDispatchIds,
    retiredForeignDispatchIds: input.retiredForeignDispatchIds,
    now: input.now,
    maxOutOfContactAgeMs: input.maxOutOfContactAgeMs
  })
  const { text, tone, icon } = buildCompactText(summary)
  const tooltip = buildStatusBarTooltip(summary)
  return {
    id: STATUS_BAR_ITEM_ID,
    text,
    icon,
    tone,
    tooltip,
    visible
  }
}

export function buildDegradedStatusBarPayload(reason: string, visible = true): StatusBarPayload {
  const shortReason = clampText(reason || '未知错误', 120)
  const tooltip = `机器人看板状态同步暂时失败：${shortReason}\n稍后自动重试 · 点击打开机器人任务拓扑工坊`
  return {
    id: STATUS_BAR_ITEM_ID,
    text: 'Bot看板 · 同步异常',
    icon: 'warning',
    tone: 'warning',
    tooltip:
      tooltip.length <= MAX_STATUS_BAR_TOOLTIP_CHARS
        ? tooltip
        : `${tooltip.slice(0, MAX_STATUS_BAR_TOOLTIP_CHARS - 1)}…`,
    visible
  }
}

export function statusBarSignature(payload: StatusBarPayload): string {
  return `${payload.visible}|${payload.tone}|${payload.icon}|${payload.text}|${payload.tooltip}`
}
