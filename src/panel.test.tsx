import { assert, mockHost, mount, test } from 'orca/testing'
import * as panel from './panel'
import {
  buildSessionAnalysisRecord,
  buildSessionsAnalysisPayload,
  groupBotProjects,
  groupSessions,
  matchesSessionFilter,
  partitionBotWorktrees
} from './panel'
import type { BoardAgentSession, BoardSnapshot, BoardWorktree, SessionCategoryDef } from './protocol'

const now = 1700000500000

const categories: SessionCategoryDef[] = [
  { id: 'dev', label: '开发实现', tone: 'accent', builtin: true },
  { id: 'debug', label: '排查修复', tone: 'danger', builtin: true },
  { id: 'review', label: '评审审查', tone: 'warning', builtin: true },
  { id: 'research', label: '调研分析', tone: 'neutral', builtin: true },
  { id: 'ops', label: '运维监控', tone: 'success', builtin: true },
  { id: 'inbox', label: '待接管', tone: 'warning', builtin: true },
  { id: 'archive', label: '已归档', tone: 'neutral', builtin: true }
]

const homeAgySession: BoardAgentSession = {
  id: '2dbe4077-fbf6-4902-8b6c-742a8d876f47',
  source: 'orca',
  orcaSessionId: '2dbe4077-fbf6-4902-8b6c-742a8d876f47',
  externalSessionId: null,
  address: 'orca_session_id:2dbe4077-fbf6-4902-8b6c-742a8d876f47',
  paneKey: 'structured-agent-session-2dbe4077',
  parentPaneKey: null,
  agentType: 'antigravity',
  agentBucket: 'agy',
  agentLabel: 'agy',
  state: 'done',
  interrupted: false,
  title: '协调 Bot 插件开发',
  prompt: '帮我升级插件以展示 Agent 会话',
  lastAssistantMessage: '已启动 worker 开发 v0.4.0',
  toolName: null,
  stateStartedAt: now - 120_000,
  updatedAt: now - 60_000,
  subagentCount: 0,
  children: [],
  category: 'dev',
  categorySource: 'auto',
  tags: [],
  note: null,
  assignedBot: null,
  resumeCommand: null,
  cwd: '/tmp/.orca/bots/rsi-kaggle',
  matchedWorktreeId: 'folder:bot-rsi',
  matchedRepo: 'Bots',
  matchedBotName: 'rsi-kaggle',
  botName: 'rsi-kaggle',
  worktreeId: 'folder:bot-rsi',
  worktreeName: 'rsi-kaggle',
  repo: 'Bots',
  branch: null,
  path: '/tmp/.orca/bots/rsi-kaggle',
  isBotHome: true
}

const projectClaudeSession: BoardAgentSession = {
  id: 'clau1234-5678-90ab-cdef-111122223333',
  source: 'orca',
  orcaSessionId: 'clau1234-5678-90ab-cdef-111122223333',
  externalSessionId: null,
  address: 'orca_session_id:clau1234-5678-90ab-cdef-111122223333',
  paneKey: 'pane-claude-kaggle',
  parentPaneKey: null,
  agentType: 'claude',
  agentBucket: 'claude',
  agentLabel: 'claude',
  state: 'working',
  interrupted: false,
  title: 'Train GBDT baseline',
  prompt: 'Run 5-fold LightGBM CV pipeline',
  lastAssistantMessage: 'Running fold 3/5...',
  toolName: 'run_command',
  stateStartedAt: now - 30_000,
  updatedAt: now,
  subagentCount: 1,
  children: [
    {
      id: 'subc9999-0000-1111-2222-333344445555',
      source: 'orca',
      orcaSessionId: 'subc9999-0000-1111-2222-333344445555',
      externalSessionId: null,
      address: 'orca_session_id:subc9999-0000-1111-2222-333344445555',
      paneKey: 'pane-codex-sub',
      parentPaneKey: 'pane-claude-kaggle',
      agentType: 'codex',
      agentBucket: 'codex',
      agentLabel: 'codex',
      state: 'done',
      interrupted: false,
      title: 'Feature importance audit',
      prompt: 'Audit top 20 features',
      lastAssistantMessage: 'Done auditing features',
      toolName: 'read_file',
      stateStartedAt: now - 20_000,
      updatedAt: now - 10_000,
      subagentCount: 0,
      children: [],
      category: 'review',
      categorySource: 'auto',
      tags: [],
      note: null,
      assignedBot: null,
      resumeCommand: null,
      cwd: '/tmp/kaggle-auto',
      matchedWorktreeId: 'repo::/tmp/kaggle-auto',
      matchedRepo: 'kaggle-auto',
      matchedBotName: 'rsi-kaggle',
      botName: 'rsi-kaggle',
      worktreeId: 'repo::/tmp/kaggle-auto',
      worktreeName: 'kaggle-auto',
      repo: 'kaggle-auto',
      branch: 'aprilvkuo/kaggle-auto',
      path: '/tmp/kaggle-auto',
      isBotHome: false
    }
  ],
  category: 'research',
  categorySource: 'auto',
  tags: ['gbdt'],
  note: null,
  assignedBot: null,
  resumeCommand: null,
  cwd: '/tmp/kaggle-auto',
  matchedWorktreeId: 'repo::/tmp/kaggle-auto',
  matchedRepo: 'kaggle-auto',
  matchedBotName: 'rsi-kaggle',
  botName: 'rsi-kaggle',
  worktreeId: 'repo::/tmp/kaggle-auto',
  worktreeName: 'kaggle-auto',
  repo: 'kaggle-auto',
  branch: 'aprilvkuo/kaggle-auto',
  path: '/tmp/kaggle-auto',
  isBotHome: false
}

const projectCodexSession: BoardAgentSession = {
  id: 'codx8888-aaaa-bbbb-cccc-ddddeeeeffff',
  source: 'orca',
  orcaSessionId: 'codx8888-aaaa-bbbb-cccc-ddddeeeeffff',
  externalSessionId: null,
  address: 'orca_session_id:codx8888-aaaa-bbbb-cccc-ddddeeeeffff',
  paneKey: 'pane-codex-kaggle',
  parentPaneKey: null,
  agentType: 'codex',
  agentBucket: 'codex',
  agentLabel: 'codex',
  state: 'done',
  interrupted: false,
  title: 'Clean submission script',
  prompt: 'Refactor submit.py and add assertions',
  lastAssistantMessage: 'Refactored submit.py cleanly',
  toolName: 'edit_file',
  stateStartedAt: now - 90_000,
  updatedAt: now - 40_000,
  subagentCount: 0,
  children: [],
  category: 'dev',
  categorySource: 'auto',
  tags: [],
  note: null,
  assignedBot: null,
  resumeCommand: null,
  cwd: '/tmp/kaggle-auto',
  matchedWorktreeId: 'repo::/tmp/kaggle-auto',
  matchedRepo: 'kaggle-auto',
  matchedBotName: 'rsi-kaggle',
  botName: 'rsi-kaggle',
  worktreeId: 'repo::/tmp/kaggle-auto',
  worktreeName: 'kaggle-auto',
  repo: 'kaggle-auto',
  branch: 'aprilvkuo/kaggle-auto',
  path: '/tmp/kaggle-auto',
  isBotHome: false
}

const externalClaudeSession: BoardAgentSession = {
  id: 'extc5555-6666-7777-8888-999900001111',
  source: 'external',
  orcaSessionId: null,
  externalSessionId: 'extc5555-6666-7777-8888-999900001111',
  address: null,
  paneKey: null,
  parentPaneKey: null,
  agentType: 'claude',
  agentBucket: 'claude',
  agentLabel: 'claude',
  state: 'idle',
  interrupted: false,
  title: 'External CLI backlog task',
  prompt: 'Continue investigating pipeline bottleneck',
  lastAssistantMessage: null,
  toolName: null,
  stateStartedAt: null,
  updatedAt: now - 20_000,
  subagentCount: 0,
  children: [],
  category: 'inbox',
  categorySource: 'auto',
  tags: ['external-tag'],
  note: 'Started outside Orca',
  assignedBot: null,
  resumeCommand: 'claude --resume extc5555-6666-7777-8888-999900001111',
  cwd: '/tmp/loose-repo',
  matchedWorktreeId: 'repo::/tmp/loose-repo',
  matchedRepo: 'loose-repo',
  matchedBotName: null,
  botName: null,
  worktreeId: 'repo::/tmp/loose-repo',
  worktreeName: 'loose-repo',
  repo: 'loose-repo',
  branch: 'main',
  path: '/tmp/loose-repo',
  isBotHome: false
}

const sampleSnapshot: BoardSnapshot = {
  bots: [
    {
      name: 'rsi-kaggle',
      workspaceId: 'folder:bot-rsi',
      path: '/tmp/.orca/bots/rsi-kaggle',
      hostId: 'local',
      status: 'working',
      lastActivityAt: now,
      projects: [
        {
          id: 'repo::/tmp/kaggle-auto',
          name: 'kaggle-auto',
          repo: 'kaggle-auto',
          branch: 'aprilvkuo/kaggle-auto',
          path: '/tmp/kaggle-auto',
          hostId: 'local',
          kind: 'worktree',
          status: 'active',
          unread: false,
          lastActivityAt: now,
          sessions: [projectClaudeSession, projectCodexSession]
        }
      ],
      homeSessions: [homeAgySession],
      sessionStats: {
        total: 3,
        working: 1,
        subagents: 1,
        orca: 3,
        external: 0,
        byBucket: { agy: 1, claude: 1, codex: 1, other: 0 },
        byCategory: { dev: 2, research: 1 }
      },
      config: {
        title: 'RSI Kaggle 看板',
        subtitle: 'Kaggle 竞赛自动化',
        metrics: [{ label: '主项目', value: 'kaggle-auto', tone: 'accent' }]
      }
    }
  ],
  unassigned: [
    {
      id: 'repo::/tmp/loose-repo',
      name: 'loose-repo',
      repo: 'loose-repo',
      branch: 'main',
      path: '/tmp/loose-repo',
      hostId: 'local',
      kind: 'worktree',
      status: 'inactive',
      unread: false,
      lastActivityAt: now - 50_000,
      sessions: []
    }
  ],
  sessions: [projectClaudeSession, externalClaudeSession, projectCodexSession, homeAgySession],
  sessionStats: {
    total: 4,
    working: 1,
    subagents: 1,
    orca: 3,
    external: 1,
    byBucket: { agy: 1, claude: 2, codex: 1, other: 0 },
    byCategory: { dev: 2, research: 1, inbox: 1 }
  },
  categories,
  externalDiscoveryEnabled: true,
  externalSessionCount: 1,
  activeBotName: 'rsi-kaggle',
  focusedWorkspaceId: 'folder:bot-rsi',
  showUnassigned: true,
  source: 'cli+host',
  note: null,
  updatedAt: now
}

test('Option A minimal layout: compact header strip, active worktrees with agent tags, no inline session clutter', async () => {
  const opened: string[] = []
  const host = mockHost({
    requests: {
      'board.get': () => sampleSnapshot,
      'board.open': ({ workspaceId }) => {
        opened.push(workspaceId)
        return { ok: true }
      }
    }
  })

  const view = await mount(panel, { host })
  assert.ok(view.find({ label: 'RSI Kaggle 看板', type: 'Card' }))
  assert.ok(view.find({ text: /1\s*活跃/ }))
  assert.ok(view.find({ text: /1\s*项目/ }))
  assert.ok(view.find({ text: /0\s*空闲/ }))
  assert.ok(view.find({ text: /活跃工作区\s*\(\s*1\s*\)/ }))
  assert.ok(view.find({ label: /kaggle-auto/, type: 'ListItem' }))
  // Compact agent tags shown on the active worktree row, without dumping full inline session lists
  assert.ok(view.find({ text: 'claude', type: 'Badge' }))
  assert.ok(view.find({ text: 'codex', type: 'Badge' }))
  assert.equal(view.find({ text: '[claude] Train GBDT baseline' }), null)

  await view.press({ label: /kaggle-auto/, type: 'ListItem' })
  assert.deepEqual(opened, ['repo::/tmp/kaggle-auto'])

  // Compact header button jumps directly to Sessions tab
  await view.press({ text: /会话\s*\(\s*3\s*\)/, type: 'Button' })
  assert.ok(view.find({ label: '会话分布汇总', type: 'Card' }))

  assert.deepEqual(view.errors, [])
  assert.deepEqual(view.refusals, [])
  await view.unmount()
})

test('Option A separates active worktrees from collapsed idle/historical worktrees and counts unique repos', async () => {
  const multiWorktrees: BoardWorktree[] = [
    {
      id: 'wt-takeover',
      name: 'session-takeover',
      repo: 'bot-projects-board',
      branch: 'aprilvkuo/session-takeover',
      path: '/work/bot-projects-board/session-takeover',
      hostId: 'local',
      kind: 'worktree',
      status: 'working',
      unread: false,
      lastActivityAt: now,
      sessions: [projectClaudeSession]
    },
    {
      id: 'wt-sessions-view',
      name: 'sessions-view',
      repo: 'bot-projects-board',
      branch: 'aprilvkuo/sessions-view',
      path: '/work/bot-projects-board/sessions-view',
      hostId: 'local',
      kind: 'worktree',
      status: 'inactive',
      unread: false,
      lastActivityAt: now - 10_000,
      sessions: []
    },
    {
      id: 'wt-board-main',
      name: 'main',
      repo: 'bot-projects-board',
      branch: 'main',
      path: '/work/bot-projects-board/main',
      hostId: 'local',
      kind: 'worktree',
      status: 'inactive',
      unread: false,
      lastActivityAt: now - 20_000,
      sessions: []
    },
    {
      id: 'wt-litellm',
      name: 'litellm-admin-lan',
      repo: 'system_dashboard',
      branch: 'aprilvkuo/litellm-admin-lan',
      path: '/work/system_dashboard/litellm-admin-lan',
      hostId: 'local',
      kind: 'worktree',
      status: 'working',
      unread: false,
      lastActivityAt: now - 5_000,
      sessions: []
    },
    {
      id: 'wt-razorbill',
      name: 'razorbill',
      repo: 'system_dashboard',
      branch: 'aprilvkuo/razorbill',
      path: '/work/system_dashboard/razorbill',
      hostId: 'local',
      kind: 'worktree',
      status: 'inactive',
      unread: false,
      lastActivityAt: now - 30_000,
      sessions: []
    }
  ]

  const partitioned = partitionBotWorktrees(multiWorktrees)
  assert.equal(partitioned.uniqueRepoCount, 2)
  assert.deepEqual(
    groupBotProjects(multiWorktrees).map((g) => `${g.repo}:${g.worktrees.length}`),
    ['bot-projects-board:3', 'system_dashboard:2']
  )
  assert.deepEqual(
    partitioned.active.map((w) => w.id),
    ['wt-takeover', 'wt-litellm']
  )
  assert.deepEqual(
    partitioned.idle.map((w) => w.id),
    ['wt-board-main', 'wt-sessions-view', 'wt-razorbill']
  )

  const multiSnap: BoardSnapshot = {
    ...sampleSnapshot,
    activeBotName: 'system_dashboard',
    bots: [
      {
        name: 'system_dashboard',
        workspaceId: 'folder:bot-sys',
        path: '/tmp/.orca/bots/bot',
        hostId: 'local',
        status: 'working',
        lastActivityAt: now,
        projects: multiWorktrees,
        homeSessions: [homeAgySession],
        sessionStats: sampleSnapshot.bots[0].sessionStats,
        config: null
      }
    ]
  }

  const host = mockHost({
    requests: {
      'board.get': () => multiSnap
    }
  })

  const view = await mount(panel, { host })
  // Compact 1-row summary strip: active count, unique repo count (2, NOT 5), idle count
  assert.ok(view.find({ text: /2\s*活跃/ }))
  assert.ok(view.find({ text: /2\s*项目/ }))
  assert.ok(view.find({ text: /3\s*空闲/ }))
  assert.ok(view.find({ text: /活跃工作区\s*\(\s*2\s*\)/ }))
  assert.ok(view.find({ label: /bot-projects-board \/ session-takeover/, type: 'ListItem' }))
  assert.ok(view.find({ label: /system_dashboard \/ litellm-admin-lan/, type: 'ListItem' }))
  const idleCollapsible: any = view.find({ label: '空闲 / 历史工作区 (3)', type: 'Collapsible' })
  assert.ok(idleCollapsible)
  assert.equal(idleCollapsible.props.defaultOpen, false)

  assert.deepEqual(view.errors, [])
  assert.deepEqual(view.refusals, [])
  await view.unmount()
})

test('filters sessions by source, category, agent type, state, and query, groups by category, and builds analysis JSON', () => {
  const all = sampleSnapshot.sessions
  assert.equal(
    all.filter((s) =>
      matchesSessionFilter(s, { sourceFilter: 'external', bucket: 'all', stateFilter: 'all', query: '' })
    ).length,
    1
  )
  assert.equal(
    all.filter((s) =>
      matchesSessionFilter(s, { sourceFilter: 'orca', bucket: 'all', stateFilter: 'all', query: '' })
    ).length,
    3
  )
  assert.equal(
    all.filter((s) =>
      matchesSessionFilter(s, {
        bucket: 'all',
        stateFilter: 'all',
        categoryFilter: 'inbox',
        query: ''
      })
    ).length,
    1
  )
  assert.equal(
    all.filter((s) => matchesSessionFilter(s, { bucket: 'agy', stateFilter: 'all', query: '' }))
      .length,
    1
  )
  assert.equal(
    all.filter((s) =>
      matchesSessionFilter(s, { bucket: 'all', stateFilter: 'working', query: '' })
    ).length,
    1
  )
  assert.equal(
    all.filter((s) =>
      matchesSessionFilter(s, { bucket: 'all', stateFilter: 'all', query: 'external-tag' })
    ).length,
    1
  )
  assert.equal(
    all.filter((s) =>
      matchesSessionFilter(s, { bucket: 'all', stateFilter: 'all', query: 'Feature importance' })
    ).length,
    1
  )

  const byCat = groupSessions(all, 'category', categories)
  assert.deepEqual(
    byCat.map((g) => `${g.key}:${g.sessions.length}`),
    ['dev:2', 'research:1', 'inbox:1']
  )
  const bySource = groupSessions(all, 'source', categories)
  assert.deepEqual(
    bySource.map((g) => `${g.key}:${g.sessions.length}`),
    ['orca:3', 'external:1']
  )

  const rec = buildSessionAnalysisRecord(externalClaudeSession)
  assert.equal(rec.source, 'external')
  assert.equal(rec.category, 'inbox')
  assert.equal(rec.categorySource, 'auto')
  assert.equal(rec.sessionId, 'extc5555-6666-7777-8888-999900001111')
  assert.equal(rec.cwd, '/tmp/loose-repo')
  assert.equal(rec.matchedRepo, 'loose-repo')
  assert.equal(rec.takeoverCommand, 'claude --resume extc5555-6666-7777-8888-999900001111')
  assert.deepEqual(rec.tags, ['external-tag'])

  const payload = buildSessionsAnalysisPayload(all, 'all-bots')
  assert.equal(payload.scope, 'all-bots')
  assert.equal(payload.count, 4)
  assert.equal(payload.stats.orca, 3)
  assert.equal(payload.stats.external, 1)
  assert.equal(payload.stats.byCategory.inbox, 1)
  assert.equal(payload.sessions.length, 4)
})

test('Sessions tab groups by category, takes over external session, and switches category', async () => {
  const takenOverExternal: any[] = []
  const categorized: any[] = []
  const host = mockHost({
    requests: {
      'board.get': () => sampleSnapshot,
      'board.takeoverExternalSession': (input) => {
        takenOverExternal.push(input)
        return {
          ok: true,
          command: 'claude --resume extc5555-6666-7777-8888-999900001111',
          targetWorktreeId: 'repo::/tmp/loose-repo',
          message: '已在 Orca 中拉起 claude 接管终端',
          snapshot: sampleSnapshot
        }
      },
      'board.setSessionCategory': (input) => {
        categorized.push(input)
        return {
          ok: true,
          sessionKey: input.sessionKey,
          category: input.category ?? null,
          message: '已更新会话分类为「ops」',
          snapshot: sampleSnapshot
        }
      }
    }
  })

  const view = await mount(panel, { host })
  await view.select({ label: '看板模式', type: 'Tabs' }, 'sessions')
  assert.ok(view.find({ label: '会话分布汇总', type: 'Card' }))
  assert.ok(view.find({ text: /匹配\s*4\s*个会话/ }))
  assert.ok(view.find({ text: /Orca 托管:\s*3/ }))
  assert.ok(view.find({ text: /外部待接管:\s*1/ }))
  // Group-by-category headers present by default
  assert.ok(view.find({ text: /开发实现\s*\(\s*2\s*\)/ }))
  assert.ok(view.find({ text: /待接管\s*\(\s*1\s*\)/ }))

  // Inspect external session
  await view.press({ label: '[claude] External CLI backlog task', type: 'ListItem' })
  assert.ok(view.find({ label: '会话详情 · External CLI backlog task', type: 'Card' }))
  assert.ok(view.find({ text: '在 Orca 中接管 (Resume)', type: 'Button' }))

  // Trigger external takeover
  await view.press({ text: '在 Orca 中接管 (Resume)', type: 'Button' })
  assert.equal(takenOverExternal.length, 1)
  assert.equal(takenOverExternal[0].sessionId, 'extc5555-6666-7777-8888-999900001111')
  assert.equal(takenOverExternal[0].agentBucket, 'claude')
  assert.ok(view.find({ text: '已在 Orca 中拉起 claude 接管终端' }))

  // Trigger one-click category switch inside inspector
  const opsButtons = view.findAll({ text: '运维监控', type: 'Button' })
  assert.ok(opsButtons.length >= 1)
  await view.press(opsButtons[0])
  assert.equal(categorized.length, 1)
  assert.equal(categorized[0].sessionKey, 'extc5555-6666-7777-8888-999900001111')
  assert.equal(categorized[0].category, 'ops')

  assert.deepEqual(view.errors, [])
  assert.deepEqual(view.refusals, [])
  await view.unmount()
})

test('All Bots tab supports one-click worktree takeover into current Bot', async () => {
  const takenOverWorktrees: any[] = []
  const host = mockHost({
    requests: {
      'board.get': () => sampleSnapshot,
      'board.takeoverWorktree': (input) => {
        takenOverWorktrees.push(input)
        return {
          ok: true,
          command: 'orca worktree set --worktree repo::/tmp/loose-repo --parent-worktree folder:bot-rsi --json',
          worktreeId: input.worktreeId,
          targetBotName: input.targetBotName,
          message: '已将工作区接管挂载到 Bot「rsi-kaggle」',
          snapshot: sampleSnapshot
        }
      }
    }
  })

  const view = await mount(panel, { host })
  await view.select({ label: '看板模式', type: 'Tabs' }, 'all')
  assert.ok(view.find({ label: '未归属 Bot 的工作区 (1)', type: 'Collapsible' }))
  await view.toggle({ label: '未归属 Bot 的工作区 (1)', type: 'Collapsible' })
  await view.press({ text: '接管到当前 Bot', type: 'Button' })
  assert.deepEqual(takenOverWorktrees, [
    { worktreeId: 'repo::/tmp/loose-repo', targetBotName: 'rsi-kaggle' }
  ])
  assert.ok(view.find({ text: '已将工作区接管挂载到 Bot「rsi-kaggle」' }))

  assert.deepEqual(view.errors, [])
  assert.deepEqual(view.refusals, [])
  await view.unmount()
})

test('renders gracefully in host-only fallback mode with no sessions', async () => {
  const hostOnlySnapshot: BoardSnapshot = {
    bots: [
      {
        name: 'rsi-kaggle',
        workspaceId: 'folder:bot-rsi',
        path: '/tmp/.orca/bots/rsi-kaggle',
        hostId: 'local',
        status: 'active',
        lastActivityAt: now,
        projects: [],
        homeSessions: [],
        sessionStats: {
          total: 0,
          working: 0,
          subagents: 0,
          orca: 0,
          external: 0,
          byBucket: { agy: 0, claude: 0, codex: 0, other: 0 },
          byCategory: {}
        },
        config: null
      }
    ],
    unassigned: [],
    sessions: [],
    sessionStats: {
      total: 0,
      working: 0,
      subagents: 0,
      orca: 0,
      external: 0,
      byBucket: { agy: 0, claude: 0, codex: 0, other: 0 },
      byCategory: {}
    },
    categories,
    externalDiscoveryEnabled: true,
    externalSessionCount: 0,
    activeBotName: 'rsi-kaggle',
    focusedWorkspaceId: 'folder:bot-rsi',
    showUnassigned: true,
    source: 'host-only',
    note: '未能通过 orca CLI 读取 Bot 归属与 Agent 会话',
    updatedAt: now
  }

  const host = mockHost({
    requests: {
      'board.get': () => hostOnlySnapshot
    }
  })

  const view = await mount(panel, { host })
  assert.ok(view.find({ label: 'rsi-kaggle', type: 'Card' }))
  assert.ok(view.find({ text: /0\s*活跃/ }))
  assert.ok(view.find({ text: /0\s*项目/ }))
  assert.ok(view.find({ text: /0\s*空闲/ }))
  assert.ok(view.find({ text: '未能通过 orca CLI 读取 Bot 归属与 Agent 会话' }))
  assert.deepEqual(view.errors, [])
  assert.deepEqual(view.refusals, [])
  await view.unmount()
})

const ORCA_FORBIDDEN_IN_PRESSABLE = new Set([
  'Button',
  'IconButton',
  'Input',
  'Switch',
  'Select',
  'Link',
  'ListItem',
  'Textarea',
  'Checkbox',
  'RadioGroup',
  'Slider',
  'Tabs',
  'Collapsible',
  'Table',
  'Tree',
  'Markdown'
])

function assertOrcaRenderTreeValid(root: any): { nodes: number } {
  let nodes = 0
  function walk(node: any, inPressable: boolean, path: string): void {
    if (node === null || node === undefined || typeof node === 'boolean') return
    if (typeof node === 'string' || typeof node === 'number') {
      nodes += 1
      assert.ok(String(node).length <= 16384, `${path}: text exceeds 16 KiB`)
      return
    }
    if (Array.isArray(node)) {
      node.forEach((child, i) => walk(child, inPressable, `${path}[${i}]`))
      return
    }
    nodes += 1
    const type = typeof node.type === 'string' ? node.type : ''
    const props = node.props || {}
    if (inPressable && ORCA_FORBIDDEN_IN_PRESSABLE.has(type)) {
      throw new Error(`${path}: a ListItem with onPress cannot contain a ${type}`)
    }
    for (const labelKey of ['label', 'title', 'description', 'placeholder', 'tooltip']) {
      if (typeof props[labelKey] === 'string') {
        assert.ok(
          props[labelKey].length <= 1024,
          `${path}.${labelKey} exceeds 1024 chars (${props[labelKey].length})`
        )
      }
    }
    if (type === 'CodeView' && typeof props.code === 'string') {
      assert.ok(props.code.length <= 65536, `${path}.code exceeds 64 KiB`)
    }
    const nextInPressable = inPressable || (type === 'ListItem' && props.onPress !== undefined)
    const children = Array.isArray(node.children) ? node.children : []
    children.forEach((child: any, i: number) => walk(child, nextInPressable, `${path}.${type}[${i}]`))
  }
  walk(root, false, 'root')
  assert.ok(nodes <= 5000, `tree has ${nodes} nodes (> 5000 limit)`)
  return { nodes }
}

test('regression v0.4.2: never nests interactive Button inside ListItem with onPress across all tabs & paginates large session lists', async () => {
  const manySessions: BoardAgentSession[] = Array.from({ length: 140 }, (_, i) => ({
    ...externalClaudeSession,
    id: `ext-session-${String(i).padStart(4, '0')}`,
    externalSessionId: `ext-session-${String(i).padStart(4, '0')}`,
    title: `External session #${i} ${'long-title-'.repeat(20)}`,
    updatedAt: now - i * 1000
  }))

  const multiBotSnap: BoardSnapshot = {
    ...sampleSnapshot,
    bots: [
      sampleSnapshot.bots[0],
      {
        name: 'other-bot',
        workspaceId: 'folder:bot-other',
        path: '/tmp/.orca/bots/other-bot',
        hostId: 'remote-gpu',
        status: 'active',
        lastActivityAt: now - 5000,
        projects: [
          {
            id: 'repo::/tmp/other-proj',
            name: 'other-proj',
            repo: 'other-proj',
            branch: 'main',
            path: '/tmp/other-proj',
            hostId: 'remote-gpu',
            kind: 'worktree',
            status: 'working',
            unread: false,
            lastActivityAt: now - 5000,
            sessions: []
          }
        ],
        homeSessions: [],
        sessionStats: sampleSnapshot.bots[0].sessionStats,
        config: null
      }
    ],
    sessions: [projectClaudeSession, ...manySessions],
    sessionStats: {
      total: 141,
      working: 1,
      subagents: 1,
      orca: 1,
      external: 140,
      byBucket: { agy: 0, claude: 141, codex: 0, other: 0 },
      byCategory: { research: 1, inbox: 140 }
    },
    externalSessionCount: 140
  }

  const opened: string[] = []
  const takenOver: any[] = []
  const host = mockHost({
    requests: {
      'board.get': () => multiBotSnap,
      'board.open': ({ workspaceId }) => {
        opened.push(workspaceId)
        return { ok: true }
      },
      'board.takeoverWorktree': (input) => {
        takenOver.push(input)
        return {
          ok: true,
          command: 'orca worktree set',
          worktreeId: input.worktreeId,
          targetBotName: input.targetBotName,
          message: '接管成功',
          snapshot: multiBotSnap
        }
      }
    }
  })

  const view = await mount(panel, { host })
  const getTree = () => (typeof view.tree === 'function' ? view.tree() : (view as any).tree)

  // 1. Current tab tree must pass strict Orca validator & stay compact (lazy tabs)
  const currentStats = assertOrcaRenderTreeValid(getTree())
  assert.ok(currentStats.nodes < 500)

  // 2. All Bots tab (other-bot worktree + unassigned worktree takeover buttons) must pass strict validator
  await view.select({ label: '看板模式', type: 'Tabs' }, 'all')
  await view.toggle({ label: '未归属 Bot 的工作区 (1)', type: 'Collapsible' })
  assertOrcaRenderTreeValid(getTree())
  assert.ok(view.find({ text: /接管到\s*rsi-kaggle/, type: 'Button' }))
  assert.ok(view.find({ text: '接管到当前 Bot', type: 'Button' }))
  await view.press({ text: /接管到\s*rsi-kaggle/, type: 'Button' })
  assert.equal(takenOver.length, 1)
  assert.equal(takenOver[0].worktreeId, 'repo::/tmp/other-proj')

  // 3. Sessions tab paginates 141 sessions so tree stays well under 5000 nodes
  await view.select({ label: '看板模式', type: 'Tabs' }, 'sessions')
  const sessionsStats = assertOrcaRenderTreeValid(getTree())
  assert.ok(sessionsStats.nodes < 2000)
  assert.ok(view.find({ text: /加载更多（剩余\s*81\s*）/, type: 'Button' }))

  assert.deepEqual(view.errors, [])
  assert.deepEqual(view.refusals, [])
  await view.unmount()
})
