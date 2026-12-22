// Worker for Bot Projects Board:
// - Combines Orca host workspace.list / workspace.readContext with `orca worktree ps --json`
// - Discovers external local agy / claude / codex sessions (fast, bounded reads)
// - Auto-classifies sessions and overlays persistent user categories/tags/notes
// - Supports Orca-internal worktree/session takeover and external session resume takeover
import { execFile } from 'node:child_process'
import { mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs'
import { access, mkdir, open, readdir, readFile, rename, stat, writeFile } from 'node:fs/promises'
import { homedir } from 'node:os'
import { basename, dirname, join, resolve } from 'node:path'
import { promisify } from 'node:util'
import type { OrcaWorkerApi } from 'orca/worker'
import type {
  AgentBucket,
  AgentSessionState,
  BoardAgentSession,
  BoardSnapshot,
  BoardTone,
  BoardWorkerItem,
  BoardWorktree,
  BotBoardConfig,
  BotBoardItem,
  BotBoardMetric,
  BotBoardSection,
  BotGroup,
  ChatStats,
  ConcurrencySummary,
  DagEdge,
  DagGetInput,
  DagHostInfo,
  DagNode,
  DagOpenItemInput,
  DagOpenItemOutput,
  DagSnapshot,
  DagStats,
  ExternalAgentBucket,
  SessionCategoryDef,
  SessionStats,
  SessionUserMeta,
  SetSessionCategoryInput,
  SetSessionCategoryOutput,
  SkillsGetInput,
  SkillsOpenInput,
  SkillsOpenOutput,
  SkillsRemoteStatus,
  SkillsSnapshot,
  TakeoverExternalSessionInput,
  TakeoverExternalSessionOutput,
  TakeoverSessionInput,
  TakeoverSessionOutput,
  TakeoverWorktreeInput,
  TakeoverWorktreeOutput,
  WorkerOpenInput,
  WorkerOpenOutput,
  WorkerStats,
  WorkspaceState
} from './protocol'
import {
  collectActiveChats,
  emptyBotChatStats,
  emptyChatStats,
  scopeChatStatsForBot,
  type HostApiForActiveChats
} from './active-chats'
import { isScheduledWaitingNode } from './auto-wake'
import {
  MAX_SKILLS_SNAPSHOT_BYTES,
  SKILLS_REMOTE_TTL_MS,
  buildDegradedRemoteStatus,
  buildSkillsSnapshot,
  extractCachedGpu3State,
  fitSkillsSnapshotForTransport,
  getDefaultSkillsDiskCachePath,
  openLocalSkillTarget,
  readDiskSkillsSnapshot,
  scanLocalSkills,
  scanRemoteGpu3Skills,
  writeDiskSkillsSnapshot,
  type LocalProjectRepoRef,
  type SkillsCommandRunner
} from './skills-collector'
import { buildDagSnapshot, emptyWorkerStats } from './dag'
import { buildPlanningSummaries } from './planning'
import {
  buildBoardWorkers,
  buildLiveExecutionTopology,
  computeConcurrencySummary,
  enrichBotWorkerRecordsWithOrchestration,
  type OrchestrationWorkerRow
} from './workers-concurrency'
import {
  clearDagCaches,
  collectAllBotsWorkerStats,
  collectDagSnapshotWithWorkers,
  extractEnvironmentFromSelector,
  normalizeEnvironmentSelector,
  parseJsonSafe,
  queryHostPairedEnvironments,
  resolveClosedDispatchIdsForOutOfContactCandidates,
  withEnvironmentArgs,
  type BotListEntry,
  type PairedEnvironmentRef
} from './dag-collector'
import {
  buildDegradedStatusBarPayload,
  buildStatusBarPayload,
  DEFAULT_STATUS_BAR_POLL_SECONDS,
  extractRetiredForeignDispatchIds,
  MAX_STATUS_BAR_POLL_SECONDS,
  MIN_STATUS_BAR_POLL_SECONDS,
  OPEN_PANEL_COMMAND_ID,
  STATUS_BAR_ITEM_ID,
  statusBarSignature,
  type BotWorkerRecord,
  type StatusBarPayload
} from './status-bar'
import { DEFAULT_UI_LANGUAGE, localizeStatusBarPayload, normalizeUiLanguage, type UiLanguage } from './i18n'

const execFileAsync = promisify(execFile)

export interface CliAgentRow {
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
  lastAssistantMessage?: string | null
  toolName?: string | null
  interrupted?: boolean | null
  stateStartedAt?: number | null
  updatedAt?: number | null
  children?: CliAgentRow[] | null
  mainAgent?: {
    state?: string | null
    outcome?: string | null
    stateStartedAt?: number | null
  } | null
  activity?: {
    title?: string | null
    status?: string | null
    childOf?: string | null
  } | null
}

export interface CliWorktreeRow {
  workspaceKind?: string
  worktreeId?: string
  repo?: string | null
  path?: string
  branch?: string | null
  displayName?: string
  bot?: string | null
  botHome?: boolean | null
  status?: string | null
  hostId?: string | null
  environment?: string | null
  hostLabel?: string | null
  unread?: boolean
  lastActivityAt?: number | null
  agents?: CliAgentRow[] | null
  parent?: {
    selector?: string | null
    address?: { worktree?: string | null } | null
  } | null
  workspaceLineage?: {
    parentWorkspaceKey?: string | null
  } | null
}

export interface HostWorkspaceRow {
  id: string
  kind: 'worktree' | 'folder'
  name: string
  project?: string | null
  path: string
  branch: string | null
  hostId: string | null
  status?: {
    state: 'working' | 'permission' | 'done' | 'active' | 'inactive'
    unread: boolean
    lastActivityAt: number | null
  }
}

export interface DiscoveredExternalSession {
  sessionId: string
  linkedOrcaSessionId?: string | null
  agentBucket: ExternalAgentBucket
  agentType: string
  title: string
  prompt: string | null
  cwd: string | null
  gitBranch: string | null
  updatedAt: number
  resumeCommand: string
}

export interface ExternalSessionDirConfig {
  agy?: string
  claude?: string
  codex?: string
}

export interface SessionMetaStore {
  version: 1
  sessions: Record<string, SessionUserMeta>
  customCategories: SessionCategoryDef[]
}

export type CliRunner = (
  bin: string,
  args: string[],
  opts: { timeout: number; maxBuffer: number; env: NodeJS.ProcessEnv; killSignal?: string | number }
) => Promise<{ stdout: string; stderr: string }>

export interface WorkerRuntimeDeps {
  cliRunner?: CliRunner
  sessionMetaPath?: string
  /** Optional override for L2 DAG disk snapshot cache path. Pass null to disable disk cache. */
  dagCachePath?: string | null
  /** Optional override for L2 Board disk snapshot cache path. Pass null to disable disk cache. */
  boardCachePath?: string | null
  /** Optional override for isolated L2 Skills disk snapshot cache path. Pass null to disable disk cache. */
  skillsCachePath?: string | null
  skillsHomeDir?: string
  skillsBotsDir?: string
  skillsRemoteRunner?: SkillsCommandRunner
  skillsRemoteHosts?: string[]
  skillsRemoteTimeoutMs?: number
  skillsOpenRunner?: (file: string, args: string[]) => Promise<void>
  skillsProjectRepos?: LocalProjectRepoRef[]
  externalDirs?: ExternalSessionDirConfig
  bootstrapWaitMs?: number
  skipExternalCache?: boolean
  statusBarPollMs?: number
  statusBarInitialDelayMs?: number
  statusBarNow?: () => number
  disableStatusBarPolling?: boolean
}

interface FocusedContext {
  workspaceId?: string
  displayName?: string
  branch?: string
}

interface AgentParentContext {
  botName: string | null
  worktreeId: string
  worktreeName: string
  repo: string
  branch: string | null
  path: string
  isBotHome: boolean
}

export const BUILTIN_SESSION_CATEGORIES: SessionCategoryDef[] = [
  { id: 'dev', label: '开发实现', tone: 'accent', builtin: true },
  { id: 'debug', label: '排查修复', tone: 'danger', builtin: true },
  { id: 'review', label: '评审审查', tone: 'warning', builtin: true },
  { id: 'research', label: '调研分析', tone: 'neutral', builtin: true },
  { id: 'ops', label: '运维监控', tone: 'success', builtin: true },
  { id: 'inbox', label: '待接管', tone: 'warning', builtin: true },
  { id: 'archive', label: '已归档', tone: 'neutral', builtin: true }
]

const VALID_TONES = new Set<BoardTone>(['neutral', 'accent', 'success', 'warning', 'danger'])
const VALID_ICONS = new Set<NonNullable<BotBoardItem['icon']>>([
  'link',
  'folder',
  'branch',
  'terminal',
  'file',
  'bot',
  'rocket',
  'activity',
  'star'
])
const MAX_AGENT_DEPTH = 8
const DEFAULT_MAX_EXTERNAL_SESSIONS = 60
const MAX_EXTERNAL_SESSIONS_CAP = 200
const STAT_CONCURRENCY = 64
const MAX_CODEX_SCAN_FILES = 2000
const EXTERNAL_PROVIDER_TIMEOUT_MS = 2500
const EXTERNAL_CACHE_TTL_MS = 30_000
const SAVED_ENVS_CACHE_TTL_MS = 60_000
const SAVED_ENVS_TIMEOUT_MS = 3500
const WORKTREE_PS_TIMEOUT_MS = 5000
const REMOTE_WORKTREE_PS_TIMEOUT_MS = 10_000
const HOST_RPC_TIMEOUT_MS = 3000
const DEFAULT_BOOTSTRAP_WAIT_MS = 1500
const MAX_SESSION_TEXT_CHARS = 400
const MAX_POST_PAYLOAD_BYTES = 220 * 1024
const MAX_RESPONSE_PAYLOAD_BYTES = 850 * 1024
const DAG_SWR_STALE_MS = 3_000
const WORKER_STATS_TIMEOUT_MS = 10_000

/**
 * Deeply normalizes any JS value into a strict JSON-compatible value that satisfies
 * Orca's PluginPanelBridge `z.json()` validation:
 * - omits object keys whose value is `undefined`, `function`, or `symbol`
 * - converts non-finite numbers (`NaN`, `Infinity`, `-Infinity`) to `null`
 * - converts `undefined` / `function` / `symbol` array slots to `null`
 * - converts `bigint` to string and `Date` to ISO string
 * - safely breaks circular references by substituting `null`
 */
export function toStrictJsonValue<T>(value: T): T {
  const seen = new WeakSet<object>()
  const sanitize = (node: unknown): unknown => {
    if (node === null) return null
    const t = typeof node
    if (t === 'string' || t === 'boolean') return node
    if (t === 'number') return Number.isFinite(node) ? node : null
    if (t === 'bigint') return String(node)
    if (t === 'undefined' || t === 'function' || t === 'symbol') return null
    if (node instanceof Date) {
      return Number.isFinite(node.getTime()) ? node.toISOString() : null
    }
    if (typeof node === 'object') {
      if (seen.has(node)) return null
      seen.add(node)
      try {
        if (Array.isArray(node)) {
          return node.map((item) => sanitize(item))
        }
        const out: Record<string, unknown> = {}
        for (const [k, v] of Object.entries(node as Record<string, unknown>)) {
          const vt = typeof v
          if (v === undefined || vt === 'function' || vt === 'symbol') continue
          out[k] = sanitize(v)
        }
        return out
      } finally {
        seen.delete(node)
      }
    }
    return null
  }
  return sanitize(value) as T
}

async function withTimeout<T>(promise: Promise<T>, ms: number, fallback: T): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | null = null
  try {
    return await Promise.race([
      promise,
      new Promise<T>((resolveTimeout) => {
        timer = setTimeout(() => resolveTimeout(fallback), ms)
      })
    ])
  } finally {
    if (timer) clearTimeout(timer)
  }
}

let externalCache: {
  key: string
  expiresAt: number
  sessions: DiscoveredExternalSession[]
} | null = null

let savedEnvsCache: {
  bin: string
  expiresAt: number
  envs: PairedEnvironmentRef[]
} | null = null

export function clearWorkerCaches(): void {
  externalCache = null
  savedEnvsCache = null
  clearDagCaches()
}
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i
const EMBEDDED_UUID_RE = /([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})/i
const SAFE_SESSION_ID_RE = /^[a-zA-Z0-9._:-]{2,128}$/

const DEBUG_RE =
  /\b(bug|bugs|fix|fixes|fixed|fixing|error|errors|fail|failed|failure|crash|crashed|traceback|exception|debug|debugging|hotfix|broken|regression|issue|panic|segfault)\b|排查|修复|报错|异常|崩溃|故障|定位/i
const REVIEW_RE =
  /\b(review|pr|pull\s+request|audit|lint|cr|code\s+review|diff|verify|verification|qa)\b|评审|审查|检查|验收|复核/i
const OPS_RE =
  /\b(ops|gpu|monitor|monitoring|dashboard|deploy|deployment|docker|k8s|kubernetes|systemd|cron|server|infra|cluster|health|watchdog|token-guard|alert|alerts|nginx|ssh|rsync)\b|运维|监控|部署|节点|看板|告警|集群/i
const RESEARCH_RE =
  /\b(research|analy[sz]e|analysis|investigat|explore|exploration|survey|docs?|documentation|design|plan|planning|rfc|benchmark|experiment|kaggle|paper|study|architecture)\b|调研|分析|探索|文档|方案|实验|研究|设计/i

function normalizeBranch(branch: string | null | undefined): string | null {
  if (!branch) return null
  return branch.replace(/^refs\/heads\//, '')
}

function normalizeState(raw: string | null | undefined): WorkspaceState {
  switch (raw) {
    case 'working':
    case 'permission':
    case 'done':
    case 'active':
    case 'inactive':
      return raw
    default:
      return 'unknown'
  }
}

export function normalizeSessionState(raw: string | null | undefined): AgentSessionState {
  const normalized = (raw || '').trim().toLowerCase()
  switch (normalized) {
    case 'working':
    case 'running':
      return 'working'
    case 'permission':
    case 'blocked':
    case 'waiting':
      return 'permission'
    case 'done':
    case 'completed':
    case 'finished':
      return 'done'
    case 'idle':
      return 'idle'
    case 'active':
      return 'active'
    case 'inactive':
      return 'inactive'
    default:
      return 'unknown'
  }
}

export function normalizeAgentBucket(raw: string | null | undefined): AgentBucket {
  const normalized = (raw || '').trim().toLowerCase()
  if (!normalized) return 'other'
  if (normalized === 'agy' || normalized.includes('antigravity')) return 'agy'
  if (normalized.includes('claude')) return 'claude'
  if (normalized.includes('codex')) return 'codex'
  return 'other'
}

export function agentDisplayLabel(raw: string | null | undefined, bucket: AgentBucket): string {
  if (bucket === 'agy') return 'agy'
  if (bucket === 'claude') return 'claude'
  if (bucket === 'codex') return 'codex'
  const trimmed = (raw || '').trim()
  return trimmed || 'other'
}

function cleanOptionalText(raw: string | null | undefined): string | null {
  if (typeof raw !== 'string') return null
  const trimmed = raw.trim()
  return trimmed ? trimmed : null
}

function cleanTimestamp(raw: number | null | undefined): number | null {
  return typeof raw === 'number' && Number.isFinite(raw) ? raw : null
}

function truncateSingleLine(text: string, maxLen: number): string {
  const oneLine = text.replace(/\s+/g, ' ').trim()
  if (oneLine.length <= maxLen) return oneLine
  return `${oneLine.slice(0, Math.max(1, maxLen - 1)).trimEnd()}…`
}

export function expandTildePath(p: string): string {
  if (!p) return p
  if (p === '~') return homedir()
  if (p.startsWith('~/')) return join(homedir(), p.slice(2))
  return p
}

export function normalizePathForMatch(p: string | null | undefined): string {
  if (!p) return ''
  let normalized = p.trim().replace(/\\/g, '/')
  if (normalized.length > 1) {
    normalized = normalized.replace(/\/+$/, '')
  }
  return normalized
}

export function shellQuote(value: string): string {
  return `'${value.replace(/'/g, `'\\''`)}'`
}

export function isSafeSessionId(sessionId: string): boolean {
  return SAFE_SESSION_ID_RE.test(sessionId.trim())
}

export function buildExternalResumeCommand(
  agentBucket: ExternalAgentBucket,
  sessionId: string
): string {
  const trimmed = sessionId.trim()
  const safeArg = isSafeSessionId(trimmed) ? trimmed : shellQuote(trimmed)
  if (agentBucket === 'agy') return `agy --resume ${safeArg}`
  if (agentBucket === 'claude') return `claude --resume ${safeArg}`
  return `codex resume ${safeArg}`
}

export function canonicalSessionKey(session: {
  id: string
  orcaSessionId?: string | null
  externalSessionId?: string | null
}): string {
  return session.orcaSessionId || session.externalSessionId || session.id
}

export function classifySessionAuto(input: {
  source: 'orca' | 'external'
  state?: AgentSessionState
  title?: string | null
  prompt?: string | null
  toolName?: string | null
  repo?: string | null
  branch?: string | null
}): string {
  const haystack = [
    input.title || '',
    input.prompt || '',
    input.toolName || '',
    input.repo || '',
    input.branch || ''
  ]
    .join(' ')
    .trim()

  if (haystack) {
    if (DEBUG_RE.test(haystack)) return 'debug'
    if (REVIEW_RE.test(haystack)) return 'review'
    if (OPS_RE.test(haystack)) return 'ops'
    if (RESEARCH_RE.test(haystack)) return 'research'
  }

  if (input.source === 'external') return 'inbox'
  return 'dev'
}

export function sanitizeCategoryId(raw: string): string {
  return raw
    .trim()
    .toLowerCase()
    .replace(/\s+/g, '-')
    .replace(/[^a-z0-9\u4e00-\u9fff_-]/g, '')
    .slice(0, 48)
}

export function parseCustomCategoriesJson(raw: string): {
  categories: SessionCategoryDef[]
  warning: string | null
} {
  if (!raw.trim()) return { categories: [], warning: null }
  try {
    const parsed = JSON.parse(raw) as unknown
    if (!Array.isArray(parsed)) {
      return {
        categories: [],
        warning: '插件设置中的 Custom session categories 必须是 JSON 数组。'
      }
    }
    const out: SessionCategoryDef[] = []
    const seen = new Set<string>()
    for (const item of parsed) {
      if (!item || typeof item !== 'object') continue
      const obj = item as Record<string, unknown>
      const rawId = typeof obj.id === 'string' ? sanitizeCategoryId(obj.id) : ''
      const label = typeof obj.label === 'string' ? obj.label.trim() : ''
      if (!rawId || !label || seen.has(rawId)) continue
      seen.add(rawId)
      const tone =
        typeof obj.tone === 'string' && VALID_TONES.has(obj.tone as BoardTone)
          ? (obj.tone as BoardTone)
          : 'neutral'
      out.push({ id: rawId, label, tone, builtin: false })
    }
    return { categories: out, warning: null }
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err)
    return {
      categories: [],
      warning: `Custom session categories JSON 解析失败：${msg}`
    }
  }
}

export function parseExternalSessionDirsJson(raw: string): {
  dirs: ExternalSessionDirConfig
  warning: string | null
} {
  if (!raw.trim()) return { dirs: {}, warning: null }
  try {
    const parsed = JSON.parse(raw) as unknown
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
      return {
        dirs: {},
        warning: '插件设置中的 External session directories 必须是 JSON 对象。'
      }
    }
    const obj = parsed as Record<string, unknown>
    const dirs: ExternalSessionDirConfig = {}
    if (typeof obj.agy === 'string' && obj.agy.trim()) dirs.agy = expandTildePath(obj.agy.trim())
    if (typeof obj.claude === 'string' && obj.claude.trim()) {
      dirs.claude = expandTildePath(obj.claude.trim())
    }
    if (typeof obj.codex === 'string' && obj.codex.trim()) {
      dirs.codex = expandTildePath(obj.codex.trim())
    }
    return { dirs, warning: null }
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err)
    return {
      dirs: {},
      warning: `External session directories JSON 解析失败：${msg}`
    }
  }
}

export function mergeSessionCategories(
  settingsCustom: SessionCategoryDef[],
  storedCustom: SessionCategoryDef[],
  usedCategoryIds: Iterable<string> = []
): SessionCategoryDef[] {
  const map = new Map<string, SessionCategoryDef>()
  for (const cat of BUILTIN_SESSION_CATEGORIES) {
    map.set(cat.id, { ...cat })
  }
  for (const cat of storedCustom) {
    if (!cat.id) continue
    if (!map.has(cat.id)) {
      map.set(cat.id, {
        id: cat.id,
        label: cat.label || cat.id,
        tone: VALID_TONES.has(cat.tone) ? cat.tone : 'neutral',
        builtin: false
      })
    }
  }
  for (const cat of settingsCustom) {
    if (!cat.id) continue
    const existing = map.get(cat.id)
    map.set(cat.id, {
      id: cat.id,
      label: cat.label || existing?.label || cat.id,
      tone: VALID_TONES.has(cat.tone) ? cat.tone : existing?.tone || 'neutral',
      builtin: existing?.builtin ?? false
    })
  }
  for (const id of usedCategoryIds) {
    if (!id || map.has(id)) continue
    map.set(id, { id, label: id, tone: 'neutral', builtin: false })
  }
  return [...map.values()]
}

export function getDefaultSessionMetaPath(): string {
  return join(homedir(), '.orca', 'plugin-data', 'bot-projects-board', 'session-meta.json')
}

export function emptySessionMetaStore(): SessionMetaStore {
  return { version: 1, sessions: {}, customCategories: [] }
}

export async function loadSessionMetaStore(filePath?: string): Promise<SessionMetaStore> {
  const target = filePath || getDefaultSessionMetaPath()
  try {
    const raw = await readFile(target, 'utf8')
    const parsed = JSON.parse(raw) as Partial<SessionMetaStore> | null
    if (!parsed || typeof parsed !== 'object') return emptySessionMetaStore()
    const sessions: Record<string, SessionUserMeta> = {}
    if (parsed.sessions && typeof parsed.sessions === 'object') {
      for (const [key, val] of Object.entries(parsed.sessions)) {
        if (!key || !val || typeof val !== 'object') continue
        const row = val as Partial<SessionUserMeta>
        const tags = Array.isArray(row.tags)
          ? [...new Set(row.tags.map((t) => String(t).trim()).filter(Boolean))]
          : undefined
        const entry: SessionUserMeta = {
          category: cleanOptionalText(row.category),
          note: cleanOptionalText(row.note),
          assignedBot: cleanOptionalText(row.assignedBot),
          updatedAt: cleanTimestamp(row.updatedAt) ?? Date.now()
        }
        if (tags && tags.length > 0) entry.tags = tags
        sessions[key] = entry
      }
    }
    const customCategories: SessionCategoryDef[] = []
    if (Array.isArray(parsed.customCategories)) {
      for (const c of parsed.customCategories) {
        if (!c || typeof c !== 'object') continue
        const id = typeof c.id === 'string' ? sanitizeCategoryId(c.id) : ''
        const label = typeof c.label === 'string' ? c.label.trim() : ''
        if (!id || !label) continue
        const tone = VALID_TONES.has(c.tone) ? c.tone : 'neutral'
        customCategories.push({ id, label, tone, builtin: false })
      }
    }
    return { version: 1, sessions, customCategories }
  } catch {
    return emptySessionMetaStore()
  }
}

export async function saveSessionMetaStore(
  store: SessionMetaStore,
  filePath?: string
): Promise<void> {
  const target = filePath || getDefaultSessionMetaPath()
  await mkdir(dirname(target), { recursive: true })
  const tmpPath = `${target}.tmp.${process.pid}.${Date.now()}.${Math.random().toString(36).slice(2, 8)}`
  await writeFile(tmpPath, `${JSON.stringify(store, null, 2)}\n`, 'utf8')
  await rename(tmpPath, target)
}

export async function updateSessionMeta(
  input: SetSessionCategoryInput,
  filePath?: string
): Promise<SessionMetaStore> {
  const key = input.sessionKey.trim()
  if (!key) throw new Error('sessionKey is required')

  const store = await loadSessionMetaStore(filePath)
  const prev = store.sessions[key]

  let nextCategory: string | null = prev?.category ?? null
  if (input.category === null) {
    nextCategory = null
  } else if (typeof input.category === 'string') {
    const cleaned = sanitizeCategoryId(input.category)
    nextCategory = cleaned || null
  }

  const nextTags =
    input.tags !== undefined
      ? [...new Set(input.tags.map((t) => t.trim()).filter(Boolean))]
      : prev?.tags
  const nextNote =
    input.note !== undefined ? cleanOptionalText(input.note) : (prev?.note ?? null)
  const nextAssignedBot =
    input.assignedBot !== undefined
      ? cleanOptionalText(input.assignedBot)
      : (prev?.assignedBot ?? null)

  if (!nextCategory && (!nextTags || nextTags.length === 0) && !nextNote && !nextAssignedBot) {
    delete store.sessions[key]
  } else {
    const entry: SessionUserMeta = {
      category: nextCategory,
      note: nextNote,
      assignedBot: nextAssignedBot,
      updatedAt: Date.now()
    }
    if (nextTags && nextTags.length > 0) entry.tags = nextTags
    store.sessions[key] = entry
  }

  if (nextCategory && input.customCategoryLabel?.trim()) {
    const isBuiltin = BUILTIN_SESSION_CATEGORIES.some((c) => c.id === nextCategory)
    if (!isBuiltin) {
      const label = input.customCategoryLabel.trim()
      const tone =
        input.customCategoryTone && VALID_TONES.has(input.customCategoryTone)
          ? input.customCategoryTone
          : 'neutral'
      const idx = store.customCategories.findIndex((c) => c.id === nextCategory)
      const def: SessionCategoryDef = { id: nextCategory, label, tone, builtin: false }
      if (idx >= 0) store.customCategories[idx] = def
      else store.customCategories.push(def)
    }
  }

  await saveSessionMetaStore(store, filePath)
  return store
}

function resolveSessionTitle(row: CliAgentRow, agentLabel: string, id: string): string {
  const direct =
    cleanOptionalText(row.taskTitle) ||
    cleanOptionalText(row.displayName) ||
    cleanOptionalText(row.conversationName)
  if (direct) return truncateSingleLine(direct, 100)

  const prompt = cleanOptionalText(row.prompt)
  if (prompt) return truncateSingleLine(prompt, 80)

  const shortId = id.length > 8 ? id.slice(0, 8) : id
  return `${agentLabel} (${shortId})`
}

function sortSessions(items: BoardAgentSession[]): BoardAgentSession[] {
  return [...items].sort((a, b) => {
    const aTime = a.updatedAt ?? a.stateStartedAt ?? 0
    const bTime = b.updatedAt ?? b.stateStartedAt ?? 0
    if (bTime !== aTime) return bTime - aTime
    return a.id.localeCompare(b.id)
  })
}

export function applySessionClassification(
  session: BoardAgentSession,
  metaSessions: Record<string, SessionUserMeta>
): BoardAgentSession {
  const key = canonicalSessionKey(session)
  const meta = metaSessions[key] || metaSessions[session.id] || null
  const manualCategory = cleanOptionalText(meta?.category)
  const category =
    manualCategory ||
    classifySessionAuto({
      source: session.source,
      state: session.state,
      title: session.title,
      prompt: session.prompt,
      toolName: session.toolName,
      repo: session.repo,
      branch: session.branch
    })
  const categorySource = manualCategory ? 'manual' : 'auto'
  const tags = meta?.tags ? [...meta.tags] : []
  const note = meta?.note ?? null
  const assignedBot = meta?.assignedBot ?? null
  const botName = session.botName || assignedBot || session.matchedBotName || null

  const children = session.children.map((child) => applySessionClassification(child, metaSessions))

  return {
    ...session,
    botName,
    category,
    categorySource,
    tags,
    note,
    assignedBot,
    children
  }
}

export function parseAgentRows(
  rawAgents: CliAgentRow[] | null | undefined,
  context: AgentParentContext,
  depth = 0
): BoardAgentSession[] {
  if (!Array.isArray(rawAgents) || rawAgents.length === 0 || depth > MAX_AGENT_DEPTH) {
    return []
  }

  const parsed: BoardAgentSession[] = []
  for (let i = 0; i < rawAgents.length; i += 1) {
    const row = rawAgents[i]
    if (!row || typeof row !== 'object') continue

    const orcaSessionId = cleanOptionalText(row.orcaSessionId)
    const address = cleanOptionalText(row.address)
    const paneKey = cleanOptionalText(row.paneKey)
    const parentPaneKey = cleanOptionalText(row.parentPaneKey)
    const id =
      orcaSessionId || paneKey || address || `${context.worktreeId}#agent-${depth}-${i}`

    const rawAgentType = cleanOptionalText(row.agentType) || 'unknown'
    const agentBucket = normalizeAgentBucket(rawAgentType)
    const agentLabel = agentDisplayLabel(rawAgentType, agentBucket)
    const state = normalizeSessionState(row.state ?? row.mainAgent?.state)
    const stateStartedAt = cleanTimestamp(row.stateStartedAt ?? row.mainAgent?.stateStartedAt)
    const updatedAt = cleanTimestamp(row.updatedAt) ?? stateStartedAt
    const rawPrompt = cleanOptionalText(row.prompt)
    const prompt = rawPrompt ? truncateSingleLine(rawPrompt, MAX_SESSION_TEXT_CHARS) : null
    const rawLastAssistantMessage = cleanOptionalText(row.lastAssistantMessage)
    const lastAssistantMessage = rawLastAssistantMessage
      ? truncateSingleLine(rawLastAssistantMessage, MAX_SESSION_TEXT_CHARS)
      : null
    const toolName = cleanOptionalText(row.toolName)
    const title = resolveSessionTitle(row, agentLabel, id)
    const children = parseAgentRows(row.children, context, depth + 1)
    const subagentCount = children.reduce((sum, child) => sum + 1 + child.subagentCount, 0)
    const category = classifySessionAuto({
      source: 'orca',
      state,
      title,
      prompt,
      toolName,
      repo: context.repo,
      branch: context.branch
    })

    parsed.push({
      id,
      source: 'orca',
      orcaSessionId,
      externalSessionId: null,
      address,
      paneKey,
      parentPaneKey,
      agentType: rawAgentType,
      agentBucket,
      agentLabel,
      state,
      interrupted: Boolean(row.interrupted),
      title,
      prompt,
      lastAssistantMessage,
      toolName,
      stateStartedAt,
      updatedAt,
      subagentCount,
      children,
      category,
      categorySource: 'auto',
      tags: [],
      note: null,
      assignedBot: null,
      resumeCommand: null,
      cwd: context.path || null,
      matchedWorktreeId: context.worktreeId,
      matchedRepo: context.repo,
      matchedBotName: context.botName,
      botName: context.botName,
      worktreeId: context.worktreeId,
      worktreeName: context.worktreeName,
      repo: context.repo,
      branch: context.branch,
      path: context.path,
      isBotHome: context.isBotHome
    })
  }

  return sortSessions(parsed)
}

export function emptySessionStats(): SessionStats {
  return {
    total: 0,
    working: 0,
    subagents: 0,
    orca: 0,
    external: 0,
    byBucket: {
      agy: 0,
      claude: 0,
      codex: 0,
      other: 0
    },
    byCategory: {}
  }
}

export function computeSessionStats(sessions: BoardAgentSession[]): SessionStats {
  const stats = emptySessionStats()
  for (const session of sessions) {
    stats.total += 1
    if (session.state === 'working' || session.state === 'permission') {
      stats.working += 1
    }
    if (session.source === 'external') stats.external += 1
    else stats.orca += 1
    stats.subagents += session.subagentCount
    stats.byBucket[session.agentBucket] += 1
    stats.byCategory[session.category] = (stats.byCategory[session.category] || 0) + 1
  }
  return stats
}

export function sortWorktrees(items: BoardWorktree[]): BoardWorktree[] {
  return [...items].sort((a, b) => {
    const repoCmp = a.repo.localeCompare(b.repo)
    if (repoCmp !== 0) return repoCmp
    const nameCmp = a.name.localeCompare(b.name)
    if (nameCmp !== 0) return nameCmp
    return a.id.localeCompare(b.id)
  })
}

export function sortBots(items: BotGroup[]): BotGroup[] {
  return [...items].sort((a, b) => {
    const nameCmp = a.name.localeCompare(b.name)
    if (nameCmp !== 0) return nameCmp
    const hostCmp = a.hostId.localeCompare(b.hostId)
    if (hostCmp !== 0) return hostCmp
    return (a.workspaceId || '').localeCompare(b.workspaceId || '')
  })
}

export function snapshotStructuralFingerprint(snapshot: BoardSnapshot): string {
  const summarizeWorktree = (w: BoardWorktree) => ({
    id: w.id,
    name: w.name,
    repo: w.repo,
    branch: w.branch,
    hostId: w.hostId,
    kind: w.kind,
    status: w.status,
    unread: w.unread,
    sessionIds: w.sessions.map((s) => `${s.id}:${s.state}:${s.category}`)
  })
  return JSON.stringify({
    activeBotName: snapshot.activeBotName,
    focusedWorkspaceId: snapshot.focusedWorkspaceId,
    showUnassigned: snapshot.showUnassigned,
    source: snapshot.source,
    note: snapshot.note,
    externalDiscoveryEnabled: snapshot.externalDiscoveryEnabled,
    externalSessionCount: snapshot.externalSessionCount,
    categories: snapshot.categories.map((c) => `${c.id}:${c.label}:${c.tone}`),
    workerStats: snapshot.workerStats ?? null,
    chatStats: snapshot.chatStats
      ? {
          running: snapshot.chatStats.running,
          items: snapshot.chatStats.items.map(
            (c) => `${c.botId}:${c.sessionId || c.terminalId || c.title}:${c.state}`
          )
        }
      : null,
    needsYouIds: (snapshot.needsYouItems || []).map((n) => `${n.botName}:${n.number}:${n.updatedAt ?? 0}`),
    bots: snapshot.bots.map((b) => ({
      name: b.name,
      workspaceId: b.workspaceId,
      hostId: b.hostId,
      status: b.status,
      workerStats: b.workerStats ?? null,
      runningChats: b.chatStats?.running ?? 0,
      needsYouCount: b.needsYouCount ?? 0,
      projects: b.projects.map(summarizeWorktree),
      homeSessions: b.homeSessions.map((s) => `${s.id}:${s.state}:${s.category}`),
      configTitle: b.config?.title ?? null
    })),
    unassigned: snapshot.unassigned.map(summarizeWorktree),
    sessions: snapshot.sessions.map((s) => ({
      id: s.id,
      source: s.source,
      state: s.state,
      interrupted: s.interrupted,
      title: s.title,
      category: s.category,
      categorySource: s.categorySource,
      tags: s.tags,
      note: s.note,
      botName: s.botName,
      worktreeId: s.worktreeId,
      subagentCount: s.subagentCount
    }))
  })
}

export function sanitizeBotConfig(raw: unknown): BotBoardConfig | null {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null
  const obj = raw as Record<string, unknown>
  const cfg: BotBoardConfig = {}

  if (typeof obj.title === 'string' && obj.title.trim()) cfg.title = obj.title.trim()
  if (typeof obj.subtitle === 'string' && obj.subtitle.trim()) cfg.subtitle = obj.subtitle.trim()
  if (typeof obj.showProjects === 'boolean') cfg.showProjects = obj.showProjects

  if (Array.isArray(obj.metrics)) {
    const metrics: BotBoardMetric[] = []
    for (const m of obj.metrics) {
      if (!m || typeof m !== 'object') continue
      const row = m as Record<string, unknown>
      if (typeof row.label !== 'string' || typeof row.value !== 'string') continue
      const metric: BotBoardMetric = { label: row.label, value: row.value }
      if (typeof row.tone === 'string' && VALID_TONES.has(row.tone as BoardTone)) {
        metric.tone = row.tone as BoardTone
      }
      metrics.push(metric)
    }
    if (metrics.length > 0) cfg.metrics = metrics
  }

  if (Array.isArray(obj.sections)) {
    const sections: BotBoardSection[] = []
    for (const s of obj.sections) {
      if (!s || typeof s !== 'object') continue
      const sec = s as Record<string, unknown>
      if (typeof sec.title !== 'string' || !Array.isArray(sec.items)) continue
      const items: BotBoardItem[] = []
      for (const it of sec.items) {
        if (!it || typeof it !== 'object') continue
        const item = it as Record<string, unknown>
        if (typeof item.title !== 'string' || !item.title.trim()) continue
        const boardItem: BotBoardItem = { title: item.title.trim() }
        if (typeof item.description === 'string') {
          boardItem.description = item.description
        }
        if (typeof item.url === 'string' && item.url.trim()) {
          boardItem.url = item.url.trim()
        }
        if (typeof item.workspaceId === 'string' && item.workspaceId.trim()) {
          boardItem.workspaceId = item.workspaceId.trim()
        }
        if (
          typeof item.icon === 'string' &&
          VALID_ICONS.has(item.icon as NonNullable<BotBoardItem['icon']>)
        ) {
          boardItem.icon = item.icon as NonNullable<BotBoardItem['icon']>
        }
        items.push(boardItem)
      }
      const section: BotBoardSection = { title: sec.title, items }
      if (typeof sec.description === 'string') {
        section.description = sec.description
      }
      sections.push(section)
    }
    if (sections.length > 0) cfg.sections = sections
  }

  return Object.keys(cfg).length > 0 ? cfg : null
}

export function resolveActiveBotName(
  bots: BotGroup[],
  focused: FocusedContext | null
): string | null {
  if (!focused) return null
  const focusedId = focused.workspaceId?.trim() || null
  const focusedName = focused.displayName?.trim() || null

  if (focusedId) {
    for (const bot of bots) {
      if (bot.workspaceId === focusedId) return bot.name
      if (bot.projects.some((p) => p.id === focusedId)) return bot.name
    }
  }
  if (focusedName) {
    for (const bot of bots) {
      if (bot.name === focusedName) return bot.name
      if (bot.projects.some((p) => p.name === focusedName)) return bot.name
    }
  }
  return null
}

export function buildSnapshotFromCliRows(
  rows: CliWorktreeRow[],
  hostById: Map<string, HostWorkspaceRow>,
  showUnassigned: boolean,
  focused: FocusedContext | null = null,
  configsByBot: Record<string, BotBoardConfig> = {},
  note: string | null = null
): BoardSnapshot {
  const botsByName = new Map<string, BotGroup>()
  const botNameByHomeId = new Map<string, string>()

  for (const row of rows) {
    if (!row.botHome) continue
    const botName = (row.bot || row.displayName || '').trim()
    if (!botName) continue
    const id = row.worktreeId || null
    const hostRow = id ? hostById.get(id) : undefined
    const status = hostRow?.status?.state ?? normalizeState(row.status)
    const lastActivityAt = hostRow?.status?.lastActivityAt ?? row.lastActivityAt ?? null
    const path = row.path || hostRow?.path || ''
    const homeSessions = parseAgentRows(row.agents, {
      botName,
      worktreeId: id || `bot:${botName}`,
      worktreeName: botName,
      repo: row.repo || 'Bots',
      branch: null,
      path,
      isBotHome: true
    })

    if (id) botNameByHomeId.set(id, botName)
    const existing = botsByName.get(botName)
    const rowEnv = normalizeEnvironmentSelector(row.environment)
    const rowHostLabel =
      (typeof row.hostLabel === 'string' && row.hostLabel.trim()) || rowEnv || null
    if (!existing) {
      botsByName.set(botName, {
        name: botName,
        workspaceId: id,
        path: path || null,
        hostId: row.hostId || hostRow?.hostId || 'local',
        ...(rowEnv ? { environment: rowEnv } : {}),
        ...(rowHostLabel ? { hostLabel: rowHostLabel } : {}),
        status,
        lastActivityAt,
        projects: [],
        homeSessions,
        sessionStats: emptySessionStats(),
        workerStats: emptyWorkerStats(),
        config: configsByBot[botName] ?? null
      })
    } else {
      if (rowEnv && !existing.environment) existing.environment = rowEnv
      if (rowHostLabel && !existing.hostLabel) existing.hostLabel = rowHostLabel
      if (homeSessions.length > 0) {
        existing.homeSessions = sortSessions([...existing.homeSessions, ...homeSessions])
      }
    }
  }

  const unassigned: BoardWorktree[] = []

  for (const row of rows) {
    if (row.botHome) continue
    const id = row.worktreeId || row.path || row.displayName || ''
    if (!id) continue
    const hostRow = hostById.get(id)

    const parentKey =
      row.parent?.selector ||
      row.parent?.address?.worktree ||
      row.workspaceLineage?.parentWorkspaceKey ||
      null
    const ownerBot =
      (row.bot && row.bot.trim()) || (parentKey ? botNameByHomeId.get(parentKey) : undefined) || null

    const name = row.displayName || hostRow?.name || id
    const repo = row.repo || hostRow?.project || 'Workspace'
    const branch = normalizeBranch(row.branch ?? hostRow?.branch)
    const path = row.path || hostRow?.path || ''

    const sessions = parseAgentRows(row.agents, {
      botName: ownerBot,
      worktreeId: id,
      worktreeName: name,
      repo,
      branch,
      path,
      isBotHome: false
    })

    const item: BoardWorktree = {
      id,
      name,
      repo,
      branch,
      path,
      hostId: row.hostId || hostRow?.hostId || 'local',
      kind: row.workspaceKind === 'folder-workspace' ? 'folder' : 'worktree',
      status: hostRow?.status?.state ?? normalizeState(row.status),
      unread: Boolean(hostRow?.status?.unread ?? row.unread),
      lastActivityAt: hostRow?.status?.lastActivityAt ?? row.lastActivityAt ?? null,
      sessions
    }

    if (ownerBot) {
      const rowEnv = normalizeEnvironmentSelector(row.environment)
      const rowHostLabel =
        (typeof row.hostLabel === 'string' && row.hostLabel.trim()) || rowEnv || null
      let group = botsByName.get(ownerBot)
      if (!group) {
        group = {
          name: ownerBot,
          workspaceId: parentKey,
          path: null,
          hostId: item.hostId,
          ...(rowEnv ? { environment: rowEnv } : {}),
          ...(rowHostLabel ? { hostLabel: rowHostLabel } : {}),
          status: 'unknown',
          lastActivityAt: item.lastActivityAt,
          projects: [],
          homeSessions: [],
          sessionStats: emptySessionStats(),
          workerStats: emptyWorkerStats(),
          config: configsByBot[ownerBot] ?? null
        }
        botsByName.set(ownerBot, group)
      }
      group.projects.push(item)
    } else {
      unassigned.push(item)
    }
  }

  const bots = sortBots(
    [...botsByName.values()].map((group) => {
      const projects = sortWorktrees(group.projects)
      const homeSessions = sortSessions(group.homeSessions)
      const botSessions = [...homeSessions, ...projects.flatMap((p) => p.sessions)]
      return {
        ...group,
        projects,
        homeSessions,
        sessionStats: computeSessionStats(botSessions)
      }
    })
  )

  const sortedUnassigned = sortWorktrees(unassigned)
  const allSessions = sortSessions([
    ...bots.flatMap((b) => [...b.homeSessions, ...b.projects.flatMap((p) => p.sessions)]),
    ...sortedUnassigned.flatMap((w) => w.sessions)
  ])

  return {
    bots,
    unassigned: sortedUnassigned,
    sessions: allSessions,
    sessionStats: computeSessionStats(allSessions),
    workerStats: emptyWorkerStats(),
    chatStats: emptyChatStats(),
    categories: BUILTIN_SESSION_CATEGORIES.map((c) => ({ ...c })),
    externalDiscoveryEnabled: true,
    externalSessionCount: 0,
    activeBotName: resolveActiveBotName(bots, focused),
    focusedWorkspaceId: focused?.workspaceId ?? null,
    showUnassigned,
    source: 'cli+host',
    note,
    updatedAt: Date.now()
  }
}

export function buildSnapshotFromHostOnly(
  hostRows: HostWorkspaceRow[],
  showUnassigned: boolean,
  focused: FocusedContext | null,
  configsByBot: Record<string, BotBoardConfig>,
  note: string
): BoardSnapshot {
  const botsByName = new Map<string, BotGroup>()
  const unassigned: BoardWorktree[] = []

  for (const row of hostRows) {
    const isBotHome =
      row.kind === 'folder' &&
      (row.project === 'Bots' ||
        row.path.includes('/.orca/bots/') ||
        row.path.includes('\\.orca\\bots\\'))
    if (isBotHome) {
      if (!botsByName.has(row.name)) {
        botsByName.set(row.name, {
          name: row.name,
          workspaceId: row.id,
          path: row.path,
          hostId: row.hostId || 'local',
          status: row.status?.state ?? 'unknown',
          lastActivityAt: row.status?.lastActivityAt ?? null,
          projects: [],
          homeSessions: [],
          sessionStats: emptySessionStats(),
          workerStats: emptyWorkerStats(),
          chatStats: emptyBotChatStats(),
          config: configsByBot[row.name] ?? null
        })
      }
    } else {
      unassigned.push({
        id: row.id,
        name: row.name,
        repo: row.project || 'Workspace',
        branch: normalizeBranch(row.branch),
        path: row.path,
        hostId: row.hostId || 'local',
        kind: row.kind,
        status: row.status?.state ?? 'unknown',
        unread: Boolean(row.status?.unread),
        lastActivityAt: row.status?.lastActivityAt ?? null,
        sessions: []
      })
    }
  }

  const sortedBots = sortBots([...botsByName.values()])
  return {
    bots: sortedBots,
    unassigned: sortWorktrees(unassigned),
    sessions: [],
    sessionStats: emptySessionStats(),
    workerStats: emptyWorkerStats(),
    chatStats: emptyChatStats(),
    categories: BUILTIN_SESSION_CATEGORIES.map((c) => ({ ...c })),
    externalDiscoveryEnabled: true,
    externalSessionCount: 0,
    activeBotName: resolveActiveBotName(sortedBots, focused),
    focusedWorkspaceId: focused?.workspaceId ?? null,
    showUnassigned,
    source: 'host-only',
    note,
    updatedAt: Date.now()
  }
}

// ============================================================================
// External Session Discovery (agy / claude / codex) — bounded & non-blocking
// ============================================================================

async function readFileHead(filePath: string, maxBytes: number): Promise<string> {
  let fh: Awaited<ReturnType<typeof open>> | null = null
  try {
    fh = await open(filePath, 'r')
    const buf = Buffer.allocUnsafe(maxBytes)
    const { bytesRead } = await fh.read(buf, 0, maxBytes, 0)
    return buf.subarray(0, bytesRead).toString('utf8')
  } catch {
    return ''
  } finally {
    if (fh) await fh.close().catch(() => {})
  }
}

async function readFileHeadAndTail(
  filePath: string,
  headBytes: number,
  tailBytes: number
): Promise<{ head: string; tail: string }> {
  let fh: Awaited<ReturnType<typeof open>> | null = null
  try {
    fh = await open(filePath, 'r')
    const info = await fh.stat()
    if (info.size <= headBytes + tailBytes) {
      const buf = Buffer.allocUnsafe(info.size)
      const { bytesRead } = await fh.read(buf, 0, info.size, 0)
      const all = buf.subarray(0, bytesRead).toString('utf8')
      return { head: all, tail: '' }
    }
    const headBuf = Buffer.allocUnsafe(headBytes)
    const headRes = await fh.read(headBuf, 0, headBytes, 0)
    const tailBuf = Buffer.allocUnsafe(tailBytes)
    const tailRes = await fh.read(tailBuf, 0, tailBytes, Math.max(0, info.size - tailBytes))
    return {
      head: headBuf.subarray(0, headRes.bytesRead).toString('utf8'),
      tail: tailBuf.subarray(0, tailRes.bytesRead).toString('utf8')
    }
  } catch {
    return { head: '', tail: '' }
  } finally {
    if (fh) await fh.close().catch(() => {})
  }
}

async function mapBatched<T, R>(
  items: T[],
  concurrency: number,
  fn: (item: T) => Promise<R>
): Promise<R[]> {
  const results: R[] = []
  for (let i = 0; i < items.length; i += concurrency) {
    const slice = items.slice(i, i + concurrency)
    const chunk = await Promise.all(slice.map(fn))
    results.push(...chunk)
  }
  return results
}

function cleanUserPromptText(raw: string): string | null {
  let text = raw.trim()
  if (!text) return null
  // Unwrap <USER_REQUEST>...</USER_REQUEST>
  const userReqMatch = text.match(/<USER_REQUEST>([\s\S]*?)(?:<\/USER_REQUEST>|$)/i)
  if (userReqMatch) text = userReqMatch[1].trim()
  // If this is a dispatched Orca worker prompt, focus on the === TASK === section
  const taskIdx = text.indexOf('=== TASK ===')
  if (taskIdx >= 0) {
    text = text.slice(taskIdx + '=== TASK ==='.length).trim()
  }
  // Remove leading XML-like wrapper tags
  text = text.replace(/^<[a-zA-Z0-9_-]+>\s*/g, '').trim()
  if (!text) return null
  return truncateSingleLine(text, 240)
}

function extractOrcaSessionIdFromText(text: string): string | null {
  const m = text.match(/Your Orca session ID is:\s*orca_session_id:([0-9a-f-]{8,64})/i)
  return m?.[1]?.trim() || null
}

function extractCwdFromText(text: string): string | null {
  const patterns = [
    /Command Working Directory:\s*([^\r\n]+)/i,
    /Active Workspaces:\s*\r?\n\s*-\s*([^\r\n]+)/i,
    /<cwd>([^<\r\n]+)<\/cwd>/i
  ]
  for (const re of patterns) {
    const m = text.match(re)
    if (m && m[1]?.trim()) return m[1].trim()
  }
  return null
}

function parseJsonLines(chunk: string): Record<string, unknown>[] {
  const out: Record<string, unknown>[] = []
  for (const line of chunk.split(/\r?\n/)) {
    const trimmed = line.trim()
    if (!trimmed || trimmed[0] !== '{') continue
    try {
      const obj = JSON.parse(trimmed) as unknown
      if (obj && typeof obj === 'object' && !Array.isArray(obj)) {
        out.push(obj as Record<string, unknown>)
      }
    } catch {
      // ignore truncated line at chunk boundary
    }
  }
  return out
}

function parseIsoOrEpoch(raw: unknown): number | null {
  if (typeof raw === 'number' && Number.isFinite(raw)) return raw
  if (typeof raw === 'string' && raw.trim()) {
    const ms = Date.parse(raw)
    if (Number.isFinite(ms)) return ms
  }
  return null
}

function extractTextFromContentField(content: unknown): string | null {
  if (typeof content === 'string') return cleanOptionalText(content)
  if (Array.isArray(content)) {
    const parts: string[] = []
    for (const block of content) {
      if (typeof block === 'string') {
        parts.push(block)
      } else if (block && typeof block === 'object') {
        const b = block as Record<string, unknown>
        if (typeof b.text === 'string') parts.push(b.text)
        else if (typeof b.content === 'string') parts.push(b.content)
      }
    }
    return cleanOptionalText(parts.join('\n'))
  }
  return null
}

function isCodexBoilerplatePrompt(text: string): boolean {
  const t = text.trim()
  return (
    t.startsWith('# AGENTS.md instructions') ||
    t.startsWith('<INSTRUCTIONS>') ||
    t.startsWith('<environment_context>') ||
    t.startsWith('<permissions instructions>')
  )
}

export async function discoverAgySessions(
  agyBaseDir: string,
  maxSessions: number
): Promise<DiscoveredExternalSession[]> {
  const brainDir = join(agyBaseDir, 'brain')
  const convDir = join(agyBaseDir, 'conversations')

  const mtimeById = new Map<string, { mtimeMs: number; hasBrainDir: boolean }>()

  try {
    const brainEntries = await readdir(brainDir, { withFileTypes: true })
    const uuidDirs = brainEntries.filter((e) => e.isDirectory() && UUID_RE.test(e.name))
    const stats = await mapBatched(uuidDirs, STAT_CONCURRENCY, async (entry) => {
      try {
        const st = await stat(join(brainDir, entry.name))
        return { id: entry.name, mtimeMs: st.mtimeMs }
      } catch {
        return null
      }
    })
    for (const item of stats) {
      if (!item) continue
      mtimeById.set(item.id, { mtimeMs: item.mtimeMs, hasBrainDir: true })
    }
  } catch {
    // brain dir missing or unreadable
  }

  try {
    const convEntries = await readdir(convDir, { withFileTypes: true })
    const dbFiles = convEntries.filter((e) => e.isFile() && e.name.endsWith('.db'))
    const stats = await mapBatched(dbFiles, STAT_CONCURRENCY, async (entry) => {
      const id = entry.name.slice(0, -3)
      if (!UUID_RE.test(id)) return null
      try {
        const st = await stat(join(convDir, entry.name))
        return { id, mtimeMs: st.mtimeMs }
      } catch {
        return null
      }
    })
    for (const item of stats) {
      if (!item) continue
      const existing = mtimeById.get(item.id)
      if (!existing) {
        mtimeById.set(item.id, { mtimeMs: item.mtimeMs, hasBrainDir: false })
      } else if (item.mtimeMs > existing.mtimeMs) {
        existing.mtimeMs = item.mtimeMs
      }
    }
  } catch {
    // conversations dir missing or unreadable
  }

  const topCandidates = [...mtimeById.entries()]
    .sort((a, b) => b[1].mtimeMs - a[1].mtimeMs)
    .slice(0, maxSessions)

  return mapBatched(topCandidates, 16, async ([id, info]): Promise<DiscoveredExternalSession> => {
    let title: string | null = null
    let prompt: string | null = null
    let cwd: string | null = null
    let linkedOrcaSessionId: string | null = null
    let updatedAt = Math.round(info.mtimeMs)

    if (info.hasBrainDir) {
      const sessionDir = join(brainDir, id)
      // 1. Optional lightweight metadata.json / session.json
      for (const metaName of ['metadata.json', 'session.json']) {
        const head = await readFileHead(join(sessionDir, metaName), 16 * 1024)
        if (!head) continue
        try {
          const obj = JSON.parse(head) as Record<string, unknown>
          if (!title && typeof obj.title === 'string') title = cleanOptionalText(obj.title)
          if (!title && typeof obj.summary === 'string') title = cleanOptionalText(obj.summary)
          if (!prompt && typeof obj.prompt === 'string') prompt = cleanUserPromptText(obj.prompt)
          if (!cwd && typeof obj.cwd === 'string') cwd = cleanOptionalText(obj.cwd)
          if (!cwd && typeof obj.workspace === 'string') cwd = cleanOptionalText(obj.workspace)
          const ts = parseIsoOrEpoch(obj.updatedAt ?? obj.updated_at)
          if (ts && ts > updatedAt) updatedAt = ts
        } catch {
          // ignore invalid JSON
        }
      }

      // 2. Bounded head of .system_generated/logs/transcript.jsonl (and bounded transcript_full.jsonl if line 0 truncated)
      if (!prompt || !cwd) {
        const transcriptPath = join(sessionDir, '.system_generated', 'logs', 'transcript.jsonl')
        const head = await readFileHead(transcriptPath, 16 * 1024)
        let firstInputTruncated = false
        if (head) {
          for (const obj of parseJsonLines(head)) {
            const contentStr = typeof obj.content === 'string' ? obj.content : ''
            if (!linkedOrcaSessionId && contentStr) {
              linkedOrcaSessionId = extractOrcaSessionIdFromText(contentStr)
            }
            if (!cwd && contentStr) {
              const maybeCwd = extractCwdFromText(contentStr)
              if (maybeCwd) cwd = maybeCwd
            }
            if (!prompt && obj.type === 'USER_INPUT' && contentStr) {
              if (
                Array.isArray(obj.truncated_fields) &&
                obj.truncated_fields.includes('content')
              ) {
                firstInputTruncated = true
              }
              prompt = cleanUserPromptText(contentStr)
            }
            if (prompt && cwd && !firstInputTruncated) break
          }
        }
        if (firstInputTruncated) {
          const fullHead = await readFileHead(
            join(sessionDir, '.system_generated', 'logs', 'transcript_full.jsonl'),
            24 * 1024
          )
          if (fullHead) {
            for (const obj of parseJsonLines(fullHead)) {
              const contentStr = typeof obj.content === 'string' ? obj.content : ''
              if (!linkedOrcaSessionId && contentStr) {
                linkedOrcaSessionId = extractOrcaSessionIdFromText(contentStr)
              }
              if (!cwd && contentStr) {
                const maybeCwd = extractCwdFromText(contentStr)
                if (maybeCwd) cwd = maybeCwd
              }
              if (obj.type === 'USER_INPUT' && contentStr) {
                const better = cleanUserPromptText(contentStr)
                if (better) prompt = better
                break
              }
            }
          }
        }
      }

      // 3. Fallback title from task.md / implementation_plan.md heading
      if (!title && !prompt) {
        for (const mdName of ['task.md', 'implementation_plan.md']) {
          const mdHead = await readFileHead(join(sessionDir, mdName), 4096)
          if (!mdHead) continue
          const headingMatch = mdHead.match(/^#\s+(.+)$/m)
          if (headingMatch?.[1]?.trim()) {
            title = truncateSingleLine(headingMatch[1].trim(), 90)
            break
          }
        }
      }
    }

    const finalTitle =
      (title && truncateSingleLine(title, 90)) ||
      (prompt && truncateSingleLine(prompt, 80)) ||
      `agy (${id.slice(0, 8)})`

    return {
      sessionId: id,
      linkedOrcaSessionId,
      agentBucket: 'agy',
      agentType: 'antigravity',
      title: finalTitle,
      prompt,
      cwd,
      gitBranch: null,
      updatedAt,
      resumeCommand: buildExternalResumeCommand('agy', id)
    }
  })
}

export async function discoverClaudeSessions(
  claudeProjectsDir: string,
  maxSessions: number
): Promise<DiscoveredExternalSession[]> {
  const candidates: string[] = []
  try {
    const projectDirs = (await readdir(claudeProjectsDir, { withFileTypes: true })).filter((d) =>
      d.isDirectory()
    )
    const nested = await mapBatched(projectDirs, 32, async (dir) => {
      const subPath = join(claudeProjectsDir, dir.name)
      const out: string[] = []
      try {
        const files = await readdir(subPath, { withFileTypes: true })
        for (const file of files) {
          if (!file.isFile() || !file.name.endsWith('.jsonl')) continue
          if (file.name.startsWith('agent-')) continue
          out.push(join(subPath, file.name))
        }
      } catch {
        // skip unreadable subdir
      }
      return out
    })
    for (const list of nested) candidates.push(...list)
  } catch {
    return []
  }

  const statted = (
    await mapBatched(candidates, STAT_CONCURRENCY, async (filePath) => {
      try {
        const st = await stat(filePath)
        return { filePath, mtimeMs: st.mtimeMs }
      } catch {
        return null
      }
    })
  ).filter((x): x is { filePath: string; mtimeMs: number } => x !== null)

  statted.sort((a, b) => b.mtimeMs - a.mtimeMs)
  const top = statted.slice(0, maxSessions)

  const parsed = await mapBatched(top, 16, async ({ filePath, mtimeMs }) => {
    const { head, tail } = await readFileHeadAndTail(filePath, 48 * 1024, 8 * 1024)
    const headObjs = parseJsonLines(head)
    const tailObjs = tail ? parseJsonLines(tail) : []
    const allObjs = [...headObjs, ...tailObjs]

    let sessionId = basename(filePath, '.jsonl')
    let cwd: string | null = null
    let gitBranch: string | null = null
    let customTitle: string | null = null
    let summary: string | null = null
    let prompt: string | null = null
    let updatedAt = Math.round(mtimeMs)

    for (const obj of allObjs) {
      if (typeof obj.sessionId === 'string' && obj.sessionId.trim()) {
        sessionId = obj.sessionId.trim()
      }
      if (!cwd && typeof obj.cwd === 'string' && obj.cwd.trim()) {
        cwd = obj.cwd.trim()
      }
      if (
        !gitBranch &&
        typeof obj.gitBranch === 'string' &&
        obj.gitBranch.trim() &&
        obj.gitBranch.trim() !== 'HEAD'
      ) {
        gitBranch = normalizeBranch(obj.gitBranch.trim())
      }
      if (obj.type === 'custom-title' && typeof obj.customTitle === 'string') {
        const cleaned = cleanOptionalText(obj.customTitle)
        if (cleaned) customTitle = cleaned
      }
      if (obj.type === 'summary' && typeof obj.summary === 'string') {
        const cleaned = cleanOptionalText(obj.summary)
        if (cleaned) summary = cleaned
      }
      if (!prompt && obj.type === 'user' && obj.isSidechain !== true) {
        const msg = obj.message as Record<string, unknown> | undefined
        const text = extractTextFromContentField(msg?.content ?? obj.content)
        if (text) {
          const cleaned = cleanUserPromptText(text)
          if (cleaned) prompt = cleaned
        }
      }
      const ts = parseIsoOrEpoch(obj.timestamp)
      if (ts && ts > updatedAt) updatedAt = ts
    }

    const title =
      (customTitle && truncateSingleLine(customTitle, 90)) ||
      (summary && truncateSingleLine(summary, 90)) ||
      (prompt && truncateSingleLine(prompt, 80)) ||
      `claude (${sessionId.slice(0, 8)})`

    return {
      sessionId,
      agentBucket: 'claude' as const,
      agentType: 'claude',
      title,
      prompt,
      cwd,
      gitBranch,
      updatedAt,
      resumeCommand: buildExternalResumeCommand('claude', sessionId)
    }
  })

  return parsed
}

async function collectCodexRolloutFiles(
  dir: string,
  depth: number,
  out: string[]
): Promise<void> {
  if (depth > 4 || out.length >= MAX_CODEX_SCAN_FILES) return
  try {
    const entries = await readdir(dir, { withFileTypes: true })
    // Prefer newest date folders (YYYY/MM/DD) first when hitting the scan cap
    const sorted = [...entries].sort((a, b) => b.name.localeCompare(a.name))
    for (const entry of sorted) {
      if (out.length >= MAX_CODEX_SCAN_FILES) return
      const fullPath = join(dir, entry.name)
      if (entry.isDirectory()) {
        await collectCodexRolloutFiles(fullPath, depth + 1, out)
      } else if (
        entry.isFile() &&
        entry.name.startsWith('rollout-') &&
        entry.name.endsWith('.jsonl')
      ) {
        out.push(fullPath)
      }
    }
  } catch {
    // skip missing or unreadable dir
  }
}

export async function discoverCodexSessions(
  codexSessionsDir: string,
  maxSessions: number
): Promise<DiscoveredExternalSession[]> {
  const candidates: string[] = []
  await collectCodexRolloutFiles(codexSessionsDir, 0, candidates)
  if (candidates.length === 0) return []

  const statted = (
    await mapBatched(candidates, STAT_CONCURRENCY, async (filePath) => {
      try {
        const st = await stat(filePath)
        return { filePath, mtimeMs: st.mtimeMs }
      } catch {
        return null
      }
    })
  ).filter((x): x is { filePath: string; mtimeMs: number } => x !== null)

  statted.sort((a, b) => b.mtimeMs - a.mtimeMs)
  const top = statted.slice(0, maxSessions)

  return mapBatched(top, 16, async ({ filePath, mtimeMs }) => {
    const head = await readFileHead(filePath, 112 * 1024)
    const objs = parseJsonLines(head)

    const filenameUuidMatch = basename(filePath).match(EMBEDDED_UUID_RE)
    let sessionId = filenameUuidMatch?.[1] || basename(filePath, '.jsonl')
    let cwd: string | null = null
    let prompt: string | null = null
    let updatedAt = Math.round(mtimeMs)

    for (const obj of objs) {
      const payload =
        obj.payload && typeof obj.payload === 'object'
          ? (obj.payload as Record<string, unknown>)
          : null

      if (obj.type === 'session_meta' && payload) {
        if (typeof payload.id === 'string' && payload.id.trim()) {
          sessionId = payload.id.trim()
        }
        if (!cwd && typeof payload.cwd === 'string' && payload.cwd.trim()) {
          cwd = payload.cwd.trim()
        }
      } else if (obj.type === 'turn_context' && payload) {
        if (!cwd && typeof payload.cwd === 'string' && payload.cwd.trim()) {
          cwd = payload.cwd.trim()
        }
      } else if (obj.type === 'event_msg' && payload && payload.type === 'user_message') {
        if (!prompt && typeof payload.message === 'string') {
          const cleaned = cleanUserPromptText(payload.message)
          if (cleaned && !isCodexBoilerplatePrompt(cleaned)) prompt = cleaned
        }
      } else if (obj.type === 'response_item' && payload && payload.role === 'user') {
        const text = extractTextFromContentField(payload.content)
        if (text) {
          if (!cwd) {
            const maybeCwd = extractCwdFromText(text)
            if (maybeCwd) cwd = maybeCwd
          }
          if (!prompt && !isCodexBoilerplatePrompt(text)) {
            prompt = cleanUserPromptText(text)
          }
        }
      }
    }

    const title = (prompt && truncateSingleLine(prompt, 80)) || `codex (${sessionId.slice(0, 8)})`

    return {
      sessionId,
      agentBucket: 'codex' as const,
      agentType: 'codex',
      title,
      prompt,
      cwd,
      gitBranch: null,
      updatedAt,
      resumeCommand: buildExternalResumeCommand('codex', sessionId)
    }
  })
}

export async function discoverExternalSessions(opts?: {
  enabled?: boolean
  maxPerProvider?: number
  dirs?: ExternalSessionDirConfig
  useCache?: boolean
}): Promise<DiscoveredExternalSession[]> {
  if (opts?.enabled === false) return []
  const maxPerProvider = Math.max(
    1,
    Math.min(MAX_EXTERNAL_SESSIONS_CAP, opts?.maxPerProvider ?? DEFAULT_MAX_EXTERNAL_SESSIONS)
  )
  const home = homedir()
  const agyDir = opts?.dirs?.agy || join(home, '.gemini', 'antigravity-cli')
  const claudeDir = opts?.dirs?.claude || join(home, '.claude', 'projects')
  const codexDir = opts?.dirs?.codex || join(home, '.codex', 'sessions')
  const cacheKey = `${maxPerProvider}|${agyDir}|${claudeDir}|${codexDir}`

  if (opts?.useCache && externalCache && externalCache.key === cacheKey && Date.now() < externalCache.expiresAt) {
    return externalCache.sessions
  }

  const [agy, claude, codex] = await Promise.all([
    withTimeout(discoverAgySessions(agyDir, maxPerProvider), EXTERNAL_PROVIDER_TIMEOUT_MS, []),
    withTimeout(discoverClaudeSessions(claudeDir, maxPerProvider), EXTERNAL_PROVIDER_TIMEOUT_MS, []),
    withTimeout(discoverCodexSessions(codexDir, maxPerProvider), EXTERNAL_PROVIDER_TIMEOUT_MS, [])
  ])

  const merged = [...agy, ...claude, ...codex].sort((a, b) => b.updatedAt - a.updatedAt)
  if (opts?.useCache) {
    externalCache = {
      key: cacheKey,
      expiresAt: Date.now() + EXTERNAL_CACHE_TTL_MS,
      sessions: merged
    }
  }
  return merged
}

interface WorktreeMatchTarget {
  worktreeId: string
  worktreeName: string
  repo: string
  branch: string | null
  path: string
  normalizedPath: string
  botName: string | null
  isBotHome: boolean
}

function buildWorktreeMatchTargets(snapshot: BoardSnapshot): WorktreeMatchTarget[] {
  const targets: WorktreeMatchTarget[] = []
  for (const bot of snapshot.bots) {
    if (bot.path && bot.workspaceId) {
      const normalizedPath = normalizePathForMatch(bot.path)
      if (normalizedPath) {
        targets.push({
          worktreeId: bot.workspaceId,
          worktreeName: bot.name,
          repo: 'Bots',
          branch: null,
          path: bot.path,
          normalizedPath,
          botName: bot.name,
          isBotHome: true
        })
      }
    }
    for (const wt of bot.projects) {
      const normalizedPath = normalizePathForMatch(wt.path)
      if (!normalizedPath) continue
      targets.push({
        worktreeId: wt.id,
        worktreeName: wt.name,
        repo: wt.repo,
        branch: wt.branch,
        path: wt.path,
        normalizedPath,
        botName: bot.name,
        isBotHome: false
      })
    }
  }
  for (const wt of snapshot.unassigned) {
    const normalizedPath = normalizePathForMatch(wt.path)
    if (!normalizedPath) continue
    targets.push({
      worktreeId: wt.id,
      worktreeName: wt.name,
      repo: wt.repo,
      branch: wt.branch,
      path: wt.path,
      normalizedPath,
      botName: null,
      isBotHome: false
    })
  }
  // Longest paths first so nested worktrees win over parent directories
  targets.sort((a, b) => b.normalizedPath.length - a.normalizedPath.length)
  return targets
}

export function matchCwdToWorktree(
  cwd: string | null | undefined,
  targets: WorktreeMatchTarget[]
): WorktreeMatchTarget | null {
  const normCwd = normalizePathForMatch(cwd)
  if (!normCwd) return null
  for (const target of targets) {
    if (
      normCwd === target.normalizedPath ||
      normCwd.startsWith(`${target.normalizedPath}/`)
    ) {
      return target
    }
  }
  return null
}

function collectLiveSessionIds(
  sessions: BoardAgentSession[],
  byId: Map<string, BoardAgentSession>
): void {
  for (const s of sessions) {
    if (s.orcaSessionId) byId.set(s.orcaSessionId, s)
    if (s.id) byId.set(s.id, s)
    if (s.address && s.address.startsWith('orca_session_id:')) {
      byId.set(s.address.slice('orca_session_id:'.length), s)
    }
    if (s.children.length > 0) collectLiveSessionIds(s.children, byId)
  }
}

export function enrichSnapshotWithExternalAndClassification(
  snapshot: BoardSnapshot,
  discoveredExternal: DiscoveredExternalSession[],
  metaStore: SessionMetaStore,
  settingsCustomCategories: SessionCategoryDef[],
  externalDiscoveryEnabled: boolean
): BoardSnapshot {
  const metaSessions = metaStore.sessions

  // 1. Apply classification + user meta to all Orca sessions inside bots & unassigned
  const bots = snapshot.bots.map((bot) => {
    const homeSessions = bot.homeSessions.map((s) => applySessionClassification(s, metaSessions))
    const projects = bot.projects.map((p) => ({
      ...p,
      sessions: p.sessions.map((s) => applySessionClassification(s, metaSessions))
    }))
    return { ...bot, homeSessions, projects }
  })

  const unassigned = snapshot.unassigned.map((w) => ({
    ...w,
    sessions: w.sessions.map((s) => applySessionClassification(s, metaSessions))
  }))

  const liveOrcaSessions: BoardAgentSession[] = [
    ...bots.flatMap((b) => [...b.homeSessions, ...b.projects.flatMap((p) => p.sessions)]),
    ...unassigned.flatMap((w) => w.sessions)
  ]

  const liveById = new Map<string, BoardAgentSession>()
  collectLiveSessionIds(liveOrcaSessions, liveById)

  const matchTargets = buildWorktreeMatchTargets({ ...snapshot, bots, unassigned })
  const externalSessions: BoardAgentSession[] = []

  for (const ext of discoveredExternal) {
    const liveMatch =
      liveById.get(ext.sessionId) ||
      (ext.linkedOrcaSessionId ? liveById.get(ext.linkedOrcaSessionId) : undefined)
    if (liveMatch) {
      // Deduplicate: link external session ID onto the live Orca session without duplicating
      liveMatch.externalSessionId = ext.sessionId
      liveMatch.resumeCommand = liveMatch.resumeCommand || ext.resumeCommand
      if (!liveMatch.cwd && ext.cwd) liveMatch.cwd = ext.cwd
      if (!liveMatch.prompt && ext.prompt) liveMatch.prompt = ext.prompt
      continue
    }

    const matched = matchCwdToWorktree(ext.cwd, matchTargets)
    const fallbackRepo = ext.cwd ? basename(normalizePathForMatch(ext.cwd)) || 'External' : 'External'
    const baseSession: BoardAgentSession = {
      id: ext.sessionId,
      source: 'external',
      orcaSessionId: null,
      externalSessionId: ext.sessionId,
      address: null,
      paneKey: null,
      parentPaneKey: null,
      agentType: ext.agentType,
      agentBucket: ext.agentBucket,
      agentLabel: ext.agentBucket,
      state: 'idle',
      interrupted: false,
      title: ext.title,
      prompt: ext.prompt,
      lastAssistantMessage: null,
      toolName: null,
      stateStartedAt: null,
      updatedAt: ext.updatedAt,
      subagentCount: 0,
      children: [],
      category: 'inbox',
      categorySource: 'auto',
      tags: [],
      note: null,
      assignedBot: null,
      resumeCommand: ext.resumeCommand,
      cwd: ext.cwd,
      matchedWorktreeId: matched?.worktreeId ?? null,
      matchedRepo: matched?.repo ?? null,
      matchedBotName: matched?.botName ?? null,
      botName: matched?.botName ?? null,
      worktreeId: matched?.worktreeId ?? `external:${ext.agentBucket}:${ext.sessionId}`,
      worktreeName: matched?.worktreeName ?? fallbackRepo,
      repo: matched?.repo ?? fallbackRepo,
      branch: matched?.branch ?? ext.gitBranch,
      path: ext.cwd || matched?.path || '',
      isBotHome: matched?.isBotHome ?? false
    }
    externalSessions.push(applySessionClassification(baseSession, metaSessions))
  }

  // Recompute per-bot session stats (Orca sessions owned by bot; keep bot stats clean & accurate)
  const finalBots = bots.map((bot) => {
    const botSessions = [...bot.homeSessions, ...bot.projects.flatMap((p) => p.sessions)]
    return {
      ...bot,
      sessionStats: computeSessionStats(botSessions)
    }
  })

  const allSessions = sortSessions([...liveOrcaSessions, ...externalSessions])
  const usedCategories = new Set<string>()
  for (const s of allSessions) {
    usedCategories.add(s.category)
  }

  const categories = mergeSessionCategories(
    settingsCustomCategories,
    metaStore.customCategories,
    usedCategories
  )

  return {
    ...snapshot,
    bots: finalBots,
    unassigned,
    sessions: allSessions,
    sessionStats: computeSessionStats(allSessions),
    categories,
    externalDiscoveryEnabled,
    externalSessionCount: externalSessions.length
  }
}

// ============================================================================
// Takeover Command Builders & Target Selection
// ============================================================================

export function buildTakeoverWorktreeArgs(
  worktreeId: string,
  parentWorktreeId: string,
  environment?: string | null
): string[] {
  const args = [
    'worktree',
    'set',
    '--worktree',
    worktreeId,
    '--parent-worktree',
    parentWorktreeId
  ]
  if (environment && environment !== 'local') {
    args.push('--environment', environment)
  }
  args.push('--json')
  return args
}

export function buildHandoffSendArgs(
  address: string,
  prompt: string,
  environment?: string | null
): string[] {
  const args = [
    'orchestration',
    'send',
    '--to',
    address,
    '--subject',
    '接管会话',
    '--body',
    prompt
  ]
  if (environment && environment !== 'local') {
    args.push('--on', environment)
  }
  args.push('--json')
  return args
}

export function pickTargetWorktreeForExternal(
  snapshot: BoardSnapshot,
  opts: {
    cwd?: string | null
    targetWorktreeId?: string | null
    targetBotName?: string | null
  }
): {
  worktreeId: string | null
  worktreePath: string | null
  isUnassignedWorktree: boolean
  botHomeId: string | null
  botName: string | null
} {
  const targetBot =
    (opts.targetBotName
      ? snapshot.bots.find((b) => b.name === opts.targetBotName)
      : null) ||
    (snapshot.activeBotName
      ? snapshot.bots.find((b) => b.name === snapshot.activeBotName)
      : null) ||
    snapshot.bots[0] ||
    null

  const findById = (id: string) => {
    for (const bot of snapshot.bots) {
      if (bot.workspaceId === id) {
        return {
          worktreeId: bot.workspaceId,
          worktreePath: bot.path,
          isUnassignedWorktree: false,
          botHomeId: bot.workspaceId,
          botName: bot.name
        }
      }
      for (const p of bot.projects) {
        if (p.id === id) {
          return {
            worktreeId: p.id,
            worktreePath: p.path,
            isUnassignedWorktree: false,
            botHomeId: bot.workspaceId,
            botName: bot.name
          }
        }
      }
    }
    for (const u of snapshot.unassigned) {
      if (u.id === id) {
        return {
          worktreeId: u.id,
          worktreePath: u.path,
          isUnassignedWorktree: u.kind === 'worktree',
          botHomeId: targetBot?.workspaceId ?? null,
          botName: targetBot?.name ?? null
        }
      }
    }
    return null
  }

  // 1. Explicit targetWorktreeId (ignore synthetic `external:...` IDs)
  if (opts.targetWorktreeId && !opts.targetWorktreeId.startsWith('external:')) {
    const explicit = findById(opts.targetWorktreeId)
    if (explicit) return explicit
    return {
      worktreeId: opts.targetWorktreeId,
      worktreePath: null,
      isUnassignedWorktree: false,
      botHomeId: targetBot?.workspaceId ?? null,
      botName: targetBot?.name ?? null
    }
  }

  // 2. Match by cwd
  if (opts.cwd) {
    const matched = matchCwdToWorktree(opts.cwd, buildWorktreeMatchTargets(snapshot))
    if (matched) {
      const resolved = findById(matched.worktreeId)
      if (resolved) return resolved
    }
  }

  // 3. Target Bot's home workspace
  if (targetBot?.workspaceId) {
    return {
      worktreeId: targetBot.workspaceId,
      worktreePath: targetBot.path,
      isUnassignedWorktree: false,
      botHomeId: targetBot.workspaceId,
      botName: targetBot.name
    }
  }

  // 4. First unassigned worktree if any
  const firstUnassigned = snapshot.unassigned[0]
  if (firstUnassigned) {
    return {
      worktreeId: firstUnassigned.id,
      worktreePath: firstUnassigned.path,
      isUnassignedWorktree: firstUnassigned.kind === 'worktree',
      botHomeId: null,
      botName: null
    }
  }

  return {
    worktreeId: null,
    worktreePath: null,
    isUnassignedWorktree: false,
    botHomeId: null,
    botName: null
  }
}

export function buildTakeoverExternalArgs(opts: {
  sessionId: string
  agentBucket: ExternalAgentBucket
  cwd?: string | null
  targetWorktreeId?: string | null
  targetWorktreePath?: string | null
  cwdExists?: boolean
  environment?: string | null
}): { args: string[]; command: string; title: string } {
  const sessionId = opts.sessionId.trim()
  if (!isSafeSessionId(sessionId)) {
    throw new Error(`Invalid external session ID: ${opts.sessionId}`)
  }

  const resumeCmd = buildExternalResumeCommand(opts.agentBucket, sessionId)
  const normCwd = normalizePathForMatch(opts.cwd)
  const normTargetPath = normalizePathForMatch(opts.targetWorktreePath)
  const needCd = Boolean(normCwd && opts.cwdExists && normCwd !== normTargetPath)
  const finalCommand = needCd ? `cd ${shellQuote(normCwd)} && ${resumeCmd}` : resumeCmd
  const title = `${opts.agentBucket}:${sessionId.slice(0, 8)}`

  const args = ['terminal', 'create']
  if (opts.targetWorktreeId) {
    args.push('--worktree', opts.targetWorktreeId)
  }
  args.push('--title', title, '--command', finalCommand, '--focus', '--keep-open')
  if (opts.environment && opts.environment !== 'local') {
    args.push('--environment', opts.environment)
  }
  args.push('--json')

  return { args, command: finalCommand, title }
}

// ============================================================================
// Settings, Host & CLI Helpers
// ============================================================================

async function readLocalBotBoardJson(botPath: string | null): Promise<BotBoardConfig | null> {
  if (!botPath) return null
  try {
    const raw = await readFile(join(botPath, 'board.json'), 'utf8')
    return sanitizeBotConfig(JSON.parse(raw))
  } catch {
    return null
  }
}

async function enrichLocalBotConfigs(bots: BotGroup[]): Promise<void> {
  await Promise.all(
    bots.map(async (bot) => {
      if (bot.hostId !== 'local' || !bot.path) return
      const fileConfig = await readLocalBotBoardJson(bot.path)
      if (!fileConfig) return
      bot.config = bot.config ? { ...fileConfig, ...bot.config } : fileConfig
    })
  )
}

function parseSettingsBotConfigs(raw: string): {
  configs: Record<string, BotBoardConfig>
  warning: string | null
} {
  if (!raw.trim()) return { configs: {}, warning: null }
  try {
    const parsed = JSON.parse(raw) as unknown
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
      return { configs: {}, warning: '插件设置中的 Per-bot custom board config 必须是 JSON 对象。' }
    }
    const configs: Record<string, BotBoardConfig> = {}
    for (const [botName, value] of Object.entries(parsed as Record<string, unknown>)) {
      const cfg = sanitizeBotConfig(value)
      if (cfg) configs[botName] = cfg
    }
    return { configs, warning: null }
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err)
    return { configs: {}, warning: `Per-bot custom board config JSON 解析失败：${msg}` }
  }
}

async function readSettings(orca: OrcaWorkerApi): Promise<{
  showUnassigned: boolean
  discoverExternalSessions: boolean
  maxExternalSessions: number
  externalSessionDirs: string
  customCategoriesJson: string
  environment: string
  orcaCliPath: string
  botConfigsJson: string
  statusBar: boolean
  statusBarPollSeconds: number
  language: UiLanguage
}> {
  const defaults = {
    showUnassigned: true,
    discoverExternalSessions: true,
    maxExternalSessions: DEFAULT_MAX_EXTERNAL_SESSIONS,
    externalSessionDirs: '',
    customCategoriesJson: '',
    environment: '',
    orcaCliPath: '',
    botConfigsJson: '',
    statusBar: true,
    statusBarPollSeconds: DEFAULT_STATUS_BAR_POLL_SECONDS,
    language: DEFAULT_UI_LANGUAGE
  }
  try {
    const raw = await withTimeout(
      Promise.all([
        orca.settings.get('showUnassigned'),
        orca.settings.get('discoverExternalSessions'),
        orca.settings.get('maxExternalSessions'),
        orca.settings.get('externalSessionDirs'),
        orca.settings.get('customCategoriesJson'),
        orca.settings.get('environment'),
        orca.settings.get('orcaCliPath'),
        orca.settings.get('botConfigsJson'),
        orca.settings.get('statusBar'),
        orca.settings.get('statusBarPollSeconds'),
        orca.settings.get('language')
      ]),
      HOST_RPC_TIMEOUT_MS,
      null
    )
    if (!raw) return defaults
    const [
      showUnassigned,
      discoverExternalSessions,
      maxExternalSessionsRaw,
      externalSessionDirs,
      customCategoriesJson,
      environment,
      orcaCliPath,
      botConfigsJson,
      statusBarRaw,
      statusBarPollSecondsRaw,
      languageRaw
    ] = raw

    const parsedMax = Number.parseInt(String(maxExternalSessionsRaw ?? ''), 10)
    const maxExternalSessions =
      Number.isFinite(parsedMax) && parsedMax > 0
        ? Math.min(MAX_EXTERNAL_SESSIONS_CAP, parsedMax)
        : DEFAULT_MAX_EXTERNAL_SESSIONS

    const parsedPoll = Number.parseInt(String(statusBarPollSecondsRaw ?? ''), 10)
    const statusBarPollSeconds =
      Number.isFinite(parsedPoll) && parsedPoll > 0
        ? Math.min(MAX_STATUS_BAR_POLL_SECONDS, Math.max(MIN_STATUS_BAR_POLL_SECONDS, parsedPoll))
        : DEFAULT_STATUS_BAR_POLL_SECONDS

    return {
      showUnassigned: typeof showUnassigned === 'boolean' ? showUnassigned : true,
      discoverExternalSessions:
        typeof discoverExternalSessions === 'boolean' ? discoverExternalSessions : true,
      maxExternalSessions,
      externalSessionDirs:
        typeof externalSessionDirs === 'string' ? externalSessionDirs : '',
      customCategoriesJson:
        typeof customCategoriesJson === 'string' ? customCategoriesJson : '',
      environment: typeof environment === 'string' ? environment.trim() : '',
      orcaCliPath: typeof orcaCliPath === 'string' ? orcaCliPath.trim() : '',
      botConfigsJson: typeof botConfigsJson === 'string' ? botConfigsJson : '',
      statusBar: typeof statusBarRaw === 'boolean' ? statusBarRaw : true,
      statusBarPollSeconds,
      language: normalizeUiLanguage(languageRaw)
    }
  } catch {
    return defaults
  }
}

async function loadHostWorkspaces(orca: OrcaWorkerApi): Promise<HostWorkspaceRow[]> {
  try {
    const res = await withTimeout(
      orca.host.call('workspace.list', { includeStatus: true }),
      HOST_RPC_TIMEOUT_MS,
      { workspaces: [] }
    )
    return Array.isArray(res?.workspaces) ? (res.workspaces as HostWorkspaceRow[]) : []
  } catch {
    return []
  }
}

async function loadFocusedContext(orca: OrcaWorkerApi): Promise<FocusedContext | null> {
  try {
    const ctx = await withTimeout(
      orca.host.call('workspace.readContext'),
      HOST_RPC_TIMEOUT_MS,
      null
    )
    return ctx ? (ctx as FocusedContext) : null
  } catch {
    return null
  }
}

async function resolveOrcaBinary(configuredPath: string): Promise<string> {
  if (configuredPath) return configuredPath
  if (process.env.ORCA_CLI_COMMAND) return process.env.ORCA_CLI_COMMAND

  const home = homedir()
  const candidates = [
    join(home, '.orca', 'cli', 'bin', 'orca'),
    join(home, '.local', 'bin', 'orca'),
    join(home, '.orca', 'bin', 'orca'),
    '/opt/homebrew/bin/orca',
    '/usr/local/bin/orca',
    '/Applications/Orca.app/Contents/Resources/bin/orca',
    '/Applications/Orca.app/Contents/MacOS/orca'
  ]
  for (const candidate of candidates) {
    try {
      await access(candidate)
      return candidate
    } catch {
      // try next candidate
    }
  }
  return 'orca'
}

function buildCliEnv(): NodeJS.ProcessEnv {
  const home = homedir()
  const extraPaths = [
    join(home, '.orca', 'cli', 'bin'),
    join(home, '.local', 'bin'),
    join(home, '.orca', 'bin'),
    '/opt/homebrew/bin',
    '/usr/local/bin',
    '/usr/bin',
    '/bin'
  ]
  const existing = process.env.PATH ? process.env.PATH.split(':') : []
  const merged = [...new Set([...extraPaths, ...existing])].join(':')
  return { ...process.env, PATH: merged }
}

interface SavedEnvironmentRow {
  id?: string
  environmentId?: string
  name?: string
  displayName?: string
}

async function listSavedEnvironments(
  bin: string,
  env: NodeJS.ProcessEnv,
  runner: CliRunner
): Promise<PairedEnvironmentRef[]> {
  if (
    runner === execFileAsync &&
    savedEnvsCache &&
    savedEnvsCache.bin === bin &&
    Date.now() < savedEnvsCache.expiresAt
  ) {
    return savedEnvsCache.envs
  }

  const out: PairedEnvironmentRef[] = []
  const byId = new Map<string, PairedEnvironmentRef>()
  const addRef = (ref: PairedEnvironmentRef) => {
    const sel = normalizeEnvironmentSelector(ref.id)
    if (!sel) return
    const existing = byId.get(sel)
    if (existing) {
      if (!existing.hostId && ref.hostId) existing.hostId = ref.hostId
      if (existing.label === existing.id && ref.label && ref.label !== sel) {
        existing.label = ref.label
      }
      return
    }
    const clean: PairedEnvironmentRef = {
      id: sel,
      label: (ref.label || sel).trim() || sel,
      hostId: ref.hostId ?? null
    }
    byId.set(sel, clean)
    out.push(clean)
  }

  const [envListRes, hostListRes] = await Promise.all([
    runner(bin, ['environment', 'list', '--json'], {
      timeout: SAVED_ENVS_TIMEOUT_MS,
      maxBuffer: 2 * 1024 * 1024,
      env,
      killSignal: 'SIGKILL'
    })
      .then(({ stdout }) => parseJsonSafe(stdout))
      .catch(() => null),
    queryHostPairedEnvironments(bin, env, runner, false).catch(() => [] as PairedEnvironmentRef[])
  ])

  const parsedEnv = envListRes as {
    ok?: boolean
    result?: { environments?: SavedEnvironmentRow[] }
  } | null
  const list = Array.isArray(parsedEnv?.result?.environments)
    ? parsedEnv.result.environments
    : []
  for (const item of list) {
    const selector = (item.name || item.id || item.environmentId || '').trim()
    const label = (item.displayName || item.name || item.id || selector).trim()
    const hostId =
      typeof (item.id || item.environmentId) === 'string' && (item.id || item.environmentId)?.trim()
        ? `runtime:${(item.id || item.environmentId)!.trim()}`
        : null
    addRef({ id: selector, label, hostId })
  }
  for (const ref of hostListRes) {
    addRef(ref)
  }

  if (runner === execFileAsync) {
    savedEnvsCache = { bin, expiresAt: Date.now() + SAVED_ENVS_CACHE_TTL_MS, envs: out }
  }
  return out
}

interface OmittedHostSelectorRow {
  hostId?: string | null
  selector?: string | null
  name?: string | null
}

async function querySingleEnvWorktrees(
  bin: string,
  env: NodeJS.ProcessEnv,
  environment: string | null,
  hostLabel: string | null,
  runner: CliRunner
): Promise<
  { rows: CliWorktreeRow[]; omittedEnvironments: PairedEnvironmentRef[] } | { error: string }
> {
  const args = ['worktree', 'ps', '--json', '--limit', '200']
  if (environment) {
    args.push('--environment', environment)
  }
  try {
    const { stdout } = await runner(bin, args, {
      timeout: environment ? REMOTE_WORKTREE_PS_TIMEOUT_MS : WORKTREE_PS_TIMEOUT_MS,
      maxBuffer: 8 * 1024 * 1024,
      env,
      killSignal: 'SIGKILL'
    })
    const parsed = parseJsonSafe(stdout) as {
      ok?: boolean
      result?: {
        worktrees?: CliWorktreeRow[]
        hostScope?: {
          omittedHostSelectors?: OmittedHostSelectorRow[]
        } | null
      }
      error?: { message?: string }
    } | null
    if (!parsed) {
      return { error: 'orca worktree ps returned non-JSON output' }
    }
    if (parsed.ok === false) {
      return { error: parsed.error?.message || 'orca worktree ps returned an error' }
    }
    const rawRows = Array.isArray(parsed.result?.worktrees) ? parsed.result.worktrees : []
    const rows = rawRows.map((row) => {
      const next: CliWorktreeRow = { ...row }
      if (environment) {
        next.environment = environment
        next.hostLabel = hostLabel || environment
      }
      if (hostLabel && (!next.hostId || next.hostId === 'local')) {
        next.hostId = hostLabel
      }
      return next
    })
    const omittedEnvironments: PairedEnvironmentRef[] = []
    const omittedRaw = parsed.result?.hostScope?.omittedHostSelectors
    if (!environment && Array.isArray(omittedRaw)) {
      for (const o of omittedRaw) {
        const sel = extractEnvironmentFromSelector(o?.selector)
        if (!sel) continue
        const label = (o?.name || sel).trim() || sel
        const hostId = typeof o?.hostId === 'string' && o.hostId.trim() ? o.hostId.trim() : null
        omittedEnvironments.push({ id: sel, label, hostId })
      }
    }
    return { rows, omittedEnvironments }
  } catch (err) {
    const e = err as Error & { stderr?: string; stdout?: string; code?: string | number }
    const detail = (e.stderr || e.stdout || '').trim().split('\n').slice(0, 3).join(' | ')
    const base = detail || e.message || String(err)
    return { error: `[${bin}${environment ? ` --environment ${environment}` : ''}] ${base}` }
  }
}

export function mergeCliWorktreeRows(rowGroups: CliWorktreeRow[][]): CliWorktreeRow[] {
  const merged: CliWorktreeRow[] = []
  const seen = new Set<string>()
  for (const group of rowGroups) {
    for (const row of group) {
      const key = `${row.environment || row.hostId || 'local'}::${row.worktreeId || row.path || row.displayName || ''}`
      if (seen.has(key)) continue
      seen.add(key)
      merged.push(row)
    }
  }
  return merged
}

function mergePairedEnvironmentRefs(
  ...lists: ReadonlyArray<readonly PairedEnvironmentRef[] | undefined>
): PairedEnvironmentRef[] {
  const byId = new Map<string, PairedEnvironmentRef>()
  for (const list of lists) {
    if (!list) continue
    for (const item of list) {
      const sel = normalizeEnvironmentSelector(item?.id)
      if (!sel) continue
      const prev = byId.get(sel)
      if (!prev) {
        byId.set(sel, {
          id: sel,
          label: (item.label || sel).trim() || sel,
          hostId: item.hostId ?? null
        })
      } else {
        if (!prev.hostId && item.hostId) prev.hostId = item.hostId
        if (prev.label === prev.id && item.label && item.label !== sel) {
          prev.label = item.label
        }
      }
    }
  }
  return [...byId.values()]
}

async function queryCliWorktrees(
  cliPath: string,
  environmentSetting: string,
  runner: CliRunner
): Promise<
  | {
      rows: CliWorktreeRow[]
      partialNote: string | null
      pairedEnvironments: PairedEnvironmentRef[]
    }
  | { error: string }
> {
  const bin = await resolveOrcaBinary(cliPath)
  const env = buildCliEnv()

  const explicitTargets = environmentSetting
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean)

  if (explicitTargets.length > 0) {
    const results = await Promise.all(
      explicitTargets.map((target) =>
        querySingleEnvWorktrees(
          bin,
          env,
          target === 'local' ? null : target,
          target === 'local' ? null : target,
          runner
        )
      )
    )
    const okGroups: CliWorktreeRow[][] = []
    const errors: string[] = []
    for (const res of results) {
      if ('rows' in res) okGroups.push(res.rows)
      else errors.push(res.error)
    }
    if (okGroups.length === 0) {
      return {
        error: `${errors.join('；')}（提示：也可把 Target Orca environment 留空以自动汇总本机及所有配对服务器）`
      }
    }
    const explicitPaired = explicitTargets
      .filter((t) => t.toLowerCase() !== 'local')
      .map((t) => ({ id: t, label: t }))
    return {
      rows: mergeCliWorktreeRows(okGroups),
      partialNote: errors.length > 0 ? `部分环境查询失败：${errors.join('；')}` : null,
      pairedEnvironments: explicitPaired
    }
  }

  const [localRes, savedEnvs] = await Promise.all([
    querySingleEnvWorktrees(bin, env, null, null, runner),
    listSavedEnvironments(bin, env, runner)
  ])

  const allPaired = mergePairedEnvironmentRefs(
    savedEnvs,
    'rows' in localRes ? localRes.omittedEnvironments : []
  )

  const remoteResults = await Promise.all(
    allPaired.map(async (target) => ({
      target,
      res: await querySingleEnvWorktrees(bin, env, target.id, target.label, runner)
    }))
  )

  const okGroups: CliWorktreeRow[][] = []
  const errors: string[] = []

  if ('rows' in localRes) okGroups.push(localRes.rows)
  else errors.push(localRes.error)

  for (const { target, res } of remoteResults) {
    if ('rows' in res) okGroups.push(res.rows)
    else errors.push(`${target.label}: ${res.error}`)
  }

  if (okGroups.length === 0) {
    return { error: errors.join('；') || 'orca worktree ps failed' }
  }

  return {
    rows: mergeCliWorktreeRows(okGroups),
    partialNote: errors.length > 0 ? `部分配对主机暂不可达：${errors.join('；')}` : null,
    pairedEnvironments: allPaired
  }
}

async function runOrcaCliJson(
  cliPath: string,
  args: string[],
  runner: CliRunner
): Promise<{ ok: true; stdout: string } | { ok: false; error: string }> {
  const bin = await resolveOrcaBinary(cliPath)
  const env = buildCliEnv()
  try {
    const { stdout } = await runner(bin, args, {
      timeout: 15000,
      maxBuffer: 4 * 1024 * 1024,
      env,
      killSignal: 'SIGKILL'
    })
    const parsed = parseJsonSafe(stdout) as { ok?: boolean; error?: { message?: string } } | null
    if (parsed && parsed.ok === false) {
      return { ok: false, error: parsed.error?.message || `orca ${args[0]} failed` }
    }
    return { ok: true, stdout }
  } catch (err) {
    const e = err as Error & { stderr?: string; stdout?: string }
    const detail = (e.stderr || e.stdout || '').trim().split('\n').slice(0, 3).join(' | ')
    return { ok: false, error: detail || e.message || String(err) }
  }
}

async function pathExists(p: string | null | undefined): Promise<boolean> {
  if (!p) return false
  try {
    await access(resolve(p))
    return true
  } catch {
    return false
  }
}

export async function collectFastBootstrapSnapshot(
  orca: OrcaWorkerApi,
  deps: WorkerRuntimeDeps = {}
): Promise<BoardSnapshot> {
  const [settings, hostRows, focused, metaStore] = await Promise.all([
    readSettings(orca),
    loadHostWorkspaces(orca),
    loadFocusedContext(orca),
    loadSessionMetaStore(deps.sessionMetaPath)
  ])
  const { configs } = parseSettingsBotConfigs(settings.botConfigsJson)
  const { categories: settingsCustomCats } = parseCustomCategoriesJson(
    settings.customCategoriesJson
  )
  const snapshot = buildSnapshotFromHostOnly(
    hostRows,
    settings.showUnassigned,
    focused,
    configs,
    '正在后台同步远端环境与 Agent 会话…'
  )
  await enrichLocalBotConfigs(snapshot.bots)
  return enrichSnapshotWithExternalAndClassification(
    snapshot,
    [],
    metaStore,
    settingsCustomCats,
    settings.discoverExternalSessions
  )
}

export async function collectBoardSnapshot(
  orca: OrcaWorkerApi,
  deps: WorkerRuntimeDeps = {}
): Promise<BoardSnapshot> {
  const runner: CliRunner = deps.cliRunner ?? execFileAsync
  const settings = await readSettings(orca)
  const { configs, warning: botCfgWarning } = parseSettingsBotConfigs(settings.botConfigsJson)
  const { categories: settingsCustomCats, warning: catWarning } = parseCustomCategoriesJson(
    settings.customCategoriesJson
  )
  const { dirs: parsedExternalDirs, warning: dirsWarning } = parseExternalSessionDirsJson(
    settings.externalSessionDirs
  )
  const externalDirs: ExternalSessionDirConfig = {
    ...parsedExternalDirs,
    ...deps.externalDirs
  }

  const orcaBin = await resolveOrcaBinary(settings.orcaCliPath)
  const cliEnv = buildCliEnv()

  const [hostRows, focused, cliResult, metaStore, discoveredExternal, workerStatsAgg] =
    await Promise.all([
      loadHostWorkspaces(orca),
      loadFocusedContext(orca),
      queryCliWorktrees(settings.orcaCliPath, settings.environment, runner),
      loadSessionMetaStore(deps.sessionMetaPath),
      discoverExternalSessions({
        enabled: settings.discoverExternalSessions,
        maxPerProvider: settings.maxExternalSessions,
        dirs: externalDirs,
        useCache: !deps.skipExternalCache && !deps.externalDirs
      }),
      withTimeout(
        collectAllBotsWorkerStats({
          orcaBin,
          env: cliEnv,
          runner,
          environmentSetting: settings.environment,
          timeoutMs: WORKER_STATS_TIMEOUT_MS
        }).catch(() => ({
          total: emptyWorkerStats(),
          byBot: {} as Record<string, WorkerStats>,
          allWorkers: [] as BotWorkerRecord[],
          orchestrationWorkers: [] as OrchestrationWorkerRow[],
          discoveredBots: [] as BotListEntry[]
        })),
        WORKER_STATS_TIMEOUT_MS,
        {
          total: emptyWorkerStats(),
          byBot: {} as Record<string, WorkerStats>,
          allWorkers: [] as BotWorkerRecord[],
          orchestrationWorkers: [] as OrchestrationWorkerRow[],
          discoveredBots: [] as BotListEntry[]
        }
      )
    ])

  const hostById = new Map<string, HostWorkspaceRow>(hostRows.map((w) => [w.id, w]))
  const warnings = [botCfgWarning, catWarning, dirsWarning].filter(Boolean) as string[]

  let snapshot: BoardSnapshot
  if ('rows' in cliResult) {
    if (cliResult.partialNote) warnings.push(cliResult.partialNote)
    snapshot = buildSnapshotFromCliRows(
      cliResult.rows,
      hostById,
      settings.showUnassigned,
      focused,
      configs,
      warnings.join('；') || null
    )
  } else {
    warnings.push(
      `未能通过 orca CLI 读取 Bot 归属与 Agent 会话（可在插件设置里填写 Orca CLI 路径）：${cliResult.error}`
    )
    snapshot = buildSnapshotFromHostOnly(
      hostRows,
      settings.showUnassigned,
      focused,
      configs,
      warnings.join('；')
    )
  }

  // Ensure bots discovered via `orca bot list` (especially on paired hosts when client has no local ~/.orca/bots)
  // always appear in Board view and carry exact environment/hostLabel routing metadata.
  const discoveredByKey = new Map<string, BotListEntry>()
  for (const db of workerStatsAgg.discoveredBots) {
    discoveredByKey.set(db.name, db)
    if (db.rawName && !discoveredByKey.has(db.rawName)) {
      discoveredByKey.set(db.rawName, db)
    }
  }
  const existingBotNames = new Set(snapshot.bots.map((b) => b.name))
  for (const bot of snapshot.bots) {
    const match = discoveredByKey.get(bot.name)
    if (match) {
      if (match.environment && !bot.environment) bot.environment = match.environment
      if (match.hostLabel && !bot.hostLabel) bot.hostLabel = match.hostLabel
      if (match.hostLabel && bot.hostId === 'local' && match.environment) {
        bot.hostId = match.hostLabel
      }
    }
  }
  let addedDiscoveredBot = false
  for (const db of workerStatsAgg.discoveredBots) {
    if (existingBotNames.has(db.name)) continue
    existingBotNames.add(db.name)
    const hostWsMatch = hostRows.find(
      (w) =>
        w.kind === 'folder' &&
        w.name.trim() === db.rawName &&
        (w.project === 'Bots' ||
          w.path.includes('/.orca/bots/') ||
          w.path.includes('\\.orca\\bots\\'))
    )
    snapshot.bots.push({
      name: db.name,
      workspaceId: hostWsMatch?.id ?? null,
      path: hostWsMatch?.path ?? null,
      hostId: db.hostLabel || hostWsMatch?.hostId || (db.environment ? db.environment : 'local'),
      ...(db.environment ? { environment: db.environment } : {}),
      ...(db.hostLabel ? { hostLabel: db.hostLabel } : {}),
      status: hostWsMatch?.status?.state ?? 'unknown',
      lastActivityAt: hostWsMatch?.status?.lastActivityAt ?? null,
      projects: [],
      homeSessions: [],
      sessionStats: emptySessionStats(),
      workerStats: emptyWorkerStats(),
      config: configs[db.name] ?? configs[db.rawName] ?? null
    })
    addedDiscoveredBot = true
  }
  if (addedDiscoveredBot) {
    snapshot.bots = sortBots(snapshot.bots)
    if (!snapshot.activeBotName) {
      snapshot.activeBotName = resolveActiveBotName(snapshot.bots, focused)
    }
  }

  const hostInfoById = new Map<string, DagHostInfo>()
  for (const bot of snapshot.bots) {
    const envSel = normalizeEnvironmentSelector(bot.environment)
    const id = envSel ?? 'local'
    const isRemote = envSel !== null
    const existing = hostInfoById.get(id)
    if (existing) {
      existing.botCount += 1
    } else {
      hostInfoById.set(id, {
        id,
        label: isRemote ? bot.hostLabel || id : '本机',
        isRemote,
        reachable: true,
        botCount: 1
      })
    }
  }
  if (hostInfoById.size > 0) {
    snapshot.hosts = [...hostInfoById.values()].sort((a, b) =>
      a.isRemote !== b.isRemote ? (a.isRemote ? 1 : -1) : a.label.localeCompare(b.label)
    )
  }

  const workspaceBotMap = new Map<string, string>()
  const botEnvironmentMap = new Map<string, string | null>()
  const botRawNameMap = new Map<string, string>()
  const botHostLabelMap = new Map<string, string | null>()
  for (const bot of snapshot.bots) {
    if (bot.workspaceId) workspaceBotMap.set(bot.workspaceId, bot.name)
    for (const p of bot.projects) {
      workspaceBotMap.set(p.id, bot.name)
    }
    const envSel = normalizeEnvironmentSelector(bot.environment)
    if (envSel) botEnvironmentMap.set(bot.name, envSel)
    if (bot.hostLabel) botHostLabelMap.set(bot.name, bot.hostLabel)
  }
  for (const db of workerStatsAgg.discoveredBots) {
    if (db.environment) botEnvironmentMap.set(db.name, db.environment)
    if (db.rawName) botRawNameMap.set(db.name, db.rawName)
    if (db.hostLabel) botHostLabelMap.set(db.name, db.hostLabel)
  }

  const enrichedAllWorkers = enrichBotWorkerRecordsWithOrchestration(
    workerStatsAgg.allWorkers,
    workerStatsAgg.orchestrationWorkers ?? [],
    workspaceBotMap
  )

  const chatStats = await collectActiveChats({
    host: orca.host as unknown as HostApiForActiveChats,
    hostWorkspaces: hostRows,
    cliWorktrees: 'rows' in cliResult ? cliResult.rows : undefined,
    allWorkers: enrichedAllWorkers,
    knownBotNames: snapshot.bots.map((b) => b.name),
    workspaceBotMap,
    botEnvironmentMap,
    botRawNameMap,
    botHostLabelMap,
    orcaBin,
    env: cliEnv,
    runner
  }).catch(() => emptyChatStats())

  const boardWorkers = buildBoardWorkers({
    allWorkers: enrichedAllWorkers,
    orchestrationWorkers: workerStatsAgg.orchestrationWorkers ?? [],
    botsMeta: workerStatsAgg.discoveredBots,
    hostWorkspaces: hostRows,
    cliWorktrees: 'rows' in cliResult ? cliResult.rows : undefined,
    workspaceBotMap
  })
  const boardConcurrency = computeConcurrencySummary({
    workers: boardWorkers,
    globalWorkers: boardWorkers,
    chatStats,
    selectedBot: 'all'
  })

  for (const bot of snapshot.bots) {
    const baseWs = workerStatsAgg.byBot[bot.name] ?? emptyWorkerStats()
    const botConc = boardConcurrency.byBot[bot.name] ?? {
      runningWorkers: baseWs.active,
      waitingWorkers: 0,
      activeChats: chatStats.byBot?.[bot.name]?.running ?? 0,
      totalConcurrency: baseWs.active + (chatStats.byBot?.[bot.name]?.running ?? 0),
      dedupedOverlapCount: 0
    }
    bot.workerStats = {
      ...baseWs,
      active: Math.max(baseWs.active, botConc.runningWorkers),
      ...(botConc.waitingWorkers > 0 ? { waiting: botConc.waitingWorkers } : {})
    }
    bot.chatStats = chatStats.byBot?.[bot.name] ?? emptyBotChatStats()
    bot.concurrency = botConc
  }
  snapshot.workerStats = {
    ...workerStatsAgg.total,
    active: Math.max(workerStatsAgg.total.active, boardConcurrency.runningWorkers),
    ...(boardConcurrency.waitingWorkers > 0 ? { waiting: boardConcurrency.waitingWorkers } : {})
  }
  snapshot.workers = boardWorkers
  snapshot.chatStats = chatStats
  snapshot.concurrency = boardConcurrency

  await enrichLocalBotConfigs(snapshot.bots)
  return enrichSnapshotWithExternalAndClassification(
    snapshot,
    discoveredExternal,
    metaStore,
    settingsCustomCats,
    settings.discoverExternalSessions
  )
}

function trimSessionVerboseFields(
  session: BoardAgentSession,
  promptChars: number
): BoardAgentSession {
  return {
    ...session,
    prompt:
      promptChars > 0 && session.prompt
        ? truncateSingleLine(session.prompt, promptChars)
        : null,
    lastAssistantMessage:
      promptChars > 0 && session.lastAssistantMessage
        ? truncateSingleLine(session.lastAssistantMessage, promptChars)
        : null,
    children: session.children.map((c) => trimSessionVerboseFields(c, promptChars))
  }
}

export function fitSnapshotForTransport(
  snapshot: BoardSnapshot,
  maxBytes = MAX_POST_PAYLOAD_BYTES
): BoardSnapshot {
  const sanitized = toStrictJsonValue(snapshot)
  const byteSize = (snap: BoardSnapshot): number => Buffer.byteLength(JSON.stringify(snap), 'utf8')
  if (byteSize(sanitized) <= maxBytes) return sanitized

  // Pass 1: tighten prompt/lastAssistantMessage previews (keep titles & metadata intact)
  let trimmed: BoardSnapshot = {
    ...sanitized,
    bots: sanitized.bots.map((b) => ({
      ...b,
      homeSessions: b.homeSessions.map((s) => trimSessionVerboseFields(s, 96)),
      projects: b.projects.map((p) => ({
        ...p,
        sessions: p.sessions.map((s) => trimSessionVerboseFields(s, 96))
      }))
    })),
    unassigned: sanitized.unassigned.map((w) => ({
      ...w,
      sessions: w.sessions.map((s) => trimSessionVerboseFields(s, 96))
    })),
    sessions: sanitized.sessions.map((s) => trimSessionVerboseFields(s, 96))
  }
  if (byteSize(trimmed) <= maxBytes) return toStrictJsonValue(trimmed)

  // Pass 2: drop prompt/lastAssistantMessage bodies from embedded copies & keep concise top-level sessions
  trimmed = {
    ...trimmed,
    bots: trimmed.bots.map((b) => ({
      ...b,
      homeSessions: b.homeSessions.map((s) => trimSessionVerboseFields(s, 0)),
      projects: b.projects.map((p) => ({
        ...p,
        sessions: p.sessions.map((s) => trimSessionVerboseFields(s, 0))
      }))
    })),
    unassigned: trimmed.unassigned.map((w) => ({
      ...w,
      sessions: w.sessions.map((s) => trimSessionVerboseFields(s, 0))
    })),
    sessions: trimmed.sessions.map((s) => trimSessionVerboseFields(s, 0))
  }
  if (byteSize(trimmed) <= maxBytes) return toStrictJsonValue(trimmed)

  // Pass 3: progressively trim oldest external sessions while preserving all live Orca sessions
  const orcaSessions = trimmed.sessions.filter((s) => s.source !== 'external')
  const externalSessions = trimmed.sessions.filter((s) => s.source === 'external')
  let keepExt = externalSessions.length
  while (keepExt > 0) {
    keepExt = Math.floor(keepExt * 0.65)
    const nextSessions = sortSessions([...orcaSessions, ...externalSessions.slice(0, keepExt)])
    const candidate: BoardSnapshot = {
      ...trimmed,
      sessions: nextSessions,
      sessionStats: computeSessionStats(nextSessions),
      externalSessionCount: keepExt
    }
    if (byteSize(candidate) <= maxBytes) return toStrictJsonValue(candidate)
  }

  const orcaOnly: BoardSnapshot = {
    ...trimmed,
    sessions: orcaSessions,
    sessionStats: computeSessionStats(orcaSessions),
    externalSessionCount: 0
  }
  return toStrictJsonValue(orcaOnly)
}

export function getDefaultDagDiskCachePath(): string {
  return join(homedir(), '.cache', 'orca-bot-projects-board', 'dag-snapshot-v1.json')
}

export function getDefaultBoardDiskCachePath(): string {
  return join(homedir(), '.cache', 'orca-bot-projects-board', 'board-snapshot-v1.json')
}

function trimDagNodeVerboseFields(
  node: DagNode,
  textChars: number,
  maxComments: number
): DagNode {
  const comments =
    maxComments > 0 && Array.isArray(node.comments)
      ? node.comments.slice(-maxComments).map((c) => ({
          ...c,
          text: textChars > 0 ? truncateSingleLine(c.text || '', textChars) : ''
        }))
      : []
  return {
    ...node,
    description: textChars > 0 && node.description ? truncateSingleLine(node.description, textChars) : null,
    doneMeans: textChars > 0 && node.doneMeans ? truncateSingleLine(node.doneMeans, textChars) : null,
    closeNote: textChars > 0 && node.closeNote ? truncateSingleLine(node.closeNote, textChars) : null,
    comments
  }
}

export function fitDagSnapshotForTransport(
  snapshot: DagSnapshot,
  maxBytes = MAX_POST_PAYLOAD_BYTES
): DagSnapshot {
  const sanitized = toStrictJsonValue(snapshot)
  const byteSize = (snap: DagSnapshot): number => Buffer.byteLength(JSON.stringify(snap), 'utf8')
  if (byteSize(sanitized) <= maxBytes) return sanitized

  // Pass 1: tighten verbose text previews & cap comments per node while preserving all nodes/edges/stats
  let trimmed: DagSnapshot = {
    ...sanitized,
    nodes: sanitized.nodes.map((n) => trimDagNodeVerboseFields(n, 160, 3)),
    ...(Array.isArray(sanitized.globalNeedsYouItems)
      ? {
          globalNeedsYouItems: sanitized.globalNeedsYouItems.map((n) =>
            trimDagNodeVerboseFields(n, 140, 2)
          )
        }
      : {})
  }
  if (byteSize(trimmed) <= maxBytes) return toStrictJsonValue(trimmed)

  // Pass 2: strip description/comments on terminal nodes & tighten open nodes
  trimmed = {
    ...trimmed,
    nodes: trimmed.nodes.map((n) => {
      const isTerminal = n.dagStatus === 'done' || n.dagStatus === 'cancelled'
      return trimDagNodeVerboseFields(n, isTerminal ? 0 : 100, isTerminal ? 0 : 1)
    }),
    ...(Array.isArray(trimmed.globalNeedsYouItems)
      ? {
          globalNeedsYouItems: trimmed.globalNeedsYouItems.map((n) =>
            trimDagNodeVerboseFields(n, 100, 1)
          )
        }
      : {})
  }
  if (byteSize(trimmed) <= maxBytes) return toStrictJsonValue(trimmed)

  // Pass 3: progressively drop oldest done/cancelled nodes while keeping ALL open nodes intact
  const openNodes = trimmed.nodes.filter((n) => n.dagStatus !== 'done' && n.dagStatus !== 'cancelled')
  const closedNodes = trimmed.nodes
    .filter((n) => n.dagStatus === 'done' || n.dagStatus === 'cancelled')
    .sort((a, b) => (b.closedAt ?? b.updatedAt ?? 0) - (a.closedAt ?? a.updatedAt ?? 0) || b.number - a.number)

  let keepClosed = closedNodes.length
  while (keepClosed > 0) {
    keepClosed = Math.floor(keepClosed * 0.6)
    const nextNodes = [...openNodes, ...closedNodes.slice(0, keepClosed)]
    const keepNums = new Set(nextNodes.map((n) => n.number))
    const candidate: DagSnapshot = {
      ...trimmed,
      nodes: nextNodes,
      edges: trimmed.edges.filter((e) => keepNums.has(e.from) && keepNums.has(e.to))
    }
    if (byteSize(candidate) <= maxBytes) return toStrictJsonValue(candidate)
  }

  // Pass 4: keep open nodes only, drop node comments & cap finished workers if still oversized
  const openOnlyNodes = openNodes.map((n) => trimDagNodeVerboseFields(n, 64, 0))
  const openNums = new Set(openOnlyNodes.map((n) => n.number))
  const candidate: DagSnapshot = {
    ...trimmed,
    nodes: openOnlyNodes,
    edges: trimmed.edges.filter((e) => openNums.has(e.from) && openNums.has(e.to)),
    ...(Array.isArray(trimmed.workers)
      ? {
          workers: trimmed.workers.filter(
            (w) => w.lifecycle === 'running' || w.lifecycle === 'waiting'
          )
        }
      : {})
  }
  return toStrictJsonValue(candidate)
}

export function readDiskDagSnapshot(
  filePath: string
): { dag: DagSnapshot; savedAt: number; includesClosed: boolean } | null {
  try {
    const raw = readFileSync(filePath, 'utf8')
    const parsed = JSON.parse(raw) as Record<string, unknown> | null
    if (!parsed || typeof parsed !== 'object') return null
    const dagCandidate =
      parsed.version === 1 && parsed.dag && typeof parsed.dag === 'object'
        ? (parsed.dag as DagSnapshot)
        : Array.isArray(parsed.nodes) && parsed.stats && typeof parsed.stats === 'object'
          ? (parsed as unknown as DagSnapshot)
          : null
    if (
      !dagCandidate ||
      !Array.isArray(dagCandidate.nodes) ||
      !Array.isArray(dagCandidate.bots) ||
      !dagCandidate.stats ||
      typeof dagCandidate.stats !== 'object'
    ) {
      return null
    }
    const savedAt =
      typeof parsed.savedAt === 'number' && Number.isFinite(parsed.savedAt)
        ? parsed.savedAt
        : typeof dagCandidate.updatedAt === 'number'
          ? dagCandidate.updatedAt
          : 0
    const includesClosed =
      typeof parsed.includesClosed === 'boolean'
        ? parsed.includesClosed
        : Boolean(dagCandidate.includesClosed)
    return {
      dag: toStrictJsonValue({ ...dagCandidate, includesClosed }),
      savedAt,
      includesClosed
    }
  } catch {
    return null
  }
}

export function writeDiskDagSnapshot(
  filePath: string,
  dag: DagSnapshot,
  includesClosed = Boolean(dag.includesClosed)
): boolean {
  try {
    mkdirSync(dirname(filePath), { recursive: true })
    const fitted = fitDagSnapshotForTransport(
      { ...dag, includesClosed },
      MAX_RESPONSE_PAYLOAD_BYTES
    )
    const tmpPath = `${filePath}.tmp.${process.pid}`
    writeFileSync(
      tmpPath,
      JSON.stringify({
        version: 1,
        savedAt: Date.now(),
        includesClosed,
        dag: fitted
      }),
      'utf8'
    )
    renameSync(tmpPath, filePath)
    return true
  } catch {
    return false
  }
}

export function readDiskBoardSnapshot(
  filePath: string
): { snapshot: BoardSnapshot; savedAt: number } | null {
  try {
    const raw = readFileSync(filePath, 'utf8')
    const parsed = JSON.parse(raw) as Record<string, unknown> | null
    if (!parsed || typeof parsed !== 'object') return null
    const snapCandidate =
      parsed.version === 1 && parsed.snapshot && typeof parsed.snapshot === 'object'
        ? (parsed.snapshot as BoardSnapshot)
        : Array.isArray(parsed.bots) && Array.isArray(parsed.sessions)
          ? (parsed as unknown as BoardSnapshot)
          : null
    if (
      !snapCandidate ||
      !Array.isArray(snapCandidate.bots) ||
      !Array.isArray(snapCandidate.sessions)
    ) {
      return null
    }
    const savedAt =
      typeof parsed.savedAt === 'number' && Number.isFinite(parsed.savedAt)
        ? parsed.savedAt
        : typeof snapCandidate.updatedAt === 'number'
          ? snapCandidate.updatedAt
          : 0
    return {
      snapshot: toStrictJsonValue(snapCandidate),
      savedAt
    }
  } catch {
    return null
  }
}

export function writeDiskBoardSnapshot(filePath: string, snapshot: BoardSnapshot): boolean {
  try {
    mkdirSync(dirname(filePath), { recursive: true })
    const fitted = fitSnapshotForTransport(snapshot, MAX_RESPONSE_PAYLOAD_BYTES)
    const tmpPath = `${filePath}.tmp.${process.pid}`
    writeFileSync(
      tmpPath,
      JSON.stringify({
        version: 1,
        savedAt: Date.now(),
        snapshot: fitted
      }),
      'utf8'
    )
    renameSync(tmpPath, filePath)
    return true
  } catch {
    return false
  }
}

function applyChatStatsToDag(dag: DagSnapshot, globalChatStats: ChatStats): DagSnapshot {
  const scoped = scopeChatStatsForBot(globalChatStats, dag.selectedBot)
  const globalRunning = scoped.globalRunning ?? globalChatStats.running
  dag.chatStats = scoped
  dag.stats.runningChats = scoped.running
  dag.stats.globalRunningChats = globalRunning
  for (const bot of dag.bots) {
    bot.runningChatCount = globalChatStats.byBot?.[bot.name]?.running ?? 0
  }
  return dag
}

function applyWorkersAndConcurrencyToDag(opts: {
  dag: DagSnapshot
  globalWorkers: BoardWorkerItem[]
  globalChatStats: ChatStats
}): DagSnapshot {
  const { dag, globalWorkers, globalChatStats } = opts
  let scopedWorkers = globalWorkers
  if (dag.selectedHost && dag.selectedHost !== 'all') {
    scopedWorkers = scopedWorkers.filter((w) => (w.environment ?? 'local') === dag.selectedHost)
  }
  if (dag.selectedBot && dag.selectedBot !== 'all') {
    scopedWorkers = scopedWorkers.filter((w) => w.botName === dag.selectedBot)
  }
  const concurrency = computeConcurrencySummary({
    workers: scopedWorkers,
    globalWorkers,
    chatStats: globalChatStats,
    selectedBot: dag.selectedBot
  })
  dag.workers = scopedWorkers
  dag.concurrency = concurrency
  dag.stats.activeWorkers = Math.max(dag.stats.activeWorkers, concurrency.runningWorkers)
  dag.stats.waitingWorkers = concurrency.waitingWorkers
  dag.stats.globalActiveWorkers = Math.max(
    dag.stats.globalActiveWorkers,
    concurrency.globalRunningWorkers ?? concurrency.runningWorkers
  )
  dag.stats.globalWaitingWorkers =
    concurrency.globalWaitingWorkers ?? concurrency.waitingWorkers
  dag.stats.runningChats = concurrency.activeChats
  dag.stats.globalRunningChats = concurrency.globalActiveChats ?? concurrency.activeChats
  dag.stats.totalConcurrency = concurrency.totalConcurrency
  dag.stats.globalTotalConcurrency =
    concurrency.globalTotalConcurrency ?? concurrency.totalConcurrency

  for (const bot of dag.bots) {
    const bc = concurrency.byBot[bot.name]
    if (bc) {
      bot.activeWorkerCount = Math.max(bot.activeWorkerCount, bc.runningWorkers)
      bot.waitingWorkerCount = bc.waitingWorkers
      bot.runningChatCount = bc.activeChats
      bot.concurrencyCount = bc.totalConcurrency
    } else {
      bot.waitingWorkerCount = bot.waitingWorkerCount ?? 0
      bot.concurrencyCount = (bot.activeWorkerCount || 0) + (bot.runningChatCount || 0)
    }
  }

  dag.liveTopology = buildLiveExecutionTopology({
    nodes: dag.nodes,
    edges: dag.edges,
    workers: scopedWorkers,
    activeChats: dag.chatStats?.items ?? [],
    concurrency
  })
  return dag
}

export function projectDagSnapshotForScope(
  globalDag: DagSnapshot,
  opts: {
    botName?: string | null
    environment?: string | null
    activeBotName?: string | null
    globalWorkers?: BoardWorkerItem[]
    globalChatStats?: ChatStats | null
  } = {}
): DagSnapshot {
  const hosts = globalDag.hosts
  const requestedHostRaw = typeof opts.environment === 'string' ? opts.environment.trim() : ''
  let selectedHost = 'all'
  if (
    requestedHostRaw &&
    requestedHostRaw !== 'all' &&
    Array.isArray(hosts) &&
    hosts.some((h) => h.id === requestedHostRaw)
  ) {
    selectedHost = requestedHostRaw
  }

  const hostFilteredBots =
    selectedHost === 'all'
      ? globalDag.bots.map((b) => ({ ...b }))
      : globalDag.bots
          .filter((b) => (b.environment ?? 'local') === selectedHost)
          .map((b) => ({ ...b }))
  const hostFilteredBotNames = hostFilteredBots.map((b) => b.name)

  const requestedBotRaw = typeof opts.botName === 'string' ? opts.botName.trim() : ''
  let selectedBot = 'all'
  if (requestedBotRaw === 'all') {
    selectedBot = 'all'
  } else if (requestedBotRaw && hostFilteredBotNames.includes(requestedBotRaw)) {
    selectedBot = requestedBotRaw
  }

  const resolvedActiveBotName =
    opts.activeBotName !== undefined ? opts.activeBotName : globalDag.activeBotName

  if (selectedHost === 'all' && selectedBot === 'all') {
    return {
      ...globalDag,
      selectedBot: 'all',
      selectedHost: 'all',
      activeBotName: resolvedActiveBotName,
      bots: hostFilteredBots,
      stats: { ...globalDag.stats }
    }
  }

  const scopedNodes = globalDag.nodes.filter((n) => {
    if (selectedHost !== 'all' && (n.environment ?? 'local') !== selectedHost) return false
    if (selectedBot !== 'all' && n.botName !== selectedBot) return false
    return true
  })

  const nodeByNum = new Map<number, DagNode>()
  for (const n of scopedNodes) {
    nodeByNum.set(n.number, n)
  }
  const scopedEdges: DagEdge[] = globalDag.edges.filter((e) => {
    const fromNode = nodeByNum.get(e.from)
    const toNode = nodeByNum.get(e.to)
    if (!fromNode || !toNode) return false
    if (
      Array.isArray(toNode.dependsOn) &&
      !toNode.dependsOn.includes(e.from) &&
      !(Array.isArray(toNode.cycleDependsOn) && toNode.cycleDependsOn.includes(e.from))
    ) {
      return false
    }
    return true
  })

  const chosenBots =
    selectedBot === 'all'
      ? hostFilteredBots
      : hostFilteredBots.filter((b) => b.name === selectedBot)

  let scopedActiveWorkers = 0
  let scopedFinishedWorkers = 0
  let scopedTotalWorkers = 0
  for (const b of chosenBots) {
    scopedActiveWorkers += Math.max(0, b.activeWorkerCount || 0)
    scopedFinishedWorkers += Math.max(0, b.finishedWorkerCount || 0)
    scopedTotalWorkers += Math.max(0, b.totalWorkerCount || 0)
  }
  if (scopedTotalWorkers < scopedActiveWorkers) {
    scopedTotalWorkers = scopedActiveWorkers + scopedFinishedWorkers
  }

  const stats: DagStats = {
    totalOpen: 0,
    totalAll: scopedNodes.length,
    working: 0,
    ready: 0,
    blocked: 0,
    needsYou: 0,
    globalNeedsYou: globalDag.stats.globalNeedsYou ?? globalDag.stats.needsYou ?? 0,
    waiting: 0,
    waitingScheduled: 0,
    waitingUnscheduled: 0,
    done: 0,
    cancelled: 0,
    activeWorkers: scopedActiveWorkers,
    finishedWorkers: scopedFinishedWorkers,
    totalWorkers: scopedTotalWorkers,
    globalActiveWorkers: globalDag.stats.globalActiveWorkers ?? globalDag.stats.activeWorkers ?? 0,
    globalFinishedWorkers:
      globalDag.stats.globalFinishedWorkers ?? globalDag.stats.finishedWorkers ?? 0,
    globalTotalWorkers: globalDag.stats.globalTotalWorkers ?? globalDag.stats.totalWorkers ?? 0,
    waitingWorkers: 0,
    globalWaitingWorkers: globalDag.stats.globalWaitingWorkers ?? globalDag.stats.waitingWorkers ?? 0,
    runningChats: 0,
    globalRunningChats: globalDag.stats.globalRunningChats ?? globalDag.stats.runningChats ?? 0,
    totalConcurrency: 0,
    globalTotalConcurrency:
      globalDag.stats.globalTotalConcurrency ?? globalDag.stats.totalConcurrency ?? 0,
    linearLinkedCount: 0,
    overdueOrUrgent: 0,
    p0Count: 0,
    edgeCount: scopedEdges.length,
    cycleEdgeCount: scopedEdges.filter((e) => e.isCycle).length
  }

  for (const n of scopedNodes) {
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
  }

  const globalNeedsYouItems =
    globalDag.globalNeedsYouItems ?? globalDag.nodes.filter((n) => n.dagStatus === 'needs_you')
  stats.globalNeedsYou = Math.max(stats.globalNeedsYou, globalNeedsYouItems.length, stats.needsYou)

  const projected: DagSnapshot = {
    selectedBot,
    selectedHost,
    activeBotName: resolvedActiveBotName,
    ...(hosts && hosts.length > 0 ? { hosts } : {}),
    bots: hostFilteredBots,
    nodes: scopedNodes,
    edges: scopedEdges,
    projects: buildPlanningSummaries(scopedNodes, 'project'),
    botProjects: buildPlanningSummaries(scopedNodes, 'bot'),
    globalNeedsYouItems,
    ...(typeof globalDag.includesClosed === 'boolean'
      ? { includesClosed: globalDag.includesClosed }
      : {}),
    stats,
    note: globalDag.note ?? null,
    updatedAt: globalDag.updatedAt
  }

  const effectiveChatStats = opts.globalChatStats ?? globalDag.chatStats ?? emptyChatStats()
  const effectiveWorkers = opts.globalWorkers ?? globalDag.workers ?? []
  applyChatStatsToDag(projected, effectiveChatStats)
  applyWorkersAndConcurrencyToDag({
    dag: projected,
    globalWorkers: effectiveWorkers,
    globalChatStats: effectiveChatStats
  })
  return projected
}

let activeWorkerCleanup: (() => void) | null = null

export function deactivate(): void {
  activeWorkerCleanup?.()
  activeWorkerCleanup = null
}

export default function activate(orca: OrcaWorkerApi, deps: WorkerRuntimeDeps = {}): void {
  activeWorkerCleanup?.()
  activeWorkerCleanup = null

  const runner: CliRunner = deps.cliRunner ?? execFileAsync
  const bootstrapWaitMs = deps.bootstrapWaitMs ?? DEFAULT_BOOTSTRAP_WAIT_MS
  const nowFn = deps.statusBarNow ?? (() => Date.now())
  const log = (msg: string) => {
    try {
      orca.log?.(`[bot-projects-board] ${msg}`)
    } catch {
      // ignore logging errors in minimal mocks
    }
  }
  const safePostSnapshot = (snapshot: BoardSnapshot): void => {
    try {
      const fitted = fitSnapshotForTransport(snapshot, MAX_POST_PAYLOAD_BYTES)
      orca.panels.post('board.updated', fitted)
    } catch (err) {
      log(`board.updated post failed: ${err instanceof Error ? err.message : String(err)}`)
    }
  }
  const safePostDag = (dag: DagSnapshot): void => {
    try {
      const fitted = fitDagSnapshotForTransport(dag, MAX_POST_PAYLOAD_BYTES)
      orca.panels.post('dag.updated', fitted)
    } catch (err) {
      log(`dag.updated post failed: ${err instanceof Error ? err.message : String(err)}`)
    }
  }
  const safePostSkills = (snapshot: SkillsSnapshot): void => {
    try {
      const fitted = fitSkillsSnapshotForTransport(snapshot, MAX_SKILLS_SNAPSHOT_BYTES)
      orca.panels.post('skills.updated', fitted)
    } catch (err) {
      log(`skills.updated post failed: ${err instanceof Error ? err.message : String(err)}`)
    }
  }
  const dagCachePath =
    deps.dagCachePath !== undefined
      ? deps.dagCachePath
      : deps.cliRunner
        ? null
        : getDefaultDagDiskCachePath()
  const boardCachePath =
    deps.boardCachePath !== undefined
      ? deps.boardCachePath
      : deps.cliRunner
        ? null
        : getDefaultBoardDiskCachePath()
  const skillsCachePath =
    deps.skillsCachePath !== undefined
      ? deps.skillsCachePath
      : deps.cliRunner
        ? null
        : getDefaultSkillsDiskCachePath(deps.skillsHomeDir)

  let disposed = false
  let refreshTimer: ReturnType<typeof setTimeout> | null = null
  let statusBarTimer: ReturnType<typeof setInterval> | null = null
  let initialStatusBarTimer: ReturnType<typeof setTimeout> | null = null
  let activeStatusBarPollMs = 0
  let lastStatusBarSignature: string | null = null
  let statusBarLanguage: UiLanguage = DEFAULT_UI_LANGUAGE
  let lastStatusBarUpdatedAt = 0
  let lastBroadcastFingerprint: string | null = null
  let cachedSnapshot: BoardSnapshot | null = null
  let cachedAt = 0
  let inFlightRefresh: Promise<BoardSnapshot> | null = null
  let latestGlobalDag: DagSnapshot | null = null
  let latestGlobalDagAt = 0
  let latestGlobalDagIncludesClosed = false
  let inFlightDag: Promise<DagSnapshot> | null = null
  let inFlightDagIncludesClosed = false
  let inFlightDagForce = false
  let lastPanelDagScope: { botName: string; environment: string; showDone: boolean } = {
    botName: 'all',
    environment: 'all',
    showDone: false
  }
  let latestGlobalChatStats: ChatStats | null = null
  let latestGlobalWorkers: BoardWorkerItem[] = []
  let latestGlobalConcurrency: ConcurrencySummary | null = null
  let cachedSkillsSnapshot: SkillsSnapshot | null = null
  let authoritativeRemoteSkills: {
    skills: SkillsSnapshot['skills']
    fetchedAt: number | null
    connectedVia: string | null
    status: SkillsRemoteStatus | null
  } = { skills: [], fetchedAt: null, connectedVia: null, status: null }
  let inFlightRemoteSkills: Promise<SkillsSnapshot> | null = null
  let cachedLocalProjectRepos: { repos: LocalProjectRepoRef[]; expiresAt: number } | null = null

  // Synchronous L2 disk warmup for instant (<30ms) cold panel opens
  if (dagCachePath) {
    const warmedDag = readDiskDagSnapshot(dagCachePath)
    if (warmedDag) {
      latestGlobalDag = warmedDag.dag
      latestGlobalDagAt = 0 // stale sentinel so first dag.get serves 0ms + SWR revalidates
      latestGlobalDagIncludesClosed = warmedDag.includesClosed
      latestGlobalWorkers = Array.isArray(warmedDag.dag.workers) ? warmedDag.dag.workers : []
      latestGlobalConcurrency = warmedDag.dag.concurrency ?? null
      if (warmedDag.dag.chatStats) {
        latestGlobalChatStats = warmedDag.dag.chatStats
      }
      log(
        `warmed latestGlobalDag from disk cache (bots=${warmedDag.dag.bots.length}, nodes=${warmedDag.dag.nodes.length}, includesClosed=${warmedDag.includesClosed})`
      )
    }
  }
  if (boardCachePath) {
    const warmedBoard = readDiskBoardSnapshot(boardCachePath)
    if (warmedBoard) {
      cachedSnapshot = fitSnapshotForTransport(warmedBoard.snapshot, MAX_RESPONSE_PAYLOAD_BYTES)
      cachedAt = 0 // stale sentinel so first board.get serves 0ms + background refresh runs
      log(`warmed cachedSnapshot from disk cache (bots=${cachedSnapshot.bots.length})`)
    }
  }
  if (skillsCachePath) {
    const warmedSkills = readDiskSkillsSnapshot(skillsCachePath)
    if (warmedSkills) {
      const extracted = extractCachedGpu3State(warmedSkills.snapshot)
      authoritativeRemoteSkills = {
        skills: extracted.skills,
        fetchedAt: extracted.fetchedAt,
        connectedVia: extracted.connectedVia,
        status: warmedSkills.snapshot.remote ?? null
      }
      cachedSkillsSnapshot = fitSkillsSnapshotForTransport(
        warmedSkills.snapshot,
        MAX_SKILLS_SNAPSHOT_BYTES
      )
      log(
        `warmed cachedSkillsSnapshot from disk cache (total=${cachedSkillsSnapshot.counts.total}, gpu3=${cachedSkillsSnapshot.counts.gpu3})`
      )
    }
  }
  let cachedCliWorktrees: {
    rows: CliWorktreeRow[]
    pairedEnvironments: PairedEnvironmentRef[]
    expiresAt: number
  } | null = null
  const latestBotRouting = new Map<
    string,
    { rawName: string; environment: string | null; hostLabel: string | null }
  >()
  const CLI_WORKTREES_CHAT_CACHE_TTL_MS = 1500

  const recordBotRouting = (bots: readonly BotListEntry[]): void => {
    for (const b of bots) {
      if (!b?.name) continue
      latestBotRouting.set(b.name, {
        rawName: b.rawName || b.name,
        environment: b.environment ?? null,
        hostLabel: b.hostLabel ?? null
      })
    }
  }

  const buildBotRoutingMaps = (bots: readonly BotListEntry[]) => {
    const botEnvironmentMap = new Map<string, string | null>()
    const botRawNameMap = new Map<string, string>()
    const botHostLabelMap = new Map<string, string | null>()
    for (const [name, info] of latestBotRouting.entries()) {
      if (info.environment) botEnvironmentMap.set(name, info.environment)
      botRawNameMap.set(name, info.rawName)
      if (info.hostLabel) botHostLabelMap.set(name, info.hostLabel)
    }
    for (const b of bots) {
      if (b.environment) botEnvironmentMap.set(b.name, b.environment)
      if (b.rawName) botRawNameMap.set(b.name, b.rawName)
      if (b.hostLabel) botHostLabelMap.set(b.name, b.hostLabel)
    }
    return { botEnvironmentMap, botRawNameMap, botHostLabelMap }
  }

  const resolveActiveBotEnvironment = (
    activeBotName: string | null,
    focused: FocusedContext | null,
    hostWorkspaces: readonly HostWorkspaceRow[],
    pairedEnvironments: readonly PairedEnvironmentRef[]
  ): string | null => {
    if (activeBotName) {
      const routed = latestBotRouting.get(activeBotName)?.environment
      if (routed) return routed
      const fromSnap = cachedSnapshot?.bots.find((b) => b.name === activeBotName)?.environment
      if (fromSnap) return normalizeEnvironmentSelector(fromSnap)
    }
    if (focused?.workspaceId) {
      const ws = hostWorkspaces.find((w) => w.id === focused.workspaceId)
      const wsHostId = ws?.hostId?.trim() || ''
      if (wsHostId && wsHostId !== 'local') {
        const bare = wsHostId.replace(/^runtime:/, '')
        const matched = pairedEnvironments.find(
          (p) => p.hostId === wsHostId || p.id === bare || p.label === wsHostId
        )
        if (matched) return matched.id
      }
    }
    return null
  }

  const loadCliWorktreesCached = async (
    settings: WorkerSettings,
    force = false
  ): Promise<{ rows: CliWorktreeRow[]; pairedEnvironments: PairedEnvironmentRef[] }> => {
    if (!force && cachedCliWorktrees && cachedCliWorktrees.expiresAt > Date.now()) {
      return {
        rows: cachedCliWorktrees.rows,
        pairedEnvironments: cachedCliWorktrees.pairedEnvironments
      }
    }
    try {
      const res = await queryCliWorktrees(settings.orcaCliPath, settings.environment, runner)
      if ('rows' in res) {
        cachedCliWorktrees = {
          rows: res.rows,
          pairedEnvironments: res.pairedEnvironments,
          expiresAt: Date.now() + CLI_WORKTREES_CHAT_CACHE_TTL_MS
        }
        return { rows: res.rows, pairedEnvironments: res.pairedEnvironments }
      }
    } catch {
      // non-fatal fallback
    }
    return {
      rows: cachedCliWorktrees?.rows ?? [],
      pairedEnvironments: cachedCliWorktrees?.pairedEnvironments ?? []
    }
  }

  const attachNeedsYouToBoard = (snapshot: BoardSnapshot): BoardSnapshot => {
    const needsItems: DagNode[] = (
      latestGlobalDag?.globalNeedsYouItems ??
      latestGlobalDag?.nodes.filter((n) => n.dagStatus === 'needs_you') ??
      []
    ).map((n) => ({
      ...n,
      comments: Array.isArray(n.comments) ? n.comments.slice(-2) : []
    }))
    const byBot = new Map<string, number>()
    for (const item of needsItems) {
      byBot.set(item.botName, (byBot.get(item.botName) ?? 0) + 1)
    }
    const effectiveChatStats = latestGlobalChatStats ?? snapshot.chatStats ?? emptyChatStats()
    const effectiveWorkers =
      latestGlobalWorkers.length > 0 ? latestGlobalWorkers : (snapshot.workers ?? [])
    const effectiveConcurrency =
      latestGlobalConcurrency ??
      snapshot.concurrency ??
      computeConcurrencySummary({
        workers: effectiveWorkers,
        globalWorkers: effectiveWorkers,
        chatStats: effectiveChatStats,
        selectedBot: 'all'
      })
    return {
      ...snapshot,
      needsYouItems: needsItems,
      workers: effectiveWorkers,
      chatStats: effectiveChatStats,
      concurrency: effectiveConcurrency,
      bots: snapshot.bots.map((b) => ({
        ...b,
        needsYouCount: byBot.get(b.name) ?? 0,
        chatStats: effectiveChatStats.byBot?.[b.name] ?? b.chatStats ?? emptyBotChatStats(),
        concurrency:
          effectiveConcurrency.byBot[b.name] ??
          b.concurrency ?? {
            runningWorkers: b.workerStats?.active ?? 0,
            waitingWorkers: b.workerStats?.waiting ?? 0,
            activeChats: effectiveChatStats.byBot?.[b.name]?.running ?? 0,
            totalConcurrency:
              (b.workerStats?.active ?? 0) + (effectiveChatStats.byBot?.[b.name]?.running ?? 0),
            dedupedOverlapCount: 0
          }
      }))
    }
  }

  log('worker activated (v0.10.0)')

  const pushStatusBarPayload = async (raw: StatusBarPayload): Promise<void> => {
    if (disposed) return
    const payload = localizeStatusBarPayload(raw, statusBarLanguage, log)
    if (typeof orca.host?.call !== 'function') return
    if (typeof orca.host?.has === 'function' && !orca.host.has('statusBar.update')) return
    const sig = statusBarSignature(payload)
    if (sig === lastStatusBarSignature) return
    try {
      await orca.host.call('statusBar.update', {
        id: payload.id || STATUS_BAR_ITEM_ID,
        text: payload.text,
        icon: payload.icon,
        tone: payload.tone,
        tooltip: payload.tooltip,
        visible: payload.visible
      })
      lastStatusBarSignature = sig
      lastStatusBarUpdatedAt = Date.now()
      const tooltipInline = payload.tooltip.replace(/\n/g, ' | ')
      log(
        `statusBar updated (visible=${payload.visible}, tone=${payload.tone}, icon=${payload.icon}, text="${payload.text}", tooltip="${tooltipInline}")`
      )
    } catch (err) {
      log(`statusBar.update failed: ${err instanceof Error ? err.message : String(err)}`)
    }
  }

  const syncStatusBarFromCollected = async (
    collected: {
      dag: DagSnapshot
      allWorkers: BotWorkerRecord[]
      chatStats?: ChatStats | null
      closedDispatchIds?: ReadonlySet<string>
      retiredForeignDispatchIds?: ReadonlySet<string>
    },
    enabled: boolean
  ): Promise<void> => {
    latestGlobalDag = collected.dag
    if (collected.chatStats) {
      latestGlobalChatStats = collected.chatStats
    }
    if (cachedSnapshot) {
      const enriched = attachNeedsYouToBoard(cachedSnapshot)
      const fp = snapshotStructuralFingerprint(enriched)
      if (fp !== lastBroadcastFingerprint) {
        cachedSnapshot = fitSnapshotForTransport(enriched, MAX_RESPONSE_PAYLOAD_BYTES)
        lastBroadcastFingerprint = fp
        safePostSnapshot(cachedSnapshot)
      }
    }
    const payload = buildStatusBarPayload({
      dag: collected.dag,
      allWorkers: collected.allWorkers,
      chatStats: collected.chatStats ?? collected.dag.chatStats ?? latestGlobalChatStats,
      closedDispatchIds: collected.closedDispatchIds,
      retiredForeignDispatchIds: collected.retiredForeignDispatchIds,
      visible: enabled,
      now: nowFn()
    })
    await pushStatusBarPayload(payload)
  }

  const configureStatusBarInterval = (pollMs: number): void => {
    if (disposed || deps.disableStatusBarPolling) return
    const clampedMs = Math.max(250, pollMs)
    if (statusBarTimer && activeStatusBarPollMs === clampedMs) return
    if (statusBarTimer) {
      clearInterval(statusBarTimer)
      statusBarTimer = null
    }
    activeStatusBarPollMs = clampedMs
    statusBarTimer = setInterval(() => {
      if (disposed) return
      void refreshStatusBar(false)
    }, clampedMs)
    statusBarTimer.unref?.()
  }

  const refreshGlobalDag = (opts: {
    force?: boolean
    showDone?: boolean
    reason?: string
    settingsOverride?: WorkerSettings
  } = {}): Promise<DagSnapshot> => {
    const force = Boolean(opts.force)
    const wantClosed = Boolean(opts.showDone || lastPanelDagScope.showDone)
    if (
      inFlightDag &&
      (!force || inFlightDagForce) &&
      (!wantClosed || inFlightDagIncludesClosed)
    ) {
      return inFlightDag
    }

    const startedAt = Date.now()
    const p = (async (): Promise<DagSnapshot> => {
      const settings = opts.settingsOverride ?? (await readSettings(orca))
      statusBarLanguage = settings.language
      const orcaBin = await resolveOrcaBinary(settings.orcaCliPath)
      const cliEnv = buildCliEnv()
      const [hostWorkspaces, focusedContext, cliData] = await Promise.all([
        loadHostWorkspaces(orca).catch(() => [] as HostWorkspaceRow[]),
        loadFocusedContext(orca).catch(() => null),
        loadCliWorktreesCached(settings, force)
      ])
      const cliRows = cliData.rows
      const hostSnap = buildSnapshotFromHostOnly(
        hostWorkspaces,
        settings.showUnassigned,
        focusedContext,
        {},
        ''
      )
      const activeBotName = cachedSnapshot?.activeBotName ?? hostSnap.activeBotName ?? null
      const activeBotEnvironment = resolveActiveBotEnvironment(
        activeBotName,
        focusedContext,
        hostWorkspaces,
        cliData.pairedEnvironments
      )
      const collected = await collectDagSnapshotWithWorkers({
        orcaBin,
        env: cliEnv,
        runner,
        activeBotName,
        activeBotEnvironment,
        environmentSetting: settings.environment,
        pairedEnvironments: cliData.pairedEnvironments,
        input: { botName: 'all', force, showDone: wantClosed }
      })
      recordBotRouting(collected.discoveredBots)
      const workspaceBotMap = new Map<string, string>()
      for (const bot of cachedSnapshot?.bots ?? []) {
        if (bot.workspaceId) workspaceBotMap.set(bot.workspaceId, bot.name)
        for (const proj of bot.projects) workspaceBotMap.set(proj.id, bot.name)
      }
      const { botEnvironmentMap, botRawNameMap, botHostLabelMap } = buildBotRoutingMaps(
        collected.discoveredBots
      )
      const enrichedWorkers = enrichBotWorkerRecordsWithOrchestration(
        collected.allWorkers,
        collected.orchestrationWorkers ?? [],
        workspaceBotMap
      )
      const chatStats = await collectActiveChats({
        host: orca.host as unknown as HostApiForActiveChats,
        hostWorkspaces,
        cliWorktrees: cliRows,
        allWorkers: enrichedWorkers,
        knownBotNames: collected.globalDag.bots.map((b) => b.name),
        workspaceBotMap,
        botEnvironmentMap,
        botRawNameMap,
        botHostLabelMap,
        orcaBin,
        env: cliEnv,
        runner,
        force
      }).catch(() => emptyChatStats())
      const globalBoardWorkers = buildBoardWorkers({
        allWorkers: enrichedWorkers,
        orchestrationWorkers: collected.orchestrationWorkers ?? [],
        items: collected.allItems ?? [],
        dagNodes: collected.globalDag.nodes,
        botsMeta: collected.discoveredBots,
        hostWorkspaces,
        cliWorktrees: cliRows,
        workspaceBotMap
      })
      const globalDag = collected.globalDag
      applyChatStatsToDag(globalDag, chatStats)
      applyWorkersAndConcurrencyToDag({
        dag: globalDag,
        globalWorkers: globalBoardWorkers,
        globalChatStats: chatStats
      })
      globalDag.includesClosed = wantClosed

      latestGlobalDag = globalDag
      latestGlobalDagAt = nowFn()
      latestGlobalDagIncludesClosed = wantClosed
      latestGlobalChatStats = chatStats
      latestGlobalWorkers = globalBoardWorkers
      latestGlobalConcurrency = globalDag.concurrency ?? null

      if (!disposed) {
        if (dagCachePath) {
          writeDiskDagSnapshot(dagCachePath, globalDag, wantClosed)
        }
        const scopedForPanel = projectDagSnapshotForScope(globalDag, {
          botName: lastPanelDagScope.botName,
          environment: lastPanelDagScope.environment,
          activeBotName: globalDag.activeBotName,
          globalWorkers: globalBoardWorkers,
          globalChatStats: chatStats
        })
        safePostDag(scopedForPanel)
        const retiredForeignDispatchIds = extractRetiredForeignDispatchIds(
          collected.orchestrationWorkers
        )
        const closedDispatchIds = await resolveClosedDispatchIdsForOutOfContactCandidates({
          orcaBin,
          env: cliEnv,
          runner,
          dag: globalDag,
          allWorkers: enrichedWorkers,
          discoveredBots: collected.discoveredBots,
          retiredForeignDispatchIds,
          force: false,
          now: nowFn()
        }).catch(() => new Set<string>())
        await syncStatusBarFromCollected(
          {
            dag: globalDag,
            allWorkers: enrichedWorkers,
            chatStats,
            closedDispatchIds,
            retiredForeignDispatchIds
          },
          settings.statusBar
        )
      }

      log(
        `dag refresh (${opts.reason || 'auto'}) ok in ${Date.now() - startedAt}ms (closed=${wantClosed}, open=${globalDag.stats.totalOpen}, done=${globalDag.stats.done}, workers=${globalDag.stats.activeWorkers}/${globalDag.stats.totalWorkers}, chats=${globalDag.stats.runningChats ?? 0}, conc=${globalDag.stats.totalConcurrency ?? 0})`
      )
      return globalDag
    })().finally(() => {
      if (inFlightDag === p) {
        inFlightDag = null
        inFlightDagIncludesClosed = false
        inFlightDagForce = false
      }
    })

    inFlightDag = p
    inFlightDagIncludesClosed = wantClosed
    inFlightDagForce = force
    return p
  }

  const refreshStatusBar = async (force = false): Promise<void> => {
    if (disposed) return
    let enabled = true
    try {
      const settings = await readSettings(orca)
      enabled = settings.statusBar
      statusBarLanguage = settings.language
      const targetPollMs = deps.statusBarPollMs ?? settings.statusBarPollSeconds * 1000
      configureStatusBarInterval(targetPollMs)

      if (!enabled) {
        await pushStatusBarPayload({
          id: STATUS_BAR_ITEM_ID,
          text: 'Bot看板',
          icon: 'bot',
          tone: 'neutral',
          tooltip: '机器人任务拓扑工坊状态栏已在设置中关闭',
          visible: false
        })
        return
      }

      await refreshGlobalDag({
        force,
        showDone: lastPanelDagScope.showDone,
        reason: 'statusBar',
        settingsOverride: settings
      })
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err)
      log(`statusBar refresh failed: ${msg}`)
      if (enabled) {
        await pushStatusBarPayload(buildDegradedStatusBarPayload(msg, true))
      }
    }
  }

  const runFullRefresh = (forceBroadcast: boolean): Promise<BoardSnapshot> => {
    if (inFlightRefresh) return inFlightRefresh
    const startedAt = Date.now()
    const p = collectBoardSnapshot(orca, deps)
      .then((snapshot) => {
        if (snapshot.chatStats) {
          latestGlobalChatStats = snapshot.chatStats
        }
        const fitted = fitSnapshotForTransport(
          attachNeedsYouToBoard(snapshot),
          MAX_RESPONSE_PAYLOAD_BYTES
        )
        cachedSnapshot = fitted
        cachedAt = Date.now()
        if (boardCachePath && !disposed) {
          writeDiskBoardSnapshot(boardCachePath, fitted)
        }
        const fp = snapshotStructuralFingerprint(fitted)
        if (forceBroadcast || fp !== lastBroadcastFingerprint) {
          lastBroadcastFingerprint = fp
          safePostSnapshot(fitted)
        }
        log(
          `full refresh ok in ${Date.now() - startedAt}ms (source=${fitted.source}, bots=${fitted.bots.length}, sessions=${fitted.sessions.length})`
        )
        if (!disposed && Date.now() - lastStatusBarUpdatedAt > 3000) {
          void refreshStatusBar(false)
        }
        return fitted
      })
      .finally(() => {
        inFlightRefresh = null
      })
    inFlightRefresh = p
    return p
  }

  const triggerBackgroundRefresh = (forceBroadcast: boolean): void => {
    void runFullRefresh(forceBroadcast).catch((err) => {
      log(`background refresh failed: ${err instanceof Error ? err.message : String(err)}`)
    })
  }

  const refreshAndBroadcast = async (force = true): Promise<BoardSnapshot> => {
    // Explicit user mutation should run a fresh collect even if a background refresh is in flight
    if (force) {
      const snapshot = fitSnapshotForTransport(
        attachNeedsYouToBoard(await collectBoardSnapshot(orca, deps)),
        MAX_RESPONSE_PAYLOAD_BYTES
      )
      cachedSnapshot = snapshot
      cachedAt = Date.now()
      if (boardCachePath && !disposed) {
        writeDiskBoardSnapshot(boardCachePath, snapshot)
      }
      lastBroadcastFingerprint = snapshotStructuralFingerprint(snapshot)
      safePostSnapshot(snapshot)
      return snapshot
    }
    return runFullRefresh(false)
  }

  const scheduleBroadcast = () => {
    if (refreshTimer) clearTimeout(refreshTimer)
    refreshTimer = setTimeout(() => {
      refreshTimer = null
      triggerBackgroundRefresh(false)
    }, 650)
  }

  orca.panels.handle('board.get', async () => {
    const startedAt = Date.now()
    try {
      // Warm path: return cached snapshot immediately and refresh in background if >1.5s old
      if (cachedSnapshot) {
        if (Date.now() - cachedAt > 1500) {
          triggerBackgroundRefresh(false)
        }
        return toStrictJsonValue(cachedSnapshot)
      }

      // Cold path: start full collect in background, wait at most bootstrapWaitMs,
      // and fall back to instant host-only bootstrap snapshot if remote CLI / disk is slow.
      const fullPromise = runFullRefresh(true)
      // Prevent unhandled rejection if fullPromise fails after bootstrapWaitMs wins the race
      fullPromise.catch((err) => {
        log(`cold full refresh failed: ${err instanceof Error ? err.message : String(err)}`)
      })
      const FAST_SENTINEL = Symbol('fast-timeout')
      let timer: ReturnType<typeof setTimeout> | null = null
      try {
        const raced = await Promise.race([
          fullPromise,
          new Promise<typeof FAST_SENTINEL>((res) => {
            timer = setTimeout(() => res(FAST_SENTINEL), bootstrapWaitMs)
          })
        ])
        if (raced !== FAST_SENTINEL) {
          return toStrictJsonValue(raced)
        }
      } catch (err) {
        log(
          `cold board.get fell back to bootstrap after error: ${err instanceof Error ? err.message : String(err)}`
        )
      } finally {
        if (timer) clearTimeout(timer)
      }
      const fast = fitSnapshotForTransport(
        attachNeedsYouToBoard(await collectFastBootstrapSnapshot(orca, deps)),
        MAX_RESPONSE_PAYLOAD_BYTES
      )
      log(
        `board.get returned fast bootstrap in ${Date.now() - startedAt}ms (bots=${fast.bots.length})`
      )
      return fast
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err)
      log(`board.get defensive fallback triggered: ${msg}`)
      return toStrictJsonValue(
        buildSnapshotFromHostOnly([], true, null, {}, `看板加载遇到异常并已安全降级：${msg}`)
      )
    }
  })

  orca.panels.handle('dag.get', async (input?: DagGetInput): Promise<DagSnapshot> => {
    const startedAt = Date.now()
    const reqBot =
      typeof input?.botName === 'string' && input.botName.trim() ? input.botName.trim() : 'all'
    const reqEnv =
      typeof input?.environment === 'string' && input.environment.trim()
        ? input.environment.trim()
        : 'all'
    const reqShowDone = Boolean(input?.showDone)
    const force = Boolean(input?.force)
    lastPanelDagScope = { botName: reqBot, environment: reqEnv, showDone: reqShowDone }

    try {
      // SWR fast path: return projected latestGlobalDag immediately in 0ms when available
      if (!force && latestGlobalDag) {
        const projected = projectDagSnapshotForScope(latestGlobalDag, {
          botName: reqBot,
          environment: reqEnv,
          activeBotName: cachedSnapshot?.activeBotName ?? latestGlobalDag.activeBotName,
          globalWorkers: latestGlobalWorkers,
          globalChatStats: latestGlobalChatStats
        })
        const fitted = fitDagSnapshotForTransport(projected, MAX_RESPONSE_PAYLOAD_BYTES)
        const ageMs = latestGlobalDagAt > 0 ? nowFn() - latestGlobalDagAt : Number.POSITIVE_INFINITY
        const needsClosedUpgrade = reqShowDone && !latestGlobalDagIncludesClosed
        if (ageMs > DAG_SWR_STALE_MS || needsClosedUpgrade) {
          void refreshGlobalDag({
            force: false,
            showDone: reqShowDone,
            reason: needsClosedUpgrade ? 'dag.get-showDone' : 'dag.get-swr'
          }).catch((err) => {
            log(`dag.get background SWR refresh failed: ${err instanceof Error ? err.message : String(err)}`)
          })
        }
        log(
          `dag.get SWR hit in ${Date.now() - startedAt}ms (bot=${fitted.selectedBot}, stale=${ageMs > DAG_SWR_STALE_MS}, needsClosed=${needsClosedUpgrade}, open=${fitted.stats.totalOpen})`
        )
        return fitted
      }

      // Cold or forced path: await unified refreshGlobalDag (coalescing via shared inFlightDag)
      const globalDag = await refreshGlobalDag({
        force,
        showDone: reqShowDone,
        reason: force ? 'dag.get-force' : 'dag.get-cold'
      })
      const dag = projectDagSnapshotForScope(globalDag, {
        botName: reqBot,
        environment: reqEnv,
        activeBotName: cachedSnapshot?.activeBotName ?? globalDag.activeBotName,
        globalWorkers: latestGlobalWorkers,
        globalChatStats: latestGlobalChatStats
      })
      const fitted = fitDagSnapshotForTransport(dag, MAX_RESPONSE_PAYLOAD_BYTES)
      log(
        `dag.get ok in ${Date.now() - startedAt}ms (bot=${fitted.selectedBot}, open=${fitted.stats.totalOpen}, waiting=${fitted.stats.waiting}[auto=${fitted.stats.waitingScheduled ?? 0},orphan=${fitted.stats.waitingUnscheduled ?? 0}], projects=${fitted.projects?.length ?? 0}, urgent=${fitted.stats.overdueOrUrgent ?? 0}, workers=${fitted.stats.activeWorkers}/${fitted.stats.totalWorkers}, chats=${fitted.stats.runningChats ?? 0}/${fitted.stats.globalRunningChats ?? 0}, conc=${fitted.stats.totalConcurrency ?? 0}, topo=${fitted.liveTopology?.nodes.length ?? 0}, edges=${fitted.stats.edgeCount})`
      )
      return fitted
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err)
      log(`dag.get defensive fallback triggered: ${msg}`)
      return toStrictJsonValue(
        buildDagSnapshot({
          selectedBot: input?.botName || 'all',
          activeBotName: cachedSnapshot?.activeBotName ?? null,
          bots: [],
          items: [],
          workers: [],
          note: `拓扑加载遇到异常并已安全降级：${msg}`
        })
      )
    }
  })

  orca.panels.handle('board.open', async ({ workspaceId }) => {
    await orca.host.call('workspace.open', { workspaceId })
    return { ok: true }
  })

  orca.panels.handle(
    'dag.openItem',
    async (input: DagOpenItemInput): Promise<DagOpenItemOutput> => {
      const botName = typeof input?.botName === 'string' ? input.botName.trim() : ''
      const initialChatId = typeof input?.chatId === 'string' ? input.chatId.trim() : ''
      const workspaceIdHint =
        typeof input?.workspaceId === 'string' ? input.workspaceId.trim() : ''
      let terminalId = typeof input?.terminalId === 'string' ? input.terminalId.trim() : ''
      const itemNumber = typeof input?.itemNumber === 'number' ? input.itemNumber : null
      let openedWorkspace = false
      let openedChat = false
      let fallbackUsed = false
      let resolvedChatId: string | null = initialChatId || null
      let chatOpenFailureReason = ''

      try {
        const settings = await readSettings(orca)
        const orcaBin = await resolveOrcaBinary(settings.orcaCliPath)
        const cliEnv = buildCliEnv()
        const routed = latestBotRouting.get(botName)
        const rawBotName =
          routed?.rawName ||
          (botName.includes('@') ? botName.slice(0, botName.indexOf('@')).trim() || botName : botName)
        const singleSettingEnv = settings.environment.includes(',')
          ? null
          : normalizeEnvironmentSelector(settings.environment)
        const cachedBotMatch =
          cachedSnapshot?.bots.find((b) => b.name === botName) ??
          cachedSnapshot?.bots.find((b) => b.name === rawBotName) ??
          null
        const dagBotMatch =
          latestGlobalDag?.bots.find((b) => b.name === botName) ??
          latestGlobalDag?.bots.find((b) => b.rawName === rawBotName || b.name === rawBotName) ??
          null
        const botEnv =
          normalizeEnvironmentSelector(input?.environment) ??
          normalizeEnvironmentSelector(routed?.environment) ??
          normalizeEnvironmentSelector(cachedBotMatch?.environment) ??
          normalizeEnvironmentSelector(dagBotMatch?.environment) ??
          singleSettingEnv
        const cliTimeoutMs = botEnv ? 8000 : 4000

        // 1) Resolve and open the owning Bot home workspace first so its chats/items come into view
        let botWorkspaceId: string | null =
          workspaceIdHint || cachedBotMatch?.workspaceId || null
        if (!botWorkspaceId && (botName || rawBotName)) {
          const [hostWorkspaces, focusedContext] = await Promise.all([
            loadHostWorkspaces(orca),
            loadFocusedContext(orca)
          ])
          const hostSnap = buildSnapshotFromHostOnly(
            hostWorkspaces,
            settings.showUnassigned,
            focusedContext,
            {},
            ''
          )
          const hostBot =
            hostSnap.bots.find((b) => b.name === botName) ??
            hostSnap.bots.find((b) => b.name === rawBotName) ??
            null
          if (hostBot?.workspaceId) {
            botWorkspaceId = hostBot.workspaceId
          } else if (rawBotName) {
            const pathSuffixPosix = `/.orca/bots/${rawBotName}`
            const pathSuffixWin = `\\.orca\\bots\\${rawBotName}`
            const byPath = hostWorkspaces.find(
              (w) =>
                w.kind === 'folder' &&
                (w.path.endsWith(pathSuffixPosix) ||
                  w.path.endsWith(pathSuffixWin) ||
                  w.name === rawBotName)
            )
            botWorkspaceId = byPath?.id ?? null
          }
        }

        if (botWorkspaceId && typeof orca.host?.call === 'function') {
          try {
            await orca.host.call('workspace.open', { workspaceId: botWorkspaceId })
            openedWorkspace = true
          } catch (err) {
            log(
              `dag.openItem workspace.open failed for ${botName}: ${err instanceof Error ? err.message : String(err)}`
            )
          }
        }

        // 1.5) If chatId is missing for a specific item, try looking it up from live `bot item show`
        if (!resolvedChatId && itemNumber != null && Number.isInteger(itemNumber) && rawBotName) {
          try {
            const showArgs = withEnvironmentArgs(
              ['bot', 'item', 'show', String(itemNumber), '--json'],
              botEnv
            )
            const { stdout } = await runner(orcaBin, showArgs, {
              timeout: cliTimeoutMs,
              maxBuffer: 2 * 1024 * 1024,
              env: cliEnv
            })
            const parsed = parseJsonSafe(stdout) as {
              ok?: boolean
              result?: { item?: { chat?: { id?: string } }; chat?: { id?: string } }
            } | null
            const liveChatId =
              parsed?.result?.item?.chat?.id ?? parsed?.result?.chat?.id ?? null
            if (typeof liveChatId === 'string' && liveChatId.trim()) {
              resolvedChatId = liveChatId.trim()
            }
          } catch (err) {
            log(
              `dag.openItem item show chat lookup failed for #${itemNumber}: ${err instanceof Error ? err.message : String(err)}`
            )
          }
        }

        const tryOpenChatId = async (targetChatId: string): Promise<boolean> => {
          try {
            const openArgs = withEnvironmentArgs(
              ['bot', 'chats', 'open', targetChatId, '--bot', rawBotName, '--focus', '--json'],
              botEnv
            )
            const { stdout } = await runner(orcaBin, openArgs, {
              timeout: cliTimeoutMs,
              maxBuffer: 2 * 1024 * 1024,
              env: cliEnv
            })
            const parsed = parseJsonSafe(stdout) as {
              ok?: boolean
              error?: string | { message?: string }
            } | null
            if (parsed && parsed.ok !== false) {
              return true
            }
            const errField = parsed?.error
            if (typeof errField === 'string' && errField.trim()) {
              chatOpenFailureReason = errField.trim()
            } else if (errField && typeof errField === 'object' && typeof errField.message === 'string') {
              chatOpenFailureReason = errField.message.trim()
            }
          } catch (err) {
            const msg = err instanceof Error ? err.message : String(err)
            chatOpenFailureReason = msg
            log(`dag.openItem bot chats open failed for ${botName}/${targetChatId}: ${msg}`)
          }
          return false
        }

        // 2) Focus the specific item / active chat tab inside the bot when chatId is known
        if (resolvedChatId && rawBotName) {
          openedChat = await tryOpenChatId(resolvedChatId)
        }

        // 2.5) Fallback: if exact item chat was missing or closed, try focusing the bot's active/home open chat
        if (!openedChat && rawBotName && (itemNumber != null || !initialChatId)) {
          try {
            const listArgs = withEnvironmentArgs(
              ['bot', 'chats', '--bot', rawBotName, '--json'],
              botEnv
            )
            const { stdout } = await runner(orcaBin, listArgs, {
              timeout: cliTimeoutMs,
              maxBuffer: 2 * 1024 * 1024,
              env: cliEnv
            })
            const parsed = parseJsonSafe(stdout) as {
              ok?: boolean
              result?: { chats?: Array<{ id?: string; kind?: string; closed?: boolean }> }
            } | null
            const chats = Array.isArray(parsed?.result?.chats) ? parsed!.result!.chats! : []
            const candidate =
              chats.find((c) => c?.id && !c.closed && c.id !== resolvedChatId && c.kind === 'home') ??
              chats.find((c) => c?.id && !c.closed && c.id !== resolvedChatId) ??
              null
            if (candidate?.id) {
              const okFallback = await tryOpenChatId(candidate.id)
              if (okFallback) {
                openedChat = true
                fallbackUsed = true
                resolvedChatId = candidate.id
              }
            }
          } catch (err) {
            log(
              `dag.openItem bot chats fallback list failed for ${botName}: ${err instanceof Error ? err.message : String(err)}`
            )
          }
        }

        // 3) Fallback to terminal.focus when a terminalId / paneKey is provided (or matched from live chats)
        if (!openedChat && !terminalId && latestGlobalChatStats) {
          const liveMatch = (latestGlobalChatStats.globalItems || []).find(
            (c) =>
              (c.botId === botName || c.botId === rawBotName) &&
              ((resolvedChatId && c.sessionId === resolvedChatId) || !resolvedChatId) &&
              c.terminalId
          )
          if (liveMatch?.terminalId) {
            terminalId = liveMatch.terminalId
          }
        }
        if (
          !openedChat &&
          terminalId &&
          typeof orca.host?.call === 'function' &&
          (!orca.host.has || orca.host.has('terminal.focus'))
        ) {
          try {
            const res = (await orca.host.call('terminal.focus', { terminalId })) as {
              focused?: boolean
            } | null
            if (res?.focused) {
              openedChat = true
              if (initialChatId && !fallbackUsed) fallbackUsed = true
            }
          } catch (err) {
            log(
              `dag.openItem terminal.focus failed for ${terminalId}: ${err instanceof Error ? err.message : String(err)}`
            )
          }
        }

        const itemTag = itemNumber != null ? ` #${itemNumber}` : ''
        const hostHint = botEnv ? `（配对主机 ${botEnv}）` : ''
        if (openedChat) {
          const detailMsg = fallbackUsed
            ? `原任务对话已关闭或未绑定，已为您打开 Bot「${botName}」活跃主对话${hostHint}${itemTag}（请在右侧/顶部 Items 中定位 ${itemTag || '该事项'} 拍板）`
            : `已跳转至 Bot「${botName}」对应对话窗口${hostHint}${itemTag}`
          return {
            ok: true,
            openedChat,
            openedWorkspace,
            resolvedChatId,
            fallbackUsed,
            message: detailMsg
          }
        }
        if (openedWorkspace) {
          const reasonHint = chatOpenFailureReason
            ? '关联对话未处于打开状态，'
            : !resolvedChatId
              ? '该事项暂未绑定独立对话，'
              : ''
          return {
            ok: true,
            openedChat,
            openedWorkspace,
            resolvedChatId,
            fallbackUsed: true,
            message: `${reasonHint}已打开 Bot「${botName}」工作区${hostHint}${itemTag}（请点击左侧 Items 卡片直接拍板或粘贴已复制答复）`
          }
        }
        return {
          ok: false,
          openedChat: false,
          openedWorkspace: false,
          resolvedChatId,
          fallbackUsed: false,
          message: `未能自动定位 Bot「${botName || '未知'}」工作区或对话${hostHint}，请在 Orca 左侧手动切换到该 Bot 查看${itemTag}`
        }
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err)
        log(`dag.openItem failed: ${msg}`)
        return {
          ok: false,
          openedChat,
          openedWorkspace,
          resolvedChatId,
          fallbackUsed,
          message: `跳转失败：${msg}`
        }
      }
    }
  )

  orca.panels.handle(
    'worker.open',
    async (input: WorkerOpenInput): Promise<WorkerOpenOutput> => {
      const dispatchId = typeof input?.dispatchId === 'string' ? input.dispatchId.trim() : ''
      const cachedMatch = dispatchId
        ? latestGlobalWorkers.find((w) => w.dispatchId === dispatchId || w.id === dispatchId)
        : undefined
      const botName =
        (typeof input?.botName === 'string' && input.botName.trim()) || cachedMatch?.botName || ''
      const terminalId =
        (typeof input?.terminalId === 'string' && input.terminalId.trim()) ||
        cachedMatch?.terminalId ||
        ''
      const workspaceIdHint =
        (typeof input?.workspaceId === 'string' && input.workspaceId.trim()) ||
        cachedMatch?.workspaceId ||
        ''
      const itemNumber =
        typeof input?.itemNumber === 'number' && Number.isInteger(input.itemNumber)
          ? input.itemNumber
          : (cachedMatch?.itemNumber ?? null)
      const chatIdHint =
        (typeof input?.chatId === 'string' && input.chatId.trim()) || cachedMatch?.chatId || ''

      let focusedTerminal = false
      let openedWorkspace = false
      let openedChat = false
      let fallbackUsed = false

      try {
        const settings = await readSettings(orca)
        const orcaBin = await resolveOrcaBinary(settings.orcaCliPath)
        const cliEnv = buildCliEnv()
        const routed = botName ? latestBotRouting.get(botName) : undefined
        const rawBotName =
          routed?.rawName ||
          cachedMatch?.rawBotName ||
          (botName.includes('@') ? botName.slice(0, botName.indexOf('@')).trim() || botName : botName)
        const singleSettingEnv = settings.environment.includes(',')
          ? null
          : normalizeEnvironmentSelector(settings.environment)
        const botEnv =
          normalizeEnvironmentSelector(input?.environment) ??
          normalizeEnvironmentSelector(cachedMatch?.environment) ??
          normalizeEnvironmentSelector(routed?.environment) ??
          singleSettingEnv
        const cliTimeoutMs = botEnv ? 6000 : 3000

        // 1) Try focusing the live Worker terminal directly
        if (
          terminalId &&
          typeof orca.host?.call === 'function' &&
          (!orca.host.has || orca.host.has('terminal.focus'))
        ) {
          try {
            const res = (await orca.host.call('terminal.focus', { terminalId })) as {
              focused?: boolean
            } | null
            if (res?.focused) {
              focusedTerminal = true
              return {
                ok: true,
                focusedTerminal: true,
                openedChat: false,
                openedWorkspace: false,
                fallbackUsed: false,
                message: `已直达 Worker 实时终端（${dispatchId || terminalId}）`
              }
            }
          } catch (err) {
            log(
              `worker.open terminal.focus failed for ${terminalId}: ${err instanceof Error ? err.message : String(err)}`
            )
          }
        }

        // 2) Open workspace (explicit worker workspace or owning Bot workspace)
        let targetWorkspaceId = workspaceIdHint
        if (!targetWorkspaceId && botName) {
          const cachedBot = cachedSnapshot?.bots.find(
            (b) => b.name === botName || b.name === rawBotName
          )
          targetWorkspaceId = cachedBot?.workspaceId || ''
        }
        if (!targetWorkspaceId && botName) {
          const hostWorkspaces = await loadHostWorkspaces(orca)
          const matched = hostWorkspaces.find(
            (w) =>
              w.kind === 'folder' &&
              (w.name === botName || w.name === rawBotName) &&
              (w.project === 'Bots' ||
                w.path.includes('/.orca/bots/') ||
                w.path.includes('\\.orca\\bots\\'))
          )
          targetWorkspaceId = matched?.id || ''
        }

        if (targetWorkspaceId && typeof orca.host?.call === 'function') {
          try {
            await orca.host.call('workspace.open', { workspaceId: targetWorkspaceId })
            openedWorkspace = true
            // Retry terminal focus once workspace is open
            if (
              terminalId &&
              (!orca.host.has || orca.host.has('terminal.focus'))
            ) {
              try {
                const retry = (await orca.host.call('terminal.focus', { terminalId })) as {
                  focused?: boolean
                } | null
                if (retry?.focused) {
                  return {
                    ok: true,
                    focusedTerminal: true,
                    openedChat: false,
                    openedWorkspace: true,
                    fallbackUsed: false,
                    message: `已打开工作区并定位至 Worker 实时终端（${dispatchId || terminalId}）`
                  }
                }
              } catch {
                // fall through to chat/workspace fallback
              }
            }
          } catch (err) {
            log(
              `worker.open workspace.open failed for ${targetWorkspaceId}: ${err instanceof Error ? err.message : String(err)}`
            )
          }
        }

        // 3) Fall back to opening the linked Item / Bot chat window
        if (chatIdHint && rawBotName) {
          try {
            const openArgs = withEnvironmentArgs(
              ['bot', 'chats', 'open', chatIdHint, '--bot', rawBotName, '--focus', '--json'],
              botEnv
            )
            const { stdout } = await runner(orcaBin, openArgs, {
              timeout: cliTimeoutMs,
              maxBuffer: 2 * 1024 * 1024,
              env: cliEnv
            })
            const parsed = parseJsonSafe(stdout) as { ok?: boolean } | null
            if (parsed && parsed.ok !== false) {
              openedChat = true
              fallbackUsed = true
            }
          } catch (err) {
            log(
              `worker.open bot chats open failed for ${botName}/${chatIdHint}: ${err instanceof Error ? err.message : String(err)}`
            )
          }
        }

        const itemTag = itemNumber != null ? `（关联 #${itemNumber}）` : ''
        const termNote =
          cachedMatch?.terminalState === 'released' || cachedMatch?.liveness === 'exited'
            ? '该历史 Worker 终端已释放，'
            : terminalId
              ? '未能直达 Worker 独立终端，'
              : '该 Worker 无独立活跃终端句柄，'

        if (openedChat) {
          return {
            ok: true,
            focusedTerminal: false,
            openedChat: true,
            openedWorkspace,
            fallbackUsed: true,
            message: `${termNote}已为您跳转至 Bot「${botName || rawBotName}」关联对话${itemTag}`
          }
        }
        if (openedWorkspace) {
          return {
            ok: true,
            focusedTerminal: false,
            openedChat: false,
            openedWorkspace: true,
            fallbackUsed: true,
            message: `${termNote}已为您打开对应工作区${botName ? `（${botName}）` : ''}${itemTag}`
          }
        }
        return {
          ok: false,
          focusedTerminal: false,
          openedChat: false,
          openedWorkspace: false,
          fallbackUsed: false,
          message: `${termNote}且未匹配到可打开的工作区或对话（${dispatchId || '未知 Worker'}）`
        }
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err)
        log(`worker.open failed: ${msg}`)
        return {
          ok: false,
          focusedTerminal,
          openedChat,
          openedWorkspace,
          fallbackUsed,
          message: `定位 Worker 失败：${msg}`
        }
      }
    }
  )

  orca.panels.handle('board.focusSession', async ({ workspaceId, paneKey }) => {
    let focusedTerminal = false
    if (paneKey && orca.host.has('terminal.focus')) {
      try {
        const res = await orca.host.call('terminal.focus', { terminalId: paneKey })
        focusedTerminal = Boolean(res?.focused)
      } catch {
        focusedTerminal = false
      }
    }
    if (!focusedTerminal && workspaceId) {
      await orca.host.call('workspace.open', { workspaceId })
    }
    return { ok: true, focusedTerminal }
  })

  orca.panels.handle(
    'board.takeoverWorktree',
    async (input: TakeoverWorktreeInput): Promise<TakeoverWorktreeOutput> => {
      const settings = await readSettings(orca)
      const currentSnap = await collectBoardSnapshot(orca, deps)
      const targetBot = currentSnap.bots.find((b) => b.name === input.targetBotName)
      if (!targetBot?.workspaceId) {
        return {
          ok: false,
          command: '',
          worktreeId: input.worktreeId,
          targetBotName: input.targetBotName,
          message: `未找到目标 Bot「${input.targetBotName}」或其主目录工作区`
        }
      }
      const envArg =
        input.environment ||
        targetBot.environment ||
        (settings.environment.includes(',') ? null : settings.environment || null)
      const args = buildTakeoverWorktreeArgs(input.worktreeId, targetBot.workspaceId, envArg)
      const cmdPreview = `orca ${args.join(' ')}`
      const res = await runOrcaCliJson(settings.orcaCliPath, args, runner)
      if (!res.ok) {
        return {
          ok: false,
          command: cmdPreview,
          worktreeId: input.worktreeId,
          targetBotName: input.targetBotName,
          message: `接管 worktree 失败：${res.error}`
        }
      }
      const nextSnap = await refreshAndBroadcast()
      return toStrictJsonValue({
        ok: true,
        command: cmdPreview,
        worktreeId: input.worktreeId,
        targetBotName: input.targetBotName,
        message: `已将工作区接管挂载到 Bot「${input.targetBotName}」`,
        snapshot: nextSnap
      })
    }
  )

  orca.panels.handle(
    'board.takeoverSession',
    async (input: TakeoverSessionInput): Promise<TakeoverSessionOutput> => {
      const settings = await readSettings(orca)
      let adoptedWorktree = false
      let sentHandoff = false
      const notes: string[] = []

      if (input.adoptWorktree && input.targetBotName && input.workspaceId) {
        const currentSnap = await collectBoardSnapshot(orca, deps)
        const targetBot = currentSnap.bots.find((b) => b.name === input.targetBotName)
        if (!targetBot?.workspaceId) {
          return {
            ok: false,
            focusedTerminal: false,
            adoptedWorktree: false,
            sentHandoff: false,
            message: `未找到目标 Bot「${input.targetBotName}」`
          }
        }
        const envArg =
          input.environment ||
          targetBot.environment ||
          (settings.environment.includes(',') ? null : settings.environment || null)
        const args = buildTakeoverWorktreeArgs(input.workspaceId, targetBot.workspaceId, envArg)
        const adoptRes = await runOrcaCliJson(settings.orcaCliPath, args, runner)
        if (!adoptRes.ok) {
          return {
            ok: false,
            focusedTerminal: false,
            adoptedWorktree: false,
            sentHandoff: false,
            message: `接管工作区到「${input.targetBotName}」失败：${adoptRes.error}`
          }
        }
        adoptedWorktree = true
        notes.push(`已将所属工作区接管到「${input.targetBotName}」`)
      }

      if (input.handoffPrompt?.trim() && input.address) {
        const targetBotEnv = input.targetBotName
          ? latestBotRouting.get(input.targetBotName)?.environment ??
            cachedSnapshot?.bots.find((b) => b.name === input.targetBotName)?.environment ??
            null
          : null
        const envArg =
          input.environment ||
          targetBotEnv ||
          (settings.environment.includes(',') ? null : settings.environment || null)
        const sendArgs = buildHandoffSendArgs(input.address, input.handoffPrompt.trim(), envArg)
        const sendRes = await runOrcaCliJson(settings.orcaCliPath, sendArgs, runner)
        if (!sendRes.ok) {
          return {
            ok: false,
            focusedTerminal: false,
            adoptedWorktree,
            sentHandoff: false,
            message: `发送接管提示失败：${sendRes.error}`
          }
        }
        sentHandoff = true
        notes.push('已向会话发送接管提示')
      }

      let focusedTerminal = false
      if (input.paneKey && orca.host.has('terminal.focus')) {
        try {
          const res = await orca.host.call('terminal.focus', { terminalId: input.paneKey })
          focusedTerminal = Boolean(res?.focused)
        } catch {
          focusedTerminal = false
        }
      }
      if (!focusedTerminal && input.workspaceId) {
        try {
          await orca.host.call('workspace.open', { workspaceId: input.workspaceId })
        } catch {
          // ignore open error if already adopted
        }
      }
      notes.push(focusedTerminal ? '已聚焦会话终端' : '已打开对应工作区')

      const nextSnap = await refreshAndBroadcast()
      return toStrictJsonValue({
        ok: true,
        focusedTerminal,
        adoptedWorktree,
        sentHandoff,
        message: notes.join('；'),
        snapshot: nextSnap
      })
    }
  )

  orca.panels.handle(
    'board.takeoverExternalSession',
    async (input: TakeoverExternalSessionInput): Promise<TakeoverExternalSessionOutput> => {
      const settings = await readSettings(orca)
      const currentSnap = await collectBoardSnapshot(orca, deps)
      const picked = pickTargetWorktreeForExternal(currentSnap, {
        cwd: input.cwd,
        targetWorktreeId: input.targetWorktreeId,
        targetBotName: input.targetBotName
      })

      const cwdExists = await pathExists(input.cwd)
      const envArg =
        input.environment || (settings.environment.includes(',') ? null : settings.environment || null)

      let built: { args: string[]; command: string; title: string }
      try {
        built = buildTakeoverExternalArgs({
          sessionId: input.sessionId,
          agentBucket: input.agentBucket,
          cwd: input.cwd,
          targetWorktreeId: picked.worktreeId,
          targetWorktreePath: picked.worktreePath,
          cwdExists,
          environment: envArg
        })
      } catch (err) {
        return {
          ok: false,
          command: '',
          targetWorktreeId: picked.worktreeId,
          message: err instanceof Error ? err.message : String(err)
        }
      }

      let adoptedWorktree = false
      if (
        input.adoptWorktree &&
        picked.isUnassignedWorktree &&
        picked.worktreeId &&
        picked.botHomeId
      ) {
        const adoptArgs = buildTakeoverWorktreeArgs(picked.worktreeId, picked.botHomeId, envArg)
        const adoptRes = await runOrcaCliJson(settings.orcaCliPath, adoptArgs, runner)
        if (adoptRes.ok) adoptedWorktree = true
      }

      const launchRes = await runOrcaCliJson(settings.orcaCliPath, built.args, runner)
      if (!launchRes.ok) {
        return {
          ok: false,
          command: built.command,
          targetWorktreeId: picked.worktreeId,
          adoptedWorktree,
          message: `启动外部会话接管失败：${launchRes.error}`
        }
      }

      // Persist optional category or targetBot assignment so metadata carries over smoothly
      if (input.category || input.targetBotName) {
        await updateSessionMeta(
          {
            sessionKey: input.sessionId.trim(),
            category: input.category ?? undefined,
            assignedBot: input.targetBotName ?? undefined
          },
          deps.sessionMetaPath
        ).catch(() => {})
      }

      const nextSnap = await refreshAndBroadcast()
      return toStrictJsonValue({
        ok: true,
        command: built.command,
        targetWorktreeId: picked.worktreeId,
        adoptedWorktree,
        message: `已在 Orca 中拉起 ${input.agentBucket} 接管终端（${built.title}）${adoptedWorktree && picked.botName ? `，并挂载到 ${picked.botName}` : ''}`,
        snapshot: nextSnap
      })
    }
  )

  orca.panels.handle(
    'board.setSessionCategory',
    async (input: SetSessionCategoryInput): Promise<SetSessionCategoryOutput> => {
      try {
        await updateSessionMeta(input, deps.sessionMetaPath)
        const nextSnap = await refreshAndBroadcast()
        const savedCategory = input.category ?? null
        return toStrictJsonValue({
          ok: true,
          sessionKey: input.sessionKey,
          category: savedCategory,
          message:
            savedCategory === null
              ? '已恢复自动分类'
              : `已更新会话分类为「${input.customCategoryLabel || savedCategory}」`,
          snapshot: nextSnap
        })
      } catch (err) {
        return {
          ok: false,
          sessionKey: input.sessionKey,
          category: input.category ?? null,
          message: `保存分类失败：${err instanceof Error ? err.message : String(err)}`
        }
      }
    }
  )

  const resolveLocalProjectRepos = async (): Promise<LocalProjectRepoRef[]> => {
    if (Array.isArray(deps.skillsProjectRepos)) {
      return deps.skillsProjectRepos
    }
    const now = nowFn()
    if (cachedLocalProjectRepos && now < cachedLocalProjectRepos.expiresAt) {
      return cachedLocalProjectRepos.repos
    }
    const repos: LocalProjectRepoRef[] = []
    const seen = new Set<string>()
    const pushRepo = (name: string | null | undefined, repoPath: string | null | undefined) => {
      if (!repoPath || typeof repoPath !== 'string') return
      const trimmed = repoPath.trim()
      if (!trimmed || seen.has(trimmed)) return
      seen.add(trimmed)
      repos.push({ name: (name && name.trim()) || basename(trimmed) || 'project', path: trimmed })
    }

    try {
      const hostWorkspaces = await loadHostWorkspaces(orca)
      for (const w of hostWorkspaces) {
        if (!w || !w.path) continue
        if (w.hostId && w.hostId !== 'local') continue
        pushRepo(w.repo || w.name, w.path)
      }
    } catch {
      // non-fatal
    }

    try {
      const settings = await readSettings(orca)
      const orcaBin = await resolveOrcaBinary(settings.orcaCliPath)
      const cliEnv = buildCliEnv()
      const { stdout } = await runner(orcaBin, ['repo', 'list', '--json'], {
        timeout: 2000,
        maxBuffer: 2 * 1024 * 1024,
        env: cliEnv
      })
      const parsed = parseJsonSafe(stdout) as {
        result?: { repos?: Array<{ path?: string; displayName?: string; name?: string }> }
        repos?: Array<{ path?: string; displayName?: string; name?: string }>
      } | null
      const list = parsed?.result?.repos ?? parsed?.repos ?? []
      if (Array.isArray(list)) {
        for (const r of list) {
          if (r && typeof r.path === 'string') {
            pushRepo(r.displayName || r.name, r.path)
          }
        }
      }
    } catch {
      // non-fatal: rely on host workspaces
    }

    cachedLocalProjectRepos = { repos, expiresAt: now + 60_000 }
    return repos
  }

  const runRemoteSkillsRefresh = (): Promise<SkillsSnapshot> => {
    if (inFlightRemoteSkills) return inFlightRemoteSkills
    const p = (async () => {
      const prevGpu3 =
        authoritativeRemoteSkills.skills.length > 0 || authoritativeRemoteSkills.fetchedAt !== null
          ? authoritativeRemoteSkills
          : extractCachedGpu3State(cachedSkillsSnapshot)
      const remoteRes = await scanRemoteGpu3Skills({
        hosts: deps.skillsRemoteHosts,
        totalTimeoutMs: deps.skillsRemoteTimeoutMs,
        runner: deps.skillsRemoteRunner,
        now: nowFn
      })
      const finishedAt = nowFn()
      // Always re-scan local skills AFTER SSH completes so newer local edits are never overwritten
      const projectRepos = await resolveLocalProjectRepos()
      const freshLocalScan = scanLocalSkills({
        homeDir: deps.skillsHomeDir,
        botsDir: deps.skillsBotsDir,
        projectRepos
      })
      let nextSnap: SkillsSnapshot
      if (remoteRes.ok) {
        const nextRemoteStatus: SkillsRemoteStatus = {
          host: 'gpu3',
          connectedVia: remoteRes.connectedVia,
          status: 'online',
          fetchedAt: remoteRes.fetchedAt ?? finishedAt,
          lastAttemptAt: finishedAt,
          error: null,
          fromCache: false
        }
        authoritativeRemoteSkills = {
          skills: remoteRes.skills,
          fetchedAt: nextRemoteStatus.fetchedAt,
          connectedVia: remoteRes.connectedVia,
          status: nextRemoteStatus
        }
        nextSnap = buildSkillsSnapshot({
          botSkills: freshLocalScan.botSkills,
          globalSkills: freshLocalScan.globalSkills,
          projectSkills: freshLocalScan.projectSkills,
          bots: freshLocalScan.bots,
          gpu3Skills: remoteRes.skills,
          remote: nextRemoteStatus,
          localScannedAt: freshLocalScan.scannedAt,
          updatedAt: finishedAt
        })
      } else {
        const degradedRemote = buildDegradedRemoteStatus({
          previousFetchedAt: prevGpu3.fetchedAt,
          previousConnectedVia: prevGpu3.connectedVia,
          hasCachedRemoteSkills: prevGpu3.skills.length > 0,
          error: remoteRes.error || 'gpu3 不可达',
          attemptAt: finishedAt
        })
        authoritativeRemoteSkills = {
          skills: prevGpu3.skills,
          fetchedAt: prevGpu3.fetchedAt,
          connectedVia: prevGpu3.connectedVia,
          status: degradedRemote
        }
        nextSnap = buildSkillsSnapshot({
          botSkills: freshLocalScan.botSkills,
          globalSkills: freshLocalScan.globalSkills,
          projectSkills: freshLocalScan.projectSkills,
          bots: freshLocalScan.bots,
          gpu3Skills: prevGpu3.skills,
          remote: degradedRemote,
          localScannedAt: freshLocalScan.scannedAt,
          updatedAt: finishedAt
        })
      }

      const fitted = fitSkillsSnapshotForTransport(nextSnap, MAX_SKILLS_SNAPSHOT_BYTES)
      cachedSkillsSnapshot = fitted
      if (skillsCachePath) {
        writeDiskSkillsSnapshot(skillsCachePath, fitted)
      }
      if (!disposed) {
        safePostSkills(fitted)
      }
      return fitted
    })().finally(() => {
      inFlightRemoteSkills = null
    })
    inFlightRemoteSkills = p
    return p
  }

  orca.panels.handle('skills.get', async (input?: SkillsGetInput): Promise<SkillsSnapshot> => {
    const force = Boolean(input?.force)
    const skipRemote = Boolean(input?.skipRemote)
    const now = nowFn()

    if (!cachedSkillsSnapshot && skillsCachePath) {
      const disk = readDiskSkillsSnapshot(skillsCachePath)
      if (disk) {
        cachedSkillsSnapshot = fitSkillsSnapshotForTransport(
          disk.snapshot,
          MAX_SKILLS_SNAPSHOT_BYTES
        )
      }
    }

    const projectRepos = await resolveLocalProjectRepos()
    const localScan = scanLocalSkills({
      homeDir: deps.skillsHomeDir,
      botsDir: deps.skillsBotsDir,
      projectRepos
    })
    const prevGpu3 =
      authoritativeRemoteSkills.skills.length > 0 || authoritativeRemoteSkills.fetchedAt !== null
        ? authoritativeRemoteSkills
        : extractCachedGpu3State(cachedSkillsSnapshot)
    const prevRemoteStatus = authoritativeRemoteSkills.status ?? cachedSkillsSnapshot?.remote ?? null
    const isRemoteFresh = Boolean(
      !force &&
        prevRemoteStatus &&
        prevRemoteStatus.status === 'online' &&
        prevGpu3.fetchedAt !== null &&
        now - prevGpu3.fetchedAt < SKILLS_REMOTE_TTL_MS
    )

    let immediateRemote: SkillsRemoteStatus
    if (isRemoteFresh && prevRemoteStatus) {
      immediateRemote = {
        ...prevRemoteStatus,
        fromCache: false
      }
    } else if (skipRemote) {
      immediateRemote = prevRemoteStatus
        ? { ...prevRemoteStatus, fromCache: prevGpu3.skills.length > 0 }
        : {
            host: 'gpu3',
            connectedVia: null,
            status: 'offline',
            fetchedAt: null,
            lastAttemptAt: null,
            error: null,
            fromCache: false
          }
    } else if (prevGpu3.skills.length > 0) {
      immediateRemote = {
        host: 'gpu3',
        connectedVia: prevGpu3.connectedVia,
        status: prevRemoteStatus?.status === 'degraded' ? 'degraded' : 'online',
        fetchedAt: prevGpu3.fetchedAt,
        lastAttemptAt: prevRemoteStatus?.lastAttemptAt ?? null,
        error: prevRemoteStatus?.error ?? null,
        fromCache: true
      }
    } else {
      immediateRemote = {
        host: 'gpu3',
        connectedVia: null,
        status: 'pending',
        fetchedAt: null,
        lastAttemptAt: null,
        error: prevRemoteStatus?.error ?? null,
        fromCache: false
      }
    }

    const immediateSnap = fitSkillsSnapshotForTransport(
      buildSkillsSnapshot({
        botSkills: localScan.botSkills,
        globalSkills: localScan.globalSkills,
        projectSkills: localScan.projectSkills,
        bots: localScan.bots,
        gpu3Skills: prevGpu3.skills,
        remote: immediateRemote,
        localScannedAt: localScan.scannedAt,
        updatedAt: now
      }),
      MAX_SKILLS_SNAPSHOT_BYTES
    )
    cachedSkillsSnapshot = immediateSnap
    if (skillsCachePath) {
      writeDiskSkillsSnapshot(skillsCachePath, immediateSnap)
    }

    if (!skipRemote && !isRemoteFresh) {
      // Non-blocking background remote gpu3 scan; posts `skills.updated` when settled
      void runRemoteSkillsRefresh().catch((err) => {
        log(`remote skills refresh failed: ${err instanceof Error ? err.message : String(err)}`)
      })
    }

    return immediateSnap
  })

  orca.panels.handle('skills.open', async (input?: SkillsOpenInput): Promise<SkillsOpenOutput> => {
    const reqPath = typeof input?.path === 'string' ? input.path : ''
    const mode = input?.mode === 'dir' ? 'dir' : 'file'
    const projectRepos = await resolveLocalProjectRepos()
    return openLocalSkillTarget(reqPath, mode, {
      homeDir: deps.skillsHomeDir,
      botsDir: deps.skillsBotsDir,
      projectRepos,
      openRunner: deps.skillsOpenRunner
    })
  })

  orca.commands?.register(OPEN_PANEL_COMMAND_ID, async () => {
    const notifyFocusAll = () => {
      try {
        const hasPendingNeeds = Boolean(
          latestGlobalDag &&
            ((latestGlobalDag.globalNeedsYouItems && latestGlobalDag.globalNeedsYouItems.length > 0) ||
              (latestGlobalDag.stats && latestGlobalDag.stats.needsYou > 0))
        )
        orca.panels?.post?.('panel.focusScope', {
          botName: 'all',
          view: 'dag',
          ...(hasPendingNeeds ? { focusNeedsYou: true } : {})
        })
      } catch {
        // Non-fatal if no panel is currently mounted
      }
    }
    try {
      const settings = await readSettings(orca)
      const orcaBin = await resolveOrcaBinary(settings.orcaCliPath)
      const cliEnv = buildCliEnv()
      for (const pluginKey of ['aprilvkuo.bot-projects-board', 'local.bot-projects-board']) {
        try {
          const { stdout } = await runner(
            orcaBin,
            ['plugin', 'open', pluginKey, '--panel', 'bot-projects-board', '--json'],
            { timeout: 4000, maxBuffer: 2 * 1024 * 1024, env: cliEnv }
          )
          const parsed = parseJsonSafe(stdout)
          if (parsed && parsed.ok !== false) {
            notifyFocusAll()
            log(`openPanel succeeded via CLI (${pluginKey})`)
            return '已打开机器人任务拓扑工坊面板'
          }
        } catch {
          // Try next pluginKey or fall back to built-in sidebar toggle
        }
      }
      if (typeof orca.host?.call === 'function' && (!orca.host.has || orca.host.has('commands.run'))) {
        await orca.host.call('commands.run', { action: 'sidebar.right.toggle' })
        notifyFocusAll()
        log('openPanel fell back to commands.run(sidebar.right.toggle)')
        return '已切换右侧看板边栏（Bot 项目看板）'
      }
      return '请在 Orca 右侧边栏打开 Bot 项目看板'
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err)
      log(`openPanel failed: ${msg}`)
      return `打开看板面板失败：${msg}`
    }
  })

  const onWorkspaceChanged = () => {
    scheduleBroadcast()
  }

  orca.events.on('workspace.created', onWorkspaceChanged)
  orca.events.on('workspace.removed', onWorkspaceChanged)
  orca.events.on('workspace.changed', onWorkspaceChanged)
  orca.settings.onDidChange((change) => {
    if (change && typeof change.key === 'string' && change.key.startsWith('wallpaper')) {
      return
    }
    scheduleBroadcast()
    void refreshStatusBar(false)
  })

  if (!deps.disableStatusBarPolling) {
    const initialDelay = deps.statusBarInitialDelayMs ?? 150
    if (initialDelay <= 0) {
      void refreshStatusBar(false)
    } else {
      initialStatusBarTimer = setTimeout(() => {
        initialStatusBarTimer = null
        if (!disposed) void refreshStatusBar(false)
      }, initialDelay)
      initialStatusBarTimer.unref?.()
    }
    const defaultPollMs = deps.statusBarPollMs ?? DEFAULT_STATUS_BAR_POLL_SECONDS * 1000
    configureStatusBarInterval(defaultPollMs)
  }

  activeWorkerCleanup = () => {
    disposed = true
    if (refreshTimer) {
      clearTimeout(refreshTimer)
      refreshTimer = null
    }
    if (initialStatusBarTimer) {
      clearTimeout(initialStatusBarTimer)
      initialStatusBarTimer = null
    }
    if (statusBarTimer) {
      clearInterval(statusBarTimer)
      statusBarTimer = null
    }
    activeStatusBarPollMs = 0
  }
}
