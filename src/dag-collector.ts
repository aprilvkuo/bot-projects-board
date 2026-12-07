import type {
  DagBotSummary,
  DagGetInput,
  DagItemComment,
  DagSnapshot,
  WorkerStats
} from './protocol'
import {
  buildDagSnapshot,
  emptyWorkerStats,
  isTerminalItemStatus,
  normalizeRawItemStatus,
  summarizeWorkers,
  type CliBotItemRow,
  type CliBotWorkRow
} from './dag'
import type { BotWorkerRecord } from './status-bar'

export type DagCliRunner = (
  file: string,
  args: string[],
  options: { timeout: number; maxBuffer: number; env: NodeJS.ProcessEnv }
) => Promise<{ stdout: string; stderr: string }>

const BOT_LIST_CACHE_TTL_MS = 30_000
const WORK_LIST_CACHE_TTL_MS = 10_000
const CLI_TIMEOUT_MS = 5000
const ITEM_SHOW_TIMEOUT_MS = 4000
const ITEM_SHOW_CONCURRENCY = 6
const MAX_ITEM_PAGES = 3
const ANSI_ESCAPE_RE = /\x1b\[[0-9;]*[A-Za-z]/g

interface BotListEntry {
  name: string
  self?: boolean
}

let botListCache: {
  bin: string
  expiresAt: number
  bots: BotListEntry[]
} | null = null

const workListCache = new Map<
  string,
  {
    expiresAt: number
    workers: CliBotWorkRow[]
  }
>()

const itemCommentsCache = new Map<string, DagItemComment[]>()
const MAX_COMMENTS_CACHE_ENTRIES = 400

export function clearDagCaches(): void {
  botListCache = null
  workListCache.clear()
  itemCommentsCache.clear()
}

export function parseJsonSafe(raw: string): Record<string, unknown> | null {
  if (typeof raw !== 'string' || !raw.trim()) return null
  const cleaned = raw.replace(ANSI_ESCAPE_RE, '').trim()
  if (!cleaned) return null
  try {
    const parsed = JSON.parse(cleaned)
    return parsed && typeof parsed === 'object' && !Array.isArray(parsed)
      ? (parsed as Record<string, unknown>)
      : null
  } catch {
    // Tolerate leading/trailing CLI warnings or log lines wrapping a JSON object
    const firstBrace = cleaned.indexOf('{')
    const lastBrace = cleaned.lastIndexOf('}')
    if (firstBrace >= 0 && lastBrace > firstBrace) {
      try {
        const sliced = JSON.parse(cleaned.slice(firstBrace, lastBrace + 1))
        return sliced && typeof sliced === 'object' && !Array.isArray(sliced)
          ? (sliced as Record<string, unknown>)
          : null
      } catch {
        return null
      }
    }
    return null
  }
}

async function runJson(
  orcaBin: string,
  args: string[],
  env: NodeJS.ProcessEnv,
  runner: DagCliRunner,
  timeout = CLI_TIMEOUT_MS
): Promise<Record<string, unknown> | null> {
  try {
    const { stdout } = await runner(orcaBin, args, {
      timeout,
      maxBuffer: 8 * 1024 * 1024,
      env
    })
    const parsed = parseJsonSafe(stdout)
    if (!parsed || parsed.ok === false) return null
    return parsed
  } catch {
    return null
  }
}

async function mapBatched<T, R>(
  items: readonly T[],
  concurrency: number,
  fn: (item: T) => Promise<R>
): Promise<R[]> {
  const results = new Array<R>(items.length)
  let nextIndex = 0
  const workers = Array.from({ length: Math.min(concurrency, items.length) }, async () => {
    while (nextIndex < items.length) {
      const idx = nextIndex++
      results[idx] = await fn(items[idx])
    }
  })
  await Promise.all(workers)
  return results
}

export async function queryBotList(
  orcaBin: string,
  env: NodeJS.ProcessEnv,
  runner: DagCliRunner,
  force = false
): Promise<BotListEntry[]> {
  if (!force && botListCache && botListCache.bin === orcaBin && botListCache.expiresAt > Date.now()) {
    return botListCache.bots
  }
  const parsed = await runJson(orcaBin, ['bot', 'list', '--json'], env, runner)
  const result = parsed?.result as { bots?: Array<{ name?: string; self?: boolean }> } | undefined
  const rawBots = Array.isArray(result?.bots) ? result.bots : []
  const bots: BotListEntry[] = []
  const seen = new Set<string>()
  for (const b of rawBots) {
    const name = typeof b?.name === 'string' ? b.name.trim() : ''
    if (!name || seen.has(name)) continue
    seen.add(name)
    bots.push({ name, self: Boolean(b.self) })
  }
  if (bots.length > 0) {
    botListCache = { bin: orcaBin, expiresAt: Date.now() + BOT_LIST_CACHE_TTL_MS, bots }
  }
  return bots
}

export async function queryBotItems(
  orcaBin: string,
  botName: string,
  env: NodeJS.ProcessEnv,
  runner: DagCliRunner
): Promise<CliBotItemRow[]> {
  const allItems: CliBotItemRow[] = []
  const seenNumbers = new Set<number>()
  let cursor: string | null = null

  for (let page = 0; page < MAX_ITEM_PAGES; page++) {
    const args = ['bot', 'item', 'list', '--bot', botName, '--all', '--limit', '100', '--json']
    if (cursor) args.push('--cursor', cursor)
    const parsed = await runJson(orcaBin, args, env, runner)
    const result = parsed?.result as
      | { items?: CliBotItemRow[]; nextCursor?: string | null }
      | undefined
    const pageItems = Array.isArray(result?.items) ? result.items : []
    for (const item of pageItems) {
      if (!item || typeof item.number !== 'number' || seenNumbers.has(item.number)) continue
      seenNumbers.add(item.number)
      allItems.push({
        ...item,
        owner: item.owner?.name ? item.owner : { name: botName }
      })
    }
    const nextCursor =
      typeof result?.nextCursor === 'string' && result.nextCursor.trim()
        ? result.nextCursor.trim()
        : null
    if (!nextCursor || pageItems.length === 0) break
    cursor = nextCursor
  }

  return allItems
}

export async function queryBotWorks(
  orcaBin: string,
  botName: string,
  env: NodeJS.ProcessEnv,
  runner: DagCliRunner,
  force = false,
  timeout = CLI_TIMEOUT_MS
): Promise<CliBotWorkRow[]> {
  const cacheKey = `${orcaBin}::${botName}`
  const cached = !force ? workListCache.get(cacheKey) : undefined
  if (cached && cached.expiresAt > Date.now()) {
    return cached.workers
  }
  const parsed = await runJson(
    orcaBin,
    ['bot', 'work', 'list', '--bot', botName, '--json'],
    env,
    runner,
    timeout
  )
  const result = parsed?.result as { items?: CliBotWorkRow[] } | undefined
  const workers = Array.isArray(result?.items) ? result.items : []
  if (parsed) {
    workListCache.set(cacheKey, {
      expiresAt: Date.now() + WORK_LIST_CACHE_TTL_MS,
      workers
    })
  }
  return workers
}

export async function collectAllBotsWorkerStats(opts: {
  orcaBin: string
  env: NodeJS.ProcessEnv
  runner: DagCliRunner
  botNamesHint?: readonly string[]
  force?: boolean
  timeoutMs?: number
}): Promise<{
  total: WorkerStats
  byBot: Record<string, WorkerStats>
  allWorkers: BotWorkerRecord[]
}> {
  const timeout = opts.timeoutMs ?? 3500
  const botSet = new Set<string>()
  for (const name of opts.botNamesHint || []) {
    const trimmed = name.trim()
    if (trimmed) botSet.add(trimmed)
  }
  try {
    const discovered = await queryBotList(opts.orcaBin, opts.env, opts.runner, Boolean(opts.force))
    for (const b of discovered) {
      if (b.name) botSet.add(b.name)
    }
  } catch {
    // ignore bot list error; use hint names if available
  }

  const botNames = [...botSet]
  if (botNames.length === 0) {
    return { total: emptyWorkerStats(), byBot: {}, allWorkers: [] }
  }

  const perBot = await Promise.all(
    botNames.map(async (botName) => {
      try {
        const workers = await queryBotWorks(
          opts.orcaBin,
          botName,
          opts.env,
          opts.runner,
          Boolean(opts.force),
          timeout
        )
        return { botName, workers, stats: summarizeWorkers(workers) }
      } catch {
        return { botName, workers: [] as CliBotWorkRow[], stats: emptyWorkerStats() }
      }
    })
  )

  const byBot: Record<string, WorkerStats> = {}
  const allWorkers: BotWorkerRecord[] = []
  let totalActive = 0
  let totalCount = 0
  for (const row of perBot) {
    byBot[row.botName] = row.stats
    totalActive += row.stats.active
    totalCount += row.stats.total
    for (const w of row.workers) {
      allWorkers.push({ botName: row.botName, worker: w })
    }
  }
  return {
    total: {
      active: totalActive,
      finished: Math.max(0, totalCount - totalActive),
      total: totalCount
    },
    byBot,
    allWorkers
  }
}

async function fetchItemComments(
  orcaBin: string,
  botName: string,
  item: CliBotItemRow,
  env: NodeJS.ProcessEnv,
  runner: DagCliRunner
): Promise<DagItemComment[]> {
  const cacheKey = `${botName}:${item.number}:${item.lastEventId || ''}`
  const cached = itemCommentsCache.get(cacheKey)
  if (cached) return cached

  const parsed = await runJson(
    orcaBin,
    ['bot', 'item', 'show', String(item.number), '--json'],
    env,
    runner,
    ITEM_SHOW_TIMEOUT_MS
  )
  const result = parsed?.result as
    | {
        events?: Array<{
          id?: string
          kind?: string
          at?: number | null
          data?: { text?: string | null } | null
        }>
      }
    | undefined
  const events = Array.isArray(result?.events) ? result.events : []
  const comments: DagItemComment[] = []
  for (const ev of events) {
    if (ev?.kind === 'commented' && typeof ev.data?.text === 'string' && ev.data.text.trim()) {
      comments.push({
        id: typeof ev.id === 'string' ? ev.id : '',
        at: typeof ev.at === 'number' ? ev.at : null,
        text: ev.data.text.trim()
      })
    }
  }

  if (itemCommentsCache.size >= MAX_COMMENTS_CACHE_ENTRIES) {
    const firstKey = itemCommentsCache.keys().next().value
    if (firstKey) itemCommentsCache.delete(firstKey)
  }
  itemCommentsCache.set(cacheKey, comments)
  return comments
}

export interface CollectedDagResult {
  dag: DagSnapshot
  globalDag: DagSnapshot
  allWorkers: BotWorkerRecord[]
}

export async function collectDagSnapshotWithWorkers(opts: {
  orcaBin: string
  env: NodeJS.ProcessEnv
  runner: DagCliRunner
  activeBotName: string | null
  input?: DagGetInput
}): Promise<CollectedDagResult> {
  const force = Boolean(opts.input?.force)
  const discoveredBots = await queryBotList(opts.orcaBin, opts.env, opts.runner, force)

  const botNames: string[] = discoveredBots.map((b) => b.name)
  if (opts.activeBotName && !botNames.includes(opts.activeBotName)) {
    botNames.unshift(opts.activeBotName)
  }

  if (botNames.length === 0) {
    const empty = buildDagSnapshot({
      selectedBot: opts.activeBotName || 'default',
      activeBotName: opts.activeBotName,
      bots: [],
      items: [],
      workers: [],
      note: '未发现可用的 Orca Bot（请确认 orca CLI 可访问）'
    })
    return { dag: empty, globalDag: empty, allWorkers: [] }
  }

  // Fetch item lists & work lists for all bots in parallel (typically 1-5 bots, ~300ms total)
  const perBotData = await Promise.all(
    botNames.map(async (botName) => {
      const [items, workers] = await Promise.all([
        queryBotItems(opts.orcaBin, botName, opts.env, opts.runner).catch(() => []),
        queryBotWorks(opts.orcaBin, botName, opts.env, opts.runner, force).catch(() => [])
      ])
      return { botName, items, workers }
    })
  )

  const botSummaries: DagBotSummary[] = perBotData.map(({ botName, items, workers }) => {
    let openCount = 0
    let doneCount = 0
    let workingCount = 0
    let needsYouCount = 0
    for (const it of items) {
      const st = normalizeRawItemStatus(it.status)
      if (isTerminalItemStatus(st)) {
        doneCount++
      } else {
        openCount++
        if (st === 'in_progress') workingCount++
        if (st === 'needs_you') needsYouCount++
      }
    }
    const wStats = summarizeWorkers(workers)
    return {
      name: botName,
      openCount,
      doneCount,
      workingCount,
      needsYouCount,
      activeWorkerCount: wStats.active,
      finishedWorkerCount: wStats.finished,
      totalWorkerCount: wStats.total,
      runningChatCount: 0
    }
  })

  // Determine selectedBot cleanly
  const requested = typeof opts.input?.botName === 'string' ? opts.input.botName.trim() : ''
  let selectedBot = ''
  if (requested === 'all') {
    selectedBot = 'all'
  } else if (requested && botNames.includes(requested)) {
    selectedBot = requested
  } else if (opts.activeBotName && botNames.includes(opts.activeBotName)) {
    const activeSummary = botSummaries.find((b) => b.name === opts.activeBotName)
    const anyBotHasOpen = botSummaries.some((b) => b.openCount > 0)
    if (activeSummary && (activeSummary.openCount > 0 || !anyBotHasOpen)) {
      selectedBot = opts.activeBotName
    }
  }

  if (!selectedBot) {
    // Pick bot with most open items, tie-breaking by doneCount then self flag
    const sorted = [...botSummaries].sort((a, b) => {
      if (b.openCount !== a.openCount) return b.openCount - a.openCount
      if (b.workingCount !== a.workingCount) return b.workingCount - a.workingCount
      if (b.doneCount !== a.doneCount) return b.doneCount - a.doneCount
      return a.name.localeCompare(b.name)
    })
    selectedBot = sorted[0]?.name || botNames[0]
  }

  const chosenGroups =
    selectedBot === 'all'
      ? perBotData
      : perBotData.filter((g) => g.botName === selectedBot)

  const combinedItems: CliBotItemRow[] = []
  const combinedWorkers: CliBotWorkRow[] = []
  for (const g of chosenGroups) {
    combinedItems.push(...g.items)
    combinedWorkers.push(...g.workers)
  }

  // Enrich open items with their comment events so dependencies noted in comments (e.g. "排在 Item 99 之后") are parsed
  const openItems = combinedItems.filter(
    (it) => !isTerminalItemStatus(normalizeRawItemStatus(it.status))
  )
  await mapBatched(openItems, ITEM_SHOW_CONCURRENCY, async (item) => {
    const ownerName = item.owner?.name || (selectedBot === 'all' ? 'default' : selectedBot)
    item.comments = await fetchItemComments(
      opts.orcaBin,
      ownerName,
      item,
      opts.env,
      opts.runner
    ).catch(() => [])
  })

  const dag = buildDagSnapshot({
    selectedBot,
    activeBotName: opts.activeBotName,
    bots: botSummaries,
    items: combinedItems,
    workers: combinedWorkers,
    note: null
  })

  const allWorkers: BotWorkerRecord[] = []
  const allItems: CliBotItemRow[] = []
  const allRawWorkers: CliBotWorkRow[] = []
  for (const g of perBotData) {
    allItems.push(...g.items)
    allRawWorkers.push(...g.workers)
    for (const w of g.workers) {
      allWorkers.push({ botName: g.botName, worker: w })
    }
  }

  const globalDag =
    selectedBot === 'all'
      ? dag
      : buildDagSnapshot({
          selectedBot: 'all',
          activeBotName: opts.activeBotName,
          bots: botSummaries,
          items: allItems,
          workers: allRawWorkers,
          note: null
        })

  const globalNeedsYouItems = globalDag.nodes.filter((n) => n.dagStatus === 'needs_you')
  dag.globalNeedsYouItems = globalNeedsYouItems
  dag.stats.globalNeedsYou = globalNeedsYouItems.length
  globalDag.globalNeedsYouItems = globalNeedsYouItems
  globalDag.stats.globalNeedsYou = globalNeedsYouItems.length

  return { dag, globalDag, allWorkers }
}

export async function collectDagSnapshot(opts: {
  orcaBin: string
  env: NodeJS.ProcessEnv
  runner: DagCliRunner
  activeBotName: string | null
  input?: DagGetInput
}): Promise<DagSnapshot> {
  const { dag } = await collectDagSnapshotWithWorkers(opts)
  return dag
}

export async function collectStatusBarData(opts: {
  orcaBin: string
  env: NodeJS.ProcessEnv
  runner: DagCliRunner
  activeBotName: string | null
  force?: boolean
}): Promise<{ dag: DagSnapshot; allWorkers: BotWorkerRecord[] }> {
  const { globalDag, allWorkers } = await collectDagSnapshotWithWorkers({
    orcaBin: opts.orcaBin,
    env: opts.env,
    runner: opts.runner,
    activeBotName: opts.activeBotName,
    input: { botName: 'all', force: Boolean(opts.force) }
  })
  return { dag: globalDag, allWorkers }
}
