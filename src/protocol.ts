// The panel <-> worker contract, declared once: src/panel.tsx and src/worker.ts both read it.
export type WorkspaceState = 'working' | 'permission' | 'done' | 'active' | 'inactive' | 'unknown'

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
  hostId: string
  status: WorkspaceState
  lastActivityAt: number | null
  projects: BoardWorktree[]
}

export interface BoardSnapshot {
  bots: BotGroup[]
  unassigned: BoardWorktree[]
  showUnassigned: boolean
  source: 'cli+host' | 'host-only'
  note: string | null
  updatedAt: number
}

declare module 'orca' {
  interface PluginRequests {
    /** Reads the current bot -> attached projects/worktrees tree. */
    'board.get': { output: BoardSnapshot }
    /** Focuses or opens a workspace/worktree in Orca. */
    'board.open': { input: { workspaceId: string }; output: { ok: boolean } }
  }
  interface PluginPanelEvents {
    /** Posted to every open panel when workspaces or settings change. */
    'board.updated': BoardSnapshot
  }
}
