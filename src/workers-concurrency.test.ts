import { readFile } from 'node:fs/promises'
import { join } from 'node:path'
import vm from 'node:vm'
import { assert, mockHost, mountWorker, test } from 'orca/testing'
import { buildDagSnapshot, type CliBotItemRow, type CliBotWorkRow } from './dag'
import { clearDagCaches, type DagCliRunner } from './dag-collector'
import { clearActiveChatsCaches } from './active-chats'
import {
  buildBoardWorkers,
  buildLiveExecutionTopology,
  classifyWorkerLifecycle,
  computeConcurrencySummary,
  enrichBotWorkerRecordsWithOrchestration,
  isStaleForeignOrchestrationRow,
  parseAgentAndModel,
  type OrchestrationWorkerRow
} from './workers-concurrency'
import type { ActiveChatSummary, ChatStats, DagSnapshot } from './protocol'
import activate, { clearWorkerCaches, deactivate } from './worker'

const NOW = 1_796_726_200_000

test('parseAgentAndModel splits provider/model cleanly and handles fallbacks', () => {
  assert.deepEqual(parseAgentAndModel('antigravity/gemini-4-neon'), {
    agent: 'antigravity',
    model: 'gemini-4-neon',
    display: 'antigravity/gemini-4-neon'
  })
  assert.deepEqual(parseAgentAndModel('claude/claude-opus-4-6', 'claude'), {
    agent: 'claude',
    model: 'claude-opus-4-6',
    display: 'claude/claude-opus-4-6'
  })
  assert.deepEqual(parseAgentAndModel(null, 'antigravity'), {
    agent: 'antigravity',
    model: null,
    display: 'antigravity'
  })
  assert.deepEqual(parseAgentAndModel('', ''), {
    agent: null,
    model: null,
    display: null
  })
})

test('classifyWorkerLifecycle and isStaleForeignOrchestrationRow handle live, waiting, finished, failed, and stale foreign rows', () => {
  const liveOrch: OrchestrationWorkerRow = {
    dispatchId: 'ctx_live',
    taskId: 'task_live',
    state: 'ready',
    outcome: 'in_progress',
    liveness: 'live',
    agent: 'antigravity/gemini-4-neon',
    terminal: 'structworker_111',
    terminalState: 'active',
    host: 'local'
  }
  assert.equal(isStaleForeignOrchestrationRow(liveOrch, NOW), false)
  assert.equal(classifyWorkerLifecycle('working', liveOrch, NOW), 'running')
  assert.equal(classifyWorkerLifecycle(null, liveOrch, NOW), 'running')

  // Waiting state preserved even when terminal is active
  assert.equal(classifyWorkerLifecycle('waiting', liveOrch, NOW), 'waiting')

  // Exited/released orchestration signal overrides stale "working"
  const exitedOrch: OrchestrationWorkerRow = {
    dispatchId: 'ctx_done',
    state: 'succeeded',
    liveness: 'exited',
    terminalState: 'released',
    host: 'local'
  }
  assert.equal(classifyWorkerLifecycle('working', exitedOrch, NOW), 'completed')

  // Out-of-contact / failed states classify as failed
  assert.equal(classifyWorkerLifecycle('unverifiable', null, NOW), 'failed')
  assert.equal(classifyWorkerLifecycle('failed', null, NOW), 'failed')
  assert.equal(classifyWorkerLifecycle('cancelled', null, NOW), 'failed')

  // Stale foreign-host row (`pairing re-made`, no liveness/active terminal) MUST NOT count as live
  const staleForeign: OrchestrationWorkerRow = {
    dispatchId: 'ctx_stale_foreign',
    taskId: 'task_stale',
    state: 'ready',
    host: 'gpu3_ali (pairing re-made)',
    asOf: '2026-12-04T11:06:25Z'
  }
  assert.equal(isStaleForeignOrchestrationRow(staleForeign, NOW), true)
  assert.equal(classifyWorkerLifecycle('completed', staleForeign, NOW), 'completed')
})

test('buildBoardWorkers merges multi-bot work list + orchestration + item links + workspaces and pins live workers first', () => {
  const items: CliBotItemRow[] = [
    {
      number: 172,
      title: 'bot-projects-board 新增 Worker 维度与真实并发监控',
      status: 'in_progress',
      owner: { name: 'dashboard' },
      chat: { id: 'chat-172', title: 'bot 项目看板', kind: 'topic' },
      links: [
        {
          kind: 'dispatch',
          ref: 'ctx_w1',
          state: 'working',
          startedAt: NOW - 300_000
        }
      ]
    },
    {
      number: 165,
      title: 'RSI² Studio 二期',
      status: 'done',
      owner: { name: 'rsi-kaggle' },
      chat: { id: 'chat-165', title: 'rsi2', kind: 'topic' },
      links: [
        {
          kind: 'dispatch',
          ref: 'ctx_w_done',
          state: 'completed',
          startedAt: NOW - 3_600_000,
          settledAt: NOW - 1_800_000
        } as unknown as NonNullable<CliBotItemRow['links']>[number]
      ]
    }
  ]

  const allWorkers = [
    {
      botName: 'rsi-kaggle',
      worker: {
        id: 'id-done',
        dispatchId: 'ctx_w_done',
        title: 'Item 165 历史完成任务',
        agent: 'antigravity',
        state: 'completed',
        startedAt: NOW - 3_600_000
      } as CliBotWorkRow
    },
    {
      botName: 'dashboard',
      worker: {
        id: 'id-w1',
        dispatchId: 'ctx_w1',
        title: '任务：新增 Worker 维度与真实并发监控',
        agent: 'antigravity',
        state: 'working',
        startedAt: NOW - 300_000,
        source: { source: 'app', title: 'bot 项目看板' }
      } as CliBotWorkRow
    },
    {
      botName: 'egg',
      worker: {
        id: 'id-wait',
        dispatchId: 'ctx_wait',
        title: '等待审批的构建 Worker',
        agent: 'claude',
        state: 'waiting',
        startedAt: NOW - 120_000
      } as CliBotWorkRow
    }
  ]

  const orchWorkers: OrchestrationWorkerRow[] = [
    {
      dispatchId: 'ctx_w1',
      taskId: 'task_172',
      state: 'ready',
      outcome: 'in_progress',
      liveness: 'live',
      agent: 'antigravity/gemini-4-neon',
      terminal: 'structworker_aaa',
      terminalState: 'active',
      workspace: 'folder:ws-dash',
      host: 'local'
    },
    {
      dispatchId: 'ctx_orch_only',
      taskId: 'task_extra',
      state: 'starting',
      outcome: 'in_progress',
      liveness: 'live',
      agent: 'codex/gpt-5.4',
      terminal: 'structworker_bbb',
      terminalState: 'active',
      workspace: 'worktree:wt-kaggle',
      host: 'local'
    },
    {
      dispatchId: 'ctx_stale_foreign',
      taskId: 'task_old',
      state: 'ready',
      host: 'gpu3_ali (pairing re-made)',
      asOf: '2026-12-04T11:06:25Z'
    }
  ]

  const workers = buildBoardWorkers({
    allWorkers,
    orchestrationWorkers: orchWorkers,
    items,
    hostWorkspaces: [
      { id: 'folder:ws-dash', kind: 'folder', name: 'dashboard', project: 'Bots', path: '/Users/egg/.orca/bots/dashboard' },
      { id: 'worktree:wt-kaggle', kind: 'worktree', name: 'exp-v8', project: 'kaggle-auto', branch: 'feat/v8', path: '/tmp/wt' }
    ],
    workspaceBotMap: new Map([
      ['folder:ws-dash', 'dashboard'],
      ['worktree:wt-kaggle', 'rsi-kaggle']
    ]),
    now: NOW
  })

  // Stale foreign row must be excluded
  assert.equal(workers.some((w) => w.dispatchId === 'ctx_stale_foreign'), false)
  assert.equal(workers.length, 4)

  // Priority order: running first, then waiting, then completed
  assert.equal(workers[0].status, 'running')
  assert.equal(workers[1].status, 'running')
  assert.equal(workers[2].status, 'waiting')
  assert.equal(workers[3].status, 'completed')

  // Enriched metadata on ctx_w1
  const w1 = workers.find((w) => w.dispatchId === 'ctx_w1')!
  assert.equal(w1.agent, 'antigravity')
  assert.equal(w1.model, 'gemini-4-neon')
  assert.equal(w1.agentDisplay, 'antigravity/gemini-4-neon')
  assert.equal(w1.terminalId, 'structworker_aaa')
  assert.equal(w1.itemNumber, 172)
  assert.equal(w1.chatId, 'chat-172')
  assert.equal(w1.workspaceName, 'dashboard')

  // Standalone orchestration worker attributed via workspaceBotMap + branch resolved
  const orchOnly = workers.find((w) => w.dispatchId === 'ctx_orch_only')!
  assert.equal(orchOnly.botName, 'rsi-kaggle')
  assert.equal(orchOnly.branch, 'feat/v8')
  assert.equal(orchOnly.repo, 'kaggle-auto')
  assert.equal(orchOnly.model, 'gpt-5.4')

  // Finished worker gets exact settledAt endedAt
  const wDone = workers.find((w) => w.dispatchId === 'ctx_w_done')!
  assert.equal(wDone.endedAt, NOW - 1_800_000)
})

test('computeConcurrencySummary strictly deduplicates overlapping worker/chat sessions and computes per-bot totals', () => {
  const workers = buildBoardWorkers({
    allWorkers: [
      {
        botName: 'dashboard',
        worker: { id: 'w1', dispatchId: 'ctx_1', title: 'Dash W1', state: 'working', startedAt: NOW - 60_000 }
      },
      {
        botName: 'rsi-kaggle',
        worker: { id: 'w2', dispatchId: 'ctx_2', title: 'Kaggle W2', state: 'working', startedAt: NOW - 90_000 }
      },
      {
        botName: 'rsi-kaggle',
        worker: { id: 'w3', dispatchId: 'ctx_3', title: 'Kaggle Wait', state: 'waiting', startedAt: NOW - 30_000 }
      }
    ],
    orchestrationWorkers: [
      {
        dispatchId: 'ctx_1',
        liveness: 'live',
        terminal: 'structworker_same_term',
        terminalState: 'active',
        host: 'local'
      }
    ],
    now: NOW
  })

  const chatStats: ChatStats = {
    running: 3,
    items: [
      // Duplicate of live worker ctx_1 via terminalId -> MUST be excluded!
      {
        botId: 'dashboard',
        workspaceId: 'ws-dash',
        sessionId: 'sess-dup',
        terminalId: 'structworker_same_term',
        title: 'Dup Worker Chat',
        agent: 'antigravity',
        state: 'working',
        stateStartedAt: NOW - 50_000
      },
      // Real independent running chat -> MUST be counted!
      {
        botId: 'egg',
        workspaceId: 'ws-egg',
        sessionId: 'sess-egg-live',
        terminalId: 'term-egg-1',
        title: 'Qwen4 部署',
        agent: 'antigravity',
        state: 'working',
        stateStartedAt: NOW - 40_000
      },
      // Blocked/waiting chat -> excluded from active working concurrency
      {
        botId: 'egg',
        workspaceId: 'ws-egg',
        sessionId: 'sess-egg-wait',
        terminalId: 'term-egg-2',
        title: 'Waiting Chat',
        agent: 'antigravity',
        state: 'waiting',
        stateStartedAt: NOW - 10_000
      }
    ]
  }

  const conc = computeConcurrencySummary({
    workers,
    globalWorkers: workers,
    chatStats,
    selectedBot: 'all'
  })

  assert.equal(conc.runningWorkers, 2)
  assert.equal(conc.waitingWorkers, 1)
  assert.equal(conc.activeChats, 1)
  assert.equal(conc.totalConcurrency, 3) // 2 running workers + 1 deduplicated active chat
  assert.equal(conc.dedupedOverlapCount, 1)
  assert.equal(conc.byBot.dashboard.totalConcurrency, 1)
  assert.equal(conc.byBot['rsi-kaggle'].runningWorkers, 1)
  assert.equal(conc.byBot['rsi-kaggle'].waitingWorkers, 1)
  assert.equal(conc.byBot.egg.activeChats, 1)
  assert.equal(conc.byBot.egg.totalConcurrency, 1)
  assert.ok(conc.formula.includes('真实总并发 3'))
  assert.ok(conc.formula.includes('已排除 1 项重叠会话'))
})

test('buildLiveExecutionTopology produces Bot -> Item (with depends_on) -> Worker / Chat graph even when items have no dependencies', () => {
  const items: CliBotItemRow[] = [
    {
      number: 172,
      title: 'bot-projects-board 新增 Worker 维度',
      description: 'depends_on: none',
      status: 'in_progress',
      owner: { name: 'dashboard' },
      links: [{ kind: 'dispatch', ref: 'ctx_172', state: 'working', startedAt: NOW - 100_000 }]
    },
    {
      number: 173,
      title: '同步 gpu224 Qwen4 豁免卡位',
      description: 'depends_on: #172',
      status: 'in_progress',
      owner: { name: 'dashboard' },
      links: [{ kind: 'dispatch', ref: 'ctx_173', state: 'working', startedAt: NOW - 60_000 }]
    }
  ]
  const rawWorkers: CliBotWorkRow[] = [
    { id: 'w172', dispatchId: 'ctx_172', title: 'Item 172 Worker', agent: 'antigravity', state: 'working', startedAt: NOW - 100_000 },
    { id: 'w173', dispatchId: 'ctx_173', title: 'Item 173 Worker', agent: 'antigravity', state: 'working', startedAt: NOW - 60_000 },
    { id: 'wadhoc', dispatchId: 'ctx_adhoc', title: 'Adhoc 巡检 Worker', agent: 'claude', state: 'working', startedAt: NOW - 20_000 }
  ]
  const dag = buildDagSnapshot({
    selectedBot: 'all',
    activeBotName: 'dashboard',
    bots: [
      { name: 'dashboard', openCount: 2, doneCount: 0, workingCount: 2, activeWorkerCount: 2, finishedWorkerCount: 0, totalWorkerCount: 2 },
      { name: 'egg', openCount: 0, doneCount: 0, workingCount: 0, activeWorkerCount: 1, finishedWorkerCount: 0, totalWorkerCount: 1 }
    ],
    items,
    workers: rawWorkers
  })

  const boardWorkers = buildBoardWorkers({
    allWorkers: [
      { botName: 'dashboard', worker: rawWorkers[0] },
      { botName: 'dashboard', worker: rawWorkers[1] },
      { botName: 'egg', worker: rawWorkers[2] }
    ],
    items,
    dagNodes: dag.nodes,
    now: NOW
  })
  const chats: ActiveChatSummary[] = [
    {
      botId: 'egg',
      workspaceId: 'ws-egg',
      sessionId: 'chat-egg-1',
      terminalId: 'term-egg-1',
      title: 'Qwen4 部署',
      agent: 'antigravity',
      state: 'working',
      stateStartedAt: NOW - 15_000
    }
  ]

  const topo = buildLiveExecutionTopology({
    nodes: dag.nodes,
    edges: dag.edges,
    workers: boardWorkers,
    activeChats: chats
  })

  assert.equal(topo.summary.activeBots, 2)
  assert.equal(topo.summary.runningItems, 2)
  assert.equal(topo.summary.runningWorkers, 3)
  assert.equal(topo.summary.activeChats, 1)
  assert.equal(topo.summary.totalConcurrency, 4)
  assert.equal(topo.summary.itemDependencyEdges, 1)

  // Check edges: bot->item, item->item (depends), item->worker, bot->adhoc worker, bot->chat
  assert.ok(topo.edges.some((e) => e.kind === 'owns' && e.from === 'bot:dashboard' && e.to === 'item:dashboard:172'))
  assert.ok(topo.edges.some((e) => e.kind === 'depends' && e.from === 'item:dashboard:172' && e.to === 'item:dashboard:173'))
  assert.ok(topo.edges.some((e) => e.kind === 'executes' && e.from === 'item:dashboard:172' && e.to === 'worker:ctx_172'))
  assert.ok(topo.edges.some((e) => e.kind === 'executes' && e.from === 'bot:egg' && e.to === 'worker:ctx_adhoc'))
  assert.ok(topo.edges.some((e) => e.kind === 'chat' && e.from === 'bot:egg' && e.to === 'chat:chat-egg-1'))

  // Empty state returns zero nodes and zero edges
  const emptyTopo = buildLiveExecutionTopology({ nodes: [], edges: [], workers: [], activeChats: [] })
  assert.equal(emptyTopo.nodes.length, 0)
  assert.equal(emptyTopo.edges.length, 0)
  assert.equal(emptyTopo.summary.totalConcurrency, 0)
})

test('worker RPC: dag.get returns enriched workers, concurrency, liveTopology; worker.open focuses live terminal or falls back with clear message', async () => {
  clearWorkerCaches()
  clearDagCaches()
  clearActiveChatsCaches()

  const focusedTerminals: string[] = []
  const openedWorkspaces: string[] = []
  const openedChats: string[] = []

  const runner: DagCliRunner = async (_bin, args) => {
    const joined = args.join(' ')
    if (joined.startsWith('bot list')) {
      return {
        stdout: JSON.stringify({
          ok: true,
          result: {
            bots: [
              { id: 'b1', name: 'dashboard' },
              { id: 'b2', name: 'egg' }
            ]
          }
        }),
        stderr: ''
      }
    }
    if (joined.startsWith('bot item list --bot dashboard')) {
      return {
        stdout: JSON.stringify({
          ok: true,
          result: {
            items: [
              {
                number: 172,
                title: 'bot-projects-board 新增 Worker 维度',
                description: 'depends_on: none',
                status: 'in_progress',
                owner: { name: 'dashboard' },
                chat: { id: 'chat-172', title: 'bot 项目看板', kind: 'topic' },
                links: [{ kind: 'dispatch', ref: 'ctx_live_172', state: 'working', startedAt: NOW - 120_000 }]
              }
            ]
          }
        }),
        stderr: ''
      }
    }
    if (joined.startsWith('bot item list --bot egg')) {
      return { stdout: JSON.stringify({ ok: true, result: { items: [] } }), stderr: '' }
    }
    if (joined.startsWith('bot work list --bot dashboard')) {
      return {
        stdout: JSON.stringify({
          ok: true,
          result: {
            items: [
              {
                id: 'w-172',
                dispatchId: 'ctx_live_172',
                title: 'Item 172 Worker',
                agent: 'antigravity',
                state: 'working',
                startedAt: NOW - 120_000,
                source: { source: 'app', title: 'bot 项目看板' }
              },
              {
                id: 'w-hist',
                dispatchId: 'ctx_hist_old',
                title: '历史已完成 Worker',
                agent: 'antigravity',
                state: 'completed',
                startedAt: NOW - 7_200_000
              }
            ]
          }
        }),
        stderr: ''
      }
    }
    if (joined.startsWith('bot work list --bot egg')) {
      return { stdout: JSON.stringify({ ok: true, result: { items: [] } }), stderr: '' }
    }
    if (joined.startsWith('orchestration worker-list')) {
      return {
        stdout: JSON.stringify({
          ok: true,
          result: {
            workers: [
              {
                dispatchId: 'ctx_live_172',
                taskId: 'task_172',
                state: 'ready',
                outcome: 'in_progress',
                liveness: 'live',
                agent: 'antigravity/gemini-4-neon',
                terminal: 'structworker_live_172',
                terminalState: 'active',
                workspace: 'folder:ws-dashboard',
                host: 'local'
              },
              {
                dispatchId: 'ctx_hist_old',
                taskId: 'task_hist',
                state: 'succeeded',
                liveness: 'exited',
                agent: 'antigravity/gemini-4-neon',
                terminal: 'structworker_released',
                terminalState: 'released',
                workspace: 'folder:ws-dashboard',
                host: 'local'
              }
            ]
          }
        }),
        stderr: ''
      }
    }
    if (joined.startsWith('bot chats open')) {
      openedChats.push(joined)
      return { stdout: JSON.stringify({ ok: true }), stderr: '' }
    }
    if (joined.startsWith('worktree ps')) {
      return { stdout: JSON.stringify({ ok: true, result: { worktrees: [] } }), stderr: '' }
    }
    return { stdout: JSON.stringify({ ok: true, result: {} }), stderr: '' }
  }

  const host = mockHost({
    results: {
      'workspace.list': {
        workspaces: [
          {
            id: 'folder:ws-dashboard',
            kind: 'folder',
            name: 'dashboard',
            project: 'Bots',
            path: '/Users/egg/.orca/bots/dashboard',
            branch: null,
            hostId: 'local',
            status: { state: 'working', unread: false, terminalCount: 1, lastActivityAt: NOW }
          }
        ]
      },
      'workspace.readContext': { focusedWorkspaceId: 'folder:ws-dashboard', focusedWorktreeId: null },
      'agents.list': { agents: [] },
      'terminal.focus': (params?: Record<string, unknown>) => {
        const tid = String(params?.terminalId || '')
        if (tid === 'structworker_live_172') {
          focusedTerminals.push(tid)
          return { focused: true }
        }
        return { focused: false }
      },
      'workspace.open': (params?: Record<string, unknown>) => {
        openedWorkspaces.push(String(params?.workspaceId || ''))
        return { opened: true }
      },
      'statusBar.update': { ok: true }
    }
  })

  const worker = await mountWorker(
    {
      default: (orca) =>
        activate(orca, {
          cliRunner: runner,
          skipExternalCache: true,
          disableStatusBarPolling: true,
          statusBarNow: () => NOW
        }),
      deactivate
    },
    { host }
  )

  try {
    const dag = (await worker.request('dag.get', { botName: 'all', force: true })) as DagSnapshot
    assert.ok(Array.isArray(dag.workers))
    assert.equal(dag.workers!.length, 2)
    assert.equal(dag.workers![0].dispatchId, 'ctx_live_172')
    assert.equal(dag.workers![0].model, 'gemini-4-neon')
    assert.equal(dag.concurrency?.runningWorkers, 1)
    assert.equal(dag.concurrency?.totalConcurrency, 1)
    assert.ok(dag.liveTopology && dag.liveTopology.nodes.length >= 3)

    // 1) Live worker focuses terminal directly
    const liveRes = (await worker.request('worker.open', {
      dispatchId: 'ctx_live_172',
      botName: 'dashboard',
      terminalId: 'structworker_live_172'
    })) as { ok: boolean; focusedTerminal: boolean; message: string }
    assert.equal(liveRes.ok, true)
    assert.equal(liveRes.focusedTerminal, true)
    assert.deepEqual(focusedTerminals, ['structworker_live_172'])

    // 2) Released historical worker falls back to opening workspace with explicit explanation
    const histRes = (await worker.request('worker.open', {
      dispatchId: 'ctx_hist_old',
      botName: 'dashboard',
      terminalId: 'structworker_released'
    })) as { ok: boolean; focusedTerminal: boolean; openedWorkspace: boolean; fallbackUsed: boolean; message: string }
    assert.equal(histRes.ok, true)
    assert.equal(histRes.focusedTerminal, false)
    assert.equal(histRes.openedWorkspace, true)
    assert.equal(histRes.fallbackUsed, true)
    assert.ok(histRes.message.includes('已释放'))
    assert.ok(openedWorkspaces.includes('folder:ws-dashboard'))

    // 3) Unreachable unknown worker returns non-silent explicit failure
    const missingRes = (await worker.request('worker.open', {
      dispatchId: 'ctx_ghost_none'
    })) as { ok: boolean; message: string }
    assert.equal(missingRes.ok, false)
    assert.ok(missingRes.message.includes('ctx_ghost_none'))
  } finally {
    deactivate()
  }
})

test('panel UI VM: renders Worker tab with live badge, Worker view filters, and Live Running Topology even with 0 depends_on edges', async () => {
  const appJs = await readFile(join(process.cwd(), 'panel/app.js'), 'utf8')

  const clickListeners: Array<(ev: unknown) => Promise<void> | void> = []
  const inputListeners: Array<(ev: unknown) => void> = []
  let renderedHtml = ''
  const requestsSent: Array<{ method: string; input: unknown }> = []

  const dagPayload: DagSnapshot = {
    selectedBot: 'all',
    selectedHost: 'all',
    activeBotName: 'dashboard',
    bots: [
      {
        name: 'dashboard',
        openCount: 1,
        doneCount: 0,
        workingCount: 1,
        activeWorkerCount: 1,
        waitingWorkerCount: 0,
        finishedWorkerCount: 1,
        totalWorkerCount: 2,
        runningChatCount: 0,
        concurrencyCount: 1
      },
      {
        name: 'egg',
        openCount: 0,
        doneCount: 0,
        workingCount: 0,
        activeWorkerCount: 0,
        waitingWorkerCount: 0,
        finishedWorkerCount: 0,
        totalWorkerCount: 0,
        runningChatCount: 1,
        concurrencyCount: 1
      }
    ],
    nodes: [
      {
        number: 172,
        uid: 'u172',
        botName: 'dashboard',
        title: 'bot-projects-board 新增 Worker 维度与真实并发监控',
        shortTitle: 'bot-projects-board 新增 Worker 维度与真实并发监控',
        description: 'depends_on: none',
        doneMeans: null,
        rawStatus: 'in_progress',
        dagStatus: 'working',
        chatId: 'chat-172',
        chatTitle: 'bot 项目看板',
        chatKind: 'topic',
        waitNote: null,
        questionText: null,
        closeNote: null,
        project: 'board',
        projectSource: 'track',
        priority: 'P1',
        dependsOn: [],
        activeBlockers: [],
        dependents: [],
        cycleDependsOn: [],
        layer: 0,
        laneIndex: 0,
        componentId: 0,
        isInChain: false,
        workers: [
          {
            id: 'w1',
            dispatchId: 'ctx_a543',
            title: '新增 Worker 维度与真实并发监控',
            agent: 'antigravity',
            state: 'working',
            startedAt: NOW - 180_000,
            pr: null,
            sourceTitle: 'bot 项目看板'
          }
        ],
        activeWorkers: [
          {
            id: 'w1',
            dispatchId: 'ctx_a543',
            title: '新增 Worker 维度与真实并发监控',
            agent: 'antigravity',
            state: 'working',
            startedAt: NOW - 180_000,
            pr: null,
            sourceTitle: 'bot 项目看板'
          }
        ],
        comments: [],
        createdAt: NOW - 300_000,
        updatedAt: NOW - 10_000,
        closedAt: null
      }
    ],
    edges: [],
    workers: [
      {
        id: 'ctx_a543',
        dispatchId: 'ctx_a543',
        taskId: 'task_2308',
        botName: 'dashboard',
        rawBotName: 'dashboard',
        title: '新增 Worker 维度与真实并发监控',
        shortTitle: '新增 Worker 维度与真实并发监控',
        rawState: 'working',
        status: 'running',
        agent: 'antigravity',
        model: 'gemini-4-neon',
        agentDisplay: 'antigravity/gemini-4-neon',
        itemNumber: 172,
        itemTitle: 'bot-projects-board 新增 Worker 维度与真实并发监控',
        itemStatus: 'working',
        chatId: 'chat-172',
        sourceTitle: 'bot 项目看板',
        terminalId: 'structworker_172',
        terminalState: 'active',
        liveness: 'live',
        workspaceId: 'folder:ws-dash',
        workspaceName: 'dashboard',
        repo: 'Bots',
        branch: 'aprilvkuo/worker-concurrency',
        pr: null,
        startedAt: NOW - 180_000,
        endedAt: null,
        reportSubject: null
      },
      {
        id: 'ctx_done_9',
        dispatchId: 'ctx_done_9',
        taskId: 'task_old',
        botName: 'dashboard',
        rawBotName: 'dashboard',
        title: '历史已完成任务',
        shortTitle: '历史已完成任务',
        rawState: 'completed',
        status: 'completed',
        agent: 'claude',
        model: 'claude-opus-4-6',
        agentDisplay: 'claude/claude-opus-4-6',
        itemNumber: null,
        itemTitle: null,
        itemStatus: null,
        chatId: null,
        sourceTitle: 'Home',
        terminalId: null,
        terminalState: 'released',
        liveness: 'exited',
        workspaceId: null,
        workspaceName: null,
        repo: null,
        branch: null,
        pr: null,
        startedAt: NOW - 3_600_000,
        endedAt: NOW - 3_000_000,
        reportSubject: null
      }
    ],
    chatStats: {
      running: 1,
      items: [
        {
          botId: 'egg',
          workspaceId: 'ws-egg',
          sessionId: 'chat-egg-qwen',
          terminalId: 'term-egg-qwen',
          title: 'Qwen4 部署',
          agent: 'antigravity',
          state: 'working',
          stateStartedAt: NOW - 45_000
        }
      ],
      globalRunning: 1,
      globalItems: [
        {
          botId: 'egg',
          workspaceId: 'ws-egg',
          sessionId: 'chat-egg-qwen',
          terminalId: 'term-egg-qwen',
          title: 'Qwen4 部署',
          agent: 'antigravity',
          state: 'working',
          stateStartedAt: NOW - 45_000
        }
      ]
    },
    concurrency: {
      runningWorkers: 1,
      waitingWorkers: 0,
      completedWorkers: 1,
      failedWorkers: 0,
      totalWorkers: 2,
      activeChats: 1,
      totalConcurrency: 2,
      dedupedOverlapCount: 0,
      formula: '真实总并发 2 = 1 运行中 Worker + 1 活跃对话（已与 Worker 严格去重）',
      byBot: {
        dashboard: { runningWorkers: 1, waitingWorkers: 0, activeChats: 0, totalConcurrency: 1, dedupedOverlapCount: 0 },
        egg: { runningWorkers: 0, waitingWorkers: 0, activeChats: 1, totalConcurrency: 1, dedupedOverlapCount: 0 }
      },
      globalRunningWorkers: 1,
      globalWaitingWorkers: 0,
      globalActiveChats: 1,
      globalTotalConcurrency: 2
    },
    stats: {
      totalOpen: 1,
      totalAll: 1,
      working: 1,
      ready: 0,
      blocked: 0,
      needsYou: 0,
      waiting: 0,
      done: 0,
      cancelled: 0,
      activeWorkers: 1,
      waitingWorkers: 0,
      finishedWorkers: 1,
      totalWorkers: 2,
      globalActiveWorkers: 1,
      globalFinishedWorkers: 1,
      globalTotalWorkers: 2,
      runningChats: 1,
      globalRunningChats: 1,
      totalConcurrency: 2,
      globalTotalConcurrency: 2,
      edgeCount: 0,
      cycleEdgeCount: 0
    },
    note: null,
    updatedAt: NOW
  }

  const rootEl = {
    set innerHTML(val: string) {
      renderedHtml = val
    },
    get innerHTML() {
      return renderedHtml
    },
    addEventListener(evt: string, fn: (ev: unknown) => void) {
      if (evt === 'click') clickListeners.push(fn)
      if (evt === 'input' || evt === 'change') inputListeners.push(fn)
    },
    querySelector: () => null,
    querySelectorAll: () => []
  }

  const docEl = {
    dataset: {} as Record<string, string>,
    classList: { contains: () => false, toggle: () => false },
    style: { setProperty: () => {} }
  }

  const fakeWindow = {
    innerWidth: 980,
    addEventListener: () => {},
    removeEventListener: () => {},
    orca: {
      plugin: {
        request: async (method: string, input?: unknown) => {
          requestsSent.push({ method, input })
          if (method === 'dag.get') return dagPayload
          if (method === 'worker.open') {
            return { ok: true, focusedTerminal: true, message: '已直达 Worker 实时终端（ctx_a543）' }
          }
          return { ok: true }
        },
        on: () => ({ dispose: () => {} })
      }
    }
  }

  const sandbox = {
    window: fakeWindow,
    document: {
      hidden: false,
      documentElement: docEl,
      getElementById: (id: string) => (id === 'app' ? rootEl : null),
      querySelector: () => null,
      querySelectorAll: () => [],
      addEventListener: () => {},
      removeEventListener: () => {}
    },
    setInterval: () => 1,
    clearInterval: () => {},
    setTimeout: (fn: () => void) => {
      fn()
      return 1
    },
    clearTimeout: () => {},
    Date,
    Math,
    Number,
    String,
    Array,
    Object,
    Set,
    Map,
    JSON,
    Promise,
    Error,
    RegExp,
    encodeURIComponent,
    decodeURIComponent
  }

  vm.runInNewContext(appJs, sandbox)
  await new Promise((r) => setTimeout(r, 20))

  // 1) Initial DAG view with 0 depends_on edges still shows Live Execution Topology & Worker tab badge!
  assert.ok(renderedHtml.includes('⚙ Worker'))
  assert.ok(renderedHtml.includes('tab-live-badge is-live'))
  assert.ok(renderedHtml.includes('🔥 真实并发'))
  assert.ok(renderedHtml.includes('⚡ 实时运行并发拓扑图'))
  assert.ok(renderedHtml.includes('v0.10.0'))

  // 2) Click "🟢 运行中" filter -> MUST render Live Execution Topology graph (Bot -> Item -> Worker / Chat)!
  const makeTarget = (attrs: Record<string, string>) => ({
    getAttribute: (k: string) => attrs[k] ?? null,
    closest: (sel: string) => (sel === '[data-action]' ? makeTarget(attrs) : null)
  })
  await clickListeners[0]({ target: makeTarget({ 'data-action': 'filter-status', 'data-status': 'working' }) })
  assert.ok(renderedHtml.includes('⚡ 实时运行并发拓扑图'))
  assert.ok(renderedHtml.includes('live-topo-node kind-bot'))
  assert.ok(renderedHtml.includes('live-topo-node kind-item'))
  assert.ok(renderedHtml.includes('live-topo-node kind-worker'))
  assert.ok(renderedHtml.includes('live-topo-node kind-chat'))

  // 3) Switch to "⚙ Worker" view -> renders KPI Hero, formula bar, running/pinned + history cards!
  await clickListeners[0]({ target: makeTarget({ 'data-action': 'switch-view', 'data-view': 'workers' }) })
  assert.ok(renderedHtml.includes('Worker 并发监控'))
  assert.ok(renderedHtml.includes('🔥 真实总并发'))
  assert.ok(renderedHtml.includes('gemini-4-neon'))
  assert.ok(renderedHtml.includes('ctx_a543'))
  assert.ok(renderedHtml.includes('⚡ 运行中 / 等待中 Worker（置顶）'))
  assert.ok(renderedHtml.includes('🕘 近期历史 Worker'))

  // 4) Filter by "running" hides historical completed worker
  await clickListeners[0]({ target: makeTarget({ 'data-action': 'worker-status-filter', 'data-status': 'running' }) })
  assert.ok(renderedHtml.includes('ctx_a543'))
  assert.ok(!renderedHtml.includes('ctx_done_9'))

  // 5) Click "🎯 定位实时终端" sends worker.open RPC and renders success notice
  await clickListeners[0]({
    target: makeTarget({
      'data-action': 'open-worker',
      'data-dispatch': 'ctx_a543',
      'data-bot': 'dashboard',
      'data-terminal': 'structworker_172'
    })
  })
  assert.ok(requestsSent.some((r) => r.method === 'worker.open'))
  assert.ok(renderedHtml.includes('已直达 Worker 实时终端（ctx_a543）'))
})
