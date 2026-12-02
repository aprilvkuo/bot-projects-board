// Right-sidebar panel: auto-follows the active Orca bot and renders per-bot custom dashboards,
// with a second tab for an All Bots overview.
import {
  atom,
  Badge,
  Button,
  Card,
  Collapsible,
  derived,
  EmptyState,
  Heading,
  IconButton,
  Input,
  List,
  ListItem,
  on,
  plugin,
  read,
  RelativeTime,
  Row,
  Select,
  Separator,
  set,
  shell,
  Spinner,
  Stack,
  Tab,
  Tabs,
  Text,
  type PanelContext
} from 'orca'
import type { BoardSnapshot, BoardWorktree, BotBoardItem, BotGroup, WorkspaceState } from './protocol'

const snapshot = atom<BoardSnapshot | null>(null)
const loading = atom(false)
const errorText = atom<string | null>(null)
const activeTab = atom<'current' | 'all'>('tab', 'current', { persist: 'plugin' })
const manualBot = atom<string>('manualBot', '', { persist: 'plugin' })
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

const selectedBot = derived<BotGroup | null>(() => {
  const data = read(snapshot)
  if (!data || data.bots.length === 0) return null
  // Prefer the focused bot from Orca context automatically.
  if (data.activeBotName) {
    const matched = data.bots.find((b) => b.name === data.activeBotName)
    if (matched) return matched
  }
  const picked = read(manualBot)
  if (picked) {
    const matched = data.bots.find((b) => b.name === picked)
    if (matched) return matched
  }
  return data.bots[0]
})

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
    if (next.activeBotName) {
      set(manualBot, next.activeBotName)
    }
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

async function triggerCustomItem(item: BotBoardItem): Promise<void> {
  if (item.workspaceId) {
    await openWorkspace(item.workspaceId)
    return
  }
  if (item.url) {
    try {
      await shell.openExternal(item.url)
    } catch (err) {
      set(errorText, err instanceof Error ? err.message : String(err))
    }
  }
}

export function setup(ctx: PanelContext): void {
  ctx.subscriptions.push(
    plugin.on('board.updated', (next) => {
      set(snapshot, next)
      if (next.activeBotName) {
        set(manualBot, next.activeBotName)
      }
      set(errorText, null)
    })
  )
  ctx.subscriptions.push(
    on('workspace.changed', () => {
      void refresh()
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

function renderSingleBotView(data: BoardSnapshot, bot: BotGroup) {
  const cfg = bot.config
  const isAutoFollowed = data.activeBotName === bot.name
  const showProjects = cfg?.showProjects !== false

  return (
    <Stack gap="md">
      {data.bots.length > 1 ? (
        <Select
          label="切换 Bot 看板"
          value={bot.name}
          options={data.bots.map((b) => ({
            value: b.name,
            label: `${b.name} (${b.projects.length})${data.activeBotName === b.name ? ' · 当前' : ''}`
          }))}
          onChange={(value) => set(manualBot, value)}
        />
      ) : null}

      <Card
        title={cfg?.title || bot.name}
        description={
          cfg?.subtitle ||
          `${statusLabel(bot.status)}${bot.hostId && bot.hostId !== 'local' ? ` · ${bot.hostId}` : ''}`
        }
      >
        <Stack gap="sm">
          <Row justify="between" align="center" wrap>
            <Row gap="xs" align="center" wrap>
              <Badge tone={statusTone(bot.status)}>{statusLabel(bot.status)}</Badge>
              <Badge tone="neutral">{bot.projects.length} 个项目</Badge>
              {isAutoFollowed ? <Badge tone="accent">自动跟随中</Badge> : null}
            </Row>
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

          {cfg?.metrics && cfg.metrics.length > 0 ? (
            <Row gap="xs" wrap>
              {cfg.metrics.map((m) => (
                <Badge tone={m.tone || 'neutral'}>
                  {m.label}: {m.value}
                </Badge>
              ))}
            </Row>
          ) : null}
        </Stack>
      </Card>

      {showProjects ? (
        <Stack gap="xs">
          <Heading level={3}>名下项目 ({bot.projects.length})</Heading>
          {bot.projects.length === 0 ? (
            <EmptyState
              icon="branch"
              title="暂未挂载项目 worktree"
              description="在聊天里告诉该 Bot 挂入 git worktree，或用 orca worktree set --parent-worktree 关联。"
            />
          ) : (
            <List label={`${bot.name} 名下项目`}>
              {bot.projects.map((item) => (
                <ListItem
                  title={item.name}
                  description={worktreeDescription(item)}
                  icon={item.kind === 'folder' ? 'folder' : 'branch'}
                  current={data.focusedWorkspaceId === item.id}
                  onPress={() => openWorkspace(item.id)}
                />
              ))}
            </List>
          )}
        </Stack>
      ) : null}

      {cfg?.sections && cfg.sections.length > 0
        ? cfg.sections.map((section) => (
            <Collapsible title={section.title} description={section.description} defaultOpen>
              <List label={section.title}>
                {section.items.map((item) => (
                  <ListItem
                    title={item.title}
                    description={item.description || item.url}
                    icon={item.icon || (item.url ? 'link' : 'star')}
                    onPress={item.url || item.workspaceId ? () => triggerCustomItem(item) : undefined}
                  />
                ))}
              </List>
            </Collapsible>
          ))
        : null}
    </Stack>
  )
}

function renderAllBotsView(data: BoardSnapshot, bots: BotGroup[], unassigned: BoardWorktree[]) {
  const search = read(query)

  return (
    <Stack gap="md">
      <Input
        label="筛选"
        labelHidden
        type="search"
        value={search}
        placeholder="筛选 Bot、项目或分支..."
        onChange={(value) => set(query, value)}
      />

      {bots.length === 0 && unassigned.length === 0 ? (
        <EmptyState
          icon="bot"
          title={search ? '没有匹配的项目或 Bot' : '未发现 Bot'}
          description={search ? '试试清空筛选关键词。' : '创建 Bot 或挂载 git worktree 后点击刷新。'}
        />
      ) : null}

      {bots.map((bot) => (
        <Collapsible
          title={`${bot.config?.title || bot.name} (${bot.projects.length})`}
          description={`${statusLabel(bot.status)}${data.activeBotName === bot.name ? ' · 当前' : ''}`}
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
                    current={data.focusedWorkspaceId === item.id}
                    onPress={() => openWorkspace(item.id)}
                  />
                ))}
              </List>
            )}
          </Stack>
        </Collapsible>
      ))}

      {data.showUnassigned && unassigned.length > 0 ? (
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
                  current={data.focusedWorkspaceId === item.id}
                  onPress={() => openWorkspace(item.id)}
                />
              ))}
            </List>
          </Collapsible>
        </>
      ) : null}
    </Stack>
  )
}

export default function Panel() {
  const data = read(snapshot)
  const isLoading = read(loading)
  const err = read(errorText)
  const tab = read(activeTab)
  const currentBot = read(selectedBot)
  const bots = read(filteredBots)
  const unassigned = read(filteredUnassigned)

  const totalAttached = data ? data.bots.reduce((sum, b) => sum + b.projects.length, 0) : 0

  return (
    <Stack gap="md">
      <Row justify="between" align="center">
        <Row gap="xs" align="center">
          <Heading level={2}>Bot 项目看板</Heading>
          {data ? (
            <Badge tone="accent">
              {data.bots.length} Bot · {totalAttached} 项目
            </Badge>
          ) : null}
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

      {err ? (
        <Text tone="danger" size="xs">
          加载失败：{err}
        </Text>
      ) : null}
      {data?.note ? (
        <Text tone="warning" size="xs">
          {data.note}
        </Text>
      ) : null}

      {!data && isLoading ? (
        <Row gap="xs" align="center">
          <Spinner label="正在读取 Bot 项目列表" />
          <Text muted size="sm">
            正在读取 Bot 与项目...
          </Text>
        </Row>
      ) : null}

      {data ? (
        <Tabs
          label="看板模式"
          value={tab}
          onChange={(value) => set(activeTab, value === 'all' ? 'all' : 'current')}
        >
          <Tab value="current" label="当前 Bot" icon="bot">
            {currentBot ? (
              renderSingleBotView(data, currentBot)
            ) : (
              <EmptyState
                icon="bot"
                title="未发现 Bot"
                description="创建 Bot 后即可在此自动切换对应看板。"
              />
            )}
          </Tab>
          <Tab value="all" label="全部 Bot" icon="layers">
            {renderAllBotsView(data, bots, unassigned)}
          </Tab>
        </Tabs>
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
