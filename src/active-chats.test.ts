import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import vm from 'node:vm'
import { mockHost, mountWorker } from 'orca/testing'
import {
  clearActiveChatsCaches,
  collectActiveChats,
  extractActiveChatsFromSources,
  extractCanonicalIds,
  scopeChatStatsForBot
} from './active-chats'
import { buildDagSnapshot } from './dag'
import { clearDagCaches, type DagCliRunner } from './dag-collector'
import {
  buildStatusBarPayload,
  MAX_STATUS_BAR_TEXT_CHARS,
  MAX_STATUS_BAR_TOOLTIP_CHARS,
  OPEN_PANEL_COMMAND_ID,
  STATUS_BAR_ITEM_ID,
  type BotWorkerRecord
} from './status-bar'
import activate, { clearWorkerCaches, deactivate } from './worker'
import type { BoardSnapshot, ChatStats, DagSnapshot } from './protocol'

const NOW = 1_796_624_300_000

function assertStrictJson(value: unknown, path = 'root'): void {
  if (value === null) return
  const t = typeof value
  if (t === 'string' || t === 'boolean') return
  if (t === 'number') {
    assert.ok(Number.isFinite(value), `${path} must be a finite number`)
    return
  }
  assert.notEqual(t, 'undefined', `${path} must not be undefined`)
  assert.notEqual(t, 'function', `${path} must not be function`)
  assert.notEqual(t, 'symbol', `${path} must not be symbol`)
  if (Array.isArray(value)) {
    value.forEach((v, idx) => assertStrictJson(v, `${path}[${idx}]`))
    return
  }
  if (t === 'object') {
    for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
      assert.notEqual(v, undefined, `${path}.${k} must not be undefined`)
      assertStrictJson(v, `${path}.${k}`)
    }
  }
}

test('active chats: strictly deduplicates dispatched workers across Host agents.list, CLI worktree ps, and bot work list', () => {
  const allWorkers: BotWorkerRecord[] = [
    {
      botName: 'rsi-kaggle',
      worker: {
        id: '85bba40d-b2be-491d-8625-e1c33b4a7aef',
        dispatchId: 'ctx_d410bfdc0d8a',
        title: 'Item 131: bot-projects-board 单独统计并展示「运行中对话窗口」（与 Worker 区分）',
        agent: 'antigravity',
        state: 'working',
        startedAt: NOW - 10_000,
        source: { source: 'app', title: 'bot看板' }
      }
    },
    {
      botName: 'dashboard',
      worker: {
        id: 'work-dash-130',
        dispatchId: 'ctx_dash130',
        title: '任务：取消 ops.egguo.com（system_dashboard）中 LiteLLM 管理页（/ai/litellm 与 /api/litellm）',
        agent: 'antigravity',
        state: 'working',
        startedAt: NOW - 20_000,
        source: { source: 'app', title: 'main' }
      }
    }
  ]

  const stats = extractActiveChatsFromSources({
    knownBotNames: ['rsi-kaggle', 'egg', 'dashboard'],
    allWorkers,
    hostAgents: [
      {
        botId: 'rsi-kaggle',
        workspaceId: 'folder:rsi-home',
        agents: [
          // Dispatched worker via explicit `task` object -> MUST be excluded
          {
            terminalId: 'term-worker-131',
            sessionId: 'bb26799e-842e-4390-b479-8d5dc7153940',
            title: 'Item 131: bot-projects-board 单独统计并展示「运行中对话窗口」（与 Worker 区分）',
            agent: 'antigravity',
            state: 'working',
            stateStartedAt: NOW - 10_000,
            task: { title: 'Item 131: bot-projects-board' }
          },
          // Coordinator chat `bot看板` (same title as worker.source.title!) -> MUST BE KEPT!
          {
            terminalId: 'term-chat-board',
            sessionId: '32e69bec-5abb-438d-8686-09bd2ae4a306',
            title: 'bot看板',
            agent: 'antigravity',
            state: 'working',
            stateStartedAt: NOW - 5_000,
            task: null
          },
          // Done chat -> MUST NOT be counted (and must override any stale CLI working entry!)
          {
            terminalId: 'term-chat-stale',
            sessionId: 'stale-done-session-1',
            title: 'rsi2',
            agent: 'antigravity',
            state: 'done',
            stateStartedAt: NOW - 60_000,
            task: null
          }
        ]
      },
      {
        botId: 'dashboard',
        workspaceId: 'folder:dash-home',
        agents: [
          // Dispatched worker matching truncated title in bot work list (even without `task` field!) -> MUST be excluded
          {
            terminalId: 'term-dash-worker',
            sessionId: 'ef1a7e84-88e8-4eb3-84b4-23f46648cbe7',
            title: '任务：取消 ops.egguo.com（system_dashboard）中 LiteLLM 管理页（/ai/litellm 与 /api/litellm...',
            agent: 'antigravity',
            state: 'working',
            stateStartedAt: NOW - 20_000,
            task: null
          }
        ]
      }
    ],
    cliWorktrees: [
      {
        worktreeId: 'folder:rsi-home',
        bot: 'rsi-kaggle',
        botHome: true,
        displayName: 'rsi-kaggle',
        agents: [
          // Same running chat appearing in CLI too -> MUST NOT be double counted
          {
            paneKey: 'structured-agent-session-32e69bec-5abb-438d-8686-09bd2ae4a306:aaa',
            orcaSessionId: '32e69bec-5abb-438d-8686-09bd2ae4a306',
            state: 'working',
            agentType: 'antigravity',
            activity: { title: 'bot看板', status: 'working' },
            stateStartedAt: NOW - 5_000
          },
          // Stale CLI row for session Host already marked `done` -> MUST be ignored
          {
            paneKey: 'structured-agent-session-stale-done-session-1:bbb',
            orcaSessionId: 'stale-done-session-1',
            state: 'working',
            agentType: 'antigravity',
            activity: { title: 'rsi2', status: 'working' },
            stateStartedAt: NOW - 60_000
          },
          // Child subagent -> MUST NOT be counted as top-level chat
          {
            paneKey: 'subagent-pane-1',
            parentPaneKey: 'structured-agent-session-32e69bec-5abb-438d-8686-09bd2ae4a306:aaa',
            state: 'working',
            agentType: 'antigravity',
            displayName: 'Subagent research',
            stateStartedAt: NOW - 4_000
          },
          // Dispatched worker only visible in CLI with worker preamble -> MUST be excluded
          {
            paneKey: 'structured-agent-session-cli-only-worker:ccc',
            orcaSessionId: 'cli-only-worker',
            state: 'working',
            agentType: 'antigravity',
            prompt: 'You are working inside Orca, a multi-agent IDE. Your task ID is: task_abc999',
            stateStartedAt: NOW - 3_000
          }
        ]
      },
      {
        worktreeId: 'folder:egg-home',
        bot: 'egg',
        botHome: true,
        displayName: 'egg',
        agents: [
          // Legitimate running chat on egg
          {
            paneKey: 'structured-agent-session-47e7b4d4-2da4-4ee3-bf30-53bc9167a966:ddd',
            orcaSessionId: '47e7b4d4-2da4-4ee3-bf30-53bc9167a966',
            state: 'working',
            agentType: 'antigravity',
            activity: { title: 'Qwen4 部署', status: 'working' },
            stateStartedAt: NOW - 8_000
          }
        ]
      }
    ]
  })

  assert.equal(stats.running, 2)
  assert.equal(stats.globalRunning, 2)
  assert.equal(stats.items.length, 2)
  assert.deepEqual(
    stats.items.map((c) => `${c.botId}/${c.title}`),
    ['rsi-kaggle/bot看板', 'egg/Qwen4 部署']
  )
  assert.equal(stats.byBot?.['rsi-kaggle']?.running, 1)
  assert.equal(stats.byBot?.egg?.running, 1)
  assert.equal(stats.byBot?.dashboard?.running, 0)

  // Scoped view for single bot preserves global counts while filtering items
  const scopedDash = scopeChatStatsForBot(stats, 'dashboard')
  assert.equal(scopedDash.running, 0)
  assert.equal(scopedDash.items.length, 0)
  assert.equal(scopedDash.globalRunning, 2)
  assert.equal(scopedDash.globalItems?.length, 2)
})

test('active chats: single workspace agents.list failure is isolated and bot chats enriches tab titles', async () => {
  clearActiveChatsCaches()
  const stats = await collectActiveChats({
    host: {
      has: (m) => m === 'agents.list',
      call: async (_method, params) => {
        if (params?.workspaceId === 'folder:broken') {
          throw new Error('workspace unavailable')
        }
        return {
          agents: [
            {
              terminalId: 'term-1',
              sessionId: 'chat-uuid-1',
              title: '12 都试一下，我想看看能把 gpu3 释放出来吗',
              agent: 'antigravity',
              state: 'working',
              stateStartedAt: NOW - 4_000,
              task: null
            }
          ]
        }
      }
    },
    hostWorkspaces: [
      { id: 'folder:broken', kind: 'folder', name: 'dashboard', project: 'Bots', path: '/Users/egg/.orca/bots/dashboard' },
      { id: 'folder:egg', kind: 'folder', name: 'egg', project: 'Bots', path: '/Users/egg/.orca/bots/egg' }
    ],
    allWorkers: [],
    knownBotNames: ['dashboard', 'egg'],
    orcaBin: 'orca',
    env: {},
    runner: async (_bin, args) => {
      if (args[0] === 'bot' && args[1] === 'chats') {
        return {
          stdout: JSON.stringify({
            ok: true,
            result: {
              bot: 'egg',
              chats: [{ id: 'chat-uuid-1', title: 'Qwen4 部署', home: false, closed: false }]
            }
          }),
          stderr: ''
        }
      }
      return { stdout: '{}', stderr: '' }
    }
  })

  assert.equal(stats.running, 1)
  assert.equal(stats.items[0].botId, 'egg')
  assert.equal(stats.items[0].title, 'Qwen4 部署')
  assert.equal(stats.byBot?.dashboard?.running, 0)
})

test('status bar: handles all 4 Worker/Chat combinations with distinct labels, tones, and <=256 char tooltips', () => {
  const baseBots = [
    {
      name: 'rsi-kaggle',
      openCount: 3,
      doneCount: 10,
      workingCount: 0,
      needsYouCount: 0,
      activeWorkerCount: 0,
      finishedWorkerCount: 10,
      totalWorkerCount: 10,
      runningChatCount: 0
    },
    {
      name: 'egg',
      openCount: 1,
      doneCount: 5,
      workingCount: 0,
      needsYouCount: 0,
      activeWorkerCount: 0,
      finishedWorkerCount: 5,
      totalWorkerCount: 5,
      runningChatCount: 0
    }
  ]

  const oneChat: ChatStats = {
    running: 1,
    globalRunning: 1,
    items: [
      {
        botId: 'rsi-kaggle',
        workspaceId: 'folder:rsi',
        sessionId: 'chat-1',
        terminalId: 'term-1',
        title: 'bot看板',
        agent: 'antigravity',
        state: 'working',
        stateStartedAt: NOW - 30_000
      }
    ],
    globalItems: [
      {
        botId: 'rsi-kaggle',
        workspaceId: 'folder:rsi',
        sessionId: 'chat-1',
        terminalId: 'term-1',
        title: 'bot看板',
        agent: 'antigravity',
        state: 'working',
        stateStartedAt: NOW - 30_000
      }
    ],
    byBot: { 'rsi-kaggle': { running: 1, items: [] } }
  }

  // Case 1: Only Workers running (2W, 0 chats)
  const workersOnlyDag = buildDagSnapshot({
    selectedBot: 'all',
    activeBotName: 'rsi-kaggle',
    bots: baseBots.map((b) =>
      b.name === 'rsi-kaggle' ? { ...b, activeWorkerCount: 2, totalWorkerCount: 12 } : b
    ),
    items: [
      { number: 10, title: '训练模型 A', status: 'in_progress', owner: { name: 'rsi-kaggle' } },
      { number: 11, title: '评测基线 B', status: 'in_progress', owner: { name: 'rsi-kaggle' } }
    ],
    workers: [
      { id: 'w1', dispatchId: 'ctx_1', title: '训练模型 A', state: 'working', startedAt: NOW - 5_000 },
      { id: 'w2', dispatchId: 'ctx_2', title: '评测基线 B', state: 'working', startedAt: NOW - 4_000 }
    ]
  })
  const pWorkersOnly = buildStatusBarPayload({ dag: workersOnlyDag, now: NOW })
  assert.equal(pWorkersOnly.text, '运行 2W')
  assert.equal(pWorkersOnly.tone, 'success')
  assert.ok(pWorkersOnly.tooltip.includes('▶ 运行(2W):'))
  assert.ok(!pWorkersOnly.tooltip.includes('💬 对话'))
  assert.ok(pWorkersOnly.tooltip.length <= MAX_STATUS_BAR_TOOLTIP_CHARS)

  // Case 2: Only Chats running (0W, 1 chat) — MUST NOT say 全部空闲!
  const chatsOnlyDag = buildDagSnapshot({
    selectedBot: 'all',
    activeBotName: 'rsi-kaggle',
    bots: baseBots.map((b) => (b.name === 'rsi-kaggle' ? { ...b, openCount: 0, runningChatCount: 1 } : { ...b, openCount: 0 })),
    items: [],
    workers: []
  })
  const pChatsOnly = buildStatusBarPayload({ dag: chatsOnlyDag, chatStats: oneChat, now: NOW })
  assert.equal(pChatsOnly.text, '运行 1对话')
  assert.equal(pChatsOnly.tone, 'success')
  assert.equal(pChatsOnly.icon, 'bot')
  assert.ok(pChatsOnly.tooltip.includes('💬 对话(1): rsi-kaggle/bot看板'))
  assert.ok(!pChatsOnly.tooltip.includes('▶ 运行(0W)'))
  assert.ok(pChatsOnly.tooltip.length <= MAX_STATUS_BAR_TOOLTIP_CHARS)

  // Case 3: Workers + Chats simultaneously + blockers (2W + 1对话 · 1阻塞 · 1等待)
  const bothDag = buildDagSnapshot({
    selectedBot: 'all',
    activeBotName: 'rsi-kaggle',
    bots: baseBots.map((b) =>
      b.name === 'rsi-kaggle'
        ? { ...b, activeWorkerCount: 2, totalWorkerCount: 12, runningChatCount: 1 }
        : b
    ),
    items: [
      { number: 89, title: 'NTL 提榜等待出分', status: 'waiting', owner: { name: 'rsi-kaggle' } },
      {
        number: 128,
        title: 'NTL 复盘与二轮提交',
        description: 'depends_on: item:89',
        status: 'planned',
        owner: { name: 'rsi-kaggle' }
      },
      { number: 131, title: 'bot-projects-board v0.5.4', status: 'in_progress', owner: { name: 'rsi-kaggle' } }
    ],
    workers: [
      { id: 'w1', dispatchId: 'ctx_1', title: 'Item 131', state: 'working', startedAt: NOW - 5_000 },
      { id: 'w2', dispatchId: 'ctx_2', title: 'Item 130', state: 'working', startedAt: NOW - 4_000 }
    ]
  })
  const pBoth = buildStatusBarPayload({ dag: bothDag, chatStats: oneChat, now: NOW })
  assert.equal(pBoth.text, '并发 3 (2W+1对话) · 1阻塞 · 1等待')
  assert.equal(pBoth.tone, 'warning')
  assert.ok(pBoth.tooltip.includes('💬 对话(1): rsi-kaggle/bot看板'))
  assert.ok(pBoth.tooltip.includes('▶ 运行(2W):'))
  assert.ok(pBoth.tooltip.length <= MAX_STATUS_BAR_TOOLTIP_CHARS)
  assert.ok(pBoth.text.length <= MAX_STATUS_BAR_TEXT_CHARS)

  // Case 4: All idle (0W, 0 chats, 0 blockers)
  const idleDag = buildDagSnapshot({
    selectedBot: 'all',
    activeBotName: 'rsi-kaggle',
    bots: baseBots.map((b) => ({ ...b, openCount: 0 })),
    items: [],
    workers: []
  })
  const pIdle = buildStatusBarPayload({ dag: idleDag, now: NOW })
  assert.equal(pIdle.text, '全部空闲')
  assert.equal(pIdle.tone, 'neutral')
  assert.ok(pIdle.tooltip.length <= MAX_STATUS_BAR_TOOLTIP_CHARS)

  // Heavy stress test with 6 active chats + 4 workers + needs_you + blocked + waiting -> strictly <= 256 chars
  const manyChats: ChatStats = {
    running: 6,
    globalRunning: 6,
    items: Array.from({ length: 6 }, (_, i) => ({
      botId: i % 2 === 0 ? 'rsi-kaggle' : 'dashboard',
      workspaceId: `folder:b${i}`,
      sessionId: `chat-${i}`,
      terminalId: `term-${i}`,
      title: `超长运行中对话窗口标题测试案例编号${i + 1}`,
      agent: 'antigravity',
      state: 'working' as const,
      stateStartedAt: NOW - i * 1000
    }))
  }
  const stressDag = buildDagSnapshot({
    selectedBot: 'all',
    activeBotName: 'rsi-kaggle',
    bots: baseBots.map((b) => ({ ...b, activeWorkerCount: 2, totalWorkerCount: 50, runningChatCount: 3 })),
    items: [
      { number: 1, title: '需要拍板的长标题任务甲乙丙丁戊己庚辛', status: 'needs_you', owner: { name: 'rsi-kaggle' } },
      { number: 2, title: '外部等待长标题任务甲乙丙丁戊己庚辛', status: 'waiting', owner: { name: 'rsi-kaggle' } },
      { number: 3, title: '被阻塞的长标题任务甲乙丙丁', description: 'depends_on: item:2', status: 'planned', owner: { name: 'rsi-kaggle' } },
      { number: 4, title: '正在跑的长标题任务甲乙丙丁', status: 'in_progress', owner: { name: 'rsi-kaggle' } }
    ],
    workers: [
      { id: 'w1', dispatchId: 'ctx_1', title: 'Worker 1', state: 'working', startedAt: NOW - 1000 },
      { id: 'w2', dispatchId: 'ctx_2', title: 'Worker 2', state: 'working', startedAt: NOW - 2000 },
      { id: 'w3', dispatchId: 'ctx_3', title: '失联任务标题很长很长', state: 'unverifiable', startedAt: NOW - 5000 }
    ]
  })
  const pStress = buildStatusBarPayload({
    dag: stressDag,
    allWorkers: [
      { botName: 'rsi-kaggle', worker: { id: 'w3', dispatchId: 'ctx_3', title: '失联任务标题很长很长', state: 'unverifiable', startedAt: NOW - 5000 } }
    ],
    chatStats: manyChats,
    now: NOW
  })
  assert.equal(pStress.tone, 'danger')
  assert.ok(pStress.text.length <= MAX_STATUS_BAR_TEXT_CHARS)
  assert.ok(pStress.tooltip.length <= MAX_STATUS_BAR_TOOLTIP_CHARS)
})

test('worker integration: board.get, dag.get, and statusBar.update emit strict JSON chatStats without worker double-counting', async () => {
  clearWorkerCaches()
  clearDagCaches()
  clearActiveChatsCaches()

  const host = mockHost({
    results: {
      'workspace.list': {
        workspaces: [
          {
            id: 'folder:rsi-home',
            kind: 'folder',
            name: 'rsi-kaggle',
            project: 'Bots',
            path: '/Users/egg/.orca/bots/rsi-kaggle',
            branch: null,
            hostId: 'local',
            status: { state: 'working', unread: false, terminalCount: 2, lastActivityAt: NOW }
          },
          {
            id: 'folder:egg-home',
            kind: 'folder',
            name: 'egg',
            project: 'Bots',
            path: '/Users/egg/.orca/bots/egg',
            branch: null,
            hostId: 'local',
            status: { state: 'working', unread: false, terminalCount: 1, lastActivityAt: NOW }
          }
        ],
        truncated: false
      },
      'workspace.readContext': {
        workspaceId: 'folder:rsi-home',
        displayName: 'rsi-kaggle',
        branch: '',
        terminals: []
      },
      'agents.list': (params: { workspaceId?: string }) => {
        if (params?.workspaceId === 'folder:rsi-home') {
          return {
            agents: [
              // Worker (has task) -> excluded from chatStats
              {
                terminalId: 'term-w-131',
                sessionId: 'worker-sess-131',
                title: 'Item 131: active chats',
                agent: 'antigravity',
                state: 'working',
                stateStartedAt: NOW - 5_000,
                task: { title: 'Item 131: active chats' }
              },
              // Real chat -> included in chatStats
              {
                terminalId: 'term-chat-kb',
                sessionId: 'chat-kb-1',
                title: 'bot看板',
                agent: 'antigravity',
                state: 'working',
                stateStartedAt: NOW - 3_000,
                task: null
              }
            ]
          }
        }
        if (params?.workspaceId === 'folder:egg-home') {
          return {
            agents: [
              {
                terminalId: 'term-chat-qwen',
                sessionId: 'chat-qwen-1',
                title: 'Qwen4 部署',
                agent: 'claude',
                state: 'working',
                stateStartedAt: NOW - 2_000,
                task: null
              }
            ]
          }
        }
        return { agents: [] }
      },
      'workspace.open': { opened: true },
      'terminal.focus': { focused: true },
      'statusBar.update': { ok: true }
    }
  })

  const cliRunner: DagCliRunner = async (_bin, args) => {
    if (args[0] === 'bot' && args[1] === 'list') {
      return {
        stdout: JSON.stringify({
          ok: true,
          result: { bots: [{ name: 'rsi-kaggle', self: true }, { name: 'egg' }] }
        }),
        stderr: ''
      }
    }
    if (args[0] === 'bot' && args[1] === 'item' && args[2] === 'list') {
      const bot = args[args.indexOf('--bot') + 1]
      const items =
        bot === 'rsi-kaggle'
          ? [{ number: 131, title: 'active chats', status: 'in_progress', owner: { name: 'rsi-kaggle' } }]
          : []
      return { stdout: JSON.stringify({ ok: true, result: { items } }), stderr: '' }
    }
    if (args[0] === 'bot' && args[1] === 'item' && args[2] === 'show') {
      return { stdout: JSON.stringify({ ok: true, result: { events: [] } }), stderr: '' }
    }
    if (args[0] === 'bot' && args[1] === 'work' && args[2] === 'list') {
      const bot = args[args.indexOf('--bot') + 1]
      const items =
        bot === 'rsi-kaggle'
          ? [
              {
                id: 'w-131',
                dispatchId: 'ctx_131',
                title: 'Item 131: active chats',
                agent: 'antigravity',
                state: 'working',
                startedAt: NOW - 5_000,
                source: { source: 'app', title: 'bot看板' }
              }
            ]
          : []
      return { stdout: JSON.stringify({ ok: true, result: { items } }), stderr: '' }
    }
    if (args[0] === 'bot' && args[1] === 'chats' && args[2] === 'open') {
      return { stdout: JSON.stringify({ ok: true, result: { opened: true } }), stderr: '' }
    }
    if (args[0] === 'bot' && args[1] === 'chats') {
      const bot = args[args.indexOf('--bot') + 1]
      const chats =
        bot === 'rsi-kaggle'
          ? [{ id: 'chat-kb-1', title: 'bot看板' }]
          : [{ id: 'chat-qwen-1', title: 'Qwen4 部署' }]
      return { stdout: JSON.stringify({ ok: true, result: { bot, chats } }), stderr: '' }
    }
    if (args[0] === 'worktree' && args[1] === 'ps') {
      return {
        stdout: JSON.stringify({
          ok: true,
          result: {
            worktrees: [
              {
                worktreeId: 'folder:rsi-home',
                workspaceKind: 'folder-workspace',
                bot: 'rsi-kaggle',
                botHome: true,
                displayName: 'rsi-kaggle',
                path: '/Users/egg/.orca/bots/rsi-kaggle',
                status: 'working',
                agents: []
              },
              {
                worktreeId: 'folder:egg-home',
                workspaceKind: 'folder-workspace',
                bot: 'egg',
                botHome: true,
                displayName: 'egg',
                path: '/Users/egg/.orca/bots/egg',
                status: 'working',
                agents: []
              }
            ]
          }
        }),
        stderr: ''
      }
    }
    return { stdout: JSON.stringify({ ok: true, result: {} }), stderr: '' }
  }

  const worker = await mountWorker(
    {
      default: (orca) =>
        activate(orca, {
          cliRunner,
          skipExternalCache: true,
          statusBarInitialDelayMs: 0,
          statusBarPollMs: 60_000,
          statusBarNow: () => NOW
        }),
      deactivate
    },
    { host, commands: [OPEN_PANEL_COMMAND_ID] }
  )

  await new Promise((r) => setTimeout(r, 60))

  // 1) dag.get scoped to rsi-kaggle: 1 active worker, 1 scoped chat, 2 global chats
  const dagResp = (await worker.request('dag.get', { botName: 'rsi-kaggle' })) as DagSnapshot
  assertStrictJson(dagResp)
  assert.equal(dagResp.stats.activeWorkers, 1)
  assert.equal(dagResp.stats.runningChats, 1)
  assert.equal(dagResp.stats.globalRunningChats, 2)
  assert.equal(dagResp.chatStats?.running, 1)
  assert.equal(dagResp.chatStats?.globalRunning, 2)
  assert.deepEqual(
    dagResp.chatStats?.items.map((c) => c.title),
    ['bot看板']
  )
  assert.equal(dagResp.bots.find((b) => b.name === 'egg')?.runningChatCount, 1)

  // 2) board.get global chatStats + per-bot chatStats (strict JSON)
  const boardResp = (await worker.request('board.get')) as BoardSnapshot
  assertStrictJson(boardResp)
  assert.equal(boardResp.workerStats?.active, 1)
  assert.equal(boardResp.chatStats?.running, 2)
  assert.equal(boardResp.bots.find((b) => b.name === 'rsi-kaggle')?.chatStats?.running, 1)
  assert.equal(boardResp.bots.find((b) => b.name === 'egg')?.chatStats?.running, 1)

  // 3) statusBar.update clearly shows 1W + 2对话 and tooltips separate 💬 对话(2) & ▶ 运行(1W)
  const updates = host.callsOf('statusBar.update') as Array<{
    id: string
    text: string
    tone: string
    tooltip: string
  }>
  assert.ok(updates.length >= 1)
  const latest = updates[updates.length - 1]
  assert.equal(latest.id, STATUS_BAR_ITEM_ID)
  assert.equal(latest.text, '并发 3 (1W+2对话)')
  assert.equal(latest.tone, 'success')
  assert.ok(latest.tooltip.includes('💬 对话(2):'))
  assert.ok(latest.tooltip.includes('▶ 运行(1W):'))
  assert.ok(latest.tooltip.length <= MAX_STATUS_BAR_TOOLTIP_CHARS)

  // 4) dag.openItem with active chat jumps cleanly
  const openResp = (await worker.request('dag.openItem', {
    botName: 'egg',
    chatId: 'chat-qwen-1',
    workspaceId: 'folder:egg-home',
    terminalId: 'term-chat-qwen'
  })) as { ok: boolean; openedChat: boolean; openedWorkspace: boolean }
  assert.equal(openResp.ok, true)
  assert.equal(openResp.openedWorkspace, true)
  assert.equal(openResp.openedChat, true)

  await worker.deactivate()
})

test('panel UI v0.5.5: defaults to all bots, auto-expands Active Chats list when running > 0, collapses/expands on header click, and resets to all on panel.focusScope', async () => {
  const appJs = readFileSync(join(process.cwd(), 'panel/app.js'), 'utf8')
  let html = ''
  let clickHandler: ((ev: unknown) => void) | null = null
  let changeHandler: ((ev: unknown) => void) | null = null
  const panelEventHandlers = new Map<string, (payload: unknown) => void>()
  const requests: Array<{ name: string; input: Record<string, unknown> }> = []

  const rootEl = {
    get innerHTML() {
      return html
    },
    set innerHTML(v: string) {
      html = String(v)
    },
    addEventListener(evt: string, fn: (ev: unknown) => void) {
      if (evt === 'click') clickHandler = fn
      if (evt === 'change') changeHandler = fn
    },
    removeEventListener() {},
    querySelector: () => null,
    querySelectorAll: () => []
  }

  const click = async (attrs: Record<string, string>) => {
    assert.ok(clickHandler, 'click handler registered')
    const el = {
      getAttribute: (k: string) => (k in attrs ? attrs[k] : null),
      closest: (sel: string) => (sel === '[data-action]' ? el : null)
    }
    clickHandler!({ target: el })
    await new Promise((r) => setTimeout(r, 15))
  }

  const mockChatStats: ChatStats = {
    running: 2,
    globalRunning: 2,
    items: [
      {
        botId: 'rsi-kaggle',
        workspaceId: 'folder:rsi',
        sessionId: 'chat-rsi-1',
        terminalId: 'term-rsi-1',
        title: 'bot看板',
        agent: 'antigravity',
        state: 'working',
        stateStartedAt: NOW - 15_000
      },
      {
        botId: 'egg',
        workspaceId: 'folder:egg',
        sessionId: 'chat-egg-1',
        terminalId: 'term-egg-1',
        title: 'Qwen4 部署',
        agent: 'claude',
        state: 'working',
        stateStartedAt: NOW - 8_000
      }
    ],
    globalItems: [
      {
        botId: 'rsi-kaggle',
        workspaceId: 'folder:rsi',
        sessionId: 'chat-rsi-1',
        terminalId: 'term-rsi-1',
        title: 'bot看板',
        agent: 'antigravity',
        state: 'working',
        stateStartedAt: NOW - 15_000
      },
      {
        botId: 'egg',
        workspaceId: 'folder:egg',
        sessionId: 'chat-egg-1',
        terminalId: 'term-egg-1',
        title: 'Qwen4 部署',
        agent: 'claude',
        state: 'working',
        stateStartedAt: NOW - 8_000
      }
    ],
    byBot: {
      'rsi-kaggle': {
        running: 1,
        items: [
          {
            botId: 'rsi-kaggle',
            workspaceId: 'folder:rsi',
            sessionId: 'chat-rsi-1',
            terminalId: 'term-rsi-1',
            title: 'bot看板',
            agent: 'antigravity',
            state: 'working',
            stateStartedAt: NOW - 15_000
          }
        ]
      },
      egg: {
        running: 1,
        items: [
          {
            botId: 'egg',
            workspaceId: 'folder:egg',
            sessionId: 'chat-egg-1',
            terminalId: 'term-egg-1',
            title: 'Qwen4 部署',
            agent: 'claude',
            state: 'working',
            stateStartedAt: NOW - 8_000
          }
        ]
      }
    }
  }

  let zeroChatMode = false

  const sandbox: Record<string, unknown> = {
    console,
    setTimeout,
    clearTimeout,
    setInterval: () => 1,
    clearInterval: () => {},
    Date,
    Math,
    JSON,
    Number,
    String,
    Array,
    Object,
    Set,
    Map,
    Boolean,
    Promise,
    navigator: {},
    document: {
      visibilityState: 'visible',
      documentElement: { classList: { toggle() {} } },
      getElementById: (id: string) => (id === 'app' ? rootEl : null),
      querySelector: () => null,
      addEventListener() {},
      removeEventListener() {}
    },
    window: {
      innerWidth: 520,
      addEventListener() {},
      removeEventListener() {},
      orca: {
        plugin: {
          request: async (name: string, input: Record<string, unknown>) => {
            requests.push({ name, input })
            if (name === 'dag.get') {
              const reqBot = typeof input?.botName === 'string' && input.botName ? input.botName : 'all'
              const effectiveChatStats: ChatStats = zeroChatMode
                ? { running: 0, globalRunning: 0, items: [], globalItems: [], byBot: {} }
                : reqBot === 'all'
                  ? mockChatStats
                  : scopeChatStatsForBot(mockChatStats, reqBot)
              return {
                selectedBot: reqBot,
                activeBotName: 'rsi-kaggle',
                bots: [
                  {
                    name: 'rsi-kaggle',
                    openCount: 1,
                    doneCount: 5,
                    workingCount: 1,
                    needsYouCount: 0,
                    activeWorkerCount: 1,
                    finishedWorkerCount: 9,
                    totalWorkerCount: 10,
                    runningChatCount: zeroChatMode ? 0 : 1
                  },
                  {
                    name: 'egg',
                    openCount: 0,
                    doneCount: 2,
                    workingCount: 0,
                    needsYouCount: 0,
                    activeWorkerCount: 0,
                    finishedWorkerCount: 4,
                    totalWorkerCount: 4,
                    runningChatCount: zeroChatMode ? 0 : 1
                  }
                ],
                nodes: [],
                edges: [],
                globalNeedsYouItems: [],
                chatStats: effectiveChatStats,
                stats: {
                  totalOpen: 1,
                  totalAll: 1,
                  working: 1,
                  ready: 0,
                  blocked: 0,
                  needsYou: 0,
                  globalNeedsYou: 0,
                  waiting: 0,
                  done: 0,
                  cancelled: 0,
                  activeWorkers: 1,
                  finishedWorkers: 9,
                  totalWorkers: 10,
                  globalActiveWorkers: 1,
                  globalFinishedWorkers: 13,
                  globalTotalWorkers: 14,
                  runningChats: effectiveChatStats.running,
                  globalRunningChats: effectiveChatStats.globalRunning ?? 0,
                  edgeCount: 0,
                  cycleEdgeCount: 0
                },
                note: null,
                updatedAt: NOW
              }
            }
            if (name === 'board.get') {
              return {
                bots: [
                  {
                    name: 'rsi-kaggle',
                    workspaceId: 'folder:rsi',
                    path: '/Users/egg/.orca/bots/rsi-kaggle',
                    hostId: 'local',
                    status: 'working',
                    lastActivityAt: NOW,
                    projects: [],
                    homeSessions: [],
                    sessionStats: { total: 2, working: 1, subagents: 0, orca: 2, external: 0, byBucket: { agy: 2, claude: 0, codex: 0, other: 0 }, byCategory: {} },
                    workerStats: { active: 1, finished: 9, total: 10 },
                    chatStats: mockChatStats.byBot!['rsi-kaggle'],
                    needsYouCount: 0,
                    config: null
                  },
                  {
                    name: 'egg',
                    workspaceId: 'folder:egg',
                    path: '/Users/egg/.orca/bots/egg',
                    hostId: 'local',
                    status: 'working',
                    lastActivityAt: NOW,
                    projects: [],
                    homeSessions: [],
                    sessionStats: { total: 1, working: 1, subagents: 0, orca: 1, external: 0, byBucket: { agy: 0, claude: 1, codex: 0, other: 0 }, byCategory: {} },
                    workerStats: { active: 0, finished: 4, total: 4 },
                    chatStats: mockChatStats.byBot!.egg,
                    needsYouCount: 0,
                    config: null
                  }
                ],
                unassigned: [],
                sessions: [],
                sessionStats: { total: 3, working: 2, subagents: 0, orca: 3, external: 0, byBucket: { agy: 2, claude: 1, codex: 0, other: 0 }, byCategory: {} },
                workerStats: { active: 1, finished: 13, total: 14 },
                chatStats: {
                  running: 2,
                  globalRunning: 2,
                  items: mockChatStats.globalItems,
                  globalItems: mockChatStats.globalItems,
                  byBot: mockChatStats.byBot
                },
                needsYouItems: [],
                categories: [],
                externalDiscoveryEnabled: false,
                externalSessionCount: 0,
                activeBotName: 'rsi-kaggle',
                focusedWorkspaceId: 'folder:rsi',
                showUnassigned: false,
                source: 'cli+host',
                note: null,
                updatedAt: NOW
              }
            }
            if (name === 'dag.openItem') {
              return { ok: true, openedChat: true, openedWorkspace: true, message: '已跳转对话' }
            }
            return { ok: true }
          },
          on: (evt: string, fn: (payload: unknown) => void) => {
            panelEventHandlers.set(evt, fn)
            return { dispose: () => {} }
          }
        },
        on: () => ({ dispose: () => {} })
      }
    }
  }
  sandbox.window = Object.assign(sandbox.window as Record<string, unknown>, {
    window: sandbox.window,
    document: sandbox.document,
    navigator: sandbox.navigator
  })

  vm.runInNewContext(appJs, sandbox)
  await new Promise((r) => setTimeout(r, 20))

  // 1) Initial load defaults to botName='all', renders v0.5.5 footer, and DIRECTLY expands Active Chats list when running > 0
  const firstDagReq = requests.find((r) => r.name === 'dag.get')
  assert.equal(firstDagReq?.input?.botName, 'all')
  assert.ok(html.includes('💬 运行中对话'))
  assert.ok(html.includes('chat-metric-pill is-live'))
  assert.ok(html.includes('v0.10.0'))
  assert.ok(html.includes('active-chats-panel'), 'Active Chats section must auto-expand when running > 0')
  assert.ok(html.includes('chat-bot-chip'))
  assert.ok(html.includes('bot看板'))
  assert.ok(html.includes('Qwen4 部署'))
  assert.ok(html.indexOf('value="all" selected') < html.indexOf('value="rsi-kaggle"'), 'All Bots option should be first and selected')

  // 2) Clicking header / toggle button collapses Active Chats list, and clicking again re-expands it
  await click({ 'data-action': 'dag-toggle-active-chats' })
  assert.ok(!html.includes('active-chats-panel'), 'clicking toggle collapses active-chats-panel')
  await click({ 'data-action': 'dag-toggle-active-chats' })
  assert.ok(html.includes('active-chats-panel'), 'clicking toggle again re-expands active-chats-panel')

  // 3) Clicking an active chat row jumps via dag.openItem with workspaceId, sessionId, terminalId
  await click({
    'data-action': 'open-active-chat',
    'data-bot': 'egg',
    'data-workspace': 'folder:egg',
    'data-session': 'chat-egg-1',
    'data-terminal': 'term-egg-1'
  })
  const jumpCall = requests.find((r) => r.name === 'dag.openItem')
  assert.ok(jumpCall)
  assert.equal(jumpCall!.input.botName, 'egg')
  assert.equal(jumpCall!.input.chatId, 'chat-egg-1')
  assert.equal(jumpCall!.input.workspaceId, 'folder:egg')
  assert.equal(jumpCall!.input.terminalId, 'term-egg-1')

  // 4) User manually switches to single bot ('egg'), then `panel.focusScope` (from openPanel) switches back to 'all'
  assert.ok(changeHandler, 'change handler registered')
  changeHandler!({
    target: {
      getAttribute: (k: string) => (k === 'data-action' ? 'dag-select-bot' : null),
      value: 'egg'
    }
  })
  await new Promise((r) => setTimeout(r, 20))
  assert.equal(requests.filter((r) => r.name === 'dag.get').at(-1)?.input?.botName, 'egg')

  const focusHandler = panelEventHandlers.get('panel.focusScope')
  assert.ok(focusHandler, 'panel.focusScope listener must be registered')
  focusHandler!({ botName: 'all', view: 'dag' })
  await new Promise((r) => setTimeout(r, 20))
  assert.equal(requests.filter((r) => r.name === 'dag.get').at(-1)?.input?.botName, 'all')

  // 5) Board List view defaults to All Bots tab and auto-expands Active Chats list when running > 0
  await click({ 'data-action': 'switch-view', 'data-view': 'board' })
  assert.ok(html.includes('💬 对话运行中'))
  assert.ok(html.includes('data-action="board-toggle-active-chats"'))
  assert.ok(html.includes('data-action="board-toggle-bot-chats"'))
  assert.ok(html.includes('active-chats-panel'), 'Board view must auto-expand active-chats-panel when running > 0')
  assert.ok(html.includes('Qwen4 部署'))

  await click({ 'data-action': 'board-toggle-active-chats' })
  assert.ok(!html.includes('active-chats-panel'))

  await click({ 'data-action': 'board-toggle-bot-chats', 'data-bot': 'rsi-kaggle' })
  assert.ok(html.includes('board-chats-inline'))
  assert.ok(html.includes('bot看板'))

  await click({ 'data-action': 'board-tab', 'data-tab': 'all' })
  await click({ 'data-action': 'board-toggle-bot-chats', 'data-bot': 'egg' })
  assert.ok(html.includes('Qwen4 部署'))

  // 6) When running chats drops to 0, auto mode keeps active-chats-panel collapsed cleanly
  zeroChatMode = true
  focusHandler!({ botName: 'all', view: 'dag' })
  await new Promise((r) => setTimeout(r, 20))
  assert.ok(!html.includes('active-chats-panel'), 'Active Chats section must stay collapsed when running === 0')
})

test('v0.5.5 regression: canonical ID dedup eliminates Host+CLI double-count, preserves real titles, and excludes monitoring & parentPaneKey child workers across sources', () => {
  const realChatUuid = '47e7b4d4-2da4-4ee3-bf30-53bc9167a966'
  const realChatSubUuid = 'd26f2e6f-03d8-424d-a0f8-a7c558d3b261'
  const monitoringUuid = '2b82a37c-24d0-4197-999d-5c74feb8586f'
  const monitoringSubUuid = 'c64b9eeb-ed50-42c0-a19d-b2330257bc21'
  const childWorkerUuid = '1339d52c-797d-4356-9d03-3882b91be18f'
  const childWorkerSubUuid = '7ce1b413-2f56-4c00-af75-f3cd9dada97a'
  const parentChatPane = 'structured-agent-session-32e69bec-5abb-438d-8686-09bd2ae4a306:bd235aa0-b62b-43f3-ab14-6c75ad1e4e83'

  // Verify canonical ID extraction handles all real Orca ID prefixes and bare UUIDs
  const canon = extractCanonicalIds({
    sessionId: `orca_session_id:${realChatUuid}`,
    terminalId: `structured-agent-session-${realChatUuid}:${realChatSubUuid}`
  })
  assert.ok(canon.has(realChatUuid))
  assert.ok(canon.has(realChatSubUuid))
  assert.ok(canon.has(`structured-agent-session-${realChatUuid}:${realChatSubUuid}`))

  const stats = extractActiveChatsFromSources({
    hostAgents: [
      {
        botId: 'egg',
        workspaceId: 'folder:egg',
        agents: [
          // 1) Same real chat as CLI, but Host uses structured-agent-session terminalId + sub-UUID sessionId + null title
          {
            terminalId: `structured-agent-session-${realChatUuid}:${realChatSubUuid}`,
            sessionId: realChatSubUuid,
            title: null,
            agent: 'antigravity',
            state: 'working',
            stateStartedAt: NOW - 12_000,
            task: null
          },
          // 2) Monitoring coordinator chat: Host lacks workingMode and reports state='working' with null title!
          {
            terminalId: `structured-agent-session-${monitoringUuid}:${monitoringSubUuid}`,
            sessionId: `orca_session_id:${monitoringUuid}`,
            title: null,
            agent: 'claude',
            state: 'working',
            stateStartedAt: NOW - 30_000,
            task: null
          }
        ]
      },
      {
        botId: 'rsi-kaggle',
        workspaceId: 'folder:rsi',
        agents: [
          // 3) Child Worker: Host reports state='working', task=null, title=null (no parentPaneKey on Host)
          {
            terminalId: `structured-agent-session-${childWorkerUuid}:${childWorkerSubUuid}`,
            sessionId: childWorkerUuid,
            title: null,
            agent: 'antigravity',
            state: 'working',
            stateStartedAt: NOW - 5_000,
            task: null
          }
        ]
      }
    ],
    cliWorktrees: [
      {
        worktreeId: 'folder:egg',
        bot: 'egg',
        botHome: true,
        agents: [
          // 1) CLI counterpart of real chat with orcaSessionId + address + activity.title
          {
            paneKey: `structured-agent-session-${realChatUuid}:${realChatSubUuid}`,
            address: `orca_session_id:${realChatUuid}`,
            orcaSessionId: realChatUuid,
            parentPaneKey: null,
            state: 'working',
            workingMode: null,
            agentType: 'antigravity',
            activity: { title: 'Qwen4 部署', status: 'working' },
            stateStartedAt: NOW - 12_000
          },
          // 2) CLI counterpart of monitoring coordinator: state='working' + workingMode='monitoring'
          {
            paneKey: `structured-agent-session-${monitoringUuid}:${monitoringSubUuid}`,
            address: `orca_session_id:${monitoringUuid}`,
            orcaSessionId: monitoringUuid,
            parentPaneKey: null,
            state: 'working',
            workingMode: 'monitoring',
            agentType: 'claude',
            activity: { title: 'ai 播客', status: 'monitoring' },
            stateStartedAt: NOW - 30_000
          }
        ]
      },
      {
        worktreeId: 'folder:rsi',
        bot: 'rsi-kaggle',
        botHome: true,
        agents: [
          // 3) CLI counterpart of child Worker: parentPaneKey != null
          {
            paneKey: `structured-agent-session-${childWorkerUuid}:${childWorkerSubUuid}`,
            address: `orca_session_id:${childWorkerUuid}`,
            orcaSessionId: childWorkerUuid,
            parentPaneKey: parentChatPane,
            state: 'working',
            workingMode: null,
            agentType: 'antigravity',
            activity: { title: 'Feat studies sections', status: 'working', childOf: parentChatPane },
            stateStartedAt: NOW - 5_000
          }
        ]
      }
    ],
    allWorkers: [],
    chatTitlesByBot: new Map([
      ['egg', new Map([[realChatUuid, 'Qwen4 部署']])]
    ]),
    knownBotNames: ['egg', 'rsi-kaggle', 'dashboard']
  })

  // Strictly 1 real running chat (NOT 2x doubled, NO monitoring 'ai 播客', NO child worker, NO '未命名对话')
  assert.equal(stats.running, 1)
  assert.equal(stats.globalRunning, 1)
  assert.equal(stats.items.length, 1)
  assert.equal(stats.items[0].botId, 'egg')
  assert.equal(stats.items[0].sessionId, realChatUuid)
  assert.equal(stats.items[0].title, 'Qwen4 部署')
  assert.equal(stats.byBot?.egg?.running, 1)
  assert.equal(stats.byBot?.['rsi-kaggle']?.running, 0)
})

test('v0.5.5 regression: real Orca Host structured-session rows (terminalId=null, title=null, provider sessionId != orcaSessionId) deduplicate via state fingerprint and never emit 未命名对话 ghosts', () => {
  const realChatUuid = '47e7b4d4-2da4-4ee3-bf30-53bc9167a966'
  const realChatSubUuid = 'd26f2e6f-03d8-424d-a0f8-a7c558d3b261'
  const monitoringUuid = '2b82a37c-24d0-4197-999d-5c74feb8586f'
  const monitoringSubUuid = 'c64b9eeb-ed50-42c0-a19d-b2330257bc21'
  const childWorkerUuid = '9574269e-5ad9-43c7-9eb2-4a3e48ee37a8'
  const childWorkerSubUuid = '57f112eb-314c-460c-ac2d-a3bd2fdad839'
  const parentChatPane = 'structured-agent-session-6c06e1b7-68d9-4ee0-a1a0-c271fde0d9e6:d193a721-5920-492e-a661-3d406fdc0c42'

  const stats = extractActiveChatsFromSources({
    hostAgents: [
      {
        botId: 'egg',
        workspaceId: 'folder:egg',
        agents: [
          // Real Orca Host shape for structured bot chat: terminalId=null, title=null, sessionId=provider UUID (differs from orcaSessionId!)
          {
            terminalId: null,
            sessionId: 'provider-agy-conv-11111111-1111-1111-1111-111111111111',
            title: null,
            agent: 'antigravity',
            state: 'working',
            stateStartedAt: NOW - 21 * 60_000,
            task: null
          },
          // Host shadow of monitoring chat whose stateStartedAt drifted 3s from CLI
          {
            terminalId: null,
            sessionId: 'provider-claude-conv-22222222-2222-2222-2222-222222222222',
            title: null,
            agent: 'claude',
            state: 'working',
            stateStartedAt: NOW - 3_000,
            task: null
          }
        ]
      },
      {
        botId: 'dashboard',
        workspaceId: 'folder:dashboard',
        agents: [
          // Host shadow of child Worker with terminalId=null, title=null, task=null, matching CLI stateStartedAt
          {
            terminalId: null,
            sessionId: 'provider-agy-worker-33333333-3333-3333-3333-333333333333',
            title: null,
            agent: 'antigravity',
            state: 'working',
            stateStartedAt: NOW - 21 * 60_000,
            task: null
          }
        ]
      }
    ],
    cliWorktrees: [
      {
        worktreeId: 'folder:egg',
        bot: 'egg',
        botHome: true,
        agents: [
          {
            paneKey: `structured-agent-session-${realChatUuid}:${realChatSubUuid}`,
            address: `orca_session_id:${realChatUuid}`,
            orcaSessionId: realChatUuid,
            parentPaneKey: null,
            state: 'working',
            workingMode: null,
            agentType: 'antigravity',
            activity: { title: 'Qwen4 部署', status: 'working' },
            stateStartedAt: NOW - 21 * 60_000
          },
          {
            paneKey: `structured-agent-session-${monitoringUuid}:${monitoringSubUuid}`,
            address: `orca_session_id:${monitoringUuid}`,
            orcaSessionId: monitoringUuid,
            parentPaneKey: null,
            state: 'working',
            workingMode: 'monitoring',
            agentType: 'claude',
            activity: { title: 'ai 播客', status: 'monitoring' },
            stateStartedAt: NOW - 60_000
          }
        ]
      },
      {
        worktreeId: 'folder:dashboard',
        bot: 'dashboard',
        botHome: true,
        agents: [
          {
            paneKey: `structured-agent-session-${childWorkerUuid}:${childWorkerSubUuid}`,
            address: `orca_session_id:${childWorkerUuid}`,
            orcaSessionId: childWorkerUuid,
            parentPaneKey: parentChatPane,
            state: 'working',
            workingMode: null,
            agentType: 'antigravity',
            activity: { title: '任务目标：system_dashboard...', status: 'working', childOf: parentChatPane },
            stateStartedAt: NOW - 21 * 60_000
          }
        ]
      }
    ],
    allWorkers: [],
    knownBotNames: ['egg', 'dashboard', 'rsi-kaggle']
  })

  // Exactly 1 real active chat (egg / Qwen4 部署) — ZERO 未命名对话, ZERO doubled entries, ZERO monitoring/child leakage!
  assert.equal(stats.running, 1)
  assert.equal(stats.items.length, 1)
  assert.equal(stats.items[0].botId, 'egg')
  assert.equal(stats.items[0].sessionId, realChatUuid)
  assert.equal(stats.items[0].title, 'Qwen4 部署')
  assert.equal(stats.byBot?.dashboard?.running, 0)
})
