// Right-sidebar panel: auto-follows the active Orca bot, displays mounted projects/worktrees
// and launched Agent Sessions (agy/claude/codex), plus a Sessions Analysis tab and All Bots overview.
import {
  atom,
  Badge,
  Button,
  Card,
  Code,
  CodeView,
  Collapsible,
  derived,
  EmptyState,
  files,
  Heading,
  IconButton,
  Input,
  KeyValue,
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
import type {
  AgentBucket,
  AgentSessionState,
  BoardAgentSession,
  BoardSnapshot,
  BoardTone,
  BoardWorktree,
  BotBoardItem,
  BotGroup,
  SessionAnalysisRecord,
  SessionStats,
  WorkspaceState
} from './protocol'

type PanelTab = 'current' | 'sessions' | 'all'
type SessionScope = 'current' | 'all'
type AgentFilter = 'all' | AgentBucket
type StateFilter = 'all' | 'working' | 'done'

const snapshot = atom<BoardSnapshot | null>(null)
const loading = atom(false)
const errorText = atom<string | null>(null)
const activeTab = atom<PanelTab>('tab', 'current', { persist: 'plugin' })
const manualBot = atom<string>('manualBot', '', { persist: 'plugin' })
const query = atom('query', '', { persist: 'plugin' })
const sessionScope = atom<SessionScope>('sessionScope', 'current', { persist: 'plugin' })
const sessionQuery = atom('sessionQuery', '', { persist: 'plugin' })
const sessionAgentFilter = atom<AgentFilter>('sessionAgentFilter', 'all', { persist: 'plugin' })
const sessionStateFilter = atom<StateFilter>('sessionStateFilter', 'all', { persist: 'plugin' })
const inspectedSessionKey = atom<string | null>(null)
const showBulkJson = atom(false)
const exportNotice = atom<string | null>(null)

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

export function sessionStateLabel(state: AgentSessionState): string {
  switch (state) {
    case 'working':
      return '运行中'
    case 'permission':
      return '待确认'
    case 'active':
      return '活跃'
    case 'done':
      return '已完成'
    case 'idle':
    case 'inactive':
      return '空闲'
    default:
      return '未知'
  }
}

export function sessionStateTone(state: AgentSessionState): BoardTone {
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

export function agentBucketTone(bucket: AgentBucket): BoardTone {
  switch (bucket) {
    case 'agy':
      return 'accent'
    case 'claude':
      return 'warning'
    case 'codex':
      return 'success'
    default:
      return 'neutral'
  }
}

export function agentBucketLabel(bucket: AgentBucket): string {
  switch (bucket) {
    case 'agy':
      return 'agy'
    case 'claude':
      return 'claude'
    case 'codex':
      return 'codex'
    default:
      return '其他'
  }
}

export function shortSessionId(session: BoardAgentSession): string {
  const raw = session.orcaSessionId || session.id
  if (!raw) return '-'
  return raw.length > 8 ? raw.slice(0, 8) : raw
}

function sessionCompositeKey(session: BoardAgentSession): string {
  return `${session.worktreeId}::${session.id}`
}

function truncateText(text: string | null | undefined, maxLen: number): string | null {
  if (!text) return null
  const oneLine = text.replace(/\s+/g, ' ').trim()
  if (!oneLine) return null
  if (oneLine.length <= maxLen) return oneLine
  return `${oneLine.slice(0, Math.max(1, maxLen - 1)).trimEnd()}…`
}

function matchesFilter(needle: string, text: string | null | undefined): boolean {
  if (!needle) return true
  return (text || '').toLowerCase().includes(needle)
}

function matchesSessionText(session: BoardAgentSession, needle: string): boolean {
  if (!needle) return true
  if (
    matchesFilter(needle, session.id) ||
    matchesFilter(needle, session.orcaSessionId) ||
    matchesFilter(needle, session.address) ||
    matchesFilter(needle, session.paneKey) ||
    matchesFilter(needle, session.title) ||
    matchesFilter(needle, session.prompt) ||
    matchesFilter(needle, session.lastAssistantMessage) ||
    matchesFilter(needle, session.toolName) ||
    matchesFilter(needle, session.agentType) ||
    matchesFilter(needle, session.agentLabel) ||
    matchesFilter(needle, session.agentBucket) ||
    matchesFilter(needle, session.botName) ||
    matchesFilter(needle, session.repo) ||
    matchesFilter(needle, session.worktreeName) ||
    matchesFilter(needle, session.branch) ||
    matchesFilter(needle, session.path)
  ) {
    return true
  }
  return session.children.some((child) => matchesSessionText(child, needle))
}

export function matchesSessionFilter(
  session: BoardAgentSession,
  opts: { bucket: AgentFilter; stateFilter: StateFilter; query: string }
): boolean {
  if (opts.bucket !== 'all' && session.agentBucket !== opts.bucket) {
    return false
  }
  if (opts.stateFilter === 'working') {
    if (
      session.state !== 'working' &&
      session.state !== 'permission' &&
      session.state !== 'active'
    ) {
      return false
    }
  } else if (opts.stateFilter === 'done') {
    if (
      session.state !== 'done' &&
      session.state !== 'idle' &&
      session.state !== 'inactive'
    ) {
      return false
    }
  }
  const needle = opts.query.trim().toLowerCase()
  if (!needle) return true
  return matchesSessionText(session, needle)
}

export function summarizeSessions(sessions: BoardAgentSession[]): SessionStats {
  const stats: SessionStats = {
    total: 0,
    working: 0,
    subagents: 0,
    byBucket: { agy: 0, claude: 0, codex: 0, other: 0 }
  }
  for (const s of sessions) {
    stats.total += 1
    if (s.state === 'working' || s.state === 'permission') {
      stats.working += 1
    }
    stats.subagents += s.subagentCount
    stats.byBucket[s.agentBucket] += 1
  }
  return stats
}

export function buildSessionAnalysisRecord(session: BoardAgentSession): SessionAnalysisRecord {
  const record: SessionAnalysisRecord = {
    bot: session.botName,
    repo: session.repo,
    worktree: session.worktreeName,
    worktreeId: session.worktreeId,
    path: session.path,
    branch: session.branch,
    isBotHome: session.isBotHome,
    agentType: session.agentType,
    agentBucket: session.agentBucket,
    orcaSessionId: session.orcaSessionId,
    address: session.address,
    paneKey: session.paneKey,
    state: session.state,
    interrupted: session.interrupted,
    title: session.title,
    toolName: session.toolName,
    subagentCount: session.subagentCount,
    stateStartedAt: session.stateStartedAt,
    updatedAt: session.updatedAt,
    prompt: session.prompt,
    lastAssistantMessage: session.lastAssistantMessage
  }
  if (session.children.length > 0) {
    record.children = session.children.map((child) => buildSessionAnalysisRecord(child))
  }
  return record
}

export function buildSessionsAnalysisPayload(
  sessions: BoardAgentSession[],
  scopeLabel: string
): {
  exportedAt: string
  scope: string
  count: number
  stats: SessionStats
  sessions: SessionAnalysisRecord[]
} {
  return {
    exportedAt: new Date().toISOString(),
    scope: scopeLabel,
    count: sessions.length,
    stats: summarizeSessions(sessions),
    sessions: sessions.map((s) => buildSessionAnalysisRecord(s))
  }
}

function filterWorktrees(items: BoardWorktree[], needle: string): BoardWorktree[] {
  if (!needle) return items
  return items.filter(
    (w) =>
      matchesFilter(needle, w.name) ||
      matchesFilter(needle, w.repo) ||
      matchesFilter(needle, w.branch) ||
      matchesFilter(needle, w.hostId) ||
      w.sessions.some((s) => matchesSessionText(s, needle))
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
    if (
      matchesFilter(needle, bot.name) ||
      bot.homeSessions.some((s) => matchesSessionText(s, needle))
    ) {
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

const scopedSessions = derived<BoardAgentSession[]>(() => {
  const data = read(snapshot)
  if (!data) return []
  const scope = read(sessionScope)
  const current = read(selectedBot)
  if (scope === 'current' && current) {
    return data.sessions.filter((s) => s.botName === current.name)
  }
  if (!data.showUnassigned) {
    return data.sessions.filter((s) => s.botName !== null)
  }
  return data.sessions
})

const filteredSessions = derived<BoardAgentSession[]>(() => {
  const base = read(scopedSessions)
  const bucket = read(sessionAgentFilter)
  const stateFilter = read(sessionStateFilter)
  const q = read(sessionQuery)
  return base.filter((s) => matchesSessionFilter(s, { bucket, stateFilter, query: q }))
})

const inspectedSession = derived<BoardAgentSession | null>(() => {
  const key = read(inspectedSessionKey)
  if (!key) return null
  const data = read(snapshot)
  if (!data) return null
  return data.sessions.find((s) => sessionCompositeKey(s) === key) ?? null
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

async function focusSession(session: BoardAgentSession): Promise<void> {
  try {
    await plugin.request('board.focusSession', {
      workspaceId: session.worktreeId,
      paneKey: session.paneKey
    })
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

async function exportSessionsJson(
  sessions: BoardAgentSession[],
  scopeLabel: string
): Promise<void> {
  set(exportNotice, null)
  try {
    const payload = buildSessionsAnalysisPayload(sessions, scopeLabel)
    const slug = scopeLabel.replace(/[^a-zA-Z0-9_-]+/g, '-').replace(/^-|-$/g, '') || 'all'
    const res = await files.saveAs({
      suggestedName: `orca-sessions-${slug}.json`,
      mimeType: 'application/json',
      data: JSON.stringify(payload, null, 2)
    })
    set(
      exportNotice,
      res.status === 'saved'
        ? `已导出 ${sessions.length} 条会话分析数据 (JSON)`
        : '已取消导出'
    )
  } catch (err) {
    set(
      exportNotice,
      `导出失败：${err instanceof Error ? err.message : String(err)}`
    )
  }
}

async function exportSingleSessionJson(session: BoardAgentSession): Promise<void> {
  set(exportNotice, null)
  try {
    const record = buildSessionAnalysisRecord(session)
    const res = await files.saveAs({
      suggestedName: `orca-session-${shortSessionId(session)}.json`,
      mimeType: 'application/json',
      data: JSON.stringify(record, null, 2)
    })
    set(
      exportNotice,
      res.status === 'saved'
        ? `已导出会话 ${shortSessionId(session)} 元数据`
        : '已取消导出'
    )
  } catch (err) {
    set(
      exportNotice,
      `导出失败：${err instanceof Error ? err.message : String(err)}`
    )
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
  if (item.sessions.length > 0) parts.push(`${item.sessions.length} 会话`)
  if (item.hostId && item.hostId !== 'local') parts.push(item.hostId)
  return parts.join(' · ')
}

function formatSessionDescription(session: BoardAgentSession, includeContext: boolean): string {
  const parts: string[] = []
  if (includeContext) {
    const scopePrefix = session.botName ? `${session.botName} / ` : '未归属 / '
    const target = session.isBotHome
      ? 'Bot 主目录'
      : session.repo && session.repo !== session.worktreeName
        ? `${session.repo} (${session.worktreeName})`
        : session.worktreeName
    parts.push(`${scopePrefix}${target}`)
  }
  parts.push(sessionStateLabel(session.state))
  if (session.interrupted) parts.push('已中断')
  if (session.toolName) parts.push(`工具: ${session.toolName}`)
  if (session.subagentCount > 0) parts.push(`+${session.subagentCount} 子代理`)
  parts.push(`#${shortSessionId(session)}`)
  const promptPreview = truncateText(session.prompt, 64)
  if (promptPreview && promptPreview !== session.title) {
    parts.push(promptPreview)
  }
  return parts.join(' · ')
}

function formatBucketBreakdown(stats: SessionStats): string {
  const parts: string[] = []
  if (stats.byBucket.agy > 0) parts.push(`agy ${stats.byBucket.agy}`)
  if (stats.byBucket.claude > 0) parts.push(`claude ${stats.byBucket.claude}`)
  if (stats.byBucket.codex > 0) parts.push(`codex ${stats.byBucket.codex}`)
  if (stats.byBucket.other > 0) parts.push(`其他 ${stats.byBucket.other}`)
  return parts.join(' · ')
}

function renderBucketBadges(stats: SessionStats) {
  const buckets: AgentBucket[] = ['agy', 'claude', 'codex', 'other']
  const nonZero = buckets.filter((b) => stats.byBucket[b] > 0)
  if (nonZero.length === 0 && stats.subagents === 0) return null

  return (
    <Row gap="xs" align="center" wrap>
      {nonZero.map((bucket) => (
        <Badge tone={agentBucketTone(bucket)}>
          {agentBucketLabel(bucket)}: {stats.byBucket[bucket]}
        </Badge>
      ))}
      {stats.subagents > 0 ? <Badge tone="neutral">子代理: {stats.subagents}</Badge> : null}
    </Row>
  )
}

function renderSessionItem(
  session: BoardAgentSession,
  opts: {
    includeContext: boolean
    current?: boolean
    onPress: () => void | Promise<void>
  }
) {
  return (
    <ListItem
      title={`[${session.agentLabel}] ${session.title}`}
      description={formatSessionDescription(session, opts.includeContext)}
      icon="agent"
      current={opts.current}
      onPress={opts.onPress}
    >
      <Row gap="xs" align="center" wrap>
        <Badge tone={agentBucketTone(session.agentBucket)}>{session.agentLabel}</Badge>
        <Badge tone={sessionStateTone(session.state)}>{sessionStateLabel(session.state)}</Badge>
        {session.toolName ? <Badge tone="neutral">{session.toolName}</Badge> : null}
        {session.subagentCount > 0 ? (
          <Badge tone="neutral">+{session.subagentCount} 子代理</Badge>
        ) : null}
        <Code>{shortSessionId(session)}</Code>
        {session.updatedAt !== null ? (
          <RelativeTime at={session.updatedAt} format="short" muted />
        ) : null}
      </Row>
    </ListItem>
  )
}

function renderSessionInspector(session: BoardAgentSession) {
  const analysisJson = JSON.stringify(buildSessionAnalysisRecord(session), null, 2)
  const kvItems: { label: string; value: string | number | boolean | null; tone?: BoardTone; code?: boolean }[] = [
    { label: 'Bot', value: session.botName || '未归属' },
    { label: '位置', value: session.isBotHome ? 'Bot 主目录' : `${session.repo} / ${session.worktreeName}` },
    { label: 'Agent', value: `${session.agentLabel} (${session.agentType})`, tone: agentBucketTone(session.agentBucket) },
    { label: '状态', value: `${sessionStateLabel(session.state)}${session.interrupted ? ' (已中断)' : ''}`, tone: sessionStateTone(session.state) },
    { label: 'Session ID', value: session.orcaSessionId || session.id, code: true },
    { label: 'Path', value: session.path || '-', code: true },
    { label: 'Branch', value: session.branch || '-', code: true },
    { label: 'Tool', value: session.toolName || '-' },
    { label: '子代理数', value: session.subagentCount },
    {
      label: '更新时间',
      value: session.updatedAt ? new Date(session.updatedAt).toISOString() : '-',
      code: true
    }
  ]

  return (
    <Card
      title={`会话详情 · ${session.title}`}
      description={`${session.agentLabel} · ${sessionStateLabel(session.state)} · #${shortSessionId(session)}`}
    >
      <Stack gap="sm">
        <Row justify="between" align="center" wrap>
          <Row gap="xs" align="center" wrap>
            <Button
              size="xs"
              variant="solid"
              tone="accent"
              icon="open-external"
              onPress={() => focusSession(session)}
            >
              跳转会话/工作区
            </Button>
            <Button
              size="xs"
              variant="outline"
              icon="download"
              onPress={() => exportSingleSessionJson(session)}
            >
              导出此会话 JSON
            </Button>
          </Row>
          <IconButton
            icon="close"
            label="关闭会话详情"
            variant="ghost"
            size="xs"
            onPress={() => set(inspectedSessionKey, null)}
          />
        </Row>

        <KeyValue label="会话元数据" items={kvItems} />

        {session.prompt ? (
          <Stack gap="xs">
            <Text size="xs" weight="semibold">
              Prompt
            </Text>
            <Text size="xs" muted>
              {truncateText(session.prompt, 400)}
            </Text>
          </Stack>
        ) : null}

        {session.lastAssistantMessage ? (
          <Stack gap="xs">
            <Text size="xs" weight="semibold">
              最近回复摘要
            </Text>
            <Text size="xs" muted>
              {truncateText(session.lastAssistantMessage, 400)}
            </Text>
          </Stack>
        ) : null}

        {session.children.length > 0 ? (
          <Collapsible title={`子代理会话 (${session.subagentCount})`} defaultOpen>
            <List label="子代理会话">
              {session.children.map((child) =>
                renderSessionItem(child, {
                  includeContext: false,
                  onPress: () => focusSession(child)
                })
              )}
            </List>
          </Collapsible>
        ) : null}

        <CodeView
          code={analysisJson}
          language="json"
          label="结构化分析元数据 (JSON)"
          wrap
          maxHeight="md"
        />
      </Stack>
    </Card>
  )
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
            label: `${b.name} (${b.projects.length} 项目 · ${b.sessionStats.total} 会话)${data.activeBotName === b.name ? ' · 当前' : ''}`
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
              <Badge tone="neutral">{bot.sessionStats.total} 个会话</Badge>
              {bot.sessionStats.working > 0 ? (
                <Badge tone="accent">{bot.sessionStats.working} 运行中</Badge>
              ) : null}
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

          {renderBucketBadges(bot.sessionStats)}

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

      {bot.homeSessions.length > 0 ? (
        <Collapsible
          title={`Bot 主会话 (${bot.homeSessions.length})`}
          description={formatBucketBreakdown(summarizeSessions(bot.homeSessions)) || 'Bot 主目录 Agent 会话'}
          defaultOpen
        >
          <List label={`${bot.name} 主会话`}>
            {bot.homeSessions.map((session) =>
              renderSessionItem(session, {
                includeContext: false,
                onPress: () => focusSession(session)
              })
            )}
          </List>
        </Collapsible>
      ) : null}

      {showProjects ? (
        <Stack gap="sm">
          <Heading level={3}>名下项目 ({bot.projects.length})</Heading>
          {bot.projects.length === 0 ? (
            <EmptyState
              icon="branch"
              title="暂未挂载项目 worktree"
              description="在聊天里告诉该 Bot 挂入 git worktree，或用 orca worktree set --parent-worktree 关联。"
            />
          ) : (
            <Stack gap="sm">
              {bot.projects.map((item) => {
                const projSessionSummary =
                  item.sessions.length > 0
                    ? formatBucketBreakdown(summarizeSessions(item.sessions))
                    : ''
                return (
                  <Stack gap="xs">
                    <List label={item.name}>
                      <ListItem
                        title={item.name}
                        description={worktreeDescription(item)}
                        icon={item.kind === 'folder' ? 'folder' : 'branch'}
                        current={data.focusedWorkspaceId === item.id}
                        onPress={() => openWorkspace(item.id)}
                      />
                    </List>
                    {item.sessions.length > 0 ? (
                      <Collapsible
                        title={`Agent 会话 (${item.sessions.length})`}
                        description={projSessionSummary || undefined}
                        defaultOpen
                      >
                        <List label={`${item.name} Agent 会话`}>
                          {item.sessions.map((session) =>
                            renderSessionItem(session, {
                              includeContext: false,
                              onPress: () => focusSession(session)
                            })
                          )}
                        </List>
                      </Collapsible>
                    ) : null}
                  </Stack>
                )
              })}
            </Stack>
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

function renderSessionsAnalysisView(
  data: BoardSnapshot,
  currentBot: BotGroup | null,
  sessions: BoardAgentSession[],
  inspected: BoardAgentSession | null
) {
  const scope = read(sessionScope)
  const search = read(sessionQuery)
  const agentFilter = read(sessionAgentFilter)
  const stateFilter = read(sessionStateFilter)
  const bulkJsonOpen = read(showBulkJson)
  const notice = read(exportNotice)

  const effectiveScope: SessionScope = scope === 'current' && currentBot ? 'current' : 'all'
  const scopeLabel = effectiveScope === 'current' && currentBot ? currentBot.name : 'all-bots'
  const scopeDisplay =
    effectiveScope === 'current' && currentBot
      ? `当前 Bot：${currentBot.name}`
      : '范围：全部 Bot'
  const filteredStats = summarizeSessions(sessions)

  return (
    <Stack gap="md">
      <Stack gap="xs">
        {currentBot ? (
          <Select
            label="会话范围"
            value={effectiveScope}
            options={[
              {
                value: 'current',
                label: `当前 Bot：${currentBot.name} (${currentBot.sessionStats.total})`
              },
              {
                value: 'all',
                label: `全部 Bot (${data.sessionStats.total})`
              }
            ]}
            onChange={(value) => set(sessionScope, value === 'all' ? 'all' : 'current')}
          />
        ) : null}

        <Input
          label="搜索会话"
          labelHidden
          type="search"
          value={search}
          placeholder="搜索 Session ID、Prompt、项目、Worktree 或工具..."
          onChange={(value) => set(sessionQuery, value)}
        />

        <Row gap="xs" wrap>
          <Select
            label="Agent 类型"
            value={agentFilter}
            options={[
              { value: 'all', label: 'Agent: 全部' },
              { value: 'agy', label: 'Agent: agy' },
              { value: 'claude', label: 'Agent: claude' },
              { value: 'codex', label: 'Agent: codex' },
              { value: 'other', label: 'Agent: 其他' }
            ]}
            onChange={(value) => {
              if (
                value === 'agy' ||
                value === 'claude' ||
                value === 'codex' ||
                value === 'other'
              ) {
                set(sessionAgentFilter, value)
              } else {
                set(sessionAgentFilter, 'all')
              }
            }}
          />

          <Select
            label="会话状态"
            value={stateFilter}
            options={[
              { value: 'all', label: '状态: 全部' },
              { value: 'working', label: '状态: 运行中' },
              { value: 'done', label: '状态: 已完成' }
            ]}
            onChange={(value) => {
              if (value === 'working' || value === 'done') {
                set(sessionStateFilter, value)
              } else {
                set(sessionStateFilter, 'all')
              }
            }}
          />
        </Row>
      </Stack>

      <Card title="会话分布汇总" description={scopeDisplay}>
        <Stack gap="sm">
          <Row gap="xs" align="center" wrap>
            <Badge tone="neutral">匹配 {filteredStats.total} 个会话</Badge>
            {filteredStats.working > 0 ? (
              <Badge tone="accent">{filteredStats.working} 运行中</Badge>
            ) : null}
            {filteredStats.subagents > 0 ? (
              <Badge tone="neutral">{filteredStats.subagents} 子代理</Badge>
            ) : null}
          </Row>

          {renderBucketBadges(filteredStats)}

          <Row gap="xs" wrap>
            <Button
              size="xs"
              variant="outline"
              icon="download"
              disabled={sessions.length === 0}
              onPress={() => exportSessionsJson(sessions, scopeLabel)}
            >
              导出分析 JSON
            </Button>
            <Button
              size="xs"
              variant="ghost"
              icon="code"
              disabled={sessions.length === 0}
              onPress={() => set(showBulkJson, !bulkJsonOpen)}
            >
              {bulkJsonOpen ? '收起汇总 JSON' : '查看汇总 JSON'}
            </Button>
          </Row>

          {notice ? (
            <Text muted size="xs">
              {notice}
            </Text>
          ) : null}

          {bulkJsonOpen && sessions.length > 0 ? (
            <CodeView
              code={JSON.stringify(buildSessionsAnalysisPayload(sessions, scopeLabel), null, 2)}
              language="json"
              label="会话分析汇总 (JSON)"
              wrap
              maxHeight="md"
            />
          ) : null}
        </Stack>
      </Card>

      {inspected ? renderSessionInspector(inspected) : null}

      {sessions.length === 0 ? (
        <EmptyState
          icon="agent"
          title={
            search || agentFilter !== 'all' || stateFilter !== 'all'
              ? '没有匹配的 Agent 会话'
              : data.source === 'host-only'
                ? 'Host 降级模式下暂无法读取 Agent 会话'
                : '当前范围内暂无 Agent 会话'
          }
          description={
            search || agentFilter !== 'all' || stateFilter !== 'all'
              ? '试试清空搜索关键词或放宽 Agent 类型 / 状态筛选。'
              : data.source === 'host-only'
                ? '在插件设置中配置正确的 Orca CLI 路径后即可读取 agy / claude / codex 会话明细。'
                : '在 Bot 或名下项目启动 Antigravity / Claude / Codex 后点击刷新。'
          }
        />
      ) : (
        <Stack gap="xs">
          <Heading level={3}>会话列表 ({sessions.length})</Heading>
          <Text muted size="xs">
            按最近活跃时间倒序排列；点击任意会话可查看结构化分析元数据、子代理树并一键跳转。
          </Text>
          <List label="Agent 会话分析列表">
            {sessions.map((session) => {
              const key = sessionCompositeKey(session)
              const isSelected =
                inspected !== null && sessionCompositeKey(inspected) === key
              return renderSessionItem(session, {
                includeContext: true,
                current: isSelected,
                onPress: () => set(inspectedSessionKey, isSelected ? null : key)
              })
            })}
          </List>
        </Stack>
      )}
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
        placeholder="筛选 Bot、项目、分支或 Agent 会话..."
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
          description={`${statusLabel(bot.status)} · ${bot.sessionStats.total} 会话${data.activeBotName === bot.name ? ' · 当前' : ''}`}
          defaultOpen
        >
          <Stack gap="xs">
            <Row justify="between" align="center" wrap>
              <Row gap="xs" align="center" wrap>
                <Badge tone={statusTone(bot.status)}>{statusLabel(bot.status)}</Badge>
                {bot.sessionStats.total > 0 ? (
                  <Badge tone="neutral">{bot.sessionStats.total} 会话</Badge>
                ) : null}
                {bot.sessionStats.working > 0 ? (
                  <Badge tone="accent">{bot.sessionStats.working} 运行中</Badge>
                ) : null}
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

            {bot.projects.length === 0 ? (
              <Text muted size="xs">
                暂未挂载项目 worktree
              </Text>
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
  const sessions = read(filteredSessions)
  const inspected = read(inspectedSession)

  const totalAttached = data ? data.bots.reduce((sum, b) => sum + b.projects.length, 0) : 0

  return (
    <Stack gap="md">
      <Row justify="between" align="center" wrap>
        <Row gap="xs" align="center" wrap>
          <Heading level={2}>Bot 项目看板</Heading>
          {data ? (
            <Badge tone="accent">
              {data.bots.length} Bot · {totalAttached} 项目 · {data.sessionStats.total} 会话
            </Badge>
          ) : null}
        </Row>
        <IconButton
          icon="refresh"
          label="刷新看板"
          tooltip="刷新 Bot、项目与 Agent 会话列表"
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
          <Spinner label="正在读取 Bot 项目与会话列表" />
          <Text muted size="sm">
            正在读取 Bot、项目与 Agent 会话...
          </Text>
        </Row>
      ) : null}

      {data ? (
        <Tabs
          label="看板模式"
          value={tab}
          onChange={(value) => {
            if (value === 'all' || value === 'sessions') {
              set(activeTab, value)
            } else {
              set(activeTab, 'current')
            }
          }}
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
          <Tab value="sessions" label="会话分析" icon="activity">
            {renderSessionsAnalysisView(data, currentBot, sessions, inspected)}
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
