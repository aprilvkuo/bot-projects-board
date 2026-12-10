import { assert, mockHost, mountWorker, test } from 'orca/testing'
import { buildDagSnapshot, type CliBotItemRow, type CliBotWorkRow } from './dag'
import {
  clearDagCaches,
  extractClosedDispatchIdsFromItems,
  resolveClosedDispatchIdsForOutOfContactCandidates,
  type BotListEntry,
  type DagCliRunner
} from './dag-collector'
import {
  buildDegradedStatusBarPayload,
  buildStatusBarPayload,
  extractOutOfContactWorkers,
  extractRetiredForeignDispatchIds,
  isOutOfContactWorkerState,
  MAX_STATUS_BAR_TEXT_CHARS,
  MAX_STATUS_BAR_TOOLTIP_CHARS,
  OPEN_PANEL_COMMAND_ID,
  OUT_OF_CONTACT_MAX_AGE_MS,
  STATUS_BAR_ITEM_ID,
  summarizeStatusBar,
  type BotWorkerRecord
} from './status-bar'
import type { OrchestrationWorkerRow } from './workers-concurrency'
import activate, { clearWorkerCaches, deactivate } from './worker'

const NOW = 1_796_620_000_000

function makeDag(opts: {
  items: CliBotItemRow[]
  workers?: CliBotWorkRow[]
  bots?: Array<{
    name: string
    openCount: number
    doneCount: number
    workingCount: number
    activeWorkerCount: number
    finishedWorkerCount: number
    totalWorkerCount: number
  }>
}) {
  return buildDagSnapshot({
    selectedBot: 'all',
    activeBotName: 'rsi-kaggle',
    bots: opts.bots ?? [
      {
        name: 'rsi-kaggle',
        openCount: opts.items.filter((i) => i.status !== 'done' && i.status !== 'cancelled').length,
        doneCount: opts.items.filter((i) => i.status === 'done').length,
        workingCount: opts.items.filter((i) => i.status === 'in_progress').length,
        activeWorkerCount: (opts.workers ?? []).filter((w) => w.state === 'working').length,
        finishedWorkerCount: (opts.workers ?? []).filter((w) => w.state !== 'working').length,
        totalWorkerCount: (opts.workers ?? []).length
      }
    ],
    items: opts.items,
    workers: opts.workers ?? []
  })
}

test('status bar: healthy multi-worker running with ready tasks uses success tone and lists overview', () => {
  const items: CliBotItemRow[] = [
    {
      number: 119,
      title: '[P1 · board] 新增 Orca 底部状态栏',
      status: 'in_progress',
      links: [{ kind: 'dispatch', ref: 'ctx_119', state: 'working', title: 'Worker 119' }]
    },
    {
      number: 114,
      title: 'Generalist Gaming 复现基线',
      status: 'in_progress',
      links: [{ kind: 'dispatch', ref: 'ctx_114', state: 'working', title: 'Worker 114' }]
    },
    { number: 120, title: '可立即并发任务 A', status: 'planned' },
    { number: 121, title: '可立即并发任务 B', status: 'planned' }
  ]
  const workers: CliBotWorkRow[] = [
    { id: 'w1', dispatchId: 'ctx_119', title: 'Item 119: 状态栏', state: 'working', startedAt: NOW - 60_000 },
    { id: 'w2', dispatchId: 'ctx_114', title: 'Item 114: Generalist', state: 'working', startedAt: NOW - 120_000 },
    { id: 'w3', dispatchId: 'ctx_extra', title: 'Ad-hoc 巡检', state: 'working', startedAt: NOW - 30_000 },
    { id: 'w4', dispatchId: 'ctx_done', title: '已完成任务', state: 'completed', startedAt: NOW - 300_000 }
  ]
  const dag = makeDag({ items, workers })
  const payload = buildStatusBarPayload({
    dag,
    allWorkers: workers.map((worker) => ({ botName: 'rsi-kaggle', worker })),
    now: NOW
  })

  assert.equal(payload.id, STATUS_BAR_ITEM_ID)
  assert.equal(payload.visible, true)
  assert.equal(payload.tone, 'success')
  assert.equal(payload.icon, 'bot')
  assert.equal(payload.text, '运行 3W · 2可并发')
  assert.ok(payload.tooltip.includes('rsi-kaggle: 3/4W'))
  assert.ok(payload.tooltip.includes('▶ 运行(3W):'))
  assert.ok(payload.tooltip.includes('点击打开机器人任务拓扑工坊'))
  assert.ok(payload.tooltip.length <= MAX_STATUS_BAR_TOOLTIP_CHARS)

  // With 0 ready items, omit the ready segment cleanly
  const dagNoReady = makeDag({ items: items.slice(0, 2), workers })
  const payloadNoReady = buildStatusBarPayload({
    dag: dagNoReady,
    allWorkers: workers.map((worker) => ({ botName: 'rsi-kaggle', worker })),
    now: NOW
  })
  assert.equal(payloadNoReady.text, '运行 3W')
  assert.equal(payloadNoReady.tone, 'success')
})

test('status bar: Needs You bottleneck triggers highest-priority danger tone and warning icon', () => {
  const items: CliBotItemRow[] = [
    {
      number: 5,
      title: 'Quantum 冲金任务',
      status: 'in_progress',
      links: [{ kind: 'dispatch', ref: 'ctx_5', state: 'working' }]
    },
    {
      number: 111,
      title: 'Santa 2026 新纪录提单方式确认',
      status: 'needs_you',
      question: { ask: '是否直接同步主号？' }
    }
  ]
  const workers: CliBotWorkRow[] = [
    { id: 'w5', dispatchId: 'ctx_5', title: 'Quantum', state: 'working', startedAt: NOW - 10_000 }
  ]
  const dag = makeDag({ items, workers })
  const payload = buildStatusBarPayload({
    dag,
    allWorkers: workers.map((worker) => ({ botName: 'rsi-kaggle', worker })),
    now: NOW
  })

  assert.equal(payload.tone, 'danger')
  assert.equal(payload.icon, 'warning')
  assert.equal(payload.text, '运行 1W · 卡点 1 待拍板')
  assert.ok(payload.tooltip.includes('🟡 待拍板(1): #111'))
  assert.ok(payload.tooltip.length <= MAX_STATUS_BAR_TOOLTIP_CHARS)

  // Combined with blocked & waiting: compact multi-blocker wording
  const combinedItems: CliBotItemRow[] = [
    ...items,
    { number: 112, title: '依赖项', description: 'depends_on: #5', status: 'planned' },
    { number: 89, title: '等待验榜', status: 'waiting' }
  ]
  const combinedPayload = buildStatusBarPayload({
    dag: makeDag({ items: combinedItems, workers }),
    allWorkers: workers.map((worker) => ({ botName: 'rsi-kaggle', worker })),
    now: NOW
  })
  assert.equal(combinedPayload.tone, 'danger')
  assert.equal(combinedPayload.text, '运行 1W · 1待拍板 · 1阻塞 · 1等待')
  assert.ok(combinedPayload.tooltip.includes('🟡 待拍板(1):'))
  assert.ok(combinedPayload.tooltip.includes('⏳ 阻塞(1): #112'))
  assert.ok(combinedPayload.tooltip.includes('🕒 等待(1): #89'))
})

test('status bar: blocked and waiting bottlenecks show warning tone and dependency details', () => {
  const items: CliBotItemRow[] = [
    {
      number: 100,
      title: '上游构建任务',
      status: 'in_progress',
      links: [{ kind: 'dispatch', ref: 'ctx_100', state: 'working' }]
    },
    { number: 101, title: '下游部署任务', description: 'depends_on: #100', status: 'planned' },
    { number: 102, title: '下游验榜任务', description: '排在 Item 100 之后', status: 'planned' },
    { number: 89, title: 'Name-That-LLM 验榜等待', status: 'waiting' }
  ]
  const workers: CliBotWorkRow[] = [
    { id: 'w100', dispatchId: 'ctx_100', title: '上游构建', state: 'working', startedAt: NOW - 5_000 }
  ]
  const payload = buildStatusBarPayload({
    dag: makeDag({ items, workers }),
    allWorkers: workers.map((worker) => ({ botName: 'rsi-kaggle', worker })),
    now: NOW
  })

  assert.equal(payload.tone, 'warning')
  assert.equal(payload.icon, 'bot')
  assert.equal(payload.text, '运行 1W · 2阻塞 · 1等待')
  assert.ok(payload.tooltip.includes('⏳ 阻塞(2):'))
  assert.ok(payload.tooltip.includes('等#100'))
  assert.ok(payload.tooltip.includes('🕒 等待(1): #89'))
  assert.ok(payload.tooltip.length <= MAX_STATUS_BAR_TOOLTIP_CHARS)
})

test('status bar: detects out-of-contact workers while excluding closed-item and >7d archived noise', () => {
  assert.equal(isOutOfContactWorkerState('unverifiable'), true)
  assert.equal(isOutOfContactWorkerState('out of contact'), true)
  assert.equal(isOutOfContactWorkerState('out_of_contact'), true)
  assert.equal(isOutOfContactWorkerState('stalled'), true)
  assert.equal(isOutOfContactWorkerState('completed'), false)
  assert.equal(isOutOfContactWorkerState('working'), false)

  const items: CliBotItemRow[] = [
    {
      number: 3,
      title: '历史已结项任务',
      status: 'done',
      links: [{ kind: 'dispatch', ref: 'ctx_closed_lost', state: 'unverifiable' }]
    },
    {
      number: 50,
      title: '正在运行的任务',
      status: 'in_progress',
      links: [{ kind: 'dispatch', ref: 'ctx_active_lost', state: 'unverifiable' }]
    }
  ]
  const allWorkers: BotWorkerRecord[] = [
    // Real active out-of-contact worker (linked to open item, 2h old) -> MUST INCLUDE
    {
      botName: 'rsi-kaggle',
      worker: {
        id: 'w_lost_1',
        dispatchId: 'ctx_active_lost',
        title: 'Item 50: 远端失联 Worker',
        state: 'unverifiable',
        startedAt: NOW - 2 * 3600_000
      }
    },
    // Duplicate entry of same dispatchId -> MUST DEDUPLICATE
    {
      botName: 'rsi-kaggle',
      worker: {
        id: 'w_lost_1_dup',
        dispatchId: 'ctx_active_lost',
        title: 'Item 50: 远端失联 Worker',
        state: 'out of contact',
        startedAt: NOW - 2 * 3600_000
      }
    },
    // Unlinked recent out-of-contact worker (1h old) -> MUST INCLUDE
    {
      botName: 'dashboard',
      worker: {
        id: 'w_lost_2',
        dispatchId: 'ctx_unlinked_lost',
        title: '独立失联巡检 Worker',
        state: 'out_of_contact',
        startedAt: NOW - 3600_000
      }
    },
    // Belongs ONLY to already-done Item #3 -> MUST FILTER OUT as archived noise
    {
      botName: 'rsi-kaggle',
      worker: {
        id: 'w_closed',
        dispatchId: 'ctx_closed_lost',
        title: 'Phase A 旧失联 Worker',
        state: 'unverifiable',
        startedAt: NOW - 3 * 24 * 3600_000
      }
    },
    // Older than 7 days -> MUST FILTER OUT as stale noise
    {
      botName: 'rsi-kaggle',
      worker: {
        id: 'w_ancient',
        dispatchId: 'ctx_ancient_lost',
        title: '十天前失联 Worker',
        state: 'unverifiable',
        startedAt: NOW - OUT_OF_CONTACT_MAX_AGE_MS - 3600_000
      }
    }
  ]

  const dag = makeDag({
    items,
    workers: allWorkers.map((r) => r.worker)
  })
  const lost = extractOutOfContactWorkers({ nodes: dag.nodes, allWorkers, now: NOW })
  assert.equal(lost.length, 2)
  assert.deepEqual(
    lost.map((w) => w.key).sort(),
    ['ctx_active_lost', 'ctx_unlinked_lost']
  )

  const payload = buildStatusBarPayload({ dag, allWorkers, now: NOW })
  assert.equal(payload.tone, 'warning')
  assert.equal(payload.icon, 'warning')
  assert.ok(payload.text.includes('2失联W'))
  assert.ok(payload.tooltip.includes('🔴 失联W(2):'))
  assert.ok(payload.tooltip.length <= MAX_STATUS_BAR_TOOLTIP_CHARS)
})

test('status bar: completely idle shows neutral tone with ready count or 全部空闲', () => {
  const emptyDag = makeDag({ items: [], workers: [] })
  const idlePayload = buildStatusBarPayload({ dag: emptyDag, allWorkers: [], now: NOW })
  assert.equal(idlePayload.tone, 'neutral')
  assert.equal(idlePayload.icon, 'bot')
  assert.equal(idlePayload.text, '全部空闲')
  assert.ok(idlePayload.tooltip.includes('当前无运行中任务与卡点'))
  assert.ok(idlePayload.tooltip.includes('点击打开机器人任务拓扑工坊'))

  const readyDag = makeDag({
    items: [
      { number: 1, title: '待启动任务 1', status: 'planned' },
      { number: 2, title: '待启动任务 2', status: 'planned' }
    ],
    workers: []
  })
  const readyPayload = buildStatusBarPayload({ dag: readyDag, allWorkers: [], now: NOW })
  assert.equal(readyPayload.tone, 'neutral')
  assert.equal(readyPayload.text, '空闲 · 2可并发')
  assert.ok(readyPayload.tooltip.includes('2 项可立刻并发'))

  // Hidden when visible: false
  const hiddenPayload = buildStatusBarPayload({
    dag: readyDag,
    allWorkers: [],
    visible: false,
    now: NOW
  })
  assert.equal(hiddenPayload.visible, false)
})

test('status bar: tooltip and text strictly obey Orca length limits under heavy multi-bot load', () => {
  const items: CliBotItemRow[] = []
  const workers: CliBotWorkRow[] = []
  const allWorkers: BotWorkerRecord[] = []

  for (let i = 1; i <= 5; i += 1) {
    items.push({
      number: i,
      title: `[P0 · rsi2] 超长待拍板事项标题用于压力测试截断与紧凑排版编号${i}请尽快确认决策`,
      status: 'needs_you'
    })
  }
  for (let i = 6; i <= 10; i += 1) {
    items.push({
      number: i,
      title: `超长运行中任务标题用于压力测试多机器人并发渲染第${i}条`,
      status: 'in_progress',
      links: [{ kind: 'dispatch', ref: `ctx_run_${i}`, state: 'working' }]
    })
    const w: CliBotWorkRow = {
      id: `w_run_${i}`,
      dispatchId: `ctx_run_${i}`,
      title: `Worker ${i} 超长标题测试`,
      state: 'working',
      startedAt: NOW - i * 1000
    }
    workers.push(w)
    allWorkers.push({ botName: 'rsi-kaggle', worker: w })
  }
  for (let i = 11; i <= 16; i += 1) {
    items.push({
      number: i,
      title: `超长阻塞任务标题用于测试依赖链显示效果第${i}条`,
      description: 'depends_on: [6, 7, 8]',
      status: 'planned'
    })
  }
  for (let i = 17; i <= 22; i += 1) {
    items.push({
      number: i,
      title: `超长外部等待任务标题用于测试等待明细截断第${i}条`,
      status: 'waiting'
    })
  }
  for (let i = 1; i <= 4; i += 1) {
    const w: CliBotWorkRow = {
      id: `w_lost_${i}`,
      dispatchId: `ctx_lost_${i}`,
      title: `远端失联超长标题 Worker 编号${i}需要人工核查`,
      state: 'unverifiable',
      startedAt: NOW - i * 60_000
    }
    workers.push(w)
    allWorkers.push({ botName: 'dashboard', worker: w })
  }

  const dag = makeDag({
    items,
    workers,
    bots: [
      { name: 'rsi-kaggle', openCount: 22, doneCount: 100, workingCount: 5, activeWorkerCount: 5, finishedWorkerCount: 95, totalWorkerCount: 100 },
      { name: 'dashboard', openCount: 2, doneCount: 20, workingCount: 0, activeWorkerCount: 0, finishedWorkerCount: 20, totalWorkerCount: 20 },
      { name: 'egg', openCount: 1, doneCount: 5, workingCount: 0, activeWorkerCount: 0, finishedWorkerCount: 5, totalWorkerCount: 5 },
      { name: 'ops-bot', openCount: 0, doneCount: 3, workingCount: 0, activeWorkerCount: 0, finishedWorkerCount: 3, totalWorkerCount: 3 }
    ]
  })

  const summary = summarizeStatusBar({ dag, allWorkers, now: NOW })
  assert.equal(summary.needsYouItems.length, 5)
  assert.equal(summary.outOfContactWorkers.length, 4)
  assert.equal(summary.blockedItems.length, 6)
  assert.equal(summary.waitingItems.length, 6)

  const payload = buildStatusBarPayload({ dag, allWorkers, now: NOW })
  assert.ok(
    payload.text.length <= MAX_STATUS_BAR_TEXT_CHARS,
    `text too long (${payload.text.length}): ${payload.text}`
  )
  assert.ok(
    payload.tooltip.length <= MAX_STATUS_BAR_TOOLTIP_CHARS,
    `tooltip too long (${payload.tooltip.length}): ${payload.tooltip}`
  )
  assert.ok(payload.tooltip.includes('待拍板'))
  assert.ok(payload.tooltip.includes('点击打开机器人任务拓扑工坊'))

  const degraded = buildDegradedStatusBarPayload('x'.repeat(400), true)
  assert.ok(degraded.text.length <= MAX_STATUS_BAR_TEXT_CHARS)
  assert.ok(degraded.tooltip.length <= MAX_STATUS_BAR_TOOLTIP_CHARS)
  assert.equal(degraded.tone, 'warning')
})

test('worker lifecycle: startup pushes valid statusBar.update, openPanel command works + falls back, and deactivate stops polling', async () => {
  clearWorkerCaches()
  clearDagCaches()

  const cliCalls: string[][] = []
  let failOpenCli = false
  let failBotList = false

  const runner: DagCliRunner = async (_bin, args) => {
    cliCalls.push([...args])
    const joined = args.join(' ')
    if (joined.startsWith('plugin open')) {
      if (failOpenCli) throw new Error('CLI plugin open unavailable')
      return { stdout: JSON.stringify({ ok: true, result: { opened: true } }), stderr: '' }
    }
    if (joined.startsWith('bot list')) {
      if (failBotList) throw new Error('simulated CLI outage')
      return {
        stdout: JSON.stringify({
          ok: true,
          result: { bots: [{ name: 'rsi-kaggle', self: true }] }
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
              {
                number: 119,
                title: '底部状态栏升级',
                status: 'in_progress',
                lastEventId: 'e1',
                links: [{ kind: 'dispatch', ref: 'ctx_119', state: 'working' }]
              },
              {
                number: 111,
                title: 'Santa 提单确认',
                status: 'needs_you',
                lastEventId: 'e2'
              }
            ]
          }
        }),
        stderr: ''
      }
    }
    if (joined.startsWith('bot work list --bot rsi-kaggle')) {
      return {
        stdout: JSON.stringify({
          ok: true,
          result: {
            items: [
              {
                id: 'w119',
                dispatchId: 'ctx_119',
                title: 'Item 119: 状态栏',
                state: 'working',
                startedAt: NOW - 30_000
              }
            ]
          }
        }),
        stderr: ''
      }
    }
    if (joined.startsWith('bot item show')) {
      return { stdout: JSON.stringify({ ok: true, result: { events: [] } }), stderr: '' }
    }
    return { stdout: JSON.stringify({ ok: true, result: {} }), stderr: '' }
  }

  const host = mockHost({
    results: {
      'workspace.list': { workspaces: [], truncated: false },
      'workspace.readContext': null,
      'statusBar.update': { ok: true },
      'commands.run': { ran: true }
    }
  })

  const worker = await mountWorker(
    {
      default: (orca) =>
        activate(orca, {
          cliRunner: runner,
          statusBarInitialDelayMs: 0,
          statusBarPollMs: 60_000,
          statusBarNow: () => NOW
        }),
      deactivate
    },
    {
      host,
      commands: [OPEN_PANEL_COMMAND_ID]
    }
  )

  // Wait briefly for initial async statusBar refresh to settle
  await new Promise((r) => setTimeout(r, 40))

  // Zero host refusals proves every statusBar.update strictly satisfies Orca's real host schema
  assert.deepEqual(worker.refusals, [])
  const updates = host.callsOf('statusBar.update') as Array<{
    id: string
    text: string
    tone: string
    icon: string
    tooltip: string
    visible: boolean
  }>
  assert.ok(updates.length >= 1, 'expected initial statusBar.update on startup')
  const first = updates[updates.length - 1]
  assert.equal(first.id, STATUS_BAR_ITEM_ID)
  assert.equal(first.tone, 'danger')
  assert.equal(first.icon, 'warning')
  assert.equal(first.text, '运行 1W · 卡点 1 待拍板')
  assert.equal(first.visible, true)
  assert.ok(first.tooltip.includes('#111'))

  // Clicking status bar invokes openPanel command -> runs `orca plugin open aprilvkuo.bot-projects-board --panel bot-projects-board --json`
  // AND posts panel.focusScope({ botName: 'all', view: 'dag' }) so open panels switch to All Bots
  const openMsg = await worker.command(OPEN_PANEL_COMMAND_ID)
  assert.equal(openMsg, '已打开机器人任务拓扑工坊面板')
  assert.ok(
    cliCalls.some(
      (a) =>
        a[0] === 'plugin' &&
        a[1] === 'open' &&
        a[2] === 'aprilvkuo.bot-projects-board' &&
        a[4] === 'bot-projects-board'
    )
  )
  const focusPosts = worker.posts.filter((p) => p.event === 'panel.focusScope')
  assert.ok(focusPosts.length >= 1, 'openPanel should emit panel.focusScope event')
  assert.deepEqual(focusPosts.at(-1)?.payload, { botName: 'all', view: 'dag', focusNeedsYou: true })

  // Fallback when CLI plugin open fails -> calls built-in commands.run('sidebar.right.toggle') and still emits panel.focusScope
  failOpenCli = true
  const fallbackMsg = await worker.command(OPEN_PANEL_COMMAND_ID)
  assert.equal(fallbackMsg, '已切换右侧看板边栏（Bot 项目看板）')
  assert.deepEqual(host.callsOf('commands.run').at(-1), { action: 'sidebar.right.toggle' })
  assert.deepEqual(worker.refusals, [])

  // dag.get without botName defaults to 'all', while explicit botName scopes to that bot
  const dagDefaultAll = (await worker.request('dag.get', {})) as { selectedBot: string }
  assert.equal(dagDefaultAll.selectedBot, 'all')

  const dagResp = (await worker.request('dag.get', { botName: 'rsi-kaggle' })) as {
    selectedBot: string
    stats: { needsYou: number; activeWorkers: number }
  }
  assert.equal(dagResp.selectedBot, 'rsi-kaggle')
  assert.equal(dagResp.stats.needsYou, 1)
  assert.equal(dagResp.stats.activeWorkers, 1)

  await worker.deactivate()
})

test('worker status bar: refresh failure degrades gracefully without crashing worker', async () => {
  clearWorkerCaches()
  clearDagCaches()

  const host = mockHost({
    results: {
      'workspace.list': { workspaces: [], truncated: false },
      'workspace.readContext': null,
      'statusBar.update': { ok: true }
    }
  })

  // Force readSettings to succeed while runner throws on every call -> collectStatusBarData still handles bot list gracefully,
  // and if statusBar.update itself or an unexpected error occurs it must never throw out of worker.
  const failingRunner: DagCliRunner = async () => {
    throw new Error('ECONNREFUSED orca cli')
  }

  const worker = await mountWorker(
    {
      default: (orca) =>
        activate(orca, {
          cliRunner: failingRunner,
          statusBarInitialDelayMs: 0,
          statusBarPollMs: 60_000,
          statusBarNow: () => NOW
        }),
      deactivate
    },
    {
      host,
      commands: [OPEN_PANEL_COMMAND_ID]
    }
  )

  await new Promise((r) => setTimeout(r, 40))
  assert.deepEqual(worker.refusals, [])
  const updates = host.callsOf('statusBar.update') as Array<{
    id: string
    text: string
    tone: string
    icon: string
    tooltip: string
    visible: boolean
  }>
  assert.ok(updates.length >= 1)
  assert.equal(updates[0].id, STATUS_BAR_ITEM_ID)
  assert.equal(updates[0].tone, 'warning')
  assert.equal(updates[0].icon, 'warning')
  assert.equal(updates[0].text, 'Bot看板 · 同步异常')
  assert.equal(updates[0].visible, true)

  await worker.deactivate()
})

test('worker status bar: respects statusBar=false setting by hiding item', async () => {
  clearWorkerCaches()
  clearDagCaches()

  const host = mockHost({
    settings: { statusBar: false },
    results: {
      'workspace.list': { workspaces: [], truncated: false },
      'workspace.readContext': null,
      'statusBar.update': { ok: true }
    }
  })

  const worker = await mountWorker(
    {
      default: (orca) =>
        activate(orca, {
          cliRunner: async () => ({ stdout: JSON.stringify({ ok: true, result: { bots: [] } }), stderr: '' }),
          statusBarInitialDelayMs: 0,
          statusBarPollMs: 60_000
        }),
      deactivate
    },
    {
      host,
      commands: [OPEN_PANEL_COMMAND_ID]
    }
  )

  await new Promise((r) => setTimeout(r, 40))
  assert.deepEqual(worker.refusals, [])
  const updates = host.callsOf('statusBar.update') as Array<{ id: string; visible: boolean }>
  assert.ok(updates.length >= 1)
  assert.equal(updates[updates.length - 1].id, STATUS_BAR_ITEM_ID)
  assert.equal(updates[updates.length - 1].visible, false)

  await worker.deactivate()
})

test('v0.9.2 extractClosedDispatchIdsFromItems: extracts ref and latest from terminal items with dispatch: normalization', () => {
  const items: CliBotItemRow[] = [
    {
      number: 10,
      title: '已完成任务',
      status: 'done',
      links: [
        {
          kind: 'dispatch',
          ref: ' dispatch:ctx_done_ref_1 ' ,
          latest: 'dispatch:ctx_done_latest_1'
        } as CliBotItemRow['links'] extends Array<infer T> ? T : never,
        {
          kind: 'dispatch',
          ref: 'ctx_done_plain_2'
        },
        {
          kind: 'pr',
          ref: 'https://github.com/aprilvkuo/bot-projects-board/pull/1'
        }
      ]
    },
    {
      number: 11,
      title: '已取消任务',
      status: 'cancelled',
      links: [
        {
          kind: 'dispatch',
          ref: 'ctx_cancelled_ref',
          latest: ' ctx_cancelled_latest '
        } as CliBotItemRow['links'] extends Array<infer T> ? T : never
      ]
    },
    {
      number: 12,
      title: '仍在进行中任务',
      status: 'in_progress',
      links: [
        {
          kind: 'dispatch',
          ref: 'ctx_open_ref',
          latest: 'ctx_open_latest'
        } as CliBotItemRow['links'] extends Array<infer T> ? T : never
      ]
    }
  ]

  const closed = extractClosedDispatchIdsFromItems(items)
  assert.deepEqual(
    [...closed].sort(),
    ['ctx_cancelled_latest', 'ctx_cancelled_ref', 'ctx_done_latest_1', 'ctx_done_plain_2', 'ctx_done_ref_1']
  )
  assert.equal(closed.has('ctx_open_ref'), false)
  assert.equal(closed.has('ctx_open_latest'), false)
})

test('v0.9.2 extractRetiredForeignDispatchIds: suppresses retired pairings unless linked to open item, preserves offline paired host alerts', () => {
  const orchRows: OrchestrationWorkerRow[] = [
    // Retired pairing re-made row (exact ctx_7d51c124dcd0 shape) -> MUST be retired
    {
      dispatchId: 'ctx_7d51c124dcd0',
      state: 'unverifiable',
      outcome: null,
      liveness: null,
      terminalState: null,
      host: 'gpu3_ali (pairing re-made)'
    },
    // Removed paired host -> MUST be retired
    {
      dispatchId: 'dispatch:ctx_removed_host',
      state: 'unverifiable',
      outcome: 'unknown',
      liveness: 'unknown',
      terminalState: 'unknown',
      host: 'old-box (removed)'
    },
    // Normal temporarily-offline paired host -> MUST NOT be retired
    {
      dispatchId: 'ctx_temp_offline',
      state: 'unverifiable',
      outcome: null,
      liveness: null,
      terminalState: null,
      host: 'gpu3_ali (offline)'
    },
    // Plain paired host -> MUST NOT be retired
    {
      dispatchId: 'ctx_plain_host',
      state: 'unverifiable',
      outcome: null,
      liveness: null,
      terminalState: null,
      host: 'gpu3_ali'
    },
    // Live row even if host mentions re-made -> MUST NOT be retired
    {
      dispatchId: 'ctx_still_live',
      state: 'unverifiable',
      outcome: 'in_progress',
      liveness: 'live',
      terminalState: 'active',
      host: 'gpu3_ali (pairing re-made)'
    }
  ]

  const retired = extractRetiredForeignDispatchIds(orchRows)
  assert.deepEqual([...retired].sort(), ['ctx_7d51c124dcd0', 'ctx_removed_host'])

  const allWorkers: BotWorkerRecord[] = [
    {
      botName: 'orca',
      worker: {
        id: 'w_retired',
        dispatchId: 'ctx_7d51c124dcd0',
        title: '历史配对重建旧 Worker',
        state: 'unverifiable',
        startedAt: NOW - 3 * 3600_000
      }
    },
    {
      botName: 'orca',
      worker: {
        id: 'w_offline',
        dispatchId: 'ctx_temp_offline',
        title: '配对主机临时离线 Worker',
        state: 'unverifiable',
        startedAt: NOW - 1 * 3600_000
      }
    }
  ]

  // Without open item link: ctx_7d51c124dcd0 is suppressed, ctx_temp_offline still alerts
  const dagNoOpen = makeDag({ items: [], workers: allWorkers.map((r) => r.worker) })
  const lost = extractOutOfContactWorkers({
    nodes: dagNoOpen.nodes,
    allWorkers,
    retiredForeignDispatchIds: retired,
    now: NOW
  })
  assert.deepEqual(
    lost.map((w) => w.key),
    ['ctx_temp_offline']
  )

  const payload = buildStatusBarPayload({
    dag: dagNoOpen,
    allWorkers,
    retiredForeignDispatchIds: retired,
    now: NOW
  })
  assert.equal(payload.tone, 'warning')
  assert.ok(payload.text.includes('1失联W'))
  assert.ok(!payload.text.includes('2失联W'))

  // If ctx_7d51c124dcd0 is STILL linked to an open item, it MUST NOT be suppressed
  const dagWithOpenLink = makeDag({
    items: [
      {
        number: 88,
        title: '仍开放的任务',
        status: 'in_progress',
        links: [{ kind: 'dispatch', ref: 'ctx_7d51c124dcd0', state: 'unverifiable' }]
      }
    ],
    workers: allWorkers.map((r) => r.worker)
  })
  const lostWithOpen = extractOutOfContactWorkers({
    nodes: dagWithOpenLink.nodes,
    allWorkers,
    retiredForeignDispatchIds: retired,
    now: NOW
  })
  assert.deepEqual(
    lostWithOpen.map((w) => w.key).sort(),
    ['ctx_7d51c124dcd0', 'ctx_temp_offline']
  )
})

test('v0.9.2 resolveClosedDispatchIdsForOutOfContactCandidates: 0 --all calls on happy path, lazy per-bot --all with cache on candidate, real unlinked still alerts', async () => {
  clearDagCaches()

  const discoveredBots: BotListEntry[] = [
    { name: 'orca', rawName: 'orca', environment: null, hostLabel: null },
    { name: 'dashboard', rawName: 'dashboard', environment: null, hostLabel: null }
  ]

  const allCalls: string[][] = []
  const runner: DagCliRunner = async (_bin, args) => {
    allCalls.push(args)
    if (args[0] === 'bot' && args[1] === 'item' && args[2] === 'list' && args.includes('--all')) {
      const botIdx = args.indexOf('--bot')
      const botName = botIdx >= 0 ? args[botIdx + 1] : ''
      if (botName === 'orca') {
        return {
          stdout: JSON.stringify({
            ok: true,
            result: {
              items: [
                {
                  number: 42,
                  title: '已完成发版任务',
                  status: 'done',
                  links: [
                    {
                      kind: 'dispatch',
                      ref: 'ctx_done_primary',
                      latest: 'dispatch:ctx_done_recent'
                    }
                  ]
                }
              ]
            }
          }),
          stderr: ''
        }
      }
      if (botName === 'dashboard') {
        return {
          stdout: JSON.stringify({ ok: true, result: { items: [] } }),
          stderr: ''
        }
      }
    }
    return { stdout: JSON.stringify({ ok: true, result: { items: [] } }), stderr: '' }
  }

  // 1) includesClosed=false + zero out-of-contact candidates -> 0 CLI calls
  const happyDag = makeDag({ items: [], workers: [] })
  happyDag.includesClosed = false
  const happyWorkers: BotWorkerRecord[] = [
    {
      botName: 'orca',
      worker: {
        id: 'w_ok',
        dispatchId: 'ctx_running_1',
        title: '正常任务',
        state: 'working',
        startedAt: NOW - 60_000
      }
    }
  ]
  const happyClosed = await resolveClosedDispatchIdsForOutOfContactCandidates({
    orcaBin: 'orca',
    env: {},
    runner,
    dag: happyDag,
    allWorkers: happyWorkers,
    discoveredBots,
    now: NOW
  })
  assert.equal(happyClosed.size, 0)
  assert.equal(allCalls.length, 0)

  // 2) includesClosed=true fast path -> 0 CLI calls even with unverifiable worker
  const fullDag = makeDag({ items: [], workers: [] })
  fullDag.includesClosed = true
  const doneRecentWorkers: BotWorkerRecord[] = [
    {
      botName: 'orca',
      worker: {
        id: 'w_done_recent',
        dispatchId: 'ctx_done_recent',
        title: '刚结项失联噪音',
        state: 'unverifiable',
        startedAt: NOW - 2 * 3600_000
      }
    }
  ]
  const fastClosed = await resolveClosedDispatchIdsForOutOfContactCandidates({
    orcaBin: 'orca',
    env: {},
    runner,
    dag: fullDag,
    allWorkers: doneRecentWorkers,
    discoveredBots,
    now: NOW
  })
  assert.equal(fastClosed.size, 0)
  assert.equal(allCalls.length, 0)

  // 3) includesClosed=false + recent unverifiable worker belonging to retired pairing -> 0 --all calls
  const retiredWorkers: BotWorkerRecord[] = [
    {
      botName: 'orca',
      worker: {
        id: 'w_retired_only',
        dispatchId: 'ctx_7d51c124dcd0',
        title: '配对重建旧 Worker',
        state: 'unverifiable',
        startedAt: NOW - 2 * 3600_000
      }
    }
  ]
  const retiredResolved = await resolveClosedDispatchIdsForOutOfContactCandidates({
    orcaBin: 'orca',
    env: {},
    runner,
    dag: happyDag,
    allWorkers: retiredWorkers,
    discoveredBots,
    retiredForeignDispatchIds: new Set(['ctx_7d51c124dcd0']),
    now: NOW
  })
  assert.equal(retiredResolved.size, 0)
  assert.equal(allCalls.length, 0)

  // 4) includesClosed=false + recent (<7d) unverifiable worker linked to done item via `latest`
  //    -> lazily queries --all ONLY for `orca`, caches on second call, status bar shows 0 out-of-contact
  const [resolved1, resolved2] = await Promise.all([
    resolveClosedDispatchIdsForOutOfContactCandidates({
      orcaBin: 'orca',
      env: {},
      runner,
      dag: happyDag,
      allWorkers: doneRecentWorkers,
      discoveredBots,
      now: NOW
    }),
    resolveClosedDispatchIdsForOutOfContactCandidates({
      orcaBin: 'orca',
      env: {},
      runner,
      dag: happyDag,
      allWorkers: doneRecentWorkers,
      discoveredBots,
      now: NOW
    })
  ])
  assert.equal(allCalls.length, 1, 'concurrent lazy lookups must deduplicate into 1 --all call')
  assert.ok(allCalls[0].includes('--all'))
  assert.equal(allCalls[0][allCalls[0].indexOf('--bot') + 1], 'orca')
  assert.equal(resolved1.has('ctx_done_recent'), true)
  assert.equal(resolved2.has('ctx_done_recent'), true)

  // Subsequent call hits 5m closedDispatchCache -> still 1 total CLI call
  const resolved3 = await resolveClosedDispatchIdsForOutOfContactCandidates({
    orcaBin: 'orca',
    env: {},
    runner,
    dag: happyDag,
    allWorkers: doneRecentWorkers,
    discoveredBots,
    now: NOW
  })
  assert.equal(allCalls.length, 1, 'subsequent call must hit closedDispatchCache')
  assert.equal(resolved3.has('ctx_done_recent'), true)

  const cleanPayload = buildStatusBarPayload({
    dag: happyDag,
    allWorkers: doneRecentWorkers,
    closedDispatchIds: resolved3,
    now: NOW
  })
  assert.equal(cleanPayload.tone, 'neutral')
  assert.ok(!cleanPayload.text.includes('失联W'))

  // 5) Genuinely unlinked recent unverifiable worker (on dashboard, not in closed items, not retired)
  //    -> still alerts 1失联W
  const unlinkedWorkers: BotWorkerRecord[] = [
    {
      botName: 'dashboard',
      worker: {
        id: 'w_real_lost',
        dispatchId: 'ctx_real_unlinked_lost',
        title: '真实无主失联 Worker',
        state: 'unverifiable',
        startedAt: NOW - 30 * 60_000
      }
    }
  ]
  const resolvedDashboard = await resolveClosedDispatchIdsForOutOfContactCandidates({
    orcaBin: 'orca',
    env: {},
    runner,
    dag: happyDag,
    allWorkers: unlinkedWorkers,
    discoveredBots,
    now: NOW
  })
  assert.equal(resolvedDashboard.has('ctx_real_unlinked_lost'), false)
  assert.equal(allCalls.length, 2)
  assert.equal(allCalls[1][allCalls[1].indexOf('--bot') + 1], 'dashboard')

  const alertPayload = buildStatusBarPayload({
    dag: happyDag,
    allWorkers: unlinkedWorkers,
    closedDispatchIds: resolvedDashboard,
    now: NOW
  })
  assert.equal(alertPayload.tone, 'warning')
  assert.equal(alertPayload.icon, 'warning')
  assert.ok(alertPayload.text.includes('1失联W'))
})

test('v0.9.2 worker status bar: suppresses closed-item and retired-pairing unverifiable workers under default open-only polling', async () => {
  clearWorkerCaches()
  clearDagCaches()

  const host = mockHost({
    settings: { statusBar: true, statusBarPollSeconds: 60 },
    results: {
      'workspace.list': { workspaces: [], truncated: false },
      'workspace.readContext': null,
      'statusBar.update': { ok: true }
    }
  })

  const allItemCalls: string[] = []
  const runner: DagCliRunner = async (_bin, args) => {
    const cmd = args.slice(0, 3).join(' ')
    if (cmd === 'host list --json') {
      return { stdout: JSON.stringify({ ok: true, result: { hosts: [] } }), stderr: '' }
    }
    if (cmd === 'worktree ps --json') {
      return { stdout: JSON.stringify({ ok: true, result: { worktrees: [] } }), stderr: '' }
    }
    if (cmd === 'bot list --json') {
      return {
        stdout: JSON.stringify({
          ok: true,
          result: {
            bots: [
              { id: 'b1', name: 'orca', self: true },
              { id: 'b2', name: 'dashboard', self: false }
            ]
          }
        }),
        stderr: ''
      }
    }
    if (cmd === 'orchestration worker-list --json') {
      return {
        stdout: JSON.stringify({
          ok: true,
          result: {
            workers: [
              {
                dispatchId: 'ctx_7d51c124dcd0',
                state: 'unverifiable',
                outcome: null,
                liveness: null,
                terminalState: null,
                host: 'gpu3_ali (pairing re-made)'
              }
            ]
          }
        }),
        stderr: ''
      }
    }
    if (cmd === 'automations list --json') {
      return { stdout: JSON.stringify({ ok: true, result: { automations: [] } }), stderr: '' }
    }
    if (cmd === 'bot item list') {
      const botIdx = args.indexOf('--bot')
      const botName = botIdx >= 0 ? args[botIdx + 1] : ''
      const hasAll = args.includes('--all')
      if (hasAll) allItemCalls.push(botName)
      if (botName === 'orca' && hasAll) {
        return {
          stdout: JSON.stringify({
            ok: true,
            result: {
              items: [
                {
                  number: 77,
                  title: '已完成旧项',
                  status: 'done',
                  links: [{ kind: 'dispatch', ref: 'ctx_closed_recent' }]
                }
              ]
            }
          }),
          stderr: ''
        }
      }
      return { stdout: JSON.stringify({ ok: true, result: { items: [] } }), stderr: '' }
    }
    if (cmd === 'bot work list') {
      const botIdx = args.indexOf('--bot')
      const botName = botIdx >= 0 ? args[botIdx + 1] : ''
      if (botName === 'orca') {
        return {
          stdout: JSON.stringify({
            ok: true,
            result: {
              items: [
                {
                  id: 'w1',
                  dispatchId: 'ctx_closed_recent',
                  title: '已完成旧项 Worker',
                  state: 'unverifiable',
                  startedAt: NOW - 3600_000
                },
                {
                  id: 'w2',
                  dispatchId: 'ctx_7d51c124dcd0',
                  title: '配对重建旧 Worker',
                  state: 'unverifiable',
                  startedAt: NOW - 2 * 3600_000
                }
              ]
            }
          }),
          stderr: ''
        }
      }
      return { stdout: JSON.stringify({ ok: true, result: { items: [] } }), stderr: '' }
    }
    return { stdout: JSON.stringify({ ok: true, result: {} }), stderr: '' }
  }

  const worker = await mountWorker(
    {
      default: (orca) =>
        activate(orca, {
          cliRunner: runner,
          statusBarInitialDelayMs: 0,
          statusBarPollMs: 60_000,
          statusBarNow: () => NOW,
          dagDiskCachePath: null
        }),
      deactivate
    },
    {
      host,
      commands: [OPEN_PANEL_COMMAND_ID]
    }
  )

  await new Promise((r) => setTimeout(r, 80))
  assert.deepEqual(worker.refusals, [])
  // Only `orca` (which had the non-retired unverifiable candidate) should be queried with --all; `dashboard` never queried
  assert.deepEqual(allItemCalls, ['orca'])

  const updates = host.callsOf('statusBar.update') as Array<{
    text: string
    tone: string
    icon: string
    tooltip: string
    visible: boolean
  }>
  assert.ok(updates.length >= 1)
  const last = updates[updates.length - 1]
  assert.equal(last.visible, true)
  assert.equal(last.tone, 'neutral')
  assert.ok(!last.text.includes('失联W'), `Expected no 失联W in status bar, got: ${last.text}`)
  assert.ok(!last.tooltip.includes('失联W'), `Expected no 失联W in tooltip, got: ${last.tooltip}`)

  await worker.deactivate()
})
