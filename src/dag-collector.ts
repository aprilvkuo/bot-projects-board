import type {
  DagBotSummary,
  DagGetInput,
  DagHostInfo,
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
import {
  parseAutomationsFromJson,
  parseAutomationsFromText,
  type CliAutomationRow
} from './auto-wake'
import {
  isOutOfContactWorkerState,
  OUT_OF_CONTACT_MAX_AGE_MS,
  type BotWorkerRecord
} from './status-bar'
import type { OrchestrationWorkerRow } from './workers-concurrency'

export type DagCliRunner = (
  file: string,
  args: string[],
  options: { timeout: number; maxBuffer: number; env: NodeJS.ProcessEnv }
) => Promise<{ stdout: string; stderr: string }>

const BOT_LIST_CACHE_TTL_MS = 30_000
const WORK_LIST_CACHE_TTL_MS = 10_000
const ITEM_LIST_OPEN_CACHE_TTL_MS = 12_000
const ITEM_LIST_ALL_CACHE_TTL_MS = 30_000
export const CLOSED_DISPATCH_CACHE_TTL_MS = 5 * 60 * 1000
const HOST_LIST_CACHE_TTL_MS = 60_000
const UNREACHABLE_ENV_BACKOFF_MS = 30_000
const LOCAL_CLI_TIMEOUT_MS = 6_000
const REMOTE_CLI_TIMEOUT_MS = 12_000
const LOCAL_ITEM_SHOW_TIMEOUT_MS = 4_500
const REMOTE_ITEM_SHOW_TIMEOUT_MS = 8_000
const HOST_LIST_TIMEOUT_MS = 3_500
const ITEM_SHOW_CONCURRENCY = 6
const MAX_ITEM_PAGES = 3
const MAX_PAIRED_ENVIRONMENTS = 8
const ANSI_ESCAPE_RE = /\x1b\[[0-9;]*[A-Za-z]/g
const SAFE_ENV_SELECTOR_RE = /^(?![-\s])(?!local$)[^\p{Cc}\p{Zl}\p{Zp}'"`\\]{1,128}(?<!\s)$/iu
const UNREACHABLE_ERR_RE =
  /unreachable|unavailable|not reachable|time[d ]?[ -]?out|offline|disconnected|ECONN|EHOST|ENET|ETIMEDOUT/i

export interface PairedEnvironmentRef {
  /** CLI `--environment` selector (name or id). */
  id: string
  /** Friendly host display label. */
  label: string
  /** Optional hostId (`runtime:<id>`) when known from `worktree ps` or `host list`. */
  hostId?: string | null
}

export interface BotListEntry {
  /** Display & selection key (equals `rawName`, or `${rawName} (${hostLabel})` if duplicated across hosts). */
  name: string
  /** Exact bot name on its owning Orca host, passed to `--bot`. */
  rawName: string
  /** Bot UUID when reported by `orca bot list`. */
  botId?: string | null
  /** CLI `--environment` selector when this bot lives on a paired server; null for local. */
  environment: string | null
  /** Friendly host display name when remote (e.g. `'egg的Mac mini'`), or null for local. */
  hostLabel: string | null
  self?: boolean
}

export interface QueryBotListOptions {
  environmentSetting?: string
  pairedEnvironments?: readonly PairedEnvironmentRef[]
}

interface BotListDiscoveryResult {
  bots: BotListEntry[]
  unreachableHosts: Array<{ id: string; label: string }>
}

interface RawBotListRow {
  id?: string | null
  name?: string | null
  self?: boolean
  server?: {
    name?: string | null
    on?: string | null
    id?: string | null
  } | null
}

const botListCache = new Map<
  string,
  {
    expiresAt: number
    data: BotListDiscoveryResult
  }
>()

const hostPairedCache = new Map<
  string,
  {
    expiresAt: number
    envs: PairedEnvironmentRef[]
  }
>()

const workListCache = new Map<
  string,
  {
    expiresAt: number
    workers: CliBotWorkRow[]
  }
>()

const itemListCache = new Map<
  string,
  {
    expiresAt: number
    items: CliBotItemRow[]
  }
>()

const itemListInFlight = new Map<string, Promise<CliBotItemRow[]>>()

const closedDispatchCache = new Map<
  string,
  {
    expiresAt: number
    dispatchIds: Set<string>
  }
>()

const closedDispatchInFlight = new Map<string, Promise<Set<string>>>()

const ORCHESTRATION_WORKERS_CACHE_TTL_MS = 10_000
const LOCAL_ORCH_WORKERS_TIMEOUT_MS = 2500
const REMOTE_ORCH_WORKERS_TIMEOUT_MS = 6500

const AUTOMATIONS_CACHE_TTL_MS = 30_000
const LOCAL_AUTOMATIONS_TIMEOUT_MS = 3_000
const REMOTE_AUTOMATIONS_TIMEOUT_MS = 6_000

const orchestrationWorkersCache = new Map<
  string,
  {
    expiresAt: number
    workers: OrchestrationWorkerRow[]
  }
>()

const automationsCache = new Map<
  string,
  {
    expiresAt: number
    automations: CliAutomationRow[]
  }
>()

const unreachableEnvUntil = new Map<string, number>()

const itemCommentsCache = new Map<string, DagItemComment[]>()
const MAX_COMMENTS_CACHE_ENTRIES = 400

export function clearDagCaches(): void {
  botListCache.clear()
  hostPairedCache.clear()
  workListCache.clear()
  itemListCache.clear()
  itemListInFlight.clear()
  closedDispatchCache.clear()
  closedDispatchInFlight.clear()
  orchestrationWorkersCache.clear()
  automationsCache.clear()
  unreachableEnvUntil.clear()
  itemCommentsCache.clear()
}

export function isValidEnvironmentSelector(raw: string | null | undefined): raw is string {
  if (typeof raw !== 'string') return false
  const trimmed = raw.trim()
  if (!trimmed) return false
  return SAFE_ENV_SELECTOR_RE.test(trimmed)
}

export function normalizeEnvironmentSelector(raw: string | null | undefined): string | null {
  if (typeof raw !== 'string') return null
  const trimmed = raw.trim()
  if (!trimmed || trimmed.toLowerCase() === 'local') return null
  return SAFE_ENV_SELECTOR_RE.test(trimmed) ? trimmed : null
}

export function withEnvironmentArgs(
  args: readonly string[],
  environment?: string | null
): string[] {
  const envSel = normalizeEnvironmentSelector(environment)
  if (!envSel) return [...args]
  if (args.includes('--environment')) return [...args]
  const out = [...args]
  const jsonIdx = out.lastIndexOf('--json')
  if (jsonIdx >= 0) {
    out.splice(jsonIdx, 0, '--environment', envSel)
  } else {
    out.push('--environment', envSel)
  }
  return out
}

export function extractEnvironmentFromSelector(selector: string | null | undefined): string | null {
  if (typeof selector !== 'string') return null
  const m = /^--environment\s+(.+)$/i.exec(selector.trim())
  if (!m) return null
  return normalizeEnvironmentSelector(m[1])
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

function isEnvironmentInBackoff(environment: string | null | undefined, force = false): boolean {
  if (force) return false
  const envSel = normalizeEnvironmentSelector(environment)
  if (!envSel) return false
  const until = unreachableEnvUntil.get(envSel)
  if (!until) return false
  if (until <= Date.now()) {
    unreachableEnvUntil.delete(envSel)
    return false
  }
  return true
}

function markEnvironmentUnreachable(environment: string | null | undefined): void {
  const envSel = normalizeEnvironmentSelector(environment)
  if (!envSel) return
  unreachableEnvUntil.set(envSel, Date.now() + UNREACHABLE_ENV_BACKOFF_MS)
}

function clearEnvironmentUnreachable(environment: string | null | undefined): void {
  const envSel = normalizeEnvironmentSelector(environment)
  if (!envSel) return
  unreachableEnvUntil.delete(envSel)
}

async function runJson(
  orcaBin: string,
  args: string[],
  env: NodeJS.ProcessEnv,
  runner: DagCliRunner,
  timeout = LOCAL_CLI_TIMEOUT_MS,
  environment?: string | null
): Promise<Record<string, unknown> | null> {
  const envSel = normalizeEnvironmentSelector(environment)
  const finalArgs = withEnvironmentArgs(args, envSel)
  try {
    const { stdout } = await runner(orcaBin, finalArgs, {
      timeout,
      maxBuffer: 8 * 1024 * 1024,
      env
    })
    const parsed = parseJsonSafe(stdout)
    if (!parsed) return null
    if (parsed.ok === false) {
      const errObj = parsed.error as { code?: string; message?: string } | undefined
      const errText = `${errObj?.code ?? ''} ${errObj?.message ?? ''}`
      if (envSel && UNREACHABLE_ERR_RE.test(errText)) {
        markEnvironmentUnreachable(envSel)
      }
      return null
    }
    if (envSel) clearEnvironmentUnreachable(envSel)
    return parsed
  } catch (err) {
    if (envSel) {
      const e = err as Error & { killed?: boolean; signal?: string | null }
      if (e?.killed || e?.signal || UNREACHABLE_ERR_RE.test(e?.message || '')) {
        markEnvironmentUnreachable(envSel)
      }
    }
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

/**
 * Reads paired Orca servers from `orca host list --json` (local pairing store, fast).
 * Only picks paired-server entries (`--environment <selector>`); ignores SSH targets (`--host ssh:...`).
 */
export async function queryHostPairedEnvironments(
  orcaBin: string,
  env: NodeJS.ProcessEnv,
  runner: DagCliRunner,
  force = false
): Promise<PairedEnvironmentRef[]> {
  const cached = !force ? hostPairedCache.get(orcaBin) : undefined
  if (cached && cached.expiresAt > Date.now()) {
    return cached.envs
  }
  const parsed = await runJson(orcaBin, ['host', 'list', '--json'], env, runner, HOST_LIST_TIMEOUT_MS)
  const result = parsed?.result as
    | {
        hosts?: Array<{
          kind?: string | null
          id?: string | null
          name?: string | null
          machineName?: string | null
          selector?: string | null
        }>
      }
    | undefined
  const rawHosts = Array.isArray(result?.hosts) ? result.hosts : []
  const out: PairedEnvironmentRef[] = []
  const seen = new Set<string>()
  for (const h of rawHosts) {
    if (!h || typeof h !== 'object') continue
    const fromSelector = extractEnvironmentFromSelector(h.selector)
    const kind = (h.kind || '').trim().toLowerCase()
    const isPairedKind =
      kind === 'paired' ||
      kind === 'paired-server' ||
      kind === 'server' ||
      kind === 'remote' ||
      kind === 'environment'
    const fallbackSel = isPairedKind
      ? normalizeEnvironmentSelector(h.name || h.id)
      : null
    const envSel = fromSelector || fallbackSel
    if (!envSel || seen.has(envSel)) continue
    seen.add(envSel)
    const label = (h.machineName || h.name || envSel).trim() || envSel
    const hostId =
      typeof h.id === 'string' && h.id.trim()
        ? h.id.startsWith('runtime:')
          ? h.id.trim()
          : `runtime:${h.id.trim()}`
        : null
    out.push({ id: envSel, label, hostId })
  }
  if (parsed) {
    hostPairedCache.set(orcaBin, {
      expiresAt: Date.now() + HOST_LIST_CACHE_TTL_MS,
      envs: out
    })
  }
  return out
}

function finalizeDiscoveredBots(
  rawEntries: Array<{
    rawName: string
    botId: string | null
    environment: string | null
    hostLabel: string | null
    self: boolean
  }>
): BotListEntry[] {
  // 1) Deduplicate by UUID `botId` first (if the same Orca is paired to itself, prefer local over remote)
  const byId = new Map<
    string,
    {
      rawName: string
      botId: string | null
      environment: string | null
      hostLabel: string | null
      self: boolean
    }
  >()
  const noId: typeof rawEntries = []
  for (const entry of rawEntries) {
    if (entry.botId) {
      const prev = byId.get(entry.botId)
      if (!prev || (prev.environment !== null && entry.environment === null)) {
        byId.set(entry.botId, entry)
      }
    } else {
      noId.push(entry)
    }
  }

  // 2) Deduplicate by (environment || 'local') + lowercase rawName
  const unique: typeof rawEntries = []
  const seenEnvName = new Set<string>()
  for (const entry of [...byId.values(), ...noId]) {
    const key = `${entry.environment ?? 'local'}::${entry.rawName.toLowerCase()}`
    if (seenEnvName.has(key)) continue
    seenEnvName.add(key)
    unique.push(entry)
  }

  // 3) Detect cross-host duplicate names; only disambiguate when two hosts share the exact same bot name
  const nameCounts = new Map<string, number>()
  for (const entry of unique) {
    const k = entry.rawName.toLowerCase()
    nameCounts.set(k, (nameCounts.get(k) ?? 0) + 1)
  }

  return unique.map((entry) => {
    const hasCollision = (nameCounts.get(entry.rawName.toLowerCase()) ?? 0) > 1
    const suffix = entry.hostLabel || entry.environment
    const displayName =
      hasCollision && entry.environment && suffix
        ? `${entry.rawName} (${suffix})`
        : entry.rawName
    return {
      name: displayName,
      rawName: entry.rawName,
      botId: entry.botId,
      environment: entry.environment,
      hostLabel: entry.hostLabel,
      self: entry.self
    }
  })
}

async function discoverBotsWithMeta(
  orcaBin: string,
  env: NodeJS.ProcessEnv,
  runner: DagCliRunner,
  force = false,
  options: QueryBotListOptions = {}
): Promise<BotListDiscoveryResult> {
  const envSetting = (options.environmentSetting || '').trim()
  const pairedHintKey = (options.pairedEnvironments || [])
    .map((e) => e.id)
    .sort()
    .join(',')
  const cacheKey = `${orcaBin}::${envSetting}::${pairedHintKey}`
  const cached = !force ? botListCache.get(cacheKey) : undefined
  if (cached && cached.expiresAt > Date.now()) {
    return cached.data
  }

  const rawCollected: Array<{
    rawName: string
    botId: string | null
    environment: string | null
    hostLabel: string | null
    self: boolean
  }> = []
  const unreachableHosts: Array<{ id: string; label: string }> = []
  const unreachableNames = new Set<string>()

  const explicitTargets = envSetting
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean)

  if (explicitTargets.length > 0) {
    // Explicit setting mode: query only the configured environment target(s)
    await Promise.all(
      explicitTargets.slice(0, MAX_PAIRED_ENVIRONMENTS).map(async (target) => {
        const isLocal = target.toLowerCase() === 'local'
        const envSel = isLocal ? null : normalizeEnvironmentSelector(target)
        if (!isLocal && !envSel) return
        if (envSel && isEnvironmentInBackoff(envSel, force)) {
          unreachableHosts.push({ id: envSel, label: envSel })
          return
        }
        const parsed = await runJson(
          orcaBin,
          ['bot', 'list', '--json'],
          env,
          runner,
          envSel ? REMOTE_CLI_TIMEOUT_MS : LOCAL_CLI_TIMEOUT_MS,
          envSel
        )
        if (!parsed && envSel) {
          unreachableHosts.push({ id: envSel, label: envSel })
          return
        }
        const result = parsed?.result as { bots?: RawBotListRow[] } | undefined
        const rows = Array.isArray(result?.bots) ? result.bots : []
        for (const b of rows) {
          const rawName = typeof b?.name === 'string' ? b.name.trim() : ''
          if (!rawName) continue
          // When explicitly targeting a remote server, ignore bots that belong to a further nested server
          if (envSel && b.server) continue
          const nestedEnv = !envSel && b.server ? normalizeEnvironmentSelector(b.server.on || b.server.name) : null
          const botEnv = envSel ?? nestedEnv
          const hostLabel = botEnv
            ? (b.server?.name || botEnv).trim()
            : null
          rawCollected.push({
            rawName,
            botId: typeof b?.id === 'string' && b.id.trim() ? b.id.trim() : null,
            environment: botEnv,
            hostLabel,
            self: Boolean(b.self)
          })
        }
      })
    )
  } else {
    // Auto-discovery mode:
    // 1) Root `orca bot list --json` returns local bots AND paired servers' bots (`server: { name, on }`)
    const [rootParsed, hostPaired] = await Promise.all([
      runJson(orcaBin, ['bot', 'list', '--json'], env, runner, REMOTE_CLI_TIMEOUT_MS),
      queryHostPairedEnvironments(orcaBin, env, runner, force).catch(() => [] as PairedEnvironmentRef[])
    ])

    const rootResult = rootParsed?.result as
      | {
          bots?: RawBotListRow[]
          unreachable?: Array<{ name?: string | null; on?: string | null; id?: string | null }>
        }
      | undefined
    const rootBots = Array.isArray(rootResult?.bots) ? rootResult.bots : []
    const rootEnvsWithBots = new Set<string>()

    for (const b of rootBots) {
      const rawName = typeof b?.name === 'string' ? b.name.trim() : ''
      if (!rawName) continue
      const serverEnv = b?.server
        ? normalizeEnvironmentSelector(b.server.on || b.server.name || b.server.id)
        : null
      const hostLabel = serverEnv
        ? ((b.server?.name || serverEnv) ?? '').trim() || serverEnv
        : null
      if (serverEnv) rootEnvsWithBots.add(serverEnv)
      rawCollected.push({
        rawName,
        botId: typeof b?.id === 'string' && b.id.trim() ? b.id.trim() : null,
        environment: serverEnv,
        hostLabel,
        self: Boolean(b.self)
      })
    }

    if (Array.isArray(rootResult?.unreachable)) {
      for (const u of rootResult.unreachable) {
        const label = (u?.name || u?.on || u?.id || '').trim()
        const id = normalizeEnvironmentSelector(u?.on || u?.name || u?.id) || label
        if (label) {
          unreachableNames.add(label.toLowerCase())
          unreachableNames.add(id.toLowerCase())
          unreachableHosts.push({ id, label })
        }
      }
    }

    // 2) Probe any paired environment from `host list` / `environment list` / `worktree ps` that was NOT
    //    already populated by root `bot list` (covers older Orca builds or servers omitted from root fanout)
    const extraPaired = new Map<string, PairedEnvironmentRef>()
    for (const ref of [...(options.pairedEnvironments || []), ...hostPaired]) {
      const sel = normalizeEnvironmentSelector(ref?.id)
      if (!sel) continue
      if (rootEnvsWithBots.has(sel)) continue
      if (
        unreachableNames.has(sel.toLowerCase()) ||
        unreachableNames.has((ref.label || '').toLowerCase())
      ) {
        continue
      }
      if (!extraPaired.has(sel)) {
        extraPaired.set(sel, { id: sel, label: (ref.label || sel).trim() || sel, hostId: ref.hostId })
      }
    }

    const toProbe = [...extraPaired.values()].slice(0, MAX_PAIRED_ENVIRONMENTS)
    if (toProbe.length > 0) {
      await Promise.all(
        toProbe.map(async (target) => {
          if (isEnvironmentInBackoff(target.id, force)) {
            unreachableHosts.push({ id: target.id, label: target.label })
            return
          }
          const parsed = await runJson(
            orcaBin,
            ['bot', 'list', '--json'],
            env,
            runner,
            REMOTE_CLI_TIMEOUT_MS,
            target.id
          )
          if (!parsed) {
            unreachableHosts.push({ id: target.id, label: target.label })
            return
          }
          const res = parsed.result as { bots?: RawBotListRow[] } | undefined
          const rows = Array.isArray(res?.bots) ? res.bots : []
          for (const b of rows) {
            const rawName = typeof b?.name === 'string' ? b.name.trim() : ''
            if (!rawName) continue
            // Ignore bots that themselves live on another server paired to the remote server
            if (b.server) continue
            rawCollected.push({
              rawName,
              botId: typeof b?.id === 'string' && b.id.trim() ? b.id.trim() : null,
              environment: target.id,
              hostLabel: target.label,
              self: Boolean(b.self)
            })
          }
        })
      )
    }
  }

  const bots = finalizeDiscoveredBots(rawCollected)
  const dedupUnreachable: Array<{ id: string; label: string }> = []
  const seenUnreach = new Set<string>()
  for (const u of unreachableHosts) {
    const k = u.id.toLowerCase()
    if (seenUnreach.has(k)) continue
    seenUnreach.add(k)
    dedupUnreachable.push(u)
  }

  const data: BotListDiscoveryResult = { bots, unreachableHosts: dedupUnreachable }
  if (bots.length > 0) {
    botListCache.set(cacheKey, {
      expiresAt: Date.now() + BOT_LIST_CACHE_TTL_MS,
      data
    })
  }
  return data
}

export async function queryBotList(
  orcaBin: string,
  env: NodeJS.ProcessEnv,
  runner: DagCliRunner,
  force = false,
  options: QueryBotListOptions = {}
): Promise<BotListEntry[]> {
  const { bots } = await discoverBotsWithMeta(orcaBin, env, runner, force, options)
  return bots
}

function normalizeDispatchId(raw: string | null | undefined): string {
  if (typeof raw !== 'string') return ''
  return raw.trim().replace(/^dispatch:/i, '').trim()
}

export function extractClosedDispatchIdsFromItems(
  items: readonly CliBotItemRow[]
): Set<string> {
  const closedIds = new Set<string>()
  if (!Array.isArray(items) || items.length === 0) return closedIds
  for (const it of items) {
    if (!it || typeof it !== 'object') continue
    if (!isTerminalItemStatus(normalizeRawItemStatus(it.status))) continue
    if (!Array.isArray(it.links)) continue
    for (const link of it.links) {
      if (typeof link === 'string') {
        const trimmed = link.trim()
        if (/^dispatch:/i.test(trimmed)) {
          const id = normalizeDispatchId(trimmed)
          if (id) closedIds.add(id)
        }
        continue
      }
      if (!link || typeof link !== 'object') continue
      if (link.kind !== 'dispatch') continue
      const refId = normalizeDispatchId(link.ref)
      if (refId) closedIds.add(refId)
      const latestRaw = (link as { latest?: unknown }).latest
      if (typeof latestRaw === 'string') {
        const latestId = normalizeDispatchId(latestRaw)
        if (latestId) closedIds.add(latestId)
      }
    }
  }
  return closedIds
}

export async function resolveClosedDispatchIdsForOutOfContactCandidates(opts: {
  orcaBin: string
  env: NodeJS.ProcessEnv
  runner: DagCliRunner
  dag: DagSnapshot
  allWorkers: readonly BotWorkerRecord[]
  discoveredBots: readonly BotListEntry[]
  retiredForeignDispatchIds?: ReadonlySet<string>
  force?: boolean
  now?: number
}): Promise<Set<string>> {
  // Fast path: full closed items are already present in dag.nodes (0 extra CLI calls)
  if (opts.dag.includesClosed === true) {
    return new Set<string>()
  }

  const openDispatchIds = new Set<string>()
  for (const node of opts.dag.nodes) {
    if (isTerminalItemStatus(node.rawStatus)) continue
    for (const w of node.workers) {
      const id = normalizeDispatchId(w.dispatchId)
      if (id) openDispatchIds.add(id)
    }
  }

  let retiredSet: Set<string> | null = null
  if (opts.retiredForeignDispatchIds && opts.retiredForeignDispatchIds.size > 0) {
    retiredSet = new Set<string>()
    for (const rawId of opts.retiredForeignDispatchIds) {
      const id = normalizeDispatchId(rawId)
      if (id) retiredSet.add(id)
    }
  }

  const now = opts.now ?? Date.now()
  const affectedBotNames = new Set<string>()
  for (const rec of opts.allWorkers) {
    const w = rec?.worker
    if (!w || typeof w !== 'object') continue
    if (!isOutOfContactWorkerState(w.state)) continue
    const dispatchId = normalizeDispatchId(w.dispatchId)
    if (!dispatchId) continue
    if (openDispatchIds.has(dispatchId)) continue
    if (retiredSet && retiredSet.has(dispatchId)) continue

    const startedAt =
      typeof w.startedAt === 'number' && Number.isFinite(w.startedAt) && w.startedAt > 0
        ? w.startedAt
        : null
    if (startedAt !== null && now - startedAt > OUT_OF_CONTACT_MAX_AGE_MS) {
      continue
    }

    const botName = typeof rec.botName === 'string' ? rec.botName.trim() : ''
    if (botName) affectedBotNames.add(botName)
  }

  // Happy path: zero unresolved out-of-contact candidates -> 0 extra CLI calls
  if (affectedBotNames.size === 0) {
    return new Set<string>()
  }

  const botByDisplay = new Map<string, BotListEntry>()
  const botByRaw = new Map<string, BotListEntry>()
  for (const entry of opts.discoveredBots || []) {
    if (!entry) continue
    if (entry.name && !botByDisplay.has(entry.name)) botByDisplay.set(entry.name, entry)
    if (entry.rawName && !botByRaw.has(entry.rawName)) botByRaw.set(entry.rawName, entry)
  }

  const targets = new Map<string, { rawName: string; environment: string | null }>()
  for (const botName of affectedBotNames) {
    const matched = botByDisplay.get(botName) ?? botByRaw.get(botName)
    if (matched) {
      const envSel = normalizeEnvironmentSelector(matched.environment)
      const targetKey = `${envSel ?? 'local'}::${matched.rawName}`
      if (!targets.has(targetKey)) {
        targets.set(targetKey, { rawName: matched.rawName, environment: envSel })
      }
    } else if (!botName.startsWith('未归属')) {
      const targetKey = `local::${botName}`
      if (!targets.has(targetKey)) {
        targets.set(targetKey, { rawName: botName, environment: null })
      }
    }
  }

  if (targets.size === 0) {
    return new Set<string>()
  }

  const force = Boolean(opts.force)
  const perBotSets = await Promise.all(
    [...targets.values()].map(async (target): Promise<Set<string>> => {
      const envSel = normalizeEnvironmentSelector(target.environment)
      const cacheKey = `${opts.orcaBin}::${envSel ?? 'local'}::${target.rawName}`
      if (!force) {
        const cached = closedDispatchCache.get(cacheKey)
        if (cached && cached.expiresAt > Date.now()) {
          return cached.dispatchIds
        }
        const existingInFlight = closedDispatchInFlight.get(cacheKey)
        if (existingInFlight) {
          return existingInFlight
        }
      }

      const fetchPromise = (async (): Promise<Set<string>> => {
        const items = await queryBotItems(
          opts.orcaBin,
          target.rawName,
          opts.env,
          opts.runner,
          envSel,
          force,
          true
        ).catch(() => null)
        if (!items) return new Set<string>()
        const cachedAfter = closedDispatchCache.get(cacheKey)
        if (cachedAfter && cachedAfter.expiresAt > Date.now()) {
          return cachedAfter.dispatchIds
        }
        return extractClosedDispatchIdsFromItems(items)
      })()

      closedDispatchInFlight.set(cacheKey, fetchPromise)
      try {
        return await fetchPromise
      } finally {
        if (closedDispatchInFlight.get(cacheKey) === fetchPromise) {
          closedDispatchInFlight.delete(cacheKey)
        }
      }
    })
  )

  const union = new Set<string>()
  for (const set of perBotSets) {
    for (const id of set) union.add(id)
  }
  return union
}

function cloneItemRows(items: readonly CliBotItemRow[]): CliBotItemRow[] {
  return items.map((it) => ({
    ...it,
    ...(it.owner ? { owner: { ...it.owner } } : {}),
    ...(Array.isArray(it.comments) ? { comments: [...it.comments] } : {})
  }))
}

export async function queryBotItems(
  orcaBin: string,
  botName: string,
  env: NodeJS.ProcessEnv,
  runner: DagCliRunner,
  environment?: string | null,
  force = false,
  includeClosed = false
): Promise<CliBotItemRow[]> {
  const envSel = normalizeEnvironmentSelector(environment)
  if (envSel && isEnvironmentInBackoff(envSel, force)) {
    return []
  }

  const cacheKey = `${orcaBin}::${envSel ?? 'local'}::${botName}::${includeClosed ? 'all' : 'open'}`
  if (!force) {
    const cached = itemListCache.get(cacheKey)
    if (cached && cached.expiresAt > Date.now()) {
      if (includeClosed) {
        const closedCacheKey = `${orcaBin}::${envSel ?? 'local'}::${botName}`
        const existingClosed = closedDispatchCache.get(closedCacheKey)
        if (!existingClosed || existingClosed.expiresAt <= Date.now()) {
          closedDispatchCache.set(closedCacheKey, {
            expiresAt: Date.now() + CLOSED_DISPATCH_CACHE_TTL_MS,
            dispatchIds: extractClosedDispatchIdsFromItems(cached.items)
          })
        }
      }
      return cloneItemRows(cached.items)
    }
    const existingInFlight = itemListInFlight.get(cacheKey)
    if (existingInFlight) {
      return existingInFlight.then((rows) => cloneItemRows(rows))
    }
  }

  const timeout = envSel ? REMOTE_CLI_TIMEOUT_MS : LOCAL_CLI_TIMEOUT_MS
  const fetchPromise = (async (): Promise<CliBotItemRow[]> => {
    const allItems: CliBotItemRow[] = []
    const seenNumbers = new Set<number>()
    let cursor: string | null = null
    let fetchedOk = false

    for (let page = 0; page < MAX_ITEM_PAGES; page++) {
      const args = ['bot', 'item', 'list', '--bot', botName]
      if (includeClosed) args.push('--all')
      args.push('--limit', '100', '--json')
      if (cursor) args.push('--cursor', cursor)
      const parsed = await runJson(orcaBin, args, env, runner, timeout, envSel)
      const result = parsed?.result as
        | { items?: CliBotItemRow[]; nextCursor?: string | null }
        | undefined
      if (parsed && parsed.ok !== false && result) {
        fetchedOk = true
      }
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

    if (fetchedOk) {
      const ttlMs = includeClosed ? ITEM_LIST_ALL_CACHE_TTL_MS : ITEM_LIST_OPEN_CACHE_TTL_MS
      itemListCache.set(cacheKey, {
        expiresAt: Date.now() + ttlMs,
        items: allItems
      })
      if (includeClosed) {
        const closedCacheKey = `${orcaBin}::${envSel ?? 'local'}::${botName}`
        closedDispatchCache.set(closedCacheKey, {
          expiresAt: Date.now() + CLOSED_DISPATCH_CACHE_TTL_MS,
          dispatchIds: extractClosedDispatchIdsFromItems(allItems)
        })
      }
    }
    return allItems
  })()

  itemListInFlight.set(cacheKey, fetchPromise)
  try {
    const rows = await fetchPromise
    return cloneItemRows(rows)
  } finally {
    if (itemListInFlight.get(cacheKey) === fetchPromise) {
      itemListInFlight.delete(cacheKey)
    }
  }
}

export async function queryBotWorks(
  orcaBin: string,
  botName: string,
  env: NodeJS.ProcessEnv,
  runner: DagCliRunner,
  force = false,
  timeout?: number,
  environment?: string | null
): Promise<CliBotWorkRow[]> {
  const envSel = normalizeEnvironmentSelector(environment)
  const effectiveTimeout = timeout ?? (envSel ? REMOTE_CLI_TIMEOUT_MS : LOCAL_CLI_TIMEOUT_MS)
  const cacheKey = `${orcaBin}::${envSel ?? 'local'}::${botName}`
  const cached = !force ? workListCache.get(cacheKey) : undefined
  if (cached && cached.expiresAt > Date.now()) {
    return cached.workers
  }
  if (envSel && isEnvironmentInBackoff(envSel, force)) {
    return []
  }
  const parsed = await runJson(
    orcaBin,
    ['bot', 'work', 'list', '--bot', botName, '--json'],
    env,
    runner,
    effectiveTimeout,
    envSel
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

export async function queryOrchestrationWorkers(
  orcaBin: string,
  env: NodeJS.ProcessEnv,
  runner: DagCliRunner,
  force = false,
  timeout?: number,
  environment?: string | null,
  hostLabel?: string | null
): Promise<OrchestrationWorkerRow[]> {
  const envSel = normalizeEnvironmentSelector(environment)
  const effectiveTimeout =
    timeout ?? (envSel ? REMOTE_ORCH_WORKERS_TIMEOUT_MS : LOCAL_ORCH_WORKERS_TIMEOUT_MS)
  const cacheKey = `${orcaBin}::${envSel ?? 'local'}`
  const cached = !force ? orchestrationWorkersCache.get(cacheKey) : undefined
  if (cached && cached.expiresAt > Date.now()) {
    return cached.workers
  }
  if (envSel && isEnvironmentInBackoff(envSel, force)) {
    return []
  }
  try {
    const parsed = await runJson(
      orcaBin,
      ['orchestration', 'worker-list', '--json'],
      env,
      runner,
      effectiveTimeout,
      envSel
    )
    const result = parsed?.result as { workers?: OrchestrationWorkerRow[] } | undefined
    const rawList = Array.isArray(result?.workers) ? result.workers : []
    const workers: OrchestrationWorkerRow[] = rawList
      .filter((w): w is OrchestrationWorkerRow => Boolean(w && typeof w.dispatchId === 'string' && w.dispatchId.trim()))
      .map((w) => ({
        ...w,
        ...(envSel ? { environment: envSel } : {}),
        ...(hostLabel ? { hostLabel } : {})
      }))
    if (parsed) {
      orchestrationWorkersCache.set(cacheKey, {
        expiresAt: Date.now() + ORCHESTRATION_WORKERS_CACHE_TTL_MS,
        workers
      })
    }
    return workers
  } catch {
    return []
  }
}

async function queryOrchestrationWorkersForEntries(
  orcaBin: string,
  entries: readonly BotListEntry[],
  env: NodeJS.ProcessEnv,
  runner: DagCliRunner,
  force = false,
  timeoutMs?: number
): Promise<OrchestrationWorkerRow[]> {
  const hostTargets = new Map<string, { envSel: string | null; hostLabel: string | null }>()
  for (const e of entries) {
    const envSel = normalizeEnvironmentSelector(e.environment)
    const key = envSel ?? 'local'
    if (!hostTargets.has(key)) {
      hostTargets.set(key, { envSel, hostLabel: e.hostLabel ?? null })
    }
  }
  if (hostTargets.size === 0) {
    hostTargets.set('local', { envSel: null, hostLabel: null })
  }
  const results = await Promise.all(
    [...hostTargets.values()].map((t) =>
      queryOrchestrationWorkers(
        orcaBin,
        env,
        runner,
        force,
        timeoutMs ?? (t.envSel ? REMOTE_ORCH_WORKERS_TIMEOUT_MS : LOCAL_ORCH_WORKERS_TIMEOUT_MS),
        t.envSel,
        t.hostLabel
      ).catch(() => [] as OrchestrationWorkerRow[])
    )
  )
  const deduped = new Map<string, OrchestrationWorkerRow>()
  for (const list of results) {
    for (const row of list) {
      const key = `${row.environment ?? 'local'}::${row.dispatchId}`
      if (!deduped.has(key)) deduped.set(key, row)
    }
  }
  return [...deduped.values()]
}

export async function collectAllBotsWorkerStats(opts: {
  orcaBin: string
  env: NodeJS.ProcessEnv
  runner: DagCliRunner
  botNamesHint?: readonly string[]
  environmentSetting?: string
  pairedEnvironments?: readonly PairedEnvironmentRef[]
  force?: boolean
  timeoutMs?: number
}): Promise<{
  total: WorkerStats
  byBot: Record<string, WorkerStats>
  allWorkers: BotWorkerRecord[]
  orchestrationWorkers: OrchestrationWorkerRow[]
  discoveredBots: BotListEntry[]
}> {
  const force = Boolean(opts.force)
  const entriesByKey = new Map<string, BotListEntry>()
  let discoveredBots: BotListEntry[] = []

  try {
    discoveredBots = await queryBotList(opts.orcaBin, opts.env, opts.runner, force, {
      environmentSetting: opts.environmentSetting,
      pairedEnvironments: opts.pairedEnvironments
    })
    for (const b of discoveredBots) {
      if (b.name) entriesByKey.set(b.name, b)
    }
  } catch {
    // ignore bot list error; use hint names if available
  }

  for (const name of opts.botNamesHint || []) {
    const trimmed = name.trim()
    if (trimmed && !entriesByKey.has(trimmed)) {
      entriesByKey.set(trimmed, {
        name: trimmed,
        rawName: trimmed,
        environment: null,
        hostLabel: null
      })
    }
  }

  const botEntries = [...entriesByKey.values()]
  if (botEntries.length === 0) {
    return { total: emptyWorkerStats(), byBot: {}, allWorkers: [], orchestrationWorkers: [], discoveredBots }
  }

  const [perBot, orchestrationWorkers] = await Promise.all([
    Promise.all(
      botEntries.map(async (entry) => {
        const perTimeout =
          opts.timeoutMs ?? (entry.environment ? REMOTE_CLI_TIMEOUT_MS : 3500)
        try {
          const workers = await queryBotWorks(
            opts.orcaBin,
            entry.rawName,
            opts.env,
            opts.runner,
            force,
            perTimeout,
            entry.environment
          )
          return { botName: entry.name, workers, stats: summarizeWorkers(workers) }
        } catch {
          return { botName: entry.name, workers: [] as CliBotWorkRow[], stats: emptyWorkerStats() }
        }
      })
    ),
    queryOrchestrationWorkersForEntries(
      opts.orcaBin,
      botEntries,
      opts.env,
      opts.runner,
      force,
      opts.timeoutMs
    ).catch(() => [] as OrchestrationWorkerRow[])
  ])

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
    allWorkers,
    orchestrationWorkers,
    discoveredBots
  }
}

export async function queryAutomations(
  orcaBin: string,
  env: NodeJS.ProcessEnv,
  runner: DagCliRunner,
  environment?: string | null,
  force = false
): Promise<CliAutomationRow[]> {
  const envSel = normalizeEnvironmentSelector(environment)
  const cacheKey = envSel ?? 'local'
  const now = Date.now()
  if (!force) {
    const cached = automationsCache.get(cacheKey)
    if (cached && cached.expiresAt > now) {
      return cached.automations
    }
  }
  if (envSel && isEnvironmentInBackoff(envSel, force)) {
    return []
  }

  const finalArgs = withEnvironmentArgs(['automations', 'list', '--json'], envSel)
  const timeout = envSel ? REMOTE_AUTOMATIONS_TIMEOUT_MS : LOCAL_AUTOMATIONS_TIMEOUT_MS
  try {
    const { stdout } = await runner(orcaBin, finalArgs, {
      timeout,
      maxBuffer: 8 * 1024 * 1024,
      env
    })
    const parsed = parseJsonSafe(stdout)
    let rows: CliAutomationRow[] = []
    if (parsed) {
      if (parsed.ok === false) {
        rows = []
      } else {
        rows = parseAutomationsFromJson(parsed, envSel)
      }
    } else if (typeof stdout === 'string' && stdout.trim()) {
      rows = parseAutomationsFromText(stdout, envSel)
    }
    automationsCache.set(cacheKey, {
      expiresAt: Date.now() + AUTOMATIONS_CACHE_TTL_MS,
      automations: rows
    })
    return rows
  } catch {
    // Non-JSON or unsupported CLI fallback: try plain `orca automations list` once if JSON flag failed
    try {
      const plainArgs = withEnvironmentArgs(['automations', 'list'], envSel)
      const { stdout } = await runner(orcaBin, plainArgs, {
        timeout,
        maxBuffer: 8 * 1024 * 1024,
        env
      })
      const rows = parseAutomationsFromText(stdout, envSel)
      automationsCache.set(cacheKey, {
        expiresAt: Date.now() + AUTOMATIONS_CACHE_TTL_MS,
        automations: rows
      })
      return rows
    } catch {
      return []
    }
  }
}

async function queryAutomationsForEntries(
  orcaBin: string,
  botEntries: readonly BotListEntry[],
  env: NodeJS.ProcessEnv,
  runner: DagCliRunner,
  force = false
): Promise<CliAutomationRow[]> {
  const uniqueEnvs = new Map<string, string | null>()
  for (const b of botEntries) {
    const envSel = normalizeEnvironmentSelector(b.environment)
    const key = envSel ?? 'local'
    if (!uniqueEnvs.has(key)) uniqueEnvs.set(key, envSel)
  }
  const results = await Promise.all(
    Array.from(uniqueEnvs.values()).map((envSel) =>
      queryAutomations(orcaBin, env, runner, envSel, force).catch(() => [] as CliAutomationRow[])
    )
  )
  return results.flat()
}

async function fetchItemComments(
  orcaBin: string,
  botKey: string,
  item: CliBotItemRow,
  env: NodeJS.ProcessEnv,
  runner: DagCliRunner,
  environment?: string | null,
  force = false
): Promise<DagItemComment[]> {
  const envSel = normalizeEnvironmentSelector(environment)
  const cacheKey = `${envSel ?? 'local'}:${botKey}:${item.number}:${item.lastEventId || ''}`
  const cached = itemCommentsCache.get(cacheKey)
  if (cached) return cached
  if (envSel && isEnvironmentInBackoff(envSel, force)) return []

  const parsed = await runJson(
    orcaBin,
    ['bot', 'item', 'show', String(item.number), '--json'],
    env,
    runner,
    envSel ? REMOTE_ITEM_SHOW_TIMEOUT_MS : LOCAL_ITEM_SHOW_TIMEOUT_MS,
    envSel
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

function buildHostList(
  bots: readonly BotListEntry[],
  unreachableHosts: readonly { id: string; label: string }[]
): DagHostInfo[] {
  const byId = new Map<string, DagHostInfo>()
  for (const b of bots) {
    const id = b.environment ?? 'local'
    const isRemote = b.environment !== null
    const existing = byId.get(id)
    if (existing) {
      existing.botCount += 1
    } else {
      byId.set(id, {
        id,
        label: isRemote ? b.hostLabel || id : '本机',
        isRemote,
        reachable: true,
        botCount: 1
      })
    }
  }
  for (const u of unreachableHosts) {
    if (!byId.has(u.id)) {
      byId.set(u.id, {
        id: u.id,
        label: u.label || u.id,
        isRemote: true,
        reachable: false,
        botCount: 0
      })
    }
  }
  const hosts = [...byId.values()]
  hosts.sort((a, b) => {
    if (a.isRemote !== b.isRemote) return a.isRemote ? 1 : -1
    return a.label.localeCompare(b.label)
  })
  return hosts
}

export interface CollectedDagResult {
  dag: DagSnapshot
  globalDag: DagSnapshot
  allWorkers: BotWorkerRecord[]
  orchestrationWorkers: OrchestrationWorkerRow[]
  allItems: CliBotItemRow[]
  discoveredBots: BotListEntry[]
}

export async function collectDagSnapshotWithWorkers(opts: {
  orcaBin: string
  env: NodeJS.ProcessEnv
  runner: DagCliRunner
  activeBotName: string | null
  activeBotEnvironment?: string | null
  environmentSetting?: string
  pairedEnvironments?: readonly PairedEnvironmentRef[]
  input?: DagGetInput
}): Promise<CollectedDagResult> {
  const force = Boolean(opts.input?.force)
  const includeClosed = Boolean(opts.input?.showDone)
  const { bots: discovered, unreachableHosts } = await discoverBotsWithMeta(
    opts.orcaBin,
    opts.env,
    opts.runner,
    force,
    {
      environmentSetting: opts.environmentSetting,
      pairedEnvironments: opts.pairedEnvironments
    }
  )

  const botEntries: BotListEntry[] = [...discovered]
  if (
    opts.activeBotName &&
    !botEntries.some(
      (b) => b.name === opts.activeBotName || b.rawName === opts.activeBotName
    )
  ) {
    const activeEnv = normalizeEnvironmentSelector(opts.activeBotEnvironment)
    const matchedPaired = activeEnv
      ? opts.pairedEnvironments?.find((p) => p.id === activeEnv)
      : undefined
    botEntries.unshift({
      name: opts.activeBotName,
      rawName: opts.activeBotName,
      environment: activeEnv,
      hostLabel: activeEnv ? matchedPaired?.label || activeEnv : null
    })
  }

  const hosts = buildHostList(botEntries, unreachableHosts)
  const unreachableNote =
    unreachableHosts.length > 0
      ? `部分配对主机暂不可达：${unreachableHosts.map((u) => u.label).join('、')}`
      : null

  if (botEntries.length === 0) {
    const empty = buildDagSnapshot({
      selectedBot: opts.input?.botName || 'all',
      selectedHost: 'all',
      activeBotName: opts.activeBotName,
      hosts,
      bots: [],
      items: [],
      workers: [],
      note:
        unreachableNote ||
        '未发现可用的 Orca Bot（请确认 orca CLI 可访问，或配对主机已在线）'
    })
    return { dag: empty, globalDag: empty, allWorkers: [], orchestrationWorkers: [], allItems: [], discoveredBots: [] }
  }

  // Fetch item lists, work lists, orchestration worker metadata, and automations in parallel
  const [perBotData, orchestrationWorkers, automations] = await Promise.all([
    Promise.all(
      botEntries.map(async (entry) => {
        const [rawItems, workers] = await Promise.all([
          queryBotItems(
            opts.orcaBin,
            entry.rawName,
            opts.env,
            opts.runner,
            entry.environment,
            force,
            includeClosed
          ).catch(() => [] as CliBotItemRow[]),
          queryBotWorks(
            opts.orcaBin,
            entry.rawName,
            opts.env,
            opts.runner,
            force,
            undefined,
            entry.environment
          ).catch(() => [] as CliBotWorkRow[])
        ])
        const items: CliBotItemRow[] = rawItems.map((it) => ({
          ...it,
          owner: {
            ...(it.owner || {}),
            name: entry.name
          },
          _environment: entry.environment,
          _hostLabel: entry.hostLabel
        }))
        return { entry, botName: entry.name, items, workers }
      })
    ),
    queryOrchestrationWorkersForEntries(
      opts.orcaBin,
      botEntries,
      opts.env,
      opts.runner,
      force
    ).catch(() => [] as OrchestrationWorkerRow[]),
    queryAutomationsForEntries(
      opts.orcaBin,
      botEntries,
      opts.env,
      opts.runner,
      force
    ).catch(() => [] as CliAutomationRow[])
  ])

  const allBotSummaries: DagBotSummary[] = perBotData.map(({ entry, botName, items, workers }) => {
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
      ...(entry.rawName !== botName ? { rawName: entry.rawName } : {}),
      ...(entry.botId ? { botId: entry.botId } : {}),
      ...(entry.environment ? { environment: entry.environment } : {}),
      ...(entry.hostLabel ? { hostLabel: entry.hostLabel } : {}),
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

  // Optional host filter (`input.environment`: 'all' | 'local' | '<paired-selector>')
  const requestedHostRaw =
    typeof opts.input?.environment === 'string' ? opts.input.environment.trim() : ''
  let selectedHost = 'all'
  if (
    requestedHostRaw &&
    requestedHostRaw !== 'all' &&
    hosts.some((h) => h.id === requestedHostRaw)
  ) {
    selectedHost = requestedHostRaw
  }

  const hostFilteredData =
    selectedHost === 'all'
      ? perBotData
      : perBotData.filter((g) => (g.entry.environment ?? 'local') === selectedHost)
  const hostFilteredSummaries =
    selectedHost === 'all'
      ? allBotSummaries
      : allBotSummaries.filter((b) => (b.environment ?? 'local') === selectedHost)
  const hostFilteredBotNames = hostFilteredData.map((g) => g.botName)

  // Determine selectedBot cleanly: default to 'all' (全部 Bot) so panel aligns 1:1 with bottom status bar
  const requested = typeof opts.input?.botName === 'string' ? opts.input.botName.trim() : ''
  let selectedBot = 'all'
  if (requested === 'all') {
    selectedBot = 'all'
  } else if (requested && hostFilteredBotNames.includes(requested)) {
    selectedBot = requested
  }

  const chosenGroups =
    selectedBot === 'all'
      ? hostFilteredData
      : hostFilteredData.filter((g) => g.botName === selectedBot)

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
      opts.runner,
      item._environment,
      force
    ).catch(() => [])
  })

  const dag = buildDagSnapshot({
    selectedBot,
    selectedHost,
    activeBotName: opts.activeBotName,
    hosts,
    bots: hostFilteredSummaries,
    items: combinedItems,
    workers: combinedWorkers,
    automations,
    note: unreachableNote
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
    selectedBot === 'all' && selectedHost === 'all'
      ? dag
      : buildDagSnapshot({
          selectedBot: 'all',
          selectedHost: 'all',
          activeBotName: opts.activeBotName,
          hosts,
          bots: allBotSummaries,
          items: allItems,
          workers: allRawWorkers,
          automations,
          note: unreachableNote
        })

  const globalNeedsYouItems = globalDag.nodes.filter((n) => n.dagStatus === 'needs_you')
  dag.globalNeedsYouItems = globalNeedsYouItems
  dag.stats.globalNeedsYou = globalNeedsYouItems.length
  dag.includesClosed = includeClosed
  globalDag.globalNeedsYouItems = globalNeedsYouItems
  globalDag.stats.globalNeedsYou = globalNeedsYouItems.length
  globalDag.includesClosed = includeClosed

  return { dag, globalDag, allWorkers, orchestrationWorkers, allItems, discoveredBots: botEntries }
}

export async function collectDagSnapshot(opts: {
  orcaBin: string
  env: NodeJS.ProcessEnv
  runner: DagCliRunner
  activeBotName: string | null
  activeBotEnvironment?: string | null
  environmentSetting?: string
  pairedEnvironments?: readonly PairedEnvironmentRef[]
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
  activeBotEnvironment?: string | null
  environmentSetting?: string
  pairedEnvironments?: readonly PairedEnvironmentRef[]
  force?: boolean
}): Promise<{
  dag: DagSnapshot
  allWorkers: BotWorkerRecord[]
  orchestrationWorkers: OrchestrationWorkerRow[]
  allItems: CliBotItemRow[]
  discoveredBots: BotListEntry[]
}> {
  const { globalDag, allWorkers, orchestrationWorkers, allItems, discoveredBots } =
    await collectDagSnapshotWithWorkers({
    orcaBin: opts.orcaBin,
    env: opts.env,
    runner: opts.runner,
    activeBotName: opts.activeBotName,
    activeBotEnvironment: opts.activeBotEnvironment,
    environmentSetting: opts.environmentSetting,
    pairedEnvironments: opts.pairedEnvironments,
    input: { botName: 'all', force: Boolean(opts.force), showDone: false }
  })
  return { dag: globalDag, allWorkers, orchestrationWorkers, allItems, discoveredBots }
}
