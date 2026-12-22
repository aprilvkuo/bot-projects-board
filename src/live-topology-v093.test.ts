import { readFile } from 'node:fs/promises'
import path from 'node:path'
import vm from 'node:vm'
import { assert, test } from 'orca/testing'
import type { DagSnapshot, LiveExecutionTopology } from './protocol'

type Box = { x: number; y: number; width: number; height: number }

function boxesOverlap(a: Box, b: Box): boolean {
  return a.x < b.x + b.width && a.x + a.width > b.x && a.y < b.y + b.height && a.y + a.height > b.y
}

function assertNoOverlaps(posById: Record<string, Box>, label: string): void {
  const entries = Object.entries(posById)
  for (let i = 0; i < entries.length; i += 1) {
    for (let j = i + 1; j < entries.length; j += 1) {
      const [idA, a] = entries[i]
      const [idB, b] = entries[j]
      assert.equal(
        boxesOverlap(a, b),
        false,
        `${label}: nodes ${idA} (${JSON.stringify(a)}) and ${idB} (${JSON.stringify(b)}) must not overlap`
      )
    }
  }
}

function makeRichTopology(): LiveExecutionTopology {
  return {
    nodes: [
      {
        id: 'bot:rsi-kaggle',
        kind: 'bot',
        column: 0,
        botName: 'rsi-kaggle',
        hostLabel: 'gpu3',
        title: 'rsi-kaggle',
        subtitle: '3W · 1对话 · 2任务',
        status: 'working',
        badge: '并发 4',
        runningWorkers: 2,
        activeChats: 1,
        totalConcurrency: 3
      },
      {
        id: 'bot:orca',
        kind: 'bot',
        column: 0,
        botName: 'orca',
        hostLabel: null,
        title: 'orca',
        subtitle: '1对话',
        status: 'working',
        badge: '并发 1',
        runningWorkers: 0,
        activeChats: 1,
        totalConcurrency: 1
      },
      {
        id: 'item:rsi-kaggle:372',
        kind: 'item',
        column: 1,
        botName: 'rsi-kaggle',
        hostLabel: 'gpu3',
        title: '#372 ROGII Wellbore curves',
        subtitle: 'rsi',
        status: 'working',
        badge: '2W 运行',
        priority: 'P1',
        itemNumber: 372,
        chatId: 'chat-rsi-main',
        runningWorkers: 2
      },
      {
        id: 'item:rsi-kaggle:373',
        kind: 'item',
        column: 1,
        botName: 'rsi-kaggle',
        hostLabel: 'gpu3',
        title: '#373 Dal Tabular Turing Test',
        subtitle: 'rsi',
        status: 'working',
        badge: '1W 等待',
        priority: 'P2',
        itemNumber: 373,
        chatId: 'chat-rsi-main',
        runningWorkers: 1
      },
      {
        id: 'worker:ctx_w1',
        kind: 'worker',
        column: 2,
        botName: 'rsi-kaggle',
        hostLabel: 'gpu3',
        title: 'Arm A GPT wave',
        subtitle: 'antigravity/gemini-4-neon',
        status: 'running',
        badge: '运行中',
        itemNumber: 372,
        dispatchId: 'ctx_w1',
        terminalId: 'term-w1',
        workspaceId: 'ws-rsi',
        chatId: 'chat-rsi-main',
        agentDisplay: 'antigravity/gemini-4-neon',
        startedAt: Date.now() - 120_000
      },
      {
        id: 'worker:ctx_w2',
        kind: 'worker',
        column: 2,
        botName: 'rsi-kaggle',
        hostLabel: 'gpu3',
        title: 'Arm B Claude wave',
        subtitle: 'antigravity/gemini-4-neon',
        status: 'running',
        badge: '运行中',
        itemNumber: 372,
        dispatchId: 'ctx_w2',
        terminalId: 'term-w2',
        workspaceId: 'ws-rsi',
        chatId: 'chat-rsi-main',
        agentDisplay: 'antigravity/gemini-4-neon',
        startedAt: Date.now() - 90_000
      },
      {
        id: 'worker:ctx_w3',
        kind: 'worker',
        column: 2,
        botName: 'rsi-kaggle',
        hostLabel: 'gpu3',
        title: 'Wave 7B waiting GPU slot',
        subtitle: 'antigravity/gemini-4-neon',
        status: 'waiting',
        badge: '等待中',
        itemNumber: 373,
        dispatchId: 'ctx_w3',
        terminalId: 'term-w3',
        workspaceId: 'ws-rsi',
        chatId: 'chat-rsi-main',
        agentDisplay: 'antigravity/gemini-4-neon',
        startedAt: Date.now() - 60_000
      },
      {
        id: 'chat:rsi-direct',
        kind: 'chat',
        column: 2,
        botName: 'rsi-kaggle',
        hostLabel: 'gpu3',
        title: 'Kaggle 策略讨论',
        subtitle: 'agy',
        status: 'working',
        badge: '💬 对话',
        terminalId: 'term-chat-rsi',
        workspaceId: 'ws-rsi',
        chatId: 'session-chat-rsi',
        agentDisplay: 'agy',
        startedAt: Date.now() - 30_000
      },
      {
        id: 'chat:orca-board',
        kind: 'chat',
        column: 2,
        botName: 'orca',
        hostLabel: null,
        title: 'bot 项目看板',
        subtitle: 'agy',
        status: 'working',
        badge: '💬 对话',
        terminalId: 'term-chat-orca',
        workspaceId: 'ws-orca',
        chatId: 'session-chat-orca',
        agentDisplay: 'agy',
        startedAt: Date.now() - 15_000
      }
    ],
    edges: [
      { id: 'owns:rsi->372', from: 'bot:rsi-kaggle', to: 'item:rsi-kaggle:372', kind: 'owns' },
      { id: 'owns:rsi->373', from: 'bot:rsi-kaggle', to: 'item:rsi-kaggle:373', kind: 'owns' },
      { id: 'dep:372->373', from: 'item:rsi-kaggle:372', to: 'item:rsi-kaggle:373', kind: 'depends', label: '依赖' },
      { id: 'exec:372->w1', from: 'item:rsi-kaggle:372', to: 'worker:ctx_w1', kind: 'executes' },
      { id: 'exec:372->w2', from: 'item:rsi-kaggle:372', to: 'worker:ctx_w2', kind: 'executes' },
      { id: 'exec:373->w3', from: 'item:rsi-kaggle:373', to: 'worker:ctx_w3', kind: 'executes' },
      { id: 'chat:rsi->direct', from: 'bot:rsi-kaggle', to: 'chat:rsi-direct', kind: 'chat' },
      { id: 'chat:orca->board', from: 'bot:orca', to: 'chat:orca-board', kind: 'chat' }
    ],
    summary: {
      activeBots: 2,
      runningItems: 2,
      runningWorkers: 2,
      waitingWorkers: 1,
      activeChats: 2,
      totalConcurrency: 4,
      itemDependencyEdges: 1
    }
  }
}

async function mountPanelHarness(opts?: {
  innerWidth?: number
  initialStorage?: Record<string, string>
  dagSnap?: Partial<DagSnapshot>
}) {
  const appJs = await readFile(path.resolve('panel/app.js'), 'utf8')
  const storage = new Map<string, string>(Object.entries(opts?.initialStorage ?? {}))
  const listeners = new Map<string, (ev: any) => any>()
  const requests: Array<{ name: string; input: any }> = []
  let renderedHtml = ''

  const liveTopology = makeRichTopology()
  const now = Date.now()
  const dag: any = {
    selectedBot: 'all',
    selectedHost: 'all',
    activeBotName: 'orca',
    hosts: [{ id: 'local', label: '本机', status: 'online' }],
    bots: [
      {
        name: 'rsi-kaggle',
        openCount: 2,
        doneCount: 0,
        workingCount: 2,
        needsYouCount: 0,
        activeWorkerCount: 3,
        finishedWorkerCount: 0,
        totalWorkerCount: 3,
        runningChatCount: 1
      },
      {
        name: 'orca',
        openCount: 0,
        doneCount: 1,
        workingCount: 0,
        needsYouCount: 0,
        activeWorkerCount: 0,
        finishedWorkerCount: 0,
        totalWorkerCount: 0,
        runningChatCount: 1
      }
    ],
    nodes: [
      {
        number: 372,
        uid: 'u-372',
        botName: 'rsi-kaggle',
        title: '[P1 · rsi] ROGII Wellbore curves',
        shortTitle: 'ROGII Wellbore curves',
        description: '',
        doneMeans: '完成',
        rawStatus: 'in_progress',
        dagStatus: 'working',
        project: 'rsi',
        priority: 'P1',
        layer: 0,
        dependsOn: [],
        blockedBy: [],
        dependents: [],
        activeWorkers: [],
        children: [],
        workers: [],
        comments: [],
        linearLinks: [],
        updatedAt: now
      },
      {
        number: 373,
        uid: 'u-373',
        botName: 'rsi-kaggle',
        title: '[P2 · rsi] Dal Tabular Turing Test',
        shortTitle: 'Dal Tabular Turing Test',
        description: '',
        doneMeans: '完成',
        rawStatus: 'in_progress',
        dagStatus: 'working',
        project: 'rsi',
        priority: 'P2',
        layer: 0,
        dependsOn: [],
        blockedBy: [],
        dependents: [],
        activeWorkers: [],
        children: [],
        workers: [],
        comments: [],
        linearLinks: [],
        updatedAt: now
      }
    ],
    edges: [],
    projects: [],
    botProjects: [],
    globalNeedsYouItems: [],
    chatStats: { total: 2, running: 2, items: [] },
    stats: {
      totalOpen: 2,
      working: 2,
      ready: 0,
      blocked: 0,
      waiting: 0,
      needsYou: 0,
      globalNeedsYou: 0,
      done: 1,
      activeWorkers: 3,
      totalWorkers: 3,
      runningChats: 2,
      globalRunningChats: 2,
      totalConcurrency: 4,
      edgeCount: 0
    },
    liveTopology,
    updatedAt: now,
    ...opts?.dagSnap
  }

  const rootEl: any = {
    addEventListener: (type: string, fn: (ev: any) => any) => listeners.set(type, fn),
    querySelector: () => null,
    querySelectorAll: () => []
  }
  Object.defineProperty(rootEl, 'innerHTML', {
    get: () => renderedHtml,
    set: (v: string) => {
      renderedHtml = String(v)
    }
  })

  const localStorageMock = {
    getItem: (k: string) => (storage.has(k) ? storage.get(k)! : null),
    setItem: (k: string, v: string) => {
      storage.set(k, String(v))
    },
    removeItem: (k: string) => {
      storage.delete(k)
    }
  }

  const sandbox: any = {
    console,
    Date,
    Math,
    JSON,
    Set,
    Map,
    Array,
    Object,
    Number,
    String,
    Boolean,
    RegExp,
    Promise,
    Error,
    encodeURIComponent,
    decodeURIComponent,
    setTimeout,
    clearTimeout,
    setInterval: () => 1,
    clearInterval: () => {},
    requestAnimationFrame: (fn: () => void) => {
      fn()
      return 1
    },
    cancelAnimationFrame: () => {},
    localStorage: localStorageMock,
    document: {
      hidden: false,
      documentElement: {
        classList: { contains: () => false },
        style: { setProperty: () => {}, removeProperty: () => {} }
      },
      body: {
        classList: { toggle: () => {}, add: () => {}, remove: () => {} },
        style: { setProperty: () => {}, removeProperty: () => {} }
      },
      getElementById: (id: string) => (id === 'app' ? rootEl : null),
      querySelector: () => null,
      querySelectorAll: () => [],
      addEventListener: () => {},
      removeEventListener: () => {}
    },
    window: {
      innerWidth: opts?.innerWidth ?? 380,
      addEventListener: () => {},
      removeEventListener: () => {},
      orca: {
        on: () => ({ dispose: () => {} }),
        settings: {
          get: async () => ({}),
          onDidChange: () => ({ dispose: () => {} })
        },
        plugin: {
          on: () => ({ dispose: () => {} }),
          request: async (name: string, input: any) => {
            requests.push({ name, input })
            if (name === 'dag.get') return dag
            return { ok: true, message: 'ok' }
          }
        }
      }
    }
  }
  sandbox.window.localStorage = localStorageMock
  sandbox.window.document = sandbox.document
  sandbox.globalThis = sandbox

  vm.runInNewContext(appJs, sandbox)
  await new Promise((r) => setTimeout(r, 25))

  const click = async (attrs: Record<string, string>) => {
    const target: any = {
      getAttribute: (k: string) => attrs[k] ?? null,
      closest: (sel: string) => (sel === '[data-action]' ? target : null)
    }
    const fn = listeners.get('click')
    assert.ok(fn, 'click listener must be registered')
    await fn!({ target, preventDefault: () => {}, stopPropagation: () => {} })
    await new Promise((r) => setTimeout(r, 15))
  }

  return {
    getHtml: () => renderedHtml,
    storage,
    requests,
    click,
    api: sandbox.window.__bpbLiveTopoApi as {
      computeLiveTopologyLayout: (topo: LiveExecutionTopology, dir: 'LR' | 'TB') => any
      collectLiveTopologyLineage: (edges: any[], focusId: string) => { nodeIds: Set<string>; edgeIds: Set<string> }
    }
  }
}

test('v0.9.3 computeLiveTopologyLayout: zero overlap, exact port alignment, clean direct-leaf bypass, 2-tier collapse & TB narrow fit', async () => {
  const { api } = await mountPanelHarness()
  assert.ok(api && typeof api.computeLiveTopologyLayout === 'function')

  const richTopo = makeRichTopology()

  // 1) LR 3-column layout
  const lr = api.computeLiveTopologyLayout(richTopo, 'LR')
  assert.equal(lr.direction, 'LR')
  assert.equal(lr.tierHeaders.length, 3)
  assert.equal(Object.keys(lr.posById).length, richTopo.nodes.length)
  assertNoOverlaps(lr.posById, 'LR rich')

  // Verify strict 3-column ordering: Bot.x < Item.x < Exec.x
  const botBox = lr.posById['bot:rsi-kaggle']
  const item372Box = lr.posById['item:rsi-kaggle:372']
  const item373Box = lr.posById['item:rsi-kaggle:373']
  const w1Box = lr.posById['worker:ctx_w1']
  const directChatBox = lr.posById['chat:rsi-direct']
  const orcaChatBox = lr.posById['chat:orca-board']
  assert.ok(botBox.x + botBox.width < item372Box.x)
  assert.ok(item372Box.x + item372Box.width < w1Box.x)

  // Verify direct leaf of rsi-kaggle sits BELOW all rsi-kaggle L1 items (empty L1 corridor -> zero occlusion!)
  const maxRsiItemBottom = Math.max(item372Box.y + item372Box.height, item373Box.y + item373Box.height)
  assert.ok(directChatBox.y > maxRsiItemBottom, 'direct leaf must sit strictly below bot items for empty L1 bypass corridor')

  // Verify Bot with ONLY active chat (bot:orca) has direct edge aligned with its swimlane and zero L1 collision
  assert.equal(orcaChatBox.y, lr.posById['bot:orca'].y)

  // Verify every LR edge starts/ends precisely on source/dest borders
  for (const e of lr.edges) {
    const src = lr.posById[e.from]
    const dst = lr.posById[e.to]
    if (e.kind === 'depends') {
      assert.equal(e.x1, src.x + src.width)
      assert.equal(e.x2, dst.x + dst.width)
    } else {
      assert.equal(e.x1, src.x + src.width)
      assert.equal(e.y1, src.y + src.height * 0.5)
      assert.equal(e.x2, dst.x)
      assert.equal(e.y2, dst.y + dst.height * 0.5)
    }
    assert.ok(typeof e.path === 'string' && e.path.startsWith('M '))
  }

  // Verify waiting worker edge is NOT animated, while running worker & active chat ARE animated
  const runningEdge = lr.edges.find((e: any) => e.id === 'exec:372->w1')
  const waitingEdge = lr.edges.find((e: any) => e.id === 'exec:373->w3')
  const chatEdge = lr.edges.find((e: any) => e.id === 'chat:rsi->direct')
  assert.equal(runningEdge.isAnimated, true)
  assert.equal(runningEdge.isWaiting, false)
  assert.equal(waitingEdge.isAnimated, false)
  assert.equal(waitingEdge.isWaiting, true)
  assert.equal(chatEdge.isAnimated, true)
  assert.equal(chatEdge.isDirectBypass, true)

  // 2) TB vertical flow layout: fits narrow 380px / 420px sidebar with ZERO horizontal scroll & ZERO overlap
  const tb = api.computeLiveTopologyLayout(richTopo, 'TB')
  assert.equal(tb.direction, 'TB')
  assert.ok(tb.width <= 360, `TB width ${tb.width} must fit narrow sidebar without horizontal scroll`)
  assert.equal(Object.keys(tb.posById).length, richTopo.nodes.length)
  assertNoOverlaps(tb.posById, 'TB rich')
  for (const e of tb.edges) {
    const src = tb.posById[e.from]
    const dst = tb.posById[e.to]
    if (e.kind === 'depends') {
      assert.equal(e.x1, src.x + src.width)
      assert.equal(e.x2, dst.x + dst.width)
    } else {
      assert.equal(e.x1, src.x + 12)
      assert.equal(e.y1, src.y + src.height)
      assert.equal(e.x2, dst.x)
      assert.equal(e.y2, dst.y + dst.height * 0.5)
    }
  }

  // 3) 2-tier collapse when globally 0 L1 items (only Bot -> Chat)
  const chatOnlyTopo: LiveExecutionTopology = {
    nodes: [
      richTopo.nodes.find((n) => n.id === 'bot:orca')!,
      richTopo.nodes.find((n) => n.id === 'chat:orca-board')!
    ],
    edges: [richTopo.edges.find((e) => e.id === 'chat:orca->board')!],
    summary: {
      activeBots: 1,
      runningItems: 0,
      runningWorkers: 0,
      waitingWorkers: 0,
      activeChats: 1,
      totalConcurrency: 1,
      itemDependencyEdges: 0
    }
  }
  const lr2 = api.computeLiveTopologyLayout(chatOnlyTopo, 'LR')
  assert.equal(lr2.tierHeaders.length, 2)
  assert.ok(lr2.width <= 420, `2-tier chat-only graph width ${lr2.width} should fit inside 420px without scrolling`)
  assertNoOverlaps(lr2.posById, 'LR 2-tier chat-only')
})

test('v0.9.3 collectLiveTopologyLineage: traces exact upstream + downstream lineage without sibling bleed', async () => {
  const { api } = await mountPanelHarness()
  const topo = makeRichTopology()
  const edgesWithoutDep = topo.edges.filter((e) => e.kind !== 'depends')

  // Focus on worker w1 -> only w1, item 372, bot:rsi-kaggle (NOT w2, NOT item 373, NOT bot:orca)
  const w1Lineage = api.collectLiveTopologyLineage(edgesWithoutDep, 'worker:ctx_w1')
  assert.deepEqual([...w1Lineage.nodeIds].sort(), ['bot:rsi-kaggle', 'item:rsi-kaggle:372', 'worker:ctx_w1'])
  assert.deepEqual([...w1Lineage.edgeIds].sort(), ['exec:372->w1', 'owns:rsi->372'])

  // Focus on item 372 -> bot:rsi-kaggle + item 372 + w1 + w2
  const itemLineage = api.collectLiveTopologyLineage(edgesWithoutDep, 'item:rsi-kaggle:372')
  assert.deepEqual([...itemLineage.nodeIds].sort(), [
    'bot:rsi-kaggle',
    'item:rsi-kaggle:372',
    'worker:ctx_w1',
    'worker:ctx_w2'
  ])

  // Focus on direct chat -> only chat + its bot
  const chatLineage = api.collectLiveTopologyLineage(edgesWithoutDep, 'chat:orca-board')
  assert.deepEqual([...chatLineage.nodeIds].sort(), ['bot:orca', 'chat:orca-board'])
  assert.deepEqual([...chatLineage.edgeIds].sort(), ['chat:orca->board'])
})

test('v0.9.3 panel UX: defaults to LR 3-column SVG graph, toggles & persists 清单/拓扑图 & LR/TB, keeps interactions & zero new permissions', async () => {
  // 1) Fresh mount at narrow 380px defaults to 'graph' + 'LR'
  const ui = await mountPanelHarness({ innerWidth: 380 })
  const initialHtml = ui.getHtml()
  assert.ok(initialHtml.includes('data-live-topo-view="graph"'))
  assert.ok(initialHtml.includes('data-live-topo-dir="LR"'))
  assert.ok(initialHtml.includes('class="live-topo-graph-shell"'))
  assert.ok(initialHtml.includes('class="live-topo-svg"'))
  assert.ok(initialHtml.includes('L0 · BOT'))
  assert.ok(initialHtml.includes('L1 · 运行中任务'))
  assert.ok(initialHtml.includes('L2 · WORKER / 活跃对话'))
  assert.ok(initialHtml.includes('lt-tone-ok'))
  assert.ok(initialHtml.includes('lt-tone-warn'))
  assert.ok(initialHtml.includes('lt-tone-chat'))
  assert.ok(initialHtml.includes('<animateMotion'))
  assert.ok(initialHtml.includes('lt-graph-legend'))
  assert.ok(initialHtml.includes('⇄ 水平流'))

  // 2) Toggle direction to TB -> renders TB vertical flow & persists to localStorage
  await ui.click({ 'data-action': 'toggle-live-topo-dir' })
  assert.ok(ui.getHtml().includes('data-live-topo-dir="TB"'))
  assert.ok(ui.getHtml().includes('⇅ 垂直流'))
  assert.equal(ui.storage.get('bot-projects-board.live-topo-dir.v1'), 'TB')

  // 3) Click Item node -> opens drawer & pre-highlights lineage in SVG stage
  await ui.click({ 'data-action': 'select-node', 'data-node': '372', 'data-bot': 'rsi-kaggle' })
  assert.ok(ui.getHtml().includes('has-lt-focus'))
  assert.ok(ui.getHtml().includes('data-selected-lt-id="item:rsi-kaggle:372"'))

  // 4) Click Worker node -> sends worker.open RPC
  await ui.click({
    'data-action': 'open-worker',
    'data-dispatch': 'ctx_w1',
    'data-bot': 'rsi-kaggle',
    'data-terminal': 'term-w1',
    'data-workspace': 'ws-rsi',
    'data-item': '372',
    'data-chat': 'chat-rsi-main'
  })
  assert.ok(ui.requests.some((r) => r.name === 'worker.open' && r.input?.dispatchId === 'ctx_w1'))

  // 5) Click Chat node -> passes sessionId to dag.openItem RPC
  await ui.click({
    'data-action': 'open-active-chat',
    'data-bot': 'orca',
    'data-chat': 'session-chat-orca',
    'data-session': 'session-chat-orca',
    'data-workspace': 'ws-orca',
    'data-terminal': 'term-chat-orca'
  })
  assert.ok(
    ui.requests.some((r) => r.name === 'dag.openItem' && r.input?.botName === 'orca' && r.input?.chatId === 'session-chat-orca')
  )

  // 6) Switch to 'list' -> renders exact v0.9.2 hairline tree & persists to localStorage
  await ui.click({ 'data-action': 'live-topo-view', 'data-view': 'list' })
  assert.ok(ui.getHtml().includes('data-live-topo-view="list"'))
  assert.ok(ui.getHtml().includes('live-tree-list'))
  assert.ok(ui.getHtml().includes('live-tree-branch'))
  assert.ok(!ui.getHtml().includes('class="live-topo-svg"'))
  assert.equal(ui.storage.get('bot-projects-board.live-topo-view.v1'), 'list')

  // 7) Fresh mount restores persisted 'list' preference; invalid preference safely falls back to 'graph'
  const restored = await mountPanelHarness({
    initialStorage: {
      'bot-projects-board.live-topo-view.v1': 'list',
      'bot-projects-board.live-topo-dir.v1': 'TB'
    }
  })
  assert.ok(restored.getHtml().includes('data-live-topo-view="list"'))
  assert.ok(restored.getHtml().includes('live-tree-list'))

  const corrupted = await mountPanelHarness({
    initialStorage: {
      'bot-projects-board.live-topo-view.v1': 'invalid-mode',
      'bot-projects-board.live-topo-dir.v1': 'diagonal'
    }
  })
  assert.ok(corrupted.getHtml().includes('data-live-topo-view="graph"'))
  assert.ok(corrupted.getHtml().includes('data-live-topo-dir="LR"'))

  // 8) Manifest guard: version 0.9.3 with ZERO new capabilities or settings
  const manifest = JSON.parse(await readFile(path.resolve('orca-plugin.json'), 'utf8'))
  assert.equal(manifest.version, '0.10.0')
  assert.deepEqual(
    manifest.capabilities.map((c: any) => c.kind),
    ['workspace:read', 'workspace:write', 'agent:read', 'settings:own']
  )
  assert.equal(manifest.contributes.settings.length, 15)
})
