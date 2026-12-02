import { assert, mockHost, mount, test } from 'orca/testing'
import * as panel from './panel'
import {
  buildSessionAnalysisRecord,
  buildSessionsAnalysisPayload,
  matchesSessionFilter
} from './panel'
import type { BoardAgentSession, BoardSnapshot } from './protocol'

const now = 1700000500000

const homeAgySession: BoardAgentSession = {
  id: '2dbe4077-fbf6-4902-8b6c-742a8d876f47',
  orcaSessionId: '2dbe4077-fbf6-4902-8b6c-742a8d876f47',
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
  lastAssistantMessage: '已启动 worker 开发 v0.3.0',
  toolName: null,
  stateStartedAt: now - 120_000,
  updatedAt: now - 60_000,
  subagentCount: 0,
  children: [],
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
  orcaSessionId: 'clau1234-5678-90ab-cdef-111122223333',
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
      orcaSessionId: 'subc9999-0000-1111-2222-333344445555',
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
      botName: 'rsi-kaggle',
      worktreeId: 'repo::/tmp/kaggle-auto',
      worktreeName: 'kaggle-auto',
      repo: 'kaggle-auto',
      branch: 'aprilvkuo/kaggle-auto',
      path: '/tmp/kaggle-auto',
      isBotHome: false
    }
  ],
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
  orcaSessionId: 'codx8888-aaaa-bbbb-cccc-ddddeeeeffff',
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
  botName: 'rsi-kaggle',
  worktreeId: 'repo::/tmp/kaggle-auto',
  worktreeName: 'kaggle-auto',
  repo: 'kaggle-auto',
  branch: 'aprilvkuo/kaggle-auto',
  path: '/tmp/kaggle-auto',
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
        byBucket: { agy: 1, claude: 1, codex: 1, other: 0 }
      },
      config: {
        title: 'RSI Kaggle 看板',
        subtitle: 'Kaggle 竞赛自动化',
        metrics: [{ label: '主项目', value: 'kaggle-auto', tone: 'accent' }]
      }
    }
  ],
  unassigned: [],
  sessions: [projectClaudeSession, projectCodexSession, homeAgySession],
  sessionStats: {
    total: 3,
    working: 1,
    subagents: 1,
    byBucket: { agy: 1, claude: 1, codex: 1, other: 0 }
  },
  activeBotName: 'rsi-kaggle',
  focusedWorkspaceId: 'folder:bot-rsi',
  showUnassigned: true,
  source: 'cli+host',
  note: null,
  updatedAt: now
}

test('auto-follows active bot and renders custom title, projects, and launched agent sessions', async () => {
  const opened: string[] = []
  const focused: { workspaceId: string; paneKey?: string | null }[] = []
  const host = mockHost({
    requests: {
      'board.get': () => sampleSnapshot,
      'board.open': ({ workspaceId }) => {
        opened.push(workspaceId)
        return { ok: true }
      },
      'board.focusSession': (input) => {
        focused.push(input)
        return { ok: true, focusedTerminal: true }
      }
    }
  })

  const view = await mount(panel, { host })
  assert.ok(view.find({ text: 'RSI Kaggle 看板' }))
  assert.ok(view.find({ text: 'kaggle-auto' }))
  assert.ok(view.find({ text: '3 个会话' }))
  assert.ok(view.find({ text: 'agy: 1' }))
  assert.ok(view.find({ text: 'claude: 1' }))
  assert.ok(view.find({ text: 'codex: 1' }))
  assert.ok(view.find({ text: '[agy] 协调 Bot 插件开发' }))
  assert.ok(view.find({ text: '[claude] Train GBDT baseline' }))

  await view.press({ text: 'kaggle-auto' })
  assert.deepEqual(opened, ['repo::/tmp/kaggle-auto'])

  await view.press({ text: '[claude] Train GBDT baseline' })
  assert.deepEqual(focused, [
    { workspaceId: 'repo::/tmp/kaggle-auto', paneKey: 'pane-claude-kaggle' }
  ])

  assert.deepEqual(view.errors, [])
  assert.deepEqual(view.refusals, [])
  await view.unmount()
})

test('filters sessions by agent type, state, and search query and builds structured analysis JSON', () => {
  const all = sampleSnapshot.sessions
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
    all.filter((s) => matchesSessionFilter(s, { bucket: 'all', stateFilter: 'done', query: '' }))
      .length,
    2
  )
  // Search by session ID prefix
  assert.equal(
    all.filter((s) =>
      matchesSessionFilter(s, { bucket: 'all', stateFilter: 'all', query: 'codx8888' })
    ).length,
    1
  )
  // Search by tool name
  assert.equal(
    all.filter((s) =>
      matchesSessionFilter(s, { bucket: 'all', stateFilter: 'all', query: 'run_command' })
    ).length,
    1
  )
  // Search matches nested subagent title/prompt
  assert.equal(
    all.filter((s) =>
      matchesSessionFilter(s, { bucket: 'all', stateFilter: 'all', query: 'Feature importance' })
    ).length,
    1
  )

  const rec = buildSessionAnalysisRecord(projectClaudeSession)
  assert.equal(rec.bot, 'rsi-kaggle')
  assert.equal(rec.repo, 'kaggle-auto')
  assert.equal(rec.worktree, 'kaggle-auto')
  assert.equal(rec.agentType, 'claude')
  assert.equal(rec.orcaSessionId, 'clau1234-5678-90ab-cdef-111122223333')
  assert.equal(rec.subagentCount, 1)
  assert.equal(rec.children?.length, 1)
  assert.equal(rec.children?.[0].agentType, 'codex')

  const payload = buildSessionsAnalysisPayload(all, 'rsi-kaggle')
  assert.equal(payload.scope, 'rsi-kaggle')
  assert.equal(payload.count, 3)
  assert.equal(payload.stats.working, 1)
  assert.equal(payload.stats.subagents, 1)
  assert.equal(payload.sessions.length, 3)
})

test('switches to Sessions Analysis tab, inspects session metadata, and jumps to session', async () => {
  const focused: { workspaceId: string; paneKey?: string | null }[] = []
  const host = mockHost({
    requests: {
      'board.get': () => sampleSnapshot,
      'board.focusSession': (input) => {
        focused.push(input)
        return { ok: true, focusedTerminal: true }
      }
    }
  })

  const view = await mount(panel, { host })
  await view.press({ text: '会话分析' })
  assert.ok(view.find({ text: '会话分布汇总' }))
  assert.ok(view.find({ text: '匹配 3 个会话' }))

  await view.press({ text: '[claude] Train GBDT baseline' })
  assert.ok(view.find({ text: '会话详情 · Train GBDT baseline' }))
  assert.ok(view.find({ text: '子代理会话 (1)' }))

  await view.press({ text: '跳转会话/工作区' })
  assert.deepEqual(focused, [
    { workspaceId: 'repo::/tmp/kaggle-auto', paneKey: 'pane-claude-kaggle' }
  ])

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
          byBucket: { agy: 0, claude: 0, codex: 0, other: 0 }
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
      byBucket: { agy: 0, claude: 0, codex: 0, other: 0 }
    },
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
  assert.ok(view.find({ text: 'rsi-kaggle' }))
  assert.ok(view.find({ text: '0 个会话' }))
  assert.ok(view.find({ text: '未能通过 orca CLI 读取 Bot 归属与 Agent 会话' }))
  assert.deepEqual(view.errors, [])
  assert.deepEqual(view.refusals, [])
  await view.unmount()
})
