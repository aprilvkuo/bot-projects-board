import type { AutoWakeHorizon, DagAutoWakeInfo, DagNode } from './protocol'

export interface CliAutomationRow {
  id: string
  name: string
  enabled: boolean
  nextRunAt?: number | string | null
  once?: { by?: number | string | null } | null
  rrule?: string | null
  timezone?: string | null
  on?: unknown[] | null
  bot?: { botId?: string | null } | null
  _environment?: string | null
}

const IMMINENT_WINDOW_MS = 24 * 60 * 60 * 1000
const HEX_8_RE = /(?<![0-9a-fA-F])([0-9a-fA-F]{8})(?![0-9a-fA-F])/g

function pad2(n: number): string {
  return String(Math.floor(n)).padStart(2, '0')
}

function toLocalParts(epochMs: number, tzOffsetMinutes: number): {
  year: number
  month: number
  day: number
  hour: number
  minute: number
  dayOrdinal: number
} {
  const shifted = new Date(epochMs + tzOffsetMinutes * 60_000)
  const year = shifted.getUTCFullYear()
  const month = shifted.getUTCMonth() + 1
  const day = shifted.getUTCDate()
  const hour = shifted.getUTCHours()
  const minute = shifted.getUTCMinutes()
  const dayOrdinal = Math.floor(Date.UTC(year, month - 1, day) / 86_400_000)
  return { year, month, day, hour, minute, dayOrdinal }
}

function fromLocalParts(
  year: number,
  month: number,
  day: number,
  hour: number,
  minute: number,
  tzOffsetMinutes: number
): number {
  return Date.UTC(year, month - 1, day, hour, minute, 0, 0) - tzOffsetMinutes * 60_000
}

function defaultTzOffsetMinutes(nowMs: number): number {
  return -new Date(nowMs).getTimezoneOffset()
}

export function parseTimestampMs(raw: unknown): number | null {
  if (typeof raw === 'number' && Number.isFinite(raw) && raw > 0) {
    return raw
  }
  if (typeof raw === 'string') {
    const trimmed = raw.trim()
    if (!trimmed) return null
    if (/^\d{10,13}$/.test(trimmed)) {
      const num = Number(trimmed)
      if (Number.isFinite(num) && num > 0) {
        return trimmed.length <= 10 ? num * 1000 : num
      }
    }
    const parsed = Date.parse(trimmed)
    if (Number.isFinite(parsed) && parsed > 0) return parsed
  }
  return null
}

export function extractAutomationNextRunMs(row: CliAutomationRow): number | null {
  const fromNext = parseTimestampMs(row.nextRunAt)
  if (fromNext !== null) return fromNext
  if (row.once && typeof row.once === 'object') {
    const fromOnce = parseTimestampMs(row.once.by)
    if (fromOnce !== null) return fromOnce
  }
  return null
}

export function parseAutomationsFromJson(
  parsed: Record<string, unknown> | null,
  environment?: string | null
): CliAutomationRow[] {
  if (!parsed || typeof parsed !== 'object') return []
  const result = parsed.result as { automations?: unknown } | undefined
  const rawList = Array.isArray(result?.automations)
    ? result.automations
    : Array.isArray(parsed.automations)
      ? parsed.automations
      : []

  const envNorm = typeof environment === 'string' && environment.trim() ? environment.trim() : null
  const out: CliAutomationRow[] = []
  for (const item of rawList) {
    if (!item || typeof item !== 'object') continue
    const rec = item as Record<string, unknown>
    const id = typeof rec.id === 'string' ? rec.id.trim() : ''
    if (!id) continue
    const name = typeof rec.name === 'string' ? rec.name.trim() : ''
    const enabled = rec.enabled === true
    const onceRaw = rec.once && typeof rec.once === 'object' ? (rec.once as Record<string, unknown>) : null
    const botRaw = rec.bot && typeof rec.bot === 'object' ? (rec.bot as Record<string, unknown>) : null
    out.push({
      id,
      name,
      enabled,
      nextRunAt:
        typeof rec.nextRunAt === 'number' || typeof rec.nextRunAt === 'string'
          ? rec.nextRunAt
          : null,
      once: onceRaw
        ? {
            by:
              typeof onceRaw.by === 'number' || typeof onceRaw.by === 'string'
                ? onceRaw.by
                : null
          }
        : null,
      rrule: typeof rec.rrule === 'string' ? rec.rrule : null,
      timezone: typeof rec.timezone === 'string' ? rec.timezone : null,
      on: Array.isArray(rec.on) ? rec.on : null,
      bot: botRaw && typeof botRaw.botId === 'string' ? { botId: botRaw.botId } : null,
      _environment: envNorm
    })
  }
  return out
}

/**
 * Fallback parser for non-JSON `orca automations list` plain-text output.
 */
export function parseAutomationsFromText(
  raw: string,
  environment?: string | null
): CliAutomationRow[] {
  if (typeof raw !== 'string' || !raw.trim()) return []
  const envNorm = typeof environment === 'string' && environment.trim() ? environment.trim() : null
  const lines = raw.replace(/\r\n/g, '\n').split('\n')
  const out: CliAutomationRow[] = []
  let current: CliAutomationRow | null = null

  const headerRe =
    /^([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})\s{2,}(.+?)\s{2,}\S+\s{2,}(enabled|disabled)\s*$/i
  const onceRe = /^runs\s+once\s+at\s+(\d{4}-\d{2}-\d{2})\s+(\d{2}:\d{2})(?:\s*\(([+-]\d{2}:\d{2})\))?/i
  const nextRe = /\bnext:\s*([^\s]+)/i
  const onRe = /^runs\s+on\s+events:/i

  for (const line of lines) {
    const trimmed = line.trim()
    if (!trimmed) continue
    const hm = headerRe.exec(trimmed)
    if (hm) {
      if (current) out.push(current)
      current = {
        id: hm[1].toLowerCase(),
        name: hm[2].trim(),
        enabled: hm[3].toLowerCase() === 'enabled',
        nextRunAt: null,
        once: null,
        on: null,
        _environment: envNorm
      }
      continue
    }
    if (!current) continue
    const om = onceRe.exec(trimmed)
    if (om) {
      const tz = om[3] || ''
      const iso = tz ? `${om[1]}T${om[2]}:00${tz}` : `${om[1]}T${om[2]}:00`
      const ms = Date.parse(iso)
      if (Number.isFinite(ms) && ms > 0) {
        current.once = { by: ms }
      }
      continue
    }
    const nm = nextRe.exec(trimmed)
    if (nm) {
      const ms = Date.parse(nm[1])
      if (Number.isFinite(ms) && ms > 0) {
        current.nextRunAt = ms
      }
      continue
    }
    if (onRe.test(trimmed)) {
      current.on = [trimmed]
    }
  }
  if (current) out.push(current)
  return out
}

export function extractHexPrefixes(text: string | null | undefined): string[] {
  if (!text) return []
  const seen = new Set<string>()
  const out: string[] = []
  HEX_8_RE.lastIndex = 0
  let m: RegExpExecArray | null
  while ((m = HEX_8_RE.exec(text)) !== null) {
    const token = m[1].toLowerCase()
    if (!seen.has(token)) {
      seen.add(token)
      out.push(token)
    }
  }
  return out
}

export function classifyAutoWakeHorizon(
  nextRunAtMs: number | null,
  nowMs: number
): AutoWakeHorizon {
  if (nextRunAtMs === null || !Number.isFinite(nextRunAtMs)) return 'none'
  const diffMs = nextRunAtMs - nowMs
  return diffMs <= IMMINENT_WINDOW_MS ? 'imminent' : 'scheduled'
}

export function formatAutoWakeLabel(
  nextRunAtMs: number,
  nowMs: number,
  tzOffsetMinutes = defaultTzOffsetMinutes(nowMs),
  dateOnly = false
): string {
  const nowP = toLocalParts(nowMs, tzOffsetMinutes)
  const targetP = toLocalParts(nextRunAtMs, tzOffsetMinutes)
  const dayDiff = targetP.dayOrdinal - nowP.dayOrdinal
  const hhmm = `${pad2(targetP.hour)}:${pad2(targetP.minute)}`
  const mmdd = `${pad2(targetP.month)}-${pad2(targetP.day)}`

  if (dateOnly) {
    if (dayDiff === 0) return '⏰ 今日 自动启动'
    if (dayDiff === 1) return '⏰ 明日 自动启动'
    return `⏰ ${mmdd} 自动启动`
  }

  if (dayDiff === 0) {
    const prefix = targetP.hour >= 18 ? '今晚' : '今日'
    return `⏰ ${prefix} ${hhmm} 自动启动`
  }
  if (dayDiff === 1) {
    return `⏰ 明日 ${hhmm} 自动启动`
  }
  return `⏰ ${mmdd} ${hhmm} 自动启动`
}

export function parseExplicitWakeTimeFromNote(
  waitNote: string | null | undefined,
  nowMs: number,
  tzOffsetMinutes = defaultTzOffsetMinutes(nowMs)
): { nextRunAtMs: number; dateOnly: boolean } | null {
  if (!waitNote || !waitNote.trim()) return null
  const text = waitNote.trim()
  const nowP = toLocalParts(nowMs, tzOffsetMinutes)

  // 1) YYYY-MM-DD HH:MM or YYYY/MM/DD HH:MM
  const ymdhm = /\b(20\d{2})[-/](\d{1,2})[-/](\d{1,2})[T\s]+([01]?\d|2[0-3]):([0-5]\d)\b/.exec(text)
  if (ymdhm) {
    const y = Number(ymdhm[1])
    const mo = Number(ymdhm[2])
    const d = Number(ymdhm[3])
    const h = Number(ymdhm[4])
    const mi = Number(ymdhm[5])
    if (mo >= 1 && mo <= 12 && d >= 1 && d <= 31) {
      return {
        nextRunAtMs: fromLocalParts(y, mo, d, h, mi, tzOffsetMinutes),
        dateOnly: false
      }
    }
  }

  // 2) MM-DD HH:MM, MM/DD HH:MM, or M月D日 HH:MM
  const mdhm =
    /(?:^|[^0-9])(\d{1,2})(?:[-/]|月)(\d{1,2})日?[\s,，]+([01]?\d|2[0-3]):([0-5]\d)(?!\d|:)/.exec(text)
  if (mdhm) {
    const mo = Number(mdhm[1])
    const d = Number(mdhm[2])
    const h = Number(mdhm[3])
    const mi = Number(mdhm[4])
    if (mo >= 1 && mo <= 12 && d >= 1 && d <= 31) {
      let y = nowP.year
      let ms = fromLocalParts(y, mo, d, h, mi, tzOffsetMinutes)
      if (nowMs - ms > 180 * 86_400_000) {
        y += 1
        ms = fromLocalParts(y, mo, d, h, mi, tzOffsetMinutes)
      }
      return { nextRunAtMs: ms, dateOnly: false }
    }
  }

  // 3) Bare HH:MM (e.g., "于21:15验收", "等 21:00", "明早 09:00")
  const hmRe = /(?:(明早|明天|明日|次日|今晚|今夜|今日|今天)\s*)?(?<![0-9:])([01]?\d|2[0-3]):([0-5]\d)(?![0-9:])/g
  let hmMatch: RegExpExecArray | null
  while ((hmMatch = hmRe.exec(text)) !== null) {
    const dayWord = hmMatch[1] || ''
    const h = Number(hmMatch[2])
    const mi = Number(hmMatch[3])
    let ms = fromLocalParts(nowP.year, nowP.month, nowP.day, h, mi, tzOffsetMinutes)
    if (/^(明早|明天|明日|次日)$/.test(dayWord)) {
      ms += 86_400_000
    } else if (!dayWord && ms < nowMs - 60 * 60_000) {
      ms += 86_400_000
    }
    return { nextRunAtMs: ms, dateOnly: false }
  }

  // 4) Date-only with explicit wait/resume keyword (e.g. "暂停至 12-15", "挂起至 2026-12-15")
  const kwDate =
    /(?:暂停至|挂起至|等到|等至|延至|至|到)\s*(?:(20\d{2})[-/])?(\d{1,2})(?:[-/]|月)(\d{1,2})日?(?!\d)/.exec(
      text
    )
  if (kwDate) {
    const mo = Number(kwDate[2])
    const d = Number(kwDate[3])
    if (mo >= 1 && mo <= 12 && d >= 1 && d <= 31) {
      let y = kwDate[1] ? Number(kwDate[1]) : nowP.year
      let ms = fromLocalParts(y, mo, d, 9, 0, tzOffsetMinutes)
      if (!kwDate[1] && nowMs - ms > 180 * 86_400_000) {
        y += 1
        ms = fromLocalParts(y, mo, d, 9, 0, tzOffsetMinutes)
      }
      return { nextRunAtMs: ms, dateOnly: true }
    }
  }

  return null
}

function pickBestAutomation(
  candidates: readonly CliAutomationRow[],
  nowMs: number,
  preferredBotId?: string | null
): CliAutomationRow | null {
  if (candidates.length === 0) return null
  const scored = candidates.map((row) => {
    const nextMs = extractAutomationNextRunMs(row)
    const botMatch =
      preferredBotId && row.bot?.botId && row.bot.botId === preferredBotId ? 0 : 1
    const isUpcoming = nextMs !== null && nextMs >= nowMs - 5 * 60_000 ? 0 : 1
    const sortTime = nextMs ?? Number.POSITIVE_INFINITY
    return { row, nextMs, botMatch, isUpcoming, sortTime }
  })
  scored.sort((a, b) => {
    if (a.botMatch !== b.botMatch) return a.botMatch - b.botMatch
    if (a.isUpcoming !== b.isUpcoming) return a.isUpcoming - b.isUpcoming
    return a.sortTime - b.sortTime
  })
  return scored[0].row
}

function buildInfoFromAutomation(
  auto: CliAutomationRow,
  source: 'automation-id' | 'automation-item',
  nowMs: number,
  tzOffsetMinutes: number
): DagAutoWakeInfo {
  const nextRunAtMs = extractAutomationNextRunMs(auto)
  if (nextRunAtMs !== null) {
    const horizon = classifyAutoWakeHorizon(nextRunAtMs, nowMs)
    const label = formatAutoWakeLabel(nextRunAtMs, nowMs, tzOffsetMinutes, false)
    return {
      enabled: true,
      nextRunAt: new Date(nextRunAtMs).toISOString(),
      nextRunAtMs,
      label,
      horizon,
      automationId: auto.id,
      ...(auto.name ? { automationName: auto.name } : {}),
      source
    }
  }
  // Event-driven enabled automation (e.g., PR/CI trigger without explicit nextRunAt)
  return {
    enabled: true,
    label: '⏰ 事件触发自动启动',
    horizon: 'scheduled',
    automationId: auto.id,
    ...(auto.name ? { automationName: auto.name } : {}),
    source
  }
}

export function resolveItemAutoWake(input: {
  itemNumber: number
  waitNote: string | null
  environment?: string | null
  ownerBotId?: string | null
  automations?: readonly CliAutomationRow[]
  now?: number
  tzOffsetMinutes?: number
}): DagAutoWakeInfo {
  const nowMs = input.now ?? Date.now()
  const tzOffsetMinutes = input.tzOffsetMinutes ?? defaultTzOffsetMinutes(nowMs)
  const itemEnv =
    typeof input.environment === 'string' && input.environment.trim()
      ? input.environment.trim()
      : null
  const allAutos = (input.automations ?? []).filter((a) => {
    if (!a || !a.id) return false
    const aEnv =
      typeof a._environment === 'string' && a._environment.trim()
        ? a._environment.trim()
        : null
    return aEnv === itemEnv
  })
  const enabledAutos = allAutos.filter((a) => a.enabled === true)

  // Priority A: 8-char hex automation ID prefix inside waitNote
  const hexTokens = extractHexPrefixes(input.waitNote)
  let referencedDisabledAuto = false
  if (hexTokens.length > 0 && allAutos.length > 0) {
    const enabledMatches: CliAutomationRow[] = []
    for (const token of hexTokens) {
      for (const a of allAutos) {
        if (a.id.toLowerCase().startsWith(token)) {
          if (a.enabled) enabledMatches.push(a)
          else referencedDisabledAuto = true
        }
      }
    }
    const picked = pickBestAutomation(enabledMatches, nowMs, input.ownerBotId)
    if (picked) {
      return buildInfoFromAutomation(picked, 'automation-id', nowMs, tzOffsetMinutes)
    }
  }

  // Priority B: Automation title containing `Item <n>` or `#<n>`
  if (enabledAutos.length > 0 && Number.isInteger(input.itemNumber) && input.itemNumber > 0) {
    const itemRe = new RegExp(
      `(?:^|[^0-9a-zA-Z])(?:item\\s*#?\\s*|#)${input.itemNumber}(?:$|[^0-9])`,
      'i'
    )
    const titleMatches = enabledAutos.filter((a) => a.name && itemRe.test(a.name))
    const picked = pickBestAutomation(titleMatches, nowMs, input.ownerBotId)
    if (picked) {
      return buildInfoFromAutomation(picked, 'automation-item', nowMs, tzOffsetMinutes)
    }
  }

  // Priority C: Fallback explicit time in waitNote (skip if waitNote explicitly points to a disabled automation)
  if (!referencedDisabledAuto) {
    const parsedTime = parseExplicitWakeTimeFromNote(input.waitNote, nowMs, tzOffsetMinutes)
    if (parsedTime) {
      const horizon = classifyAutoWakeHorizon(parsedTime.nextRunAtMs, nowMs)
      const label = formatAutoWakeLabel(
        parsedTime.nextRunAtMs,
        nowMs,
        tzOffsetMinutes,
        parsedTime.dateOnly
      )
      return {
        enabled: true,
        nextRunAt: new Date(parsedTime.nextRunAtMs).toISOString(),
        nextRunAtMs: parsedTime.nextRunAtMs,
        label,
        horizon,
        source: 'note-time'
      }
    }
  }

  return {
    enabled: false,
    label: '⚠️ 未设自动唤醒',
    horizon: 'none',
    source: 'none'
  }
}

export function isScheduledWaitingNode(node: Pick<DagNode, 'dagStatus' | 'autoWake'>): boolean {
  return (
    node.dagStatus === 'waiting' &&
    Boolean(node.autoWake && node.autoWake.enabled && node.autoWake.horizon !== 'none')
  )
}
