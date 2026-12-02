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
export type BoardTone = 'neutral' | 'accent' | 'success' | 'warning' | 'danger'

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
  orcaSessionId: string | null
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
  byBucket: Record<AgentBucket, number>
}

export interface SessionAnalysisRecord {
  bot: string | null
  repo: string
  worktree: string
  worktreeId: string
  path: string
  branch: string | null
  isBotHome: boolean
  agentType: string
  agentBucket: AgentBucket
  orcaSessionId: string | null
  address: string | null
  paneKey: string | null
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

export interface BotGroup {
  name: string
  workspaceId: string | null
  path: string | null
  hostId: string
  status: WorkspaceState
  lastActivityAt: number | null
  projects: BoardWorktree[]
  homeSessions: BoardAgentSession[]
  sessionStats: SessionStats
  config: BotBoardConfig | null
}

export interface BoardSnapshot {
  bots: BotGroup[]
  unassigned: BoardWorktree[]
  sessions: BoardAgentSession[]
  sessionStats: SessionStats
  activeBotName: string | null
  focusedWorkspaceId: string | null
  showUnassigned: boolean
  source: 'cli+host' | 'host-only'
  note: string | null
  updatedAt: number
}

declare module 'orca' {
  interface PluginRequests {
    /** Reads the current bot -> attached projects/worktrees -> agent sessions tree and active bot context. */
    'board.get': { output: BoardSnapshot }
    /** Focuses or opens a workspace/worktree in Orca. */
    'board.open': { input: { workspaceId: string }; output: { ok: boolean } }
    /** Focuses a specific agent session terminal when supported, falling back to opening its workspace. */
    'board.focusSession': {
      input: { workspaceId: string; paneKey?: string | null }
      output: { ok: boolean; focusedTerminal: boolean }
    }
  }
  interface PluginPanelEvents {
    /** Posted to every open panel when workspaces, focus, or settings change. */
    'board.updated': BoardSnapshot
  }
}
