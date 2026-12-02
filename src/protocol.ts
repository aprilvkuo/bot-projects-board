// The panel <-> worker contract, declared once: src/panel.tsx and src/worker.ts both read it.
export type WorkspaceState = 'working' | 'permission' | 'done' | 'active' | 'inactive' | 'unknown'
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
}

export interface BotGroup {
  name: string
  workspaceId: string | null
  path: string | null
  hostId: string
  status: WorkspaceState
  lastActivityAt: number | null
  projects: BoardWorktree[]
  config: BotBoardConfig | null
}

export interface BoardSnapshot {
  bots: BotGroup[]
  unassigned: BoardWorktree[]
  activeBotName: string | null
  focusedWorkspaceId: string | null
  showUnassigned: boolean
  source: 'cli+host' | 'host-only'
  note: string | null
  updatedAt: number
}

declare module 'orca' {
  interface PluginRequests {
    /** Reads the current bot -> attached projects/worktrees tree and active bot context. */
    'board.get': { output: BoardSnapshot }
    /** Focuses or opens a workspace/worktree in Orca. */
    'board.open': { input: { workspaceId: string }; output: { ok: boolean } }
  }
  interface PluginPanelEvents {
    /** Posted to every open panel when workspaces, focus, or settings change. */
    'board.updated': BoardSnapshot
  }
}
