import { readFile } from 'node:fs/promises'
import { join } from 'node:path'
import vm from 'node:vm'
import { assert, test } from 'orca/testing'
import {
  buildDagSnapshot,
  computeDagLayout,
  computeTopologicalLayers,
  extractLinearIssue,
  extractQuestionDecisions,
  extractQuestionGist,
  parseDependenciesFromText,
  parseItemDependencies,
  parseLinearIssueFromText,
  parseLinearIssueFromUrl,
  partitionAcyclicEdges,
  resolveDagNodeStatus,
  type CliBotItemRow,
  type CliBotWorkRow
} from './dag'
import { clearDagCaches, collectDagSnapshot, type DagCliRunner } from './dag-collector'
import activate, { clearWorkerCaches, toStrictJsonValue } from './worker'

test('parseDependenciesFromText parses all Chinese and English dependency formats', () => {
  assert.deepEqual(parseDependenciesFromText('depends_on: #98', 100), [98])
  assert.deepEqual(parseDependenciesFromText('depends_on: item:98', 100), [98])
  assert.deepEqual(parseDependenciesFromText('depends_on: 98', 100), [98])
  assert.deepEqual(parseDependenciesFromText('depends_on: [98, 99]', 101), [98, 99])
  assert.deepEqual(parseDependenciesFromText('depends_on: [#98, item:99, 100]', 101), [98, 99, 100])
  assert.deepEqual(parseDependenciesFromText('blocked by #98 and #99', 101), [98, 99])
  assert.deepEqual(parseDependenciesFromText('blocked_by: [12, 15]', 20), [12, 15])
  assert.deepEqual(parseDependenciesFromText('依赖 Item 98', 99), [98])
  assert.deepEqual(parseDependenciesFromText('依赖 #98、#99', 101), [98, 99])
  assert.deepEqual(parseDependenciesFromText('依赖 item:98 和 item:99', 101), [98, 99])
  assert.deepEqual(parseDependenciesFromText('排在 Item 98 收口后执行', 99), [98])
  assert.deepEqual(parseDependenciesFromText('排在 #98 之后启动', 99), [98])
  assert.deepEqual(
    parseDependenciesFromText('排在 Item 99（`v1.1.6` 三层增益账本上线）之后自动接力实施', 101),
    [99]
  )
  assert.deepEqual(parseDependenciesFromText('阻塞于 Item 98', 99), [98])
  assert.deepEqual(parseDependenciesFromText('前置 Item 98', 99), [98])
  assert.deepEqual(parseDependenciesFromText('前置依赖：#98, #99', 101), [98, 99])
  assert.deepEqual(
    parseDependenciesFromText('待 Item 98 的 `para-rsi/rsi-agent v1.1.5` 合入 main 后立刻开始', 99),
    [98]
  )
  assert.deepEqual(parseDependenciesFromText('参考 [前置任务](item:98) 后推进', 99), [98])
})

test('parseDependenciesFromText deduplicates, drops self-loops, ignores non-dependency prose, and filters by knownNumbers', () => {
  // Self-loop and duplicates
  assert.deepEqual(
    parseDependenciesFromText('depends_on: [98, 99, 98]; 依赖 Item 99; item:99; item:98', 99),
    [98]
  )
  // Non-dependency mentions must NOT produce false positive edges
  assert.deepEqual(
    parseDependenciesFromText(
      '接管自 gpu3_ali Item 13；吸收 Item 84 回收的 ~1,539 条轨迹；把算力优先集中给 Item 5 和 Item 4',
      98
    ),
    []
  )
  // Ghost references filtered out when knownNumbers is provided
  const known = new Set([98, 99, 101])
  assert.deepEqual(parseDependenciesFromText('depends_on: [98, 777]', 99, known), [98])
})

test('resolveDagNodeStatus distinguishes working, ready, blocked, needs_you, waiting, and done', () => {
  assert.equal(
    resolveDagNodeStatus({ rawStatus: 'in_progress', hasWorkingWorker: false, activeBlockerCount: 0 }),
    'working'
  )
  assert.equal(
    resolveDagNodeStatus({ rawStatus: 'planned', hasWorkingWorker: true, activeBlockerCount: 1 }),
    'working'
  )
  assert.equal(
    resolveDagNodeStatus({ rawStatus: 'planned', hasWorkingWorker: false, activeBlockerCount: 0 }),
    'ready'
  )
  assert.equal(
    resolveDagNodeStatus({ rawStatus: 'planned', hasWorkingWorker: false, activeBlockerCount: 1 }),
    'blocked'
  )
  assert.equal(
    resolveDagNodeStatus({ rawStatus: 'needs_you', hasWorkingWorker: false, activeBlockerCount: 0 }),
    'needs_you'
  )
  assert.equal(
    resolveDagNodeStatus({ rawStatus: 'waiting', hasWorkingWorker: false, activeBlockerCount: 0 }),
    'waiting'
  )
  assert.equal(
    resolveDagNodeStatus({ rawStatus: 'done', hasWorkingWorker: false, activeBlockerCount: 2 }),
    'done'
  )
})

test('partitionAcyclicEdges & buildDagSnapshot defend against 2-node and 3-node cycles without infinite loops', () => {
  const { acyclicEdges, cycleEdges } = partitionAcyclicEdges(
    [1, 2, 3],
    [
      { from: 1, to: 2 },
      { from: 2, to: 3 },
      { from: 3, to: 1 }
    ]
  )
  assert.equal(acyclicEdges.length, 2)
  assert.equal(cycleEdges.length, 1)
  assert.deepEqual(cycleEdges[0], { from: 3, to: 1 })

  const items: CliBotItemRow[] = [
    { number: 10, title: 'Task A', description: 'depends_on: #11', status: 'planned' },
    { number: 11, title: 'Task B', description: 'depends_on: #10', status: 'planned' }
  ]
  const snap = buildDagSnapshot({
    selectedBot: 'rsi-kaggle',
    activeBotName: 'rsi-kaggle',
    bots: [],
    items,
    workers: []
  })
  assert.equal(snap.stats.cycleEdgeCount, 1)
  // Both deadlocked planned tasks stay blocked (neither falsely marked ready)
  const nodeA = snap.nodes.find((n) => n.number === 10)!
  const nodeB = snap.nodes.find((n) => n.number === 11)!
  assert.equal(nodeA.dagStatus, 'blocked')
  assert.equal(nodeB.dagStatus, 'blocked')

  // Layout terminates cleanly and renders a cycle Bezier arc
  const layout = computeDagLayout(snap.nodes, snap.edges, { direction: 'LR' })
  assert.equal(layout.edges.filter((e) => e.isCycle).length, 1)
  assert.ok(layout.edges.every((e) => e.path.startsWith('M ') && e.path.includes(' C ')))
})

test('computeTopologicalLayers and computeDagLayout arrange diamond and chain DAGs cleanly in LR and TB', () => {
  const nodes: CliBotItemRow[] = [
    { number: 98, title: 'Root 98', status: 'in_progress' },
    { number: 99, title: 'Mid 99', description: '排在 Item 98 收口后执行', status: 'planned' },
    {
      number: 101,
      title: 'Leaf 101',
      status: 'planned',
      comments: [{ id: 'e900', at: 1000, text: '排在 Item 99 之后自动接力实施' }]
    },
    { number: 100, title: 'Parallel 100', status: 'in_progress' },
    { number: 50, title: 'Done upstream 50', status: 'done' },
    { number: 51, title: 'Ready after done 50', description: 'depends_on: #50', status: 'planned' }
  ]
  const snap = buildDagSnapshot({
    selectedBot: 'rsi-kaggle',
    activeBotName: 'rsi-kaggle',
    bots: [],
    items: nodes,
    workers: []
  })

  const byNum = new Map(snap.nodes.map((n) => [n.number, n]))
  assert.equal(byNum.get(98)!.layer, 0)
  assert.equal(byNum.get(99)!.layer, 1)
  assert.equal(byNum.get(101)!.layer, 2)
  assert.equal(byNum.get(99)!.dagStatus, 'blocked')
  assert.equal(byNum.get(101)!.dagStatus, 'blocked')
  assert.equal(byNum.get(100)!.dagStatus, 'working')
  // #51 depends only on Done #50 -> Ready!
  assert.equal(byNum.get(51)!.dagStatus, 'ready')
  assert.deepEqual(byNum.get(51)!.activeBlockers, [])

  const chainNodes = [byNum.get(98)!, byNum.get(99)!, byNum.get(101)!]
  const lr = computeDagLayout(chainNodes, snap.edges, { direction: 'LR' })
  assert.equal(lr.layerCount, 3)
  assert.ok(lr.nodes[98].x < lr.nodes[99].x)
  assert.ok(lr.nodes[99].x < lr.nodes[101].x)
  assert.equal(lr.edges.length, 2)

  const tb = computeDagLayout(chainNodes, snap.edges, { direction: 'TB' })
  assert.equal(tb.layerCount, 3)
  assert.ok(tb.nodes[98].y < tb.nodes[99].y)
  assert.ok(tb.nodes[99].y < tb.nodes[101].y)

  // Diamond DAG test: 1 -> {2, 3} -> 4
  const diamond = computeTopologicalLayers(
    [1, 2, 3, 4],
    [
      { from: 1, to: 2 },
      { from: 1, to: 3 },
      { from: 2, to: 4 },
      { from: 3, to: 4 }
    ]
  )
  assert.equal(diamond.layers.get(1), 0)
  assert.equal(diamond.layers.get(2), 1)
  assert.equal(diamond.layers.get(3), 1)
  assert.equal(diamond.layers.get(4), 2)
})

test('parseItemDependencies combines title, description, doneMeans, wait, and comments', () => {
  const item: CliBotItemRow = {
    number: 200,
    title: '下游聚合',
    description: 'depends_on: #10',
    doneMeans: 'blocked by #11',
    wait: { note: '等待 Item 12 结束' },
    comments: [{ id: 'e1', at: 1, text: '补充：排在 Item 13 之后，参考 item:14' }]
  }
  assert.deepEqual(parseItemDependencies(item), [10, 11, 12, 13, 14])
})

test('collectDagSnapshot and worker dag.get handler parse live-shaped CLI output and cache item show calls', async () => {
  clearWorkerCaches()
  clearDagCaches()

  let showCallCount = 0
  const mockItems: CliBotItemRow[] = [
    {
      number: 98,
      title: 'RSI2 qwen4-35b-a3b 进化闭环',
      status: 'in_progress',
      lastEventId: 'e892',
      links: [{ kind: 'dispatch', ref: 'ctx_98', title: 'Item 98 worker', state: 'working' }]
    },
    {
      number: 99,
      title: 'RSI2 外层进化升级',
      description: '排在 Item 98 收口后执行',
      status: 'planned',
      lastEventId: 'e899'
    },
    {
      number: 101,
      title: 'Validation 题池滚动刷新',
      status: 'planned',
      lastEventId: 'e900'
    },
    {
      number: 100,
      title: '实战 Harness 升级',
      status: 'in_progress',
      lastEventId: 'e898',
      links: [{ kind: 'dispatch', ref: 'ctx_100', title: 'Item 100 worker', state: 'working' }]
    },
    {
      number: 80,
      title: '历史已完成任务',
      status: 'done',
      lastEventId: 'e700'
    }
  ]

  const mockWorks: CliBotWorkRow[] = [
    { id: 'w98', dispatchId: 'ctx_98', title: 'Item 98 worker', agent: 'antigravity', state: 'working', startedAt: 1700000000000 },
    { id: 'w100', dispatchId: 'ctx_100', title: 'Item 100 worker', agent: 'antigravity', state: 'working', startedAt: 1700000001000 },
    { id: 'w_unlinked', dispatchId: 'ctx_unlinked', title: 'Ad-hoc helper worker', agent: 'codex', state: 'working', startedAt: 1700000002000 },
    { id: 'w_done1', dispatchId: 'ctx_done1', title: 'Completed worker 1', agent: 'antigravity', state: 'completed', startedAt: 1699999000000 },
    { id: 'w_done2', dispatchId: 'ctx_done2', title: 'Unverifiable worker', agent: 'antigravity', state: 'unverifiable', startedAt: 1699998000000 }
  ]
  const mockDashboardWorks: CliBotWorkRow[] = [
    { id: 'dw1', dispatchId: 'ctx_d1', title: 'Dashboard finished 1', agent: 'antigravity', state: 'completed', startedAt: 1699997000000 },
    { id: 'dw2', dispatchId: 'ctx_d2', title: 'Dashboard finished 2', agent: 'antigravity', state: 'completed', startedAt: 1699996000000 }
  ]

  const runner: DagCliRunner = async (_bin, args) => {
    const joined = args.join(' ')
    if (joined.startsWith('bot list')) {
      return {
        stdout: JSON.stringify({
          ok: true,
          result: { bots: [{ name: 'dashboard' }, { name: 'rsi-kaggle', self: true }] }
        }),
        stderr: ''
      }
    }
    if (joined.startsWith('bot item list --bot dashboard')) {
      return { stdout: JSON.stringify({ ok: true, result: { items: [] } }), stderr: '' }
    }
    if (joined.startsWith('bot item list --bot rsi-kaggle')) {
      return { stdout: JSON.stringify({ ok: true, result: { items: mockItems } }), stderr: '' }
    }
    if (joined.startsWith('bot work list --bot rsi-kaggle')) {
      return { stdout: JSON.stringify({ ok: true, result: { items: mockWorks } }), stderr: '' }
    }
    if (joined.startsWith('bot work list --bot dashboard')) {
      return { stdout: JSON.stringify({ ok: true, result: { items: mockDashboardWorks } }), stderr: '' }
    }
    if (joined.startsWith('bot work list')) {
      return { stdout: JSON.stringify({ ok: true, result: { items: [] } }), stderr: '' }
    }
    if (joined.startsWith('bot item show 101')) {
      showCallCount++
      return {
        stdout: JSON.stringify({
          ok: true,
          result: {
            item: mockItems[2],
            events: [
              { id: 'e900', kind: 'commented', at: 1700000100000, data: { text: '排在 Item 99 之后自动接力实施' } }
            ]
          }
        }),
        stderr: ''
      }
    }
    if (joined.startsWith('bot item show')) {
      showCallCount++
      return { stdout: JSON.stringify({ ok: true, result: { events: [] } }), stderr: '' }
    }
    return { stdout: JSON.stringify({ ok: true, result: {} }), stderr: '' }
  }

  // Default bot selection is now 'all' (全部 Bot) so panel aligns 1:1 with bottom status bar
  const snapAll = await collectDagSnapshot({
    orcaBin: 'orca',
    env: process.env,
    runner,
    activeBotName: 'dashboard'
  })
  assert.equal(snapAll.selectedBot, 'all')
  assert.equal(snapAll.stats.working, 2)
  assert.equal(snapAll.stats.blocked, 2)
  assert.equal(snapAll.stats.done, 1)
  assert.equal(snapAll.stats.activeWorkers, 3)
  assert.equal(snapAll.stats.finishedWorkers, 4)
  assert.equal(snapAll.stats.totalWorkers, 7)
  assert.equal(snapAll.stats.globalActiveWorkers, 3)
  assert.equal(snapAll.stats.globalFinishedWorkers, 4)
  assert.equal(snapAll.stats.globalTotalWorkers, 7)

  // Explicit single-bot selection scopes stats while preserving global totals
  const snap1 = await collectDagSnapshot({
    orcaBin: 'orca',
    env: process.env,
    runner,
    activeBotName: 'dashboard',
    input: { botName: 'rsi-kaggle' }
  })
  assert.equal(snap1.selectedBot, 'rsi-kaggle')
  assert.equal(snap1.stats.working, 2)
  assert.equal(snap1.stats.blocked, 2)
  assert.equal(snap1.stats.done, 1)
  // Includes unlinked active worker (3 active) + 2 historical finished workers (5 total)
  assert.equal(snap1.stats.activeWorkers, 3)
  assert.equal(snap1.stats.finishedWorkers, 2)
  assert.equal(snap1.stats.totalWorkers, 5)
  // Global totals include dashboard's 2 finished workers (3 active / 7 total / 4 finished)
  assert.equal(snap1.stats.globalActiveWorkers, 3)
  assert.equal(snap1.stats.globalFinishedWorkers, 4)
  assert.equal(snap1.stats.globalTotalWorkers, 7)
  const rsiBot = snap1.bots.find((b) => b.name === 'rsi-kaggle')!
  const dashBot = snap1.bots.find((b) => b.name === 'dashboard')!
  assert.equal(rsiBot.activeWorkerCount, 3)
  assert.equal(rsiBot.totalWorkerCount, 5)
  assert.equal(rsiBot.finishedWorkerCount, 2)
  assert.equal(dashBot.activeWorkerCount, 0)
  assert.equal(dashBot.totalWorkerCount, 2)
  assert.equal(dashBot.finishedWorkerCount, 2)
  assert.deepEqual(
    snap1.edges.map((e) => e.id).sort(),
    ['98->99', '99->101']
  )
  assert.equal(showCallCount, 4) // Only open items (98, 99, 100, 101) fetched, Done #80 skipped

  // Second call hits comment cache -> 0 new `bot item show` calls
  const snap2 = await collectDagSnapshot({
    orcaBin: 'orca',
    env: process.env,
    runner,
    activeBotName: 'dashboard'
  })
  assert.equal(snap2.edges.length, 2)
  assert.equal(showCallCount, 4)

  // Verify worker handler `dag.get` registration via minimal mock worker API
  const handlers = new Map<string, (input: unknown) => Promise<unknown>>()
  const mockOrca: any = {
    log: () => {},
    panels: {
      handle: (name: string, fn: (input: unknown) => Promise<unknown>) => {
        handlers.set(name, fn)
        return { dispose: () => {} }
      },
      post: () => {}
    },
    events: { on: () => ({ dispose: () => {} }) },
    settings: {
      getAll: async () => ({}),
      onDidChange: () => ({ dispose: () => {} })
    },
    host: {
      has: () => true,
      call: async (method: string) => {
        if (method === 'workspace.list') return { workspaces: [] }
        return null
      }
    }
  }
  activate(mockOrca, { cliRunner: runner })
  const dagGet = handlers.get('dag.get')
  assert.ok(dagGet, 'dag.get handler must be registered')
  const res: any = await dagGet!({ botName: 'rsi-kaggle' })
  assert.equal(res.selectedBot, 'rsi-kaggle')
  assert.equal(res.stats.totalOpen, 4)
  assert.equal(res.edges.length, 2)
})

test('HTML panel assets contain dual-view toggle, all 5 animated SVG robot states, and DAG rendering', async () => {
  const root = join(import.meta.dirname, '..')
  const [html, css, js] = await Promise.all([
    readFile(join(root, 'panel/index.html'), 'utf8'),
    readFile(join(root, 'panel/styles.css'), 'utf8'),
    readFile(join(root, 'panel/app.js'), 'utf8')
  ])
  assert.ok(html.includes('./styles.css'))
  assert.ok(html.includes('./app.js'))
  assert.ok(js.includes('拓扑工坊'))
  assert.ok(js.includes('看板列表'))
  assert.ok(js.includes('robot-working'))
  assert.ok(js.includes('robot-ready'))
  assert.ok(js.includes('robot-blocked'))
  assert.ok(js.includes('robot-needs_you'))
  assert.ok(js.includes('robot-done'))
  assert.ok(js.includes('worker-overview-strip'))
  assert.ok(js.includes('总 Worker'))
  assert.ok(css.includes('.worker-overview-strip'))
  assert.ok(css.includes('html.light'))
  assert.ok(css.includes('@keyframes edge-stream'))
  assert.ok(css.includes('@keyframes robot-blink'))
  assert.ok(js.includes('board-toggle-needs'))
  assert.ok(js.includes('board-toggle-bot-needs'))
  assert.ok(js.includes('open-item-chat'))
  assert.ok(js.includes('pick-decision'))
  assert.ok(css.includes('.needs-spotlight-bar'))
  assert.ok(css.includes('.decision-opt-btn'))
  assert.ok(css.includes('.board-needs-panel'))
})

test('v0.5.3: extracts structured needs_you decisions, chatId, cross-bot needsYou counts, and supports dag.openItem + board needsYouItems', async () => {
  clearWorkerCaches()
  clearDagCaches()

  const questionPayload = {
    eventId: 'e1169',
    text: '剩下两个决定需要你拍板。\n\n1. batch_pipeline.py 怎么处理？\n   - 提交并推送\n   - 先保留本地 (recommended)',
    gist: '剩下两个决定需要你拍板。',
    decisions: [
      {
        question: 'batch_pipeline.py 怎么处理？',
        replies: [
          { label: '提交并推送', recommended: false },
          { label: '先保留本地', recommended: true }
        ]
      },
      {
        question: 'meta.json 要不要重置？',
        replies: [
          { label: '重置为远端版本', recommended: true },
          { label: '保持现状', recommended: false }
        ]
      }
    ]
  }

  assert.equal(extractQuestionGist(questionPayload), '剩下两个决定需要你拍板。')
  const parsedDecisions = extractQuestionDecisions(questionPayload)
  assert.equal(parsedDecisions.length, 2)
  assert.equal(parsedDecisions[0].replies[1].label, '先保留本地')
  assert.equal(parsedDecisions[0].replies[1].recommended, true)

  const openedChatCalls: string[][] = []
  const openedWorkspaces: string[] = []
  const runner: DagCliRunner = async (_bin, args) => {
    const joined = args.join(' ')
    if (joined.startsWith('bot list')) {
      return {
        stdout: JSON.stringify({
          ok: true,
          result: { bots: [{ name: 'rsi-kaggle', self: true }, { name: 'egg' }] }
        }),
        stderr: ''
      }
    }
    if (joined.startsWith('bot item list --bot rsi-kaggle')) {
      return {
        stdout: JSON.stringify({
          ok: true,
          result: {
            items: [
              { number: 120, title: '主干文档更新', status: 'in_progress', lastEventId: 'e120' }
            ]
          }
        }),
        stderr: ''
      }
    }
    if (joined.startsWith('bot item list --bot egg')) {
      return {
        stdout: JSON.stringify({
          ok: true,
          result: {
            items: [
              {
                number: 125,
                owner: { name: 'egg' },
                title: '维护播客仓库 ai-podcast',
                status: 'needs_you',
                chat: { id: 'chat-egg-125', kind: 'chat', title: 'ai 播客' },
                question: questionPayload,
                lastEventId: 'e125'
              }
            ]
          }
        }),
        stderr: ''
      }
    }
    if (joined.startsWith('bot work list')) {
      return { stdout: JSON.stringify({ ok: true, result: { items: [] } }), stderr: '' }
    }
    if (joined.startsWith('bot item show')) {
      return { stdout: JSON.stringify({ ok: true, result: { events: [] } }), stderr: '' }
    }
    if (joined.startsWith('bot chats open')) {
      openedChatCalls.push(args)
      return { stdout: JSON.stringify({ ok: true, result: { opened: true } }), stderr: '' }
    }
    if (joined.startsWith('worktree ps')) {
      return { stdout: JSON.stringify({ ok: false, error: { message: 'mock skip' } }), stderr: '' }
    }
    return { stdout: JSON.stringify({ ok: true, result: {} }), stderr: '' }
  }

  const snapDefaultAll = await collectDagSnapshot({
    orcaBin: 'orca',
    env: process.env,
    runner,
    activeBotName: 'rsi-kaggle'
  })
  assert.equal(snapDefaultAll.selectedBot, 'all')
  assert.equal(snapDefaultAll.stats.needsYou, 1)
  assert.equal(snapDefaultAll.stats.globalNeedsYou, 1)

  const snap = await collectDagSnapshot({
    orcaBin: 'orca',
    env: process.env,
    runner,
    activeBotName: 'rsi-kaggle',
    input: { botName: 'rsi-kaggle' }
  })
  assert.equal(snap.selectedBot, 'rsi-kaggle')
  assert.equal(snap.stats.needsYou, 0)
  assert.equal(snap.stats.globalNeedsYou, 1)
  assert.equal(snap.globalNeedsYouItems?.length, 1)
  assert.equal(snap.globalNeedsYouItems?.[0].number, 125)
  assert.equal(snap.globalNeedsYouItems?.[0].chatId, 'chat-egg-125')
  assert.equal(snap.globalNeedsYouItems?.[0].questionDecisions?.length, 2)
  const eggSummary = snap.bots.find((b) => b.name === 'egg')!
  assert.equal(eggSummary.needsYouCount, 1)

  // Verify worker handlers `dag.openItem` & `board.get` enrichment
  const handlers = new Map<string, (input: unknown) => Promise<unknown>>()
  const mockOrca: any = {
    log: () => {},
    panels: {
      handle: (name: string, fn: (input: unknown) => Promise<unknown>) => {
        handlers.set(name, fn)
        return { dispose: () => {} }
      },
      post: () => {}
    },
    events: { on: () => ({ dispose: () => {} }) },
    settings: {
      get: async (key: string) => (key === 'discoverExternalSessions' ? false : undefined),
      getAll: async () => ({ discoverExternalSessions: false }),
      onDidChange: () => ({ dispose: () => {} })
    },
    host: {
      has: () => true,
      call: async (method: string, params?: any) => {
        if (method === 'workspace.list') {
          return {
            workspaces: [
              {
                id: 'ws-egg',
                name: 'egg',
                project: 'Bots',
                path: '/Users/egg/.orca/bots/egg',
                kind: 'folder',
                branch: null,
                hostId: 'local',
                status: 'active'
              },
              {
                id: 'ws-rsi',
                name: 'rsi-kaggle',
                project: 'Bots',
                path: '/Users/egg/.orca/bots/rsi-kaggle',
                kind: 'folder',
                branch: null,
                hostId: 'local',
                status: 'active'
              }
            ]
          }
        }
        if (method === 'workspace.open') {
          openedWorkspaces.push(String(params?.workspaceId || ''))
          return { ok: true }
        }
        return null
      }
    }
  }

  activate(mockOrca, { cliRunner: runner, disableStatusBarPolling: true })
  const dagGet = handlers.get('dag.get')!
  const dagOpenItem = handlers.get('dag.openItem')!
  const boardGet = handlers.get('board.get')!

  await dagGet({ botName: 'rsi-kaggle' })
  const openRes: any = await dagOpenItem({
    botName: 'egg',
    chatId: 'chat-egg-125',
    itemNumber: 125
  })
  assert.equal(openRes.ok, true)
  assert.equal(openRes.openedWorkspace, true)
  assert.equal(openRes.openedChat, true)
  assert.deepEqual(openedWorkspaces, ['ws-egg'])
  assert.equal(openedChatCalls.length, 1)
  assert.deepEqual(openedChatCalls[0], ['bot', 'chats', 'open', 'chat-egg-125', '--bot', 'egg', '--focus', '--json'])

  const boardSnap: any = await boardGet(undefined)
  assert.equal(boardSnap.needsYouItems?.length, 1)
  assert.equal(boardSnap.needsYouItems?.[0].number, 125)
  const boardEgg = boardSnap.bots.find((b: any) => b.name === 'egg')
  assert.equal(boardEgg?.needsYouCount, 1)
})

test('v0.5.3 regression: clicking Needs You in both DAG view and Board List view responds, filters/expands, selects options, and invokes dag.openItem without background poll click-swallow', async () => {
  const rootDir = join(import.meta.dirname, '..')
  const appJs = await readFile(join(rootDir, 'panel/app.js'), 'utf8')

  const needsNode = {
    number: 125,
    uid: 'u-125',
    botName: 'egg',
    title: '维护播客仓库 ai-podcast',
    shortTitle: '维护播客仓库 ai-podcast',
    description: '核查播客仓库健康状态',
    doneMeans: '完成修复并确认',
    rawStatus: 'needs_you',
    dagStatus: 'needs_you',
    chatId: 'chat-egg-125',
    chatTitle: 'ai 播客',
    chatKind: 'chat',
    waitNote: null,
    questionText: '请拍板',
    questionGist: '剩下两个决定需要你拍板。',
    questionDecisions: [
      {
        question: 'batch_pipeline.py 怎么处理？',
        replies: [
          { label: '提交并推送', detail: null, recommended: false },
          { label: '先保留本地', detail: null, recommended: true }
        ],
        multi: false
      }
    ],
    closeNote: null,
    dependsOn: [],
    activeBlockers: [],
    dependents: [],
    cycleDependsOn: [],
    layer: 0,
    laneIndex: 0,
    componentId: 0,
    isInChain: false,
    workers: [],
    activeWorkers: [],
    comments: [],
    createdAt: 1700000000000,
    updatedAt: 1700000100000,
    closedAt: null
  }

  const dagByBot: Record<string, any> = {
    'rsi-kaggle': {
      selectedBot: 'rsi-kaggle',
      activeBotName: 'rsi-kaggle',
      bots: [
        { name: 'rsi-kaggle', openCount: 1, doneCount: 0, workingCount: 1, needsYouCount: 0, activeWorkerCount: 1, finishedWorkerCount: 0, totalWorkerCount: 1 },
        { name: 'egg', openCount: 1, doneCount: 0, workingCount: 0, needsYouCount: 1, activeWorkerCount: 0, finishedWorkerCount: 0, totalWorkerCount: 0 }
      ],
      nodes: [
        {
          ...needsNode,
          number: 120,
          uid: 'u-120',
          botName: 'rsi-kaggle',
          title: '架构文档',
          shortTitle: '架构文档',
          rawStatus: 'in_progress',
          dagStatus: 'working',
          questionText: null,
          questionGist: null,
          questionDecisions: []
        }
      ],
      edges: [],
      globalNeedsYouItems: [needsNode],
      stats: {
        totalOpen: 1,
        totalAll: 1,
        working: 1,
        ready: 0,
        blocked: 0,
        needsYou: 0,
        globalNeedsYou: 1,
        waiting: 0,
        done: 0,
        cancelled: 0,
        activeWorkers: 1,
        finishedWorkers: 0,
        totalWorkers: 1,
        globalActiveWorkers: 1,
        globalFinishedWorkers: 0,
        globalTotalWorkers: 1,
        edgeCount: 0,
        cycleEdgeCount: 0
      },
      note: null,
      updatedAt: 1700000100000
    },
    egg: {
      selectedBot: 'egg',
      activeBotName: 'rsi-kaggle',
      bots: [
        { name: 'rsi-kaggle', openCount: 1, doneCount: 0, workingCount: 1, needsYouCount: 0, activeWorkerCount: 1, finishedWorkerCount: 0, totalWorkerCount: 1 },
        { name: 'egg', openCount: 1, doneCount: 0, workingCount: 0, needsYouCount: 1, activeWorkerCount: 0, finishedWorkerCount: 0, totalWorkerCount: 0 }
      ],
      nodes: [needsNode],
      edges: [],
      globalNeedsYouItems: [needsNode],
      stats: {
        totalOpen: 1,
        totalAll: 1,
        working: 0,
        ready: 0,
        blocked: 0,
        needsYou: 1,
        globalNeedsYou: 1,
        waiting: 0,
        done: 0,
        cancelled: 0,
        activeWorkers: 0,
        finishedWorkers: 0,
        totalWorkers: 0,
        globalActiveWorkers: 1,
        globalFinishedWorkers: 0,
        globalTotalWorkers: 1,
        edgeCount: 0,
        cycleEdgeCount: 0
      },
      note: null,
      updatedAt: 1700000200000
    }
  }

  const mockBoard = {
    bots: [
      {
        name: 'rsi-kaggle',
        workspaceId: 'ws-rsi',
        path: '/Users/egg/.orca/bots/rsi-kaggle',
        hostId: 'local',
        status: 'working',
        lastActivityAt: 1700000000000,
        projects: [],
        homeSessions: [],
        sessionStats: { total: 0, working: 0, subagents: 0, orca: 0, external: 0, byBucket: { agy: 0, claude: 0, codex: 0, other: 0 }, byCategory: {} },
        workerStats: { active: 1, finished: 0, total: 1 },
        needsYouCount: 0,
        config: null
      },
      {
        name: 'egg',
        workspaceId: 'ws-egg',
        path: '/Users/egg/.orca/bots/egg',
        hostId: 'local',
        status: 'active',
        lastActivityAt: 1700000000000,
        projects: [],
        homeSessions: [],
        sessionStats: { total: 0, working: 0, subagents: 0, orca: 0, external: 0, byBucket: { agy: 0, claude: 0, codex: 0, other: 0 }, byCategory: {} },
        workerStats: { active: 0, finished: 0, total: 0 },
        needsYouCount: 1,
        config: null
      }
    ],
    unassigned: [],
    sessions: [],
    sessionStats: { total: 0, working: 0, subagents: 0, orca: 0, external: 0, byBucket: { agy: 0, claude: 0, codex: 0, other: 0 }, byCategory: {} },
    workerStats: { active: 1, finished: 0, total: 1 },
    needsYouItems: [needsNode],
    categories: [],
    externalDiscoveryEnabled: false,
    externalSessionCount: 0,
    activeBotName: 'rsi-kaggle',
    focusedWorkspaceId: 'ws-rsi',
    showUnassigned: false,
    source: 'cli+host',
    note: null,
    updatedAt: 1700000200000
  }

  let html = ''
  let renderCount = 0
  const listeners: Record<string, Array<(ev: any) => any>> = {}
  const requests: Array<{ name: string; input: any }> = []
  const copiedTexts: string[] = []
  const footerSyncEl = { textContent: '' }
  const refreshBtnEl = {
    classList: { toggle: () => {} },
    setAttribute: () => {},
    removeAttribute: () => {}
  }

  const rootEl = {
    get innerHTML() {
      return html
    },
    set innerHTML(val: string) {
      html = val
      renderCount++
    },
    addEventListener(type: string, fn: (ev: any) => any) {
      if (!listeners[type]) listeners[type] = []
      listeners[type].push(fn)
    }
  }

  const makeTarget = (attrs: Record<string, string>) => {
    const el: any = {
      getAttribute: (k: string) => (k in attrs ? attrs[k] : null),
      closest: (sel: string) => (sel === '[data-action]' && 'data-action' in attrs ? el : null)
    }
    return el
  }

  const click = async (attrs: Record<string, string>) => {
    const target = makeTarget(attrs)
    for (const fn of listeners.click || []) {
      await fn({ target })
    }
    await new Promise((r) => setTimeout(r, 5))
  }

  let pollCb: (() => void) | null = null
  const sandbox: any = {
    console,
    Date,
    Math,
    JSON,
    Number,
    String,
    Boolean,
    Array,
    Map,
    Set,
    RegExp,
    Promise,
    setTimeout,
    clearTimeout,
    setInterval: (fn: () => void) => {
      pollCb = fn
      return 1
    },
    clearInterval: () => {},
    requestAnimationFrame: (fn: () => void) => {
      fn()
      return 1
    },
    cancelAnimationFrame: () => {},
    navigator: {
      clipboard: {
        writeText: async (txt: string) => {
          copiedTexts.push(txt)
        }
      }
    },
    document: {
      hidden: false,
      getElementById: (id: string) => (id === 'app' ? rootEl : null),
      querySelector: (sel: string) => {
        if (sel === '.cmd-footer-sync') return footerSyncEl
        if (sel === '[data-action="refresh-all"]') return refreshBtnEl
        return null
      },
      addEventListener: () => {},
      removeEventListener: () => {}
    },
    window: {
      innerWidth: 800,
      addEventListener: () => {},
      removeEventListener: () => {},
      orca: {
        plugin: {
          request: async (name: string, input: any) => {
            requests.push({ name, input })
            if (name === 'dag.get') {
              const bot = input?.botName && dagByBot[input.botName] ? input.botName : 'rsi-kaggle'
              return { ...dagByBot[bot], updatedAt: Date.now() }
            }
            if (name === 'board.get') {
              return { ...mockBoard, updatedAt: Date.now() }
            }
            if (name === 'dag.openItem') {
              return { ok: true, openedChat: true, openedWorkspace: true, message: `已跳转至 Bot「${input.botName}」对应对话窗口` }
            }
            return { ok: true }
          },
          on: () => ({ dispose: () => {} })
        },
        on: () => ({ dispose: () => {} })
      }
    }
  }
  sandbox.window.window = sandbox.window
  sandbox.window.document = sandbox.document
  sandbox.window.navigator = sandbox.navigator

  vm.runInNewContext(appJs, sandbox)
  await new Promise((r) => setTimeout(r, 15))

  // 1) Initial DAG view on rsi-kaggle (0 needs_you) shows cross-bot spotlight for egg #125
  assert.ok(html.includes('needs-spotlight-bar'))
  assert.ok(html.includes('egg · #125'))
  assert.ok(html.includes('v0.5.7'))

  // Background poll with identical data must NOT wipe root.innerHTML (prevents click swallowing)
  const rendersBeforePoll = renderCount
  assert.ok(pollCb, 'polling timer should be registered')
  pollCb!()
  await new Promise((r) => setTimeout(r, 15))
  assert.equal(renderCount, rendersBeforePoll, 'unchanged background poll must not destroy DOM')

  // 2) Clicking "待你拍板" on rsi-kaggle (count 0) shows clear empty-state + cross-bot jump button
  await click({ 'data-action': 'filter-status', 'data-status': 'needs_you' })
  assert.ok(html.includes('当前暂无「待你拍板 / 需要你」任务'))
  assert.ok(html.includes('data-action="jump-to-dag-node"'))

  // 3) Clicking cross-bot jump switches to egg and opens #125 interactive Detail Drawer
  await click({ 'data-action': 'jump-to-dag-node', 'data-bot': 'egg', 'data-node': '125' })
  assert.ok(html.includes('detail-drawer'))
  assert.ok(html.includes('decision-opt-btn'))
  assert.ok(html.includes('先保留本地'))
  assert.ok(html.includes('提交并推送'))

  // 4) Clicking a decision option updates selection, and copy-and-open-item copies + calls dag.openItem
  await click({ 'data-action': 'pick-decision', 'data-node': '125', 'data-qidx': '0', 'data-opt': '提交并推送', 'data-multi': '0' })
  await click({ 'data-action': 'copy-and-open-item', 'data-bot': 'egg', 'data-chat': 'chat-egg-125', 'data-node': '125' })
  assert.equal(copiedTexts.length, 1)
  assert.ok(copiedTexts[0].includes('提交并推送'))
  const openCall = requests.find((r) => r.name === 'dag.openItem')
  assert.ok(openCall, 'dag.openItem must be invoked')
  assert.equal(openCall!.input.botName, 'egg')
  assert.equal(openCall!.input.chatId, 'chat-egg-125')
  assert.equal(openCall!.input.itemNumber, 125)

  // 5) Switch to Board List view (📋 看板列表) and test ALL "需要你" clicks
  await click({ 'data-action': 'switch-view', 'data-view': 'board' })
  assert.ok(html.includes('data-action="board-toggle-needs"'))
  assert.ok(html.includes('data-action="board-toggle-bot-needs"'))

  // Top global "🟡 需要你 (1)" button expands panel
  await click({ 'data-action': 'board-toggle-needs' })
  assert.ok(html.includes('board-needs-panel'))
  assert.ok(html.includes('维护播客仓库 ai-podcast'))

  // Clicking item row expands inline decision options inside Board List view
  await click({ 'data-action': 'board-toggle-needs-detail', 'data-nkey': 'egg:125' })
  assert.ok(html.includes('board-needs-detail'))
  assert.ok(html.includes('decision-panel'))

  // Switch to Current Bot subtab and click rsi-kaggle (0 needs_you) "🟡 需要你 0" button -> responds with empty state + shortcut
  await click({ 'data-action': 'board-tab', 'data-tab': 'current' })
  await click({ 'data-action': 'board-toggle-bot-needs', 'data-bot': 'rsi-kaggle' })
  assert.ok(html.includes('Bot「rsi-kaggle」当前暂无需要你拍板的任务'))
  assert.ok(html.includes('查看其他 Bot 的 1 项待拍板任务'))

  // Switch to All Bots subtab and click egg's "🟡 需要你 1" button
  await click({ 'data-action': 'board-tab', 'data-tab': 'all' })
  await click({ 'data-action': 'board-toggle-bot-needs', 'data-bot': 'egg' })
  assert.ok(html.includes('board-needs-inline'))
  assert.ok(html.includes('💬 去拍板'))
})

function assertNoUndefinedKeysDeep(value: unknown, path = 'root'): void {
  if (value === null || typeof value !== 'object') return
  if (Array.isArray(value)) {
    value.forEach((v, i) => {
      assert.notEqual(v, undefined, `${path}[${i}] must not be undefined`)
      assertNoUndefinedKeysDeep(v, `${path}[${i}]`)
    })
    return
  }
  for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
    assert.notEqual(v, undefined, `${path}.${k} must not be undefined`)
    assertNoUndefinedKeysDeep(v, `${path}.${k}`)
  }
}

test('v0.5.6: parseLinearIssueFromUrl & extractLinearIssue handle standard, slug, multi-link, description fallback, and non-Linear URLs', () => {
  // Standard Linear URL
  assert.deepEqual(parseLinearIssueFromUrl('https://linear.app/egguo/issue/EGG-7'), {
    key: 'EGG-7',
    url: 'https://linear.app/egguo/issue/EGG-7'
  })

  // Slug suffix with Chinese characters + lowercase team key normalization
  assert.deepEqual(
    parseLinearIssueFromUrl(
      'https://linear.app/egguo/issue/egg-12/p2-rsi2-放宽-rsi2-进化步幅1-保守-2-激进-40-80-行结构级提案'
    ),
    {
      key: 'EGG-12',
      url: 'https://linear.app/egguo/issue/EGG-12'
    }
  )

  // Query string / hash / trailing slash
  assert.deepEqual(parseLinearIssueFromUrl('http://linear.app/team-x/issue/eng-404?tab=comments#c1'), {
    key: 'ENG-404',
    url: 'https://linear.app/team-x/issue/ENG-404'
  })

  // Reject non-Linear and malformed URLs
  assert.equal(parseLinearIssueFromUrl('https://github.com/aprilvkuo/bot-projects-board/pull/11'), null)
  assert.equal(parseLinearIssueFromUrl('https://linear.app/egguo/project/rsi-kaggle'), null)
  assert.equal(parseLinearIssueFromUrl('https://linear.app/egguo/issue/EGG-7abc'), null)
  assert.equal(parseLinearIssueFromUrl('javascript:alert(1)'), null)
  assert.equal(parseLinearIssueFromUrl(''), null)

  // Multi-link priority: first valid Linear URL in links wins over later ones and description
  assert.deepEqual(
    extractLinearIssue({
      links: [
        { kind: 'dispatch', ref: 'ctx_abc123' },
        { kind: 'url', ref: 'https://github.com/aprilvkuo/bot-projects-board/pull/12' },
        { kind: 'url', ref: 'https://linear.app/egguo/issue/EGG-7/enveda-casmi26' },
        { kind: 'url', ref: 'https://linear.app/egguo/issue/EGG-8/duplicate-second' }
      ],
      description: 'Also mentions https://linear.app/egguo/issue/EGG-99'
    }),
    { key: 'EGG-7', url: 'https://linear.app/egguo/issue/EGG-7' }
  )

  // String link and url/href object field support
  assert.deepEqual(
    extractLinearIssue({
      links: ['https://linear.app/egguo/issue/EGG-5/quantum-dqi'],
      description: null
    }),
    { key: 'EGG-5', url: 'https://linear.app/egguo/issue/EGG-5' }
  )
  assert.deepEqual(
    extractLinearIssue({
      links: [{ url: 'https://linear.app/egguo/issue/EGG-6' }],
      description: null
    }),
    { key: 'EGG-6', url: 'https://linear.app/egguo/issue/EGG-6' }
  )

  // Description fallback when links contain no Linear URL
  assert.deepEqual(
    extractLinearIssue({
      links: [{ kind: 'dispatch', ref: 'ctx_xyz' }],
      description: '同步至 Linear：https://linear.app/egguo/issue/EGG-10/validation-ab 详见说明'
    }),
    { key: 'EGG-10', url: 'https://linear.app/egguo/issue/EGG-10' }
  )

  // Malformed key in text is ignored
  assert.equal(
    parseLinearIssueFromText('bad link https://linear.app/egguo/issue/EGG-10xyz here'),
    null
  )

  // Non-Linear item returns null
  assert.equal(
    extractLinearIssue({
      links: [{ kind: 'url', ref: 'https://kaggle.com/competitions/enveda' }],
      description: 'No linear link here'
    }),
    null
  )
})

test('v0.5.6: buildDagSnapshot emits strict JSON linearIssue (no undefined keys) and linearLinkedCount', () => {
  const items: CliBotItemRow[] = [
    {
      number: 127,
      uid: 'u-127',
      owner: { name: 'rsi-kaggle' },
      title: 'Enveda CASMI26 冲金',
      status: 'waiting',
      links: [
        {
          kind: 'url',
          ref: 'https://linear.app/egguo/issue/EGG-7/p0-rsi-enveda-casmi26-冲金'
        }
      ]
    },
    {
      number: 147,
      uid: 'u-147',
      owner: { name: 'rsi-kaggle' },
      title: '发布 rsi-auto v8.6.0',
      description: 'depends_on: item:127\nLinear: https://linear.app/egguo/issue/EGG-11',
      status: 'planned',
      links: []
    },
    {
      number: 151,
      uid: 'u-151',
      owner: { name: 'rsi-kaggle' },
      title: '无 Linear 关联任务',
      status: 'in_progress',
      links: [{ kind: 'dispatch', ref: 'ctx_151', state: 'working' }]
    },
    {
      number: 99,
      uid: 'u-99',
      owner: { name: 'rsi-kaggle' },
      title: '已结项带 Linear 链接',
      status: 'done',
      links: [{ kind: 'url', ref: 'https://linear.app/egguo/issue/EGG-1' }]
    }
  ]

  const snap = buildDagSnapshot({
    selectedBot: 'all',
    activeBotName: 'rsi-kaggle',
    bots: [],
    items,
    workers: []
  })

  // Strict JSON check before and after toStrictJsonValue
  assertNoUndefinedKeysDeep(snap)
  assertNoUndefinedKeysDeep(toStrictJsonValue(snap))

  const n127 = snap.nodes.find((n) => n.number === 127)!
  const n147 = snap.nodes.find((n) => n.number === 147)!
  const n151 = snap.nodes.find((n) => n.number === 151)!
  const n99 = snap.nodes.find((n) => n.number === 99)!

  assert.deepEqual(n127.linearIssue, {
    key: 'EGG-7',
    url: 'https://linear.app/egguo/issue/EGG-7'
  })
  assert.deepEqual(n147.linearIssue, {
    key: 'EGG-11',
    url: 'https://linear.app/egguo/issue/EGG-11'
  })
  assert.equal('linearIssue' in n151, false, 'node without Linear issue must omit linearIssue key')
  assert.deepEqual(n99.linearIssue, {
    key: 'EGG-1',
    url: 'https://linear.app/egguo/issue/EGG-1'
  })
  // Only open items (127 and 147) count toward active linearLinkedCount
  assert.equal(snap.stats.linearLinkedCount, 2)
})

test('v0.5.6 panel UI: renders EGG-xx Linear badges on DAG cards, Detail Drawer, Board Needs-You list, filters Linear capsule, and clicks openExternal without selecting card', async () => {
  const appJs = await readFile(join(process.cwd(), 'panel', 'app.js'), 'utf8')

  const snap = buildDagSnapshot({
    selectedBot: 'all',
    activeBotName: 'rsi-kaggle',
    bots: [
      {
        name: 'rsi-kaggle',
        openCount: 3,
        doneCount: 0,
        workingCount: 1,
        needsYouCount: 1,
        activeWorkerCount: 1,
        finishedWorkerCount: 0,
        totalWorkerCount: 1,
        runningChatCount: 0
      }
    ],
    items: [
      {
        number: 127,
        uid: 'u-127',
        owner: { name: 'rsi-kaggle' },
        title: 'Enveda CASMI26 冲金',
        status: 'in_progress',
        chat: { id: 'c-127', kind: 'chat', title: 'rsi' },
        links: [{ kind: 'url', ref: 'https://linear.app/egguo/issue/EGG-7/enveda' }]
      },
      {
        number: 136,
        uid: 'u-136',
        owner: { name: 'rsi-kaggle' },
        title: 'Gaming Agent 拍板决策',
        status: 'needs_you',
        question: { gist: '是否继续投入？', decisions: [{ question: '继续？', replies: [{ label: '继续', recommended: true }] }] },
        links: [{ kind: 'url', ref: 'https://linear.app/egguo/issue/EGG-9/gga' }]
      },
      {
        number: 151,
        uid: 'u-151',
        owner: { name: 'rsi-kaggle' },
        title: '无 Linear 关联的本地任务',
        status: 'planned',
        links: []
      }
    ],
    workers: []
  })

  const mockBoard = {
    bots: [
      {
        name: 'rsi-kaggle',
        workspaceId: 'ws-rsi',
        path: '/Users/egg/.orca/bots/rsi-kaggle',
        hostId: 'local',
        status: 'active',
        lastActivityAt: Date.now(),
        projects: [],
        homeSessions: [],
        sessionStats: { total: 0, working: 0, subagents: 0, orca: 0, external: 0, byBucket: { agy: 0, claude: 0, codex: 0, other: 0 }, byCategory: {} },
        workerStats: { active: 1, finished: 0, total: 1 },
        chatStats: { running: 0, items: [] },
        needsYouCount: 1,
        config: null
      }
    ],
    unassigned: [],
    sessions: [],
    sessionStats: { total: 0, working: 0, subagents: 0, orca: 0, external: 0, byBucket: { agy: 0, claude: 0, codex: 0, other: 0 }, byCategory: {} },
    workerStats: { active: 1, finished: 0, total: 1 },
    chatStats: { running: 0, items: [], globalRunning: 0, globalItems: [], byBot: {} },
    needsYouItems: snap.globalNeedsYouItems,
    categories: [],
    externalDiscoveryEnabled: false,
    externalSessionCount: 0,
    activeBotName: 'rsi-kaggle',
    focusedWorkspaceId: null,
    showUnassigned: true,
    source: 'cli+host',
    note: null,
    updatedAt: Date.now()
  }

  let html = ''
  const listeners = new Map<string, (ev: any) => any>()
  const openedExternals: string[] = []

  const rootEl = {
    get innerHTML() {
      return html
    },
    set innerHTML(val: string) {
      html = val
    },
    addEventListener(type: string, fn: (ev: any) => any) {
      listeners.set(type, fn)
    }
  }

  const makeTarget = (attrs: Record<string, string>) => {
    const el = {
      getAttribute: (k: string) => (k in attrs ? attrs[k] : null),
      closest: (sel: string) => {
        if (sel === '[data-action]' && 'data-action' in attrs) return el
        return null
      }
    }
    return el
  }

  const click = async (attrs: Record<string, string>) => {
    const fn = listeners.get('click')
    assert.ok(fn, 'click handler registered')
    let stopped = false
    let prevented = false
    await fn!({
      target: makeTarget(attrs),
      stopPropagation: () => {
        stopped = true
      },
      preventDefault: () => {
        prevented = true
      }
    })
    await new Promise((r) => setTimeout(r, 15))
    return { stopped, prevented }
  }

  const sandbox: any = {
    console,
    setTimeout,
    clearTimeout,
    setInterval: () => 1,
    clearInterval: () => {},
    requestAnimationFrame: (cb: () => void) => cb(),
    cancelAnimationFrame: () => {},
    Date,
    Math,
    JSON,
    Map,
    Set,
    Array,
    Object,
    Number,
    String,
    Boolean,
    RegExp,
    Error,
    Promise,
    navigator: {},
    document: {
      hidden: false,
      getElementById: (id: string) => (id === 'app' ? rootEl : null),
      querySelector: () => null,
      addEventListener: () => {},
      removeEventListener: () => {}
    },
    window: {
      innerWidth: 900,
      addEventListener: () => {},
      removeEventListener: () => {},
      orca: {
        shell: {
          openExternal: async (url: string) => {
            openedExternals.push(url)
          }
        },
        plugin: {
          request: async (name: string) => {
            if (name === 'dag.get') return { ...snap, updatedAt: Date.now() }
            if (name === 'board.get') return { ...mockBoard, updatedAt: Date.now() }
            return { ok: true }
          },
          on: () => ({ dispose: () => {} })
        },
        on: () => ({ dispose: () => {} })
      }
    }
  }
  sandbox.window.window = sandbox.window
  sandbox.window.document = sandbox.document
  sandbox.window.navigator = sandbox.navigator

  vm.runInNewContext(appJs, sandbox)
  await new Promise((r) => setTimeout(r, 20))

  // 1) DAG cards render compact EGG-7 / EGG-9 badges, top Linear capsule with count 2, and v0.5.6 footer
  assert.ok(html.includes('v0.5.7'))
  assert.ok(html.includes('EGG-7'))
  assert.ok(html.includes('EGG-9'))
  assert.ok(html.includes('title="在 Linear 打开 EGG-7"'))
  assert.ok(html.includes('data-status="linear"'))
  assert.ok(html.includes('<span class="cap-count">2</span>'))
  // Outer robot card uses role="button" div (never invalid nested <button> inside <button>)
  assert.ok(html.includes('role="button"'))
  assert.ok(!html.includes('<button\n        type="button"\n        class="robot-card'))

  // 2) Clicking EGG-7 calls stopPropagation + shell.openExternal and does NOT open detail drawer
  const clickRes = await click({
    'data-action': 'open-linear',
    'data-url': 'https://linear.app/egguo/issue/EGG-7'
  })
  assert.equal(clickRes.stopped, true, 'Linear badge click must call stopPropagation')
  assert.deepEqual(openedExternals, ['https://linear.app/egguo/issue/EGG-7'])
  assert.ok(!html.includes('detail-drawer'), 'Clicking Linear badge must not select card / open drawer')

  // 3) Clicking card opens detail drawer with clickable Linear: EGG-7 ↗
  await click({ 'data-action': 'select-node', 'data-node': '127' })
  assert.ok(html.includes('detail-drawer'))
  assert.ok(html.includes('Linear: EGG-7 ↗'))

  // 4) Clicking top Linear capsule filters visible standalone cards to only Linear-linked items
  await click({ 'data-action': 'close-drawer' })
  await click({ 'data-action': 'filter-status', 'data-status': 'linear' })
  assert.ok(html.includes('Enveda CASMI26 冲金'))
  assert.ok(html.includes('Gaming Agent 拍板决策'))
  assert.ok(!html.includes('无 Linear 关联的本地任务'))

  // 5) Board List needs-you panel also shows EGG-9 badge
  await click({ 'data-action': 'switch-view', 'data-view': 'board' })
  await click({ 'data-action': 'board-toggle-needs' })
  assert.ok(html.includes('board-needs-panel'))
  assert.ok(html.includes('EGG-9'))
  assert.ok(html.includes('https://linear.app/egguo/issue/EGG-9'))
})
