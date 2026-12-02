// Right-sidebar panel showing each Orca bot and the projects/worktrees attached under it.
import {
  atom,
  Badge,
  Button,
  Collapsible,
  derived,
  EmptyState,
  Heading,
  IconButton,
  Input,
  List,
  ListItem,
  plugin,
  read,
  RelativeTime,
  Row,
  Separator,
  set,
  Spinner,
  Stack,
  Text,
  type PanelContext
} from 'orca'
import type { BoardSnapshot, BoardWorktree, BotGroup, WorkspaceState } from './protocol'

const snapshot = atom<BoardSnapshot | null>(null)
const loading = atom(false)
const errorText = atom<string | null>(null)
const query = atom('query', '', { persist: 'plugin' })

function statusLabel(state: WorkspaceState): string {
  switch (state) {
    case 'working':
      return '运行中'
    case 'permission':
      return '待确认'
    case 'active':
      return '活跃'
    case 'done':
      return '已完成'
    case 'inactive':
      return '空闲'
    default:
      return '未知'
  }
}

function statusTone(state: WorkspaceState): 'accent' | 'warning' | 'success' | 'neutral' {
  switch (state) {
    case 'working':
      return 'accent'
    case 'permission':
      return 'warning'
    case 'active':
    case 'done':
      return 'success'
    default:
      return 'neutral'
  }
}

function matchesFilter(needle: string, text: string | null | undefined): boolean {
  if (!needle) return true
  return (text || '').toLowerCase().includes(needle)
}

function filterWorktrees(items: BoardWorktree[], needle: string): BoardWorktree[] {
  if (!needle) return items
  return items.filter(
    (w) =>
      matchesFilter(needle, w.name) ||
      matchesFilter(needle, w.repo) ||
      matchesFilter(needle, w.branch) ||
      matchesFilter(needle, w.hostId)
  )
}

const filteredBots = derived<BotGroup[]>(() => {
  const data = read(snapshot)
  if (!data) return []
  const needle = read(query).trim().toLowerCase()
  if (!needle) return data.bots
  const out: BotGroup[] = []
  for (const bot of data.bots) {
    if (matchesFilter(needle, bot.name)) {
      out.push(bot)
      continue
    }
    const matching = filterWorktrees(bot.projects, needle)
    if (matching.length > 0) {
      out.push({ ...bot, projects: matching })
    }
  }
  return out
})

const filteredUnassigned = derived<BoardWorktree[]>(() => {
  const data = read(snapshot)
  if (!data || !data.showUnassigned) return []
  return filterWorktrees(data.unassigned, read(query).trim().toLowerCase())
})

async function refresh(): Promise<void> {
  set(loading, true)
  set(errorText, null)
  try {
    const next = await plugin.request('board.get')
    set(snapshot, next)
  } catch (err) {
    set(errorText, err instanceof Error ? err.message : String(err))
  } finally {
    set(loading, false)
  }
}

async function openWorkspace(workspaceId: string | null): Promise<void> {
  if (!workspaceId) return
  try {
    await plugin.request('board.open', { workspaceId })
  } catch (err) {
    set(errorText, err instanceof Error ? err.message : String(err))
  }
}

export function setup(ctx: PanelContext): void {
  ctx.subscriptions.push(
    plugin.on('board.updated', (next) => {
      set(snapshot, next)
      set(errorText, null)
    })
  )
  void refresh()
}

function worktreeDescription(item: BoardWorktree): string {
  const parts = [item.repo]
  if (item.branch) parts.push(item.branch)
  parts.push(statusLabel(item.status))
  if (item.hostId && item.hostId !== 'local') parts.push(item.hostId)
  return parts.join(' · ')
}

export default function Panel() {
  const data = read(snapshot)
  const isLoading = read(loading)
  const err = read(errorText)
  const search = read(query)
  const bots = read(filteredBots)
  const unassigned = read(filteredUnassigned)

  const totalAttached = data ? data.bots.reduce((sum, b) => sum + b.projects.length, 0) : 0

  return (
    <Stack gap="md">
      <Row justify="between" align="center">
        <Row gap="xs" align="center">
          <Heading level={2}>Bot 项目看板</Heading>
          {data && <Badge tone="accent">{data.bots.length} Bot · {totalAttached} 项目</Badge>}
        </Row>
        <IconButton
          icon="refresh"
          label="刷新看板"
          tooltip="刷新 Bot 与项目列表"
          variant="ghost"
          size="sm"
          disabled={isLoading}
          onPress={refresh}
        />
      </Row>

      <Input
        label="筛选"
        labelHidden
        type="search"
        value={search}
        placeholder="筛选 Bot、项目或分支..."
        onChange={(value) => set(query, value)}
      />

      {err && <Text tone="danger" size="xs">加载失败：{err}</Text>}
      {data?.note && <Text tone="warning" size="xs">{data.note}</Text>}

      {!data && isLoading ? (
        <Row gap="xs" align="center">
          <Spinner label="正在读取 Bot 项目列表" />
          <Text muted size="sm">正在读取 Bot 与项目...</Text>
        </Row>
      ) : null}

      {data && bots.length === 0 && unassigned.length === 0 ? (
        <EmptyState
          icon="bot"
          title={search ? '没有匹配的项目或 Bot' : '未发现 Bot'}
          description={search ? '试试清空筛选关键词。' : '创建 Bot 或挂载 git worktree 后点击刷新。'}
        />
      ) : null}

      {bots.map((bot) => (
        <Collapsible
          title={`${bot.name} (${bot.projects.length})`}
          description={`${statusLabel(bot.status)}${bot.hostId && bot.hostId !== 'local' ? ` · ${bot.hostId}` : ''}`}
          defaultOpen
        >
          <Stack gap="xs">
            <Row justify="between" align="center">
              <Badge tone={statusTone(bot.status)}>{statusLabel(bot.status)}</Badge>
              {bot.workspaceId ? (
                <Button
                  size="xs"
                  variant="ghost"
                  icon="open-external"
                  onPress={() => openWorkspace(bot.workspaceId)}
                >
                  打开 Bot
                </Button>
              ) : null}
            </Row>

            {bot.projects.length === 0 ? (
              <Text muted size="xs">暂未挂载项目 worktree</Text>
            ) : (
              <List label={`${bot.name} 名下项目`}>
                {bot.projects.map((item) => (
                  <ListItem
                    title={item.name}
                    description={worktreeDescription(item)}
                    icon={item.kind === 'folder' ? 'folder' : 'branch'}
                    onPress={() => openWorkspace(item.id)}
                  />
                ))}
              </List>
            )}
          </Stack>
        </Collapsible>
      ))}

      {data?.showUnassigned && unassigned.length > 0 ? (
        <>
          <Separator />
          <Collapsible
            title={`未归属 Bot 的工作区 (${unassigned.length})`}
            defaultOpen={bots.length === 0}
          >
            <List label="未归属工作区">
              {unassigned.map((item) => (
                <ListItem
                  title={item.name}
                  description={worktreeDescription(item)}
                  icon={item.kind === 'folder' ? 'folder' : 'branch'}
                  onPress={() => openWorkspace(item.id)}
                />
              ))}
            </List>
          </Collapsible>
        </>
      ) : null}

      {data ? (
        <Row justify="between" align="center">
          <Text muted size="xs">
            更新于 <RelativeTime at={data.updatedAt} />
          </Text>
          <Text muted size="xs">
            {data.source === 'cli+host' ? 'CLI + Host' : 'Host'}
          </Text>
        </Row>
      ) : null}
    </Stack>
  )
}
