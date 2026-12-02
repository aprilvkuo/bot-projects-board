// Worker for Bot Projects Board: combines Orca host workspace.list with `orca worktree ps --json`
// so the right-sidebar panel shows each bot and the exact projects/worktrees attached under it.
import { execFile } from 'node:child_process'
import { promisify } from 'node:util'
import type { OrcaWorkerApi } from 'orca/worker'
import type { BoardSnapshot, BoardWorktree, BotGroup, WorkspaceState } from './protocol'

const execFileAsync = promisify(execFile)

interface CliWorktreeRow {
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
  unread?: boolean
  lastActivityAt?: number | null
  parent?: {
    selector?: string | null
    address?: { worktree?: string | null } | null
  } | null
  workspaceLineage?: {
    parentWorkspaceKey?: string | null
  } | null
}

interface HostWorkspaceRow {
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

function sortWorktrees(items: BoardWorktree[]): BoardWorktree[] {
  return [...items].sort((a, b) => {
    const repoCmp = a.repo.localeCompare(b.repo)
    if (repoCmp !== 0) return repoCmp
    return a.name.localeCompare(b.name)
  })
}

export function buildSnapshotFromCliRows(
  rows: CliWorktreeRow[],
  hostById: Map<string, HostWorkspaceRow>,
  showUnassigned: boolean,
  note: string | null = null
): BoardSnapshot {
  const botsByName = new Map<string, BotGroup>()
  const botNameByHomeId = new Map<string, string>()

  // Pass 1: collect all bot homes (including bots that have 0 attached projects).
  for (const row of rows) {
    if (!row.botHome) continue
    const botName = (row.bot || row.displayName || '').trim()
    if (!botName) continue
    const id = row.worktreeId || null
    const hostRow = id ? hostById.get(id) : undefined
    const status = hostRow?.status?.state ?? normalizeState(row.status)
    const lastActivityAt = hostRow?.status?.lastActivityAt ?? row.lastActivityAt ?? null

    if (id) botNameByHomeId.set(id, botName)
    if (!botsByName.has(botName)) {
      botsByName.set(botName, {
        name: botName,
        workspaceId: id,
        hostId: row.hostId || hostRow?.hostId || 'local',
        status,
        lastActivityAt,
        projects: []
      })
    }
  }

  const unassigned: BoardWorktree[] = []

  // Pass 2: assign non-botHome worktrees to their owning bot or unassigned.
  for (const row of rows) {
    if (row.botHome) continue
    const id = row.worktreeId || row.path || row.displayName || ''
    if (!id) continue
    const hostRow = hostById.get(id)
    const item: BoardWorktree = {
      id,
      name: row.displayName || hostRow?.name || id,
      repo: row.repo || hostRow?.project || 'Workspace',
      branch: normalizeBranch(row.branch ?? hostRow?.branch),
      path: row.path || hostRow?.path || '',
      hostId: row.hostId || hostRow?.hostId || 'local',
      kind: row.workspaceKind === 'folder-workspace' ? 'folder' : 'worktree',
      status: hostRow?.status?.state ?? normalizeState(row.status),
      unread: Boolean(hostRow?.status?.unread ?? row.unread),
      lastActivityAt: hostRow?.status?.lastActivityAt ?? row.lastActivityAt ?? null
    }

    const parentKey =
      row.parent?.selector ||
      row.parent?.address?.worktree ||
      row.workspaceLineage?.parentWorkspaceKey ||
      null
    const ownerBot = (row.bot && row.bot.trim()) || (parentKey ? botNameByHomeId.get(parentKey) : undefined)

    if (ownerBot) {
      let group = botsByName.get(ownerBot)
      if (!group) {
        group = {
          name: ownerBot,
          workspaceId: parentKey,
          hostId: item.hostId,
          status: 'unknown',
          lastActivityAt: item.lastActivityAt,
          projects: []
        }
        botsByName.set(ownerBot, group)
      }
      group.projects.push(item)
    } else {
      unassigned.push(item)
    }
  }

  const bots = [...botsByName.values()]
    .map((group) => ({ ...group, projects: sortWorktrees(group.projects) }))
    .sort((a, b) => {
      if (b.projects.length !== a.projects.length) return b.projects.length - a.projects.length
      return a.name.localeCompare(b.name)
    })

  return {
    bots,
    unassigned: sortWorktrees(unassigned),
    showUnassigned,
    source: 'cli+host',
    note,
    updatedAt: Date.now()
  }
}

function buildSnapshotFromHostOnly(
  hostRows: HostWorkspaceRow[],
  showUnassigned: boolean,
  note: string
): BoardSnapshot {
  const bots: BotGroup[] = []
  const unassigned: BoardWorktree[] = []

  for (const row of hostRows) {
    const isBotHome =
      row.kind === 'folder' &&
      (row.project === 'Bots' || row.path.includes('/.orca/bots/') || row.path.includes('\\.orca\\bots\\'))
    if (isBotHome) {
      bots.push({
        name: row.name,
        workspaceId: row.id,
        hostId: row.hostId || 'local',
        status: row.status?.state ?? 'unknown',
        lastActivityAt: row.status?.lastActivityAt ?? null,
        projects: []
      })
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
        lastActivityAt: row.status?.lastActivityAt ?? null
      })
    }
  }

  bots.sort((a, b) => a.name.localeCompare(b.name))
  return {
    bots,
    unassigned: sortWorktrees(unassigned),
    showUnassigned,
    source: 'host-only',
    note,
    updatedAt: Date.now()
  }
}

async function readSettings(orca: OrcaWorkerApi): Promise<{
  showUnassigned: boolean
  environment: string
  orcaCliPath: string
}> {
  try {
    const [showUnassigned, environment, orcaCliPath] = await Promise.all([
      orca.settings.get('showUnassigned'),
      orca.settings.get('environment'),
      orca.settings.get('orcaCliPath')
    ])
    return {
      showUnassigned: typeof showUnassigned === 'boolean' ? showUnassigned : true,
      environment: typeof environment === 'string' ? environment.trim() : '',
      orcaCliPath: typeof orcaCliPath === 'string' ? orcaCliPath.trim() : ''
    }
  } catch {
    return { showUnassigned: true, environment: '', orcaCliPath: '' }
  }
}

async function loadHostWorkspaces(orca: OrcaWorkerApi): Promise<HostWorkspaceRow[]> {
  try {
    const res = await orca.host.call('workspace.list', { includeStatus: true })
    return Array.isArray(res?.workspaces) ? (res.workspaces as HostWorkspaceRow[]) : []
  } catch {
    return []
  }
}

async function queryCliWorktrees(
  cliPath: string,
  environment: string
): Promise<{ rows: CliWorktreeRow[] } | { error: string }> {
  const bin = cliPath || process.env.ORCA_CLI_COMMAND || 'orca'
  const args = ['worktree', 'ps', '--json', '--limit', '200']
  if (environment) {
    args.push('--environment', environment)
  }
  try {
    const { stdout } = await execFileAsync(bin, args, {
      timeout: 10000,
      maxBuffer: 4 * 1024 * 1024
    })
    const parsed = JSON.parse(stdout) as {
      ok?: boolean
      result?: { worktrees?: CliWorktreeRow[] }
      error?: { message?: string }
    }
    if (parsed.ok === false) {
      return { error: parsed.error?.message || 'orca worktree ps returned an error' }
    }
    return { rows: Array.isArray(parsed.result?.worktrees) ? parsed.result.worktrees : [] }
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err)
    return { error: message }
  }
}

export async function collectBoardSnapshot(orca: OrcaWorkerApi): Promise<BoardSnapshot> {
  const settings = await readSettings(orca)
  const hostRows = await loadHostWorkspaces(orca)
  const hostById = new Map<string, HostWorkspaceRow>(hostRows.map((w) => [w.id, w]))

  const cliResult = await queryCliWorktrees(settings.orcaCliPath, settings.environment)
  if ('rows' in cliResult) {
    return buildSnapshotFromCliRows(cliResult.rows, hostById, settings.showUnassigned)
  }

  return buildSnapshotFromHostOnly(
    hostRows,
    settings.showUnassigned,
    `未能通过 orca CLI 读取 Bot 归属（可在插件设置里填写 Orca CLI 路径）：${cliResult.error}`
  )
}

export default function activate(orca: OrcaWorkerApi): void {
  let refreshTimer: ReturnType<typeof setTimeout> | null = null

  const scheduleBroadcast = () => {
    if (refreshTimer) clearTimeout(refreshTimer)
    refreshTimer = setTimeout(() => {
      refreshTimer = null
      void collectBoardSnapshot(orca).then((snapshot) => {
        orca.panels.post('board.updated', snapshot)
      })
    }, 350)
  }

  orca.panels.handle('board.get', async () => collectBoardSnapshot(orca))

  orca.panels.handle('board.open', async ({ workspaceId }) => {
    await orca.host.call('workspace.open', { workspaceId })
    return { ok: true }
  })

  orca.events.on('workspace.created', scheduleBroadcast)
  orca.events.on('workspace.removed', scheduleBroadcast)
  orca.events.on('workspace.changed', scheduleBroadcast)
  orca.settings.onDidChange(() => scheduleBroadcast())
}
