// The panel <-> worker contract, declared once: src/panel.tsx and src/worker.ts both read it.
export type WorkspaceState = 'working' | 'permission' | 'done' | 'active' | 'inactive' | 'unknown'
export type AgentSessionState =
  | 'working'
  | 'permission'
  | 'done'
  | 'idle'
  | 'active'
  | 'inactive'
  | 'unknown'
export type AgentBucket = 'agy' | 'claude' | 'codex' | 'other'
export type ExternalAgentBucket = 'agy' | 'claude' | 'codex'
export type SessionSource = 'orca' | 'external'
export type CategorySource = 'auto' | 'manual'
export type BoardTone = 'neutral' | 'accent' | 'success' | 'warning' | 'danger'

export type BuiltinSessionCategoryId =
  | 'dev'
  | 'debug'
  | 'review'
  | 'research'
  | 'ops'
  | 'inbox'
  | 'archive'

export interface SessionCategoryDef {
  id: string
  label: string
  tone: BoardTone
  builtin?: boolean
}

export interface SessionUserMeta {
  category?: string | null
  tags?: string[]
  note?: string | null
  assignedBot?: string | null
  updatedAt: number
}

export interface BotBoardMetric {
  label: string
  value: string
  tone?: BoardTone
}

export interface BotBoardItem {
  title: string
  description?: string
  url?: string
  workspaceId?: string
  icon?: 'link' | 'folder' | 'branch' | 'terminal' | 'file' | 'bot' | 'rocket' | 'activity' | 'star'
}

export interface BotBoardSection {
  title: string
  description?: string
  items: BotBoardItem[]
}

export interface BotBoardConfig {
  title?: string
  subtitle?: string
  showProjects?: boolean
  metrics?: BotBoardMetric[]
  sections?: BotBoardSection[]
}

export interface BoardAgentSession {
  id: string
  source: SessionSource
  orcaSessionId: string | null
  externalSessionId: string | null
  address: string | null
  paneKey: string | null
  parentPaneKey: string | null
  agentType: string
  agentBucket: AgentBucket
  agentLabel: string
  state: AgentSessionState
  interrupted: boolean
  title: string
  prompt: string | null
  lastAssistantMessage: string | null
  toolName: string | null
  stateStartedAt: number | null
  updatedAt: number | null
  subagentCount: number
  children: BoardAgentSession[]
  // Classification & user metadata
  category: string
  categorySource: CategorySource
  tags: string[]
  note: string | null
  assignedBot: string | null
  // Takeover / external discovery context
  resumeCommand: string | null
  cwd: string | null
  matchedWorktreeId: string | null
  matchedRepo: string | null
  matchedBotName: string | null
  // Parent workspace / bot context
  botName: string | null
  worktreeId: string
  worktreeName: string
  repo: string
  branch: string | null
  path: string
  isBotHome: boolean
}

export interface SessionStats {
  total: number
  working: number
  subagents: number
  orca: number
  external: number
  byBucket: Record<AgentBucket, number>
  byCategory: Record<string, number>
}

export interface SessionAnalysisRecord {
  source: SessionSource
  category: string
  categorySource: CategorySource
  tags: string[]
  note: string | null
  assignedBot: string | null
  sessionId: string
  orcaSessionId: string | null
  externalSessionId: string | null
  bot: string | null
  botName: string | null
  repo: string
  matchedRepo: string | null
  matchedWorktreeId: string | null
  worktree: string
  worktreeId: string
  cwd: string | null
  path: string
  branch: string | null
  isBotHome: boolean
  agentType: string
  agentBucket: AgentBucket
  address: string | null
  paneKey: string | null
  takeoverCommand: string | null
  state: AgentSessionState
  interrupted: boolean
  title: string
  toolName: string | null
  subagentCount: number
  stateStartedAt: number | null
  updatedAt: number | null
  prompt: string | null
  lastAssistantMessage: string | null
  children?: SessionAnalysisRecord[]
}

export interface BoardWorktree {
  id: string
  name: string
  repo: string
  branch: string | null
  path: string
  hostId: string
  kind: 'worktree' | 'folder'
  status: WorkspaceState
  unread: boolean
  lastActivityAt: number | null
  sessions: BoardAgentSession[]
}

export interface WorkerStats {
  active: number
  waiting?: number
  finished: number
  total: number
}

export type WorkerLifecycleBucket = 'running' | 'waiting' | 'completed' | 'failed'

export interface BoardWorkerItem {
  id: string
  dispatchId: string
  taskId: string | null
  botName: string
  rawBotName: string
  environment?: string | null
  hostLabel?: string | null
  title: string
  shortTitle: string
  rawState: string
  status: WorkerLifecycleBucket
  agent: string | null
  model: string | null
  agentDisplay: string | null
  itemNumber: number | null
  itemTitle: string | null
  itemStatus: DagNodeStatus | null
  chatId: string | null
  sourceTitle: string | null
  terminalId: string | null
  terminalState: string | null
  liveness: string | null
  workspaceId: string | null
  workspaceName: string | null
  repo: string | null
  branch: string | null
  pr: string | null
  startedAt: number | null
  endedAt: number | null
  reportSubject: string | null
}

export interface BotConcurrencySummary {
  runningWorkers: number
  waitingWorkers: number
  activeChats: number
  totalConcurrency: number
  dedupedOverlapCount: number
}

export interface ConcurrencySummary {
  runningWorkers: number
  waitingWorkers: number
  completedWorkers: number
  failedWorkers: number
  totalWorkers: number
  activeChats: number
  totalConcurrency: number
  dedupedOverlapCount: number
  formula: string
  byBot: Record<string, BotConcurrencySummary>
  globalRunningWorkers?: number
  globalWaitingWorkers?: number
  globalActiveChats?: number
  globalTotalConcurrency?: number
}

export type LiveTopologyNodeKind = 'bot' | 'item' | 'worker' | 'chat'

export interface LiveTopologyNode {
  id: string
  kind: LiveTopologyNodeKind
  column: 0 | 1 | 2
  botName: string
  hostLabel?: string | null
  title: string
  subtitle?: string | null
  status: string
  badge?: string | null
  priority?: ItemPriority | null
  itemNumber?: number | null
  dispatchId?: string | null
  terminalId?: string | null
  workspaceId?: string | null
  chatId?: string | null
  agentDisplay?: string | null
  startedAt?: number | null
  runningWorkers?: number
  activeChats?: number
  totalConcurrency?: number
}

export interface LiveTopologyEdge {
  id: string
  from: string
  to: string
  kind: 'owns' | 'depends' | 'executes' | 'chat'
  label?: string | null
}

export interface LiveExecutionTopology {
  nodes: LiveTopologyNode[]
  edges: LiveTopologyEdge[]
  summary: {
    activeBots: number
    runningItems: number
    runningWorkers: number
    waitingWorkers: number
    activeChats: number
    totalConcurrency: number
    itemDependencyEdges: number
  }
}

export type ActiveChatState = 'working' | 'blocked' | 'waiting'

export interface ActiveChatSummary {
  botId: string
  workspaceId: string
  sessionId: string | null
  terminalId: string | null
  title: string
  agent: string | null
  state: ActiveChatState
  stateStartedAt: number | null
  environment?: string | null
  hostLabel?: string | null
}

export interface BotChatStats {
  running: number
  items: ActiveChatSummary[]
}

export interface ChatStats {
  running: number
  items: ActiveChatSummary[]
  globalRunning?: number
  globalItems?: ActiveChatSummary[]
  byBot?: Record<string, BotChatStats>
}

export interface BotGroup {
  name: string
  workspaceId: string | null
  path: string | null
  hostId: string
  environment?: string | null
  hostLabel?: string | null
  status: WorkspaceState
  lastActivityAt: number | null
  projects: BoardWorktree[]
  homeSessions: BoardAgentSession[]
  sessionStats: SessionStats
  workerStats?: WorkerStats
  chatStats?: BotChatStats
  concurrency?: BotConcurrencySummary
  needsYouCount?: number
  config: BotBoardConfig | null
}

export interface BoardSnapshot {
  bots: BotGroup[]
  unassigned: BoardWorktree[]
  sessions: BoardAgentSession[]
  sessionStats: SessionStats
  workerStats?: WorkerStats
  workers?: BoardWorkerItem[]
  chatStats?: ChatStats
  concurrency?: ConcurrencySummary
  needsYouItems?: DagNode[]
  hosts?: DagHostInfo[]
  categories: SessionCategoryDef[]
  externalDiscoveryEnabled: boolean
  externalSessionCount: number
  activeBotName: string | null
  focusedWorkspaceId: string | null
  showUnassigned: boolean
  source: 'cli+host' | 'host-only'
  note: string | null
  updatedAt: number
}

export interface TakeoverWorktreeInput {
  worktreeId: string
  targetBotName: string
  environment?: string | null
}

export interface TakeoverWorktreeOutput {
  ok: boolean
  command: string
  worktreeId: string
  targetBotName: string
  message: string
  snapshot?: BoardSnapshot
}

export interface TakeoverSessionInput {
  workspaceId: string
  paneKey?: string | null
  address?: string | null
  targetBotName?: string | null
  adoptWorktree?: boolean
  handoffPrompt?: string | null
  environment?: string | null
}

export interface TakeoverSessionOutput {
  ok: boolean
  focusedTerminal: boolean
  adoptedWorktree: boolean
  sentHandoff: boolean
  message: string
  snapshot?: BoardSnapshot
}

export interface TakeoverExternalSessionInput {
  sessionId: string
  agentBucket: ExternalAgentBucket
  cwd?: string | null
  targetWorktreeId?: string | null
  targetBotName?: string | null
  adoptWorktree?: boolean
  category?: string | null
  environment?: string | null
}

export interface TakeoverExternalSessionOutput {
  ok: boolean
  command: string
  targetWorktreeId: string | null
  adoptedWorktree?: boolean
  message: string
  snapshot?: BoardSnapshot
}

export interface SetSessionCategoryInput {
  sessionKey: string
  category?: string | null
  tags?: string[]
  note?: string | null
  assignedBot?: string | null
  customCategoryLabel?: string | null
  customCategoryTone?: BoardTone | null
}

export interface SetSessionCategoryOutput {
  ok: boolean
  sessionKey: string
  category: string | null
  message: string
  snapshot?: BoardSnapshot
}

// ---------------------------------------------------------------------------
// Bot DAG Command Deck (机器人任务拓扑工坊) protocol types
// ---------------------------------------------------------------------------

export type DagRawItemStatus =
  | 'in_progress'
  | 'planned'
  | 'needs_you'
  | 'waiting'
  | 'done'
  | 'cancelled'
  | 'unknown'

export type DagNodeStatus =
  | 'working'
  | 'ready'
  | 'blocked'
  | 'needs_you'
  | 'waiting'
  | 'done'
  | 'cancelled'

export interface DagLinkedWorker {
  id: string | null
  dispatchId: string
  title: string
  agent: string | null
  state: string
  startedAt: number | null
  pr: string | null
  sourceTitle: string | null
}

export interface DagItemComment {
  id: string
  at: number | null
  text: string
}

export interface DagQuestionReply {
  label: string
  detail?: string | null
  recommended?: boolean
}

export interface DagQuestionDecision {
  question: string
  replies: DagQuestionReply[]
  multi?: boolean
}

export interface DagLinearIssue {
  key: string
  url: string
}

export type ItemPriority = 'P0' | 'P1' | 'P2' | 'P3'

export type DueUrgency = 'overdue' | 'today' | 'urgent' | 'normal'

export interface DagDueInfo {
  /** Normalized local calendar date `YYYY-MM-DD`. */
  date: string
  /** Compact month-day label `MM-DD` (e.g. `12-14`). */
  shortDate: string
  /** Signed days relative to local today (`<0` overdue, `0` today, `1..7` urgent, `>7` normal). */
  daysRemaining: number
  /** Urgency tier for countdown styling & filtering. */
  urgency: DueUrgency
  /** Compact Chinese countdown badge label (e.g. `逾期 2 天`, `今天截止`, `剩 6 天 · 12-14`). */
  label: string
}

export type AutoWakeHorizon = 'imminent' | 'scheduled' | 'none'

export interface DagAutoWakeInfo {
  /** True when backed by an enabled Orca automation or a verified scheduled wake time. */
  enabled: boolean
  /** ISO-8601 timestamp of the next scheduled wake, when known. */
  nextRunAt?: string
  /** Epoch milliseconds of next scheduled wake for deterministic sorting. */
  nextRunAtMs?: number
  /** Compact Chinese display badge label (e.g. `⏰ 今晚 21:15 自动启动`, `⏰ 12-15 10:30 自动启动`, `⚠️ 未设自动唤醒`). */
  label: string
  /** Horizon classification: `imminent` (<=24h), `scheduled` (>24h), `none` (unscheduled/orphan wait). */
  horizon: AutoWakeHorizon
  /** Matched Orca automation UUID (when linked to an enabled automation). */
  automationId?: string
  /** Matched Orca automation human-readable name. */
  automationName?: string
  /** How this auto-wake status was resolved. */
  source?: 'automation-id' | 'automation-item' | 'note-time' | 'none'
}

export type PlanningSortMode = 'priority' | 'due' | 'recent'
export type PlanningGroupBy = 'project' | 'bot'
export type PlanningProjectSource = 'project' | 'track' | 'bot' | 'ungrouped'

export interface PlanningProjectSummary {
  /** Normalized lowercase group key used for stable UI toggles. */
  key: string
  /** Display label (e.g. `rsi`, `rsi2`, `board`, `egg`, `未分组`). */
  label: string
  /** How this group was derived. */
  source: PlanningProjectSource
  /** Completed (`done`) item count in this group. */
  done: number
  /** Total non-cancelled items (`done + open`) counted toward completion rate. */
  total: number
  /** Active (non-terminal) item count in this group. */
  open: number
  /** Completion percentage 0..100 (`Math.round(done / total * 100)`). */
  completionPct: number
  /** Active item counts by operational state. */
  inProgress: number
  needsYou: number
  blocked: number
  waiting: number
  ready: number
  /** Active items with `daysRemaining <= 7` (overdue, today, or due within 7 days). */
  overdueOrUrgent: number
  /** Highest priority among active items (omitted when none). */
  topPriority?: ItemPriority
  /** Earliest due date among active items (omitted when none). */
  nextDue?: DagDueInfo
}

export interface DagHostInfo {
  /** CLI `--environment` selector (`'local'` for this machine, or paired server selector). */
  id: string
  /** Friendly display label (e.g. `'本机'` or `'egg的Mac mini'`). */
  label: string
  /** True when this host is a paired remote Orca server. */
  isRemote: boolean
  /** False when the host was reported unreachable or failed during the latest collect pass. */
  reachable: boolean
  /** Number of discovered bots on this host. */
  botCount: number
}

export interface DagNode {
  number: number
  uid: string
  botName: string
  environment?: string | null
  hostLabel?: string | null
  title: string
  shortTitle: string
  description: string | null
  doneMeans: string | null
  rawStatus: DagRawItemStatus
  dagStatus: DagNodeStatus
  chatId?: string | null
  chatTitle: string | null
  chatKind: string | null
  waitNote: string | null
  /** Resolved auto-wake schedule metadata for `waiting` items (omitted for non-waiting items). */
  autoWake?: DagAutoWakeInfo
  questionText: string | null
  questionGist?: string | null
  questionDecisions?: DagQuestionDecision[]
  closeNote: string | null
  linearIssue?: DagLinearIssue
  /** Normalized Project / Track grouping label (explicit `project:` / `track:` / title prefix / owning Bot fallback). */
  project?: string
  /** Source of `project` classification. */
  projectSource?: PlanningProjectSource
  /** Explicit track tag if present (`track: rsi`, `[P0 · rsi]`, etc.). */
  track?: string
  /** Normalized priority (`P0`–`P3`), omitted when unspecified. */
  priority?: ItemPriority
  /** Parsed due date & countdown metadata, omitted when unspecified. */
  due?: DagDueInfo
  dependsOn: number[]
  activeBlockers: number[]
  dependents: number[]
  cycleDependsOn: number[]
  layer: number
  laneIndex: number
  componentId: number
  isInChain: boolean
  workers: DagLinkedWorker[]
  activeWorkers: DagLinkedWorker[]
  comments: DagItemComment[]
  createdAt: number | null
  updatedAt: number | null
  closedAt: number | null
}

export interface DagEdge {
  id: string
  from: number
  to: number
  state: 'active' | 'blocked' | 'done' | 'cycle'
  isCycle: boolean
}

export interface DagStats {
  totalOpen: number
  totalAll: number
  working: number
  ready: number
  blocked: number
  needsYou: number
  globalNeedsYou?: number
  waiting: number
  /** Waiting items backed by an enabled auto-wake timer (`horizon !== 'none'`). */
  waitingScheduled?: number
  /** Waiting items with no active auto-wake timer (`horizon === 'none'`, needs attention). */
  waitingUnscheduled?: number
  done: number
  cancelled: number
  activeWorkers: number
  waitingWorkers?: number
  finishedWorkers: number
  totalWorkers: number
  globalActiveWorkers: number
  globalWaitingWorkers?: number
  globalFinishedWorkers: number
  globalTotalWorkers: number
  runningChats?: number
  globalRunningChats?: number
  totalConcurrency?: number
  globalTotalConcurrency?: number
  linearLinkedCount?: number
  overdueOrUrgent?: number
  p0Count?: number
  edgeCount: number
  cycleEdgeCount: number
}

export interface DagBotSummary {
  name: string
  rawName?: string | null
  botId?: string | null
  environment?: string | null
  hostLabel?: string | null
  openCount: number
  doneCount: number
  workingCount: number
  needsYouCount?: number
  activeWorkerCount: number
  waitingWorkerCount?: number
  finishedWorkerCount: number
  totalWorkerCount: number
  runningChatCount?: number
  concurrencyCount?: number
}

export interface DagSnapshot {
  selectedBot: string
  selectedHost?: string
  activeBotName: string | null
  hosts?: DagHostInfo[]
  bots: DagBotSummary[]
  nodes: DagNode[]
  edges: DagEdge[]
  /** Pre-computed Project/Track progress summaries (including Done items in completion rate). */
  projects?: PlanningProjectSummary[]
  /** Pre-computed Bot progress summaries (including Done items in completion rate). */
  botProjects?: PlanningProjectSummary[]
  globalNeedsYouItems?: DagNode[]
  workers?: BoardWorkerItem[]
  chatStats?: ChatStats
  concurrency?: ConcurrencySummary
  liveTopology?: LiveExecutionTopology
  /** Whether closed/done historical items were fetched (`--all`) when building this snapshot. */
  includesClosed?: boolean
  stats: DagStats
  note: string | null
  updatedAt: number
}

export interface DagGetInput {
  botName?: string | null
  environment?: string | null
  force?: boolean
  /** When true, fetches historical closed/done items via `--all`. Defaults to false (open items only). */
  showDone?: boolean
}

export interface DagOpenItemInput {
  botName: string
  environment?: string | null
  chatId?: string | null
  itemNumber?: number | null
  workspaceId?: string | null
  terminalId?: string | null
}

export interface DagOpenItemOutput {
  ok: boolean
  openedChat: boolean
  openedWorkspace: boolean
  resolvedChatId?: string | null
  fallbackUsed?: boolean
  message: string
}

export interface WorkerOpenInput {
  dispatchId: string
  botName?: string | null
  environment?: string | null
  terminalId?: string | null
  workspaceId?: string | null
  itemNumber?: number | null
  chatId?: string | null
}

export interface WorkerOpenOutput {
  ok: boolean
  focusedTerminal: boolean
  openedChat: boolean
  openedWorkspace: boolean
  fallbackUsed: boolean
  message: string
}


export type SkillScope = 'bot' | 'global' | 'project' | 'gpu3'

export interface SkillItem {
  id: string
  name: string
  description: string
  scope: SkillScope
  botName?: string | null
  botDirName?: string | null
  projectName?: string | null
  canonicalPath: string
  dirPath: string
  mirrors: string[]
  mirrorPaths?: string[]
  alsoOnGpu3?: boolean
  gpu3Only?: boolean
  sharedWithLocalScopes?: string[]
  remoteCommand?: string | null
}

export interface SkillsBotSummary {
  botName: string
  botDirName: string
  count: number
}

export type SkillsRemoteHealth = 'online' | 'degraded' | 'offline' | 'pending'

export interface SkillsRemoteStatus {
  host: string
  connectedVia?: string | null
  status: SkillsRemoteHealth
  fetchedAt: number | null
  lastAttemptAt: number | null
  error: string | null
  fromCache: boolean
}

export interface SkillsCounts {
  /** Deduplicated cross-machine unique count (bot + global + project + gpu3Only). */
  total: number
  /** Sum of deduplicated entries across all 4 scopes (bot + global + project + gpu3). */
  scopeTotal: number
  bot: number
  global: number
  project: number
  gpu3: number
  gpu3Only: number
}

export interface SkillsSnapshot {
  version: 1
  updatedAt: number
  localScannedAt: number
  bots: SkillsBotSummary[]
  skills: SkillItem[]
  counts: SkillsCounts
  remote: SkillsRemoteStatus
  note: string | null
}

export interface SkillsGetInput {
  force?: boolean
  skipRemote?: boolean
}

export interface SkillsOpenInput {
  path: string
  mode: 'file' | 'dir'
}

export interface SkillsOpenOutput {
  ok: boolean
  message: string
  resolvedPath?: string | null
}

export interface PanelFocusScopeEvent {
  botName: string
  view?: 'dag' | 'workers' | 'planning' | 'board'
  focusNeedsYou?: boolean
}

declare module 'orca' {
  interface PluginRequests {
    /** Reads the current bot -> attached projects/worktrees -> agent sessions (Orca + external) tree and categories. */
    'board.get': { output: BoardSnapshot }
    /** Reads Orca items and active workers to build the interactive Bot DAG Command Deck snapshot. */
    'dag.get': { input?: DagGetInput; output: DagSnapshot }
    /** Opens the owning Bot workspace and focuses the item's chat tab in Orca. */
    'dag.openItem': { input: DagOpenItemInput; output: DagOpenItemOutput }
    /** Focuses a live Worker terminal/session or falls back to its owning Bot item/chat/workspace. */
    'worker.open': { input: WorkerOpenInput; output: WorkerOpenOutput }
    /** Focuses or opens a workspace/worktree in Orca. */
    'board.open': { input: { workspaceId: string }; output: { ok: boolean } }
    /** Focuses a specific agent session terminal when supported, falling back to opening its workspace. */
    'board.focusSession': {
      input: { workspaceId: string; paneKey?: string | null }
      output: { ok: boolean; focusedTerminal: boolean }
    }
    /** Mounts an unassigned or other-bot worktree under a target Bot via `orca worktree set`. */
    'board.takeoverWorktree': {
      input: TakeoverWorktreeInput
      output: TakeoverWorktreeOutput
    }
    /** Focuses an Orca-managed session and optionally adopts its worktree or sends a handoff prompt. */
    'board.takeoverSession': {
      input: TakeoverSessionInput
      output: TakeoverSessionOutput
    }
    /** Launches an external agy/claude/codex resume session inside an Orca worktree terminal. */
    'board.takeoverExternalSession': {
      input: TakeoverExternalSessionInput
      output: TakeoverExternalSessionOutput
    }
    /** Persists a manual category, tags, note, or bot assignment for a session (null resets category to auto). */
    'board.setSessionCategory': {
      input: SetSessionCategoryInput
      output: SetSessionCategoryOutput
    }
    /** Reads deduplicated local (bot/global/project) + non-blocking cached remote gpu3 skills snapshot. */
    'skills.get': { input?: SkillsGetInput; output: SkillsSnapshot }
    /** Safely opens an allowlisted local SKILL.md file or its parent directory in the OS handler. */
    'skills.open': { input: SkillsOpenInput; output: SkillsOpenOutput }
  }
  interface PluginPanelEvents {
    /** Posted to every open panel when workspaces, focus, categories, or settings change. */
    'board.updated': BoardSnapshot
    /** Posted to open panels when bot items / workers DAG state refreshes. */
    'dag.updated': DagSnapshot
    /** Posted when openPanel command activates the panel so it switches to the requested Bot scope (default 'all'). */
    'panel.focusScope': PanelFocusScopeEvent
    /** Posted to open panels when background remote gpu3 skills refresh settles. */
    'skills.updated': SkillsSnapshot
  }
}
