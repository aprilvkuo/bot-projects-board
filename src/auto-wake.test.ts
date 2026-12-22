import fs from 'node:fs'
import path from 'node:path'
import vm from 'node:vm'
import { assert, test } from 'orca/testing'
import {
  classifyAutoWakeHorizon,
  extractHexPrefixes,
  formatAutoWakeLabel,
  isScheduledWaitingNode,
  parseAutomationsFromJson,
  parseAutomationsFromText,
  parseExplicitWakeTimeFromNote,
  resolveItemAutoWake,
  type CliAutomationRow
} from './auto-wake'
import { buildDagSnapshot, type CliBotItemRow, type CliBotWorkRow } from './dag'
import { clearDagCaches, queryAutomations, type DagCliRunner } from './dag-collector'
import { buildStatusBarPayload, MAX_STATUS_BAR_TOOLTIP_CHARS } from './status-bar'

// Fixed reference clock: 2026-12-08 19:25:00 +08:00
const TZ_SHANGHAI = 480
const NOW_MS = Date.parse('2026-12-08T19:25:00+08:00')
const T_TONIGHT_2100 = Date.parse('2026-12-08T21:00:00+08:00')
const T_TONIGHT_2115 = Date.parse('2026-12-08T21:15:00+08:00')
const T_DEC15_1000 = Date.parse('2026-12-15T10:00:00+08:00')
const T_DEC15_1015 = Date.parse('2026-12-15T10:15:00+08:00')
const T_DEC15_1030 = Date.parse('2026-12-15T10:30:00+08:00')

const SAMPLE_AUTOMATIONS: CliAutomationRow[] = [
  {
    id: 'f92e9e75-abb4-41fd-84e5-7826531eabdb',
    name: '验收 Item 148 R2 自愈重跑（PID 2551032）',
    enabled: true,
    nextRunAt: null,
    once: { by: T_TONIGHT_2115 },
    bot: { botId: 'bot-rsi' }
  },
  {
    id: '480682cf-e2fd-44fd-b267-1a5448dd2f66',
    name: 'Name-That-LLM 赛后重启评估（Enveda 12-14 结赛后，Item 128）',
    enabled: true,
    nextRunAt: null,
    once: { by: T_DEC15_1000 },
    bot: { botId: 'bot-rsi' }
  },
  {
    id: 'a799f7d3-a4fc-4ebb-8da8-460447dd4859',
    name: 'Generalist Gaming 赛后重启拆解（Enveda 12-14 结赛后，Item 136）',
    enabled: true,
    nextRunAt: null,
    once: { by: T_DEC15_1015 },
    bot: { botId: 'bot-rsi' }
  },
  {
    id: '69efd93d-1fdf-41b4-bd3e-bd2cff292ff8',
    name: 'Santa 2026 Enveda 截榜后重启冲银/冲金复核（Item 111）',
    enabled: true,
    nextRunAt: null,
    once: { by: T_DEC15_1030 },
    bot: { botId: 'bot-rsi' }
  },
  {
    id: 'f12b50de-541c-4be7-ad36-d19ad54869c9',
    name: '已停用的定时复核（Item 199）',
    enabled: false,
    nextRunAt: T_TONIGHT_2100,
    once: null,
    bot: { botId: 'bot-rsi' }
  }
]

test('auto-wake: matches by 8-char hex ID prefix (incl. CJK-adjacent), Item title fallback, disabled filter, note-time fallback, and orphan none', () => {
  assert.deepEqual(
    extractHexPrefixes('R2自愈重跑(PID 2551032)；设f92e9e75于21:15验收。'),
    ['f92e9e75']
  )

  // Priority A: 8-char hex prefix adjacent to CJK characters
  const w148 = resolveItemAutoWake({
    itemNumber: 148,
    waitNote: 'R2自愈重跑(PID 2551032)；设f92e9e75于21:15验收。',
    automations: SAMPLE_AUTOMATIONS,
    now: NOW_MS,
    tzOffsetMinutes: TZ_SHANGHAI
  })
  assert.equal(w148.enabled, true)
  assert.equal(w148.horizon, 'imminent')
  assert.equal(w148.source, 'automation-id')
  assert.equal(w148.automationId, 'f92e9e75-abb4-41fd-84e5-7826531eabdb')
  assert.equal(w148.label, '⏰ 今晚 21:15 自动启动')
  assert.equal(w148.nextRunAtMs, T_TONIGHT_2115)

  // Priority A: multi-day >24h scheduled horizon
  const w111 = resolveItemAutoWake({
    itemNumber: 111,
    waitNote: '按主人指令暂停释放卡位，挂起至 12-15 10:30 (69efd93d) 复核',
    automations: SAMPLE_AUTOMATIONS,
    now: NOW_MS,
    tzOffsetMinutes: TZ_SHANGHAI
  })
  assert.equal(w111.enabled, true)
  assert.equal(w111.horizon, 'scheduled')
  assert.equal(w111.source, 'automation-id')
  assert.equal(w111.label, '⏰ 12-15 10:30 自动启动')

  // Priority B: no hex prefix in waitNote, falls back to enabled automation title containing Item <n>
  const w136ByTitle = resolveItemAutoWake({
    itemNumber: 136,
    waitNote: '等 Enveda 结赛后自动重启',
    automations: SAMPLE_AUTOMATIONS,
    now: NOW_MS,
    tzOffsetMinutes: TZ_SHANGHAI
  })
  assert.equal(w136ByTitle.enabled, true)
  assert.equal(w136ByTitle.horizon, 'scheduled')
  assert.equal(w136ByTitle.source, 'automation-item')
  assert.equal(w136ByTitle.automationId, 'a799f7d3-a4fc-4ebb-8da8-460447dd4859')
  assert.equal(w136ByTitle.label, '⏰ 12-15 10:15 自动启动')

  // Disabled automation MUST be filtered out and MUST NOT falsely match note-time when ID is disabled
  const wDisabled = resolveItemAutoWake({
    itemNumber: 199,
    waitNote: '设 f12b50de 于 21:00 复核',
    automations: SAMPLE_AUTOMATIONS,
    now: NOW_MS,
    tzOffsetMinutes: TZ_SHANGHAI
  })
  assert.equal(wDisabled.enabled, false)
  assert.equal(wDisabled.horizon, 'none')
  assert.equal(wDisabled.label, '⚠️ 未设自动唤醒')

  // Priority C: explicit time in waitNote when no automation matches
  const wNoteOnly = resolveItemAutoWake({
    itemNumber: 201,
    waitNote: '等待云端评测完成，12-15 10:30 复核',
    automations: SAMPLE_AUTOMATIONS,
    now: NOW_MS,
    tzOffsetMinutes: TZ_SHANGHAI
  })
  assert.equal(wNoteOnly.enabled, true)
  assert.equal(wNoteOnly.source, 'note-time')
  assert.equal(wNoteOnly.horizon, 'scheduled')
  assert.equal(wNoteOnly.label, '⏰ 12-15 10:30 自动启动')

  const wNoteTonight = resolveItemAutoWake({
    itemNumber: 202,
    waitNote: '等待跑完，今晚 21:15 验收',
    automations: [],
    now: NOW_MS,
    tzOffsetMinutes: TZ_SHANGHAI
  })
  assert.equal(wNoteTonight.enabled, true)
  assert.equal(wNoteTonight.horizon, 'imminent')
  assert.equal(wNoteTonight.label, '⏰ 今晚 21:15 自动启动')

  // Orphan waiting item with neither automation nor wake time -> horizon: none
  const wOrphan = resolveItemAutoWake({
    itemNumber: 203,
    waitNote: '等待外部团队回复确认',
    automations: SAMPLE_AUTOMATIONS,
    now: NOW_MS,
    tzOffsetMinutes: TZ_SHANGHAI
  })
  assert.equal(wOrphan.enabled, false)
  assert.equal(wOrphan.horizon, 'none')
  assert.equal(wOrphan.label, '⚠️ 未设自动唤醒')
})

test('auto-wake: horizon classification, label formatting, and plain-text CLI fallback', () => {
  assert.equal(classifyAutoWakeHorizon(NOW_MS + 2 * 3600_000, NOW_MS), 'imminent')
  assert.equal(classifyAutoWakeHorizon(NOW_MS + 24 * 3600_000, NOW_MS), 'imminent')
  assert.equal(classifyAutoWakeHorizon(NOW_MS + 25 * 3600_000, NOW_MS), 'scheduled')
  assert.equal(classifyAutoWakeHorizon(null, NOW_MS), 'none')

  const tomorrowMorning = Date.parse('2026-12-09T09:00:00+08:00')
  assert.equal(formatAutoWakeLabel(T_TONIGHT_2115, NOW_MS, TZ_SHANGHAI), '⏰ 今晚 21:15 自动启动')
  assert.equal(formatAutoWakeLabel(tomorrowMorning, NOW_MS, TZ_SHANGHAI), '⏰ 明日 09:00 自动启动')
  assert.equal(formatAutoWakeLabel(T_DEC15_1030, NOW_MS, TZ_SHANGHAI), '⏰ 12-15 10:30 自动启动')

  const parsedDateOnly = parseExplicitWakeTimeFromNote('止损暂停至 12-15', NOW_MS, TZ_SHANGHAI)
  assert.ok(parsedDateOnly)
  assert.equal(parsedDateOnly!.dateOnly, true)

  const sampleText = [
    'a799f7d3-a4fc-4ebb-8da8-460447dd4859  Generalist Gaming 赛后重启（Item 136）  antigravity  enabled',
    'runs once at 2026-12-15 10:15 (+08:00)',
    '',
    'f12b50de-541c-4be7-ad36-d19ad54869c9  每周巡检  antigravity  disabled',
    'Sundays at 9:00 PM  next: 2026-12-13T13:00:00.000Z'
  ].join('\n')
  const textRows = parseAutomationsFromText(sampleText)
  assert.equal(textRows.length, 2)
  assert.equal(textRows[0].enabled, true)
  assert.equal(textRows[0].once?.by, T_DEC15_1015)
  assert.equal(textRows[1].enabled, false)

  const jsonRows = parseAutomationsFromJson({
    ok: true,
    result: { automations: SAMPLE_AUTOMATIONS }
  })
  assert.equal(jsonRows.length, SAMPLE_AUTOMATIONS.length)
})

test('auto-wake collector: queryAutomations caches JSON and falls back cleanly on non-JSON CLI', async () => {
  clearDagCaches()
  let calls = 0
  const jsonRunner: DagCliRunner = async (_bin, args) => {
    calls += 1
    assert.deepEqual(args, ['automations', 'list', '--json'])
    return {
      stdout: JSON.stringify({ ok: true, result: { automations: SAMPLE_AUTOMATIONS } }),
      stderr: ''
    }
  }
  const first = await queryAutomations('orca', {}, jsonRunner)
  const second = await queryAutomations('orca', {}, jsonRunner)
  assert.equal(first.length, SAMPLE_AUTOMATIONS.length)
  assert.equal(second.length, SAMPLE_AUTOMATIONS.length)
  assert.equal(calls, 1, 'expected cached automations list on second call')

  clearDagCaches()
  const fallbackRunner: DagCliRunner = async (_bin, args) => {
    if (args.includes('--json')) {
      throw new Error('unknown flag --json')
    }
    return {
      stdout:
        'f92e9e75-abb4-41fd-84e5-7826531eabdb  验收 Item 148  antigravity  enabled\nruns once at 2026-12-08 21:15 (+08:00)\n',
      stderr: ''
    }
  }
  const fallbackRows = await queryAutomations('orca', {}, fallbackRunner)
  assert.equal(fallbackRows.length, 1)
  assert.equal(fallbackRows[0].id, 'f92e9e75-abb4-41fd-84e5-7826531eabdb')
  assert.equal(fallbackRows[0].once?.by, T_TONIGHT_2115)
})

test('status bar denoising: healthy auto-wake waiting items do NOT trigger warning yellow tone, while orphan waits and blocked items still alert', () => {
  const workers: CliBotWorkRow[] = [
    { id: 'w127', dispatchId: 'ctx_127', title: 'Enveda GPU7', state: 'working', startedAt: NOW_MS - 30_000 }
  ]
  const healthyItems: CliBotItemRow[] = [
    {
      number: 127,
      title: '[P0 · rsi] Enveda CASMI26 冲金',
      status: 'in_progress',
      links: [{ kind: 'dispatch', ref: 'ctx_127', state: 'working' }]
    },
    {
      number: 148,
      title: '[P1 · rsi2] 大步幅 RSI2 进化第 2 轮',
      status: 'waiting',
      wait: { text: 'R2自愈重跑；设f92e9e75于21:15验收。' }
    },
    {
      number: 111,
      title: '[P1 · rsi] Santa 2026 冲金',
      status: 'waiting',
      wait: { text: '挂起至 12-15 10:30 (69efd93d) 复核' }
    }
  ]

  const dagHealthy = buildDagSnapshot({
    selectedBot: 'all',
    activeBotName: 'rsi-kaggle',
    bots: [
      {
        name: 'rsi-kaggle',
        openCount: 3,
        doneCount: 0,
        workingCount: 1,
        activeWorkerCount: 1,
        finishedWorkerCount: 0,
        totalWorkerCount: 1
      }
    ],
    items: healthyItems,
    workers,
    automations: SAMPLE_AUTOMATIONS,
    updatedAt: NOW_MS,
    tzOffsetMinutes: TZ_SHANGHAI
  })

  assert.equal(dagHealthy.stats.waiting, 2)
  assert.equal(dagHealthy.stats.waitingScheduled, 2)
  assert.equal(dagHealthy.stats.waitingUnscheduled, 0)

  const payloadHealthy = buildStatusBarPayload({
    dag: dagHealthy,
    allWorkers: workers.map((w) => ({ botName: 'rsi-kaggle', worker: w })),
    now: NOW_MS
  })
  assert.equal(payloadHealthy.tone, 'success', 'healthy auto-wake waiting items must NOT turn status bar warning yellow')
  assert.equal(payloadHealthy.icon, 'bot')
  assert.equal(payloadHealthy.text, '运行 1W')
  assert.ok(payloadHealthy.tooltip.includes('⏰ 定时等待(2):'))
  assert.ok(payloadHealthy.tooltip.includes('#148(今晚 21:15)'))
  assert.ok(payloadHealthy.tooltip.length <= MAX_STATUS_BAR_TOOLTIP_CHARS)

  // Idle with only healthy scheduled waits -> neutral tone (NOT warning)
  const dagIdleScheduled = buildDagSnapshot({
    selectedBot: 'all',
    activeBotName: 'rsi-kaggle',
    bots: [
      {
        name: 'rsi-kaggle',
        openCount: 2,
        doneCount: 0,
        workingCount: 0,
        activeWorkerCount: 0,
        finishedWorkerCount: 0,
        totalWorkerCount: 0
      }
    ],
    items: healthyItems.slice(1),
    workers: [],
    automations: SAMPLE_AUTOMATIONS,
    updatedAt: NOW_MS,
    tzOffsetMinutes: TZ_SHANGHAI
  })
  const payloadIdle = buildStatusBarPayload({ dag: dagIdleScheduled, allWorkers: [], now: NOW_MS })
  assert.equal(payloadIdle.tone, 'neutral')
  assert.equal(payloadIdle.text, '空闲 · 2定时待启')

  // Add an orphan waiting item (no automation, no explicit time) -> MUST trigger warning tone
  const dagWithOrphan = buildDagSnapshot({
    selectedBot: 'all',
    activeBotName: 'rsi-kaggle',
    bots: [
      {
        name: 'rsi-kaggle',
        openCount: 4,
        doneCount: 0,
        workingCount: 1,
        activeWorkerCount: 1,
        finishedWorkerCount: 0,
        totalWorkerCount: 1
      }
    ],
    items: [
      ...healthyItems,
      { number: 209, title: '孤立等待无定时器', status: 'waiting', wait: { text: '等待外部人工处理' } }
    ],
    workers,
    automations: SAMPLE_AUTOMATIONS,
    updatedAt: NOW_MS,
    tzOffsetMinutes: TZ_SHANGHAI
  })
  assert.equal(dagWithOrphan.stats.waitingScheduled, 2)
  assert.equal(dagWithOrphan.stats.waitingUnscheduled, 1)
  const payloadOrphan = buildStatusBarPayload({
    dag: dagWithOrphan,
    allWorkers: workers.map((w) => ({ botName: 'rsi-kaggle', worker: w })),
    now: NOW_MS
  })
  assert.equal(payloadOrphan.tone, 'warning')
  assert.equal(payloadOrphan.text, '运行 1W · 1等待')
  assert.ok(payloadOrphan.tooltip.includes('🕒 等待(1): #209'))
  assert.ok(payloadOrphan.tooltip.includes('⏰ 定时等待(2):'))
})

test('panel UI VM (v0.8.1): splits blocked vs waiting filters, collapses scheduled waiting vault by default, expands sorted by wake time, and denoises planning view', async () => {
  const workers: CliBotWorkRow[] = [
    { id: 'w127', dispatchId: 'ctx_127', title: 'Enveda GPU7', state: 'working', startedAt: NOW_MS - 60_000 }
  ]
  const items: CliBotItemRow[] = [
    {
      number: 176,
      title: '[P1 · rsi2] 打通轨迹真蒸馏与增量摄取',
      status: 'in_progress',
      owner: { name: 'rsi-kaggle' }
    },
    {
      number: 177,
      title: '[P1 · rsi2] Optimizer 离线 Validation A/B 对照实验',
      description: 'depends_on: #176',
      status: 'planned',
      owner: { name: 'rsi-kaggle' }
    },
    {
      number: 127,
      title: '[P0 · rsi] Enveda CASMI26 6天冲金',
      status: 'in_progress',
      owner: { name: 'rsi-kaggle' },
      links: [{ kind: 'dispatch', ref: 'ctx_127', state: 'working' }]
    },
    {
      number: 148,
      title: '[P1 · rsi2] 大步幅 RSI2 进化第 2 轮',
      status: 'waiting',
      owner: { name: 'rsi-kaggle' },
      wait: { text: 'R2自愈重跑；设f92e9e75于21:15验收。' }
    },
    {
      number: 111,
      title: '[P1 · rsi] Santa 2026 冲金',
      status: 'waiting',
      owner: { name: 'rsi-kaggle' },
      wait: { text: '挂起至 12-15 10:30 (69efd93d) 复核' }
    },
    {
      number: 128,
      title: '[P2 · rsi] Name-That-LLM 止损换道',
      status: 'waiting',
      owner: { name: 'rsi-kaggle' },
      wait: { text: '等 12-15 10:00 Enveda 结赛后唤醒(480682cf)' }
    },
    {
      number: 136,
      title: '[P2 · rsi] Generalist Gaming Agent 暂停至 12-15',
      status: 'waiting',
      owner: { name: 'rsi-kaggle' },
      wait: { text: '触发止损暂停至 12-15 10:15(a799f7d3)' }
    }
  ]

  const dagSnap = buildDagSnapshot({
    selectedBot: 'all',
    activeBotName: 'rsi-kaggle',
    bots: [
      {
        name: 'rsi-kaggle',
        openCount: 7,
        doneCount: 0,
        workingCount: 2,
        activeWorkerCount: 1,
        finishedWorkerCount: 0,
        totalWorkerCount: 1
      }
    ],
    items,
    workers,
    automations: SAMPLE_AUTOMATIONS,
    updatedAt: NOW_MS,
    tzOffsetMinutes: TZ_SHANGHAI
  })

  const appJs = fs.readFileSync(path.resolve(process.cwd(), 'panel/app.js'), 'utf8')
  let renderedHtml = ''
  const clickListeners: Array<(ev: unknown) => Promise<void> | void> = []
  const rootEl = {
    get innerHTML() {
      return renderedHtml
    },
    set innerHTML(v: string) {
      renderedHtml = v
    },
    addEventListener: (ev: string, fn: (e: unknown) => Promise<void> | void) => {
      if (ev === 'click') clickListeners.push(fn)
    },
    querySelector: () => null,
    querySelectorAll: () => []
  }
  const docEl = {
    classList: { toggle: () => {}, add: () => {}, remove: () => {} },
    style: { setProperty: () => {}, removeProperty: () => {} },
    setAttribute: () => {},
    getAttribute: () => 'dark'
  }

  const fakeWindow = {
    innerWidth: 920,
    addEventListener: () => {},
    removeEventListener: () => {},
    matchMedia: () => ({ matches: true, addEventListener: () => {} }),
    localStorage: { getItem: () => null, setItem: () => {}, removeItem: () => {} },
    orca: {
      theme: 'dark',
      plugin: {
        request: async (method: string) => {
          if (method === 'dag.get') return dagSnap
          if (method === 'board.get') {
            return {
              bots: [],
              unassigned: [],
              activeBotName: 'rsi-kaggle',
              sessionStats: { total: 0, working: 0, subagents: 0, orca: 0, external: 0, byBucket: { agy: 0, claude: 0, codex: 0, other: 0 }, byCategory: {} },
              workerStats: { active: 1, finished: 0, total: 1 },
              categories: [],
              updatedAt: NOW_MS
            }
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

  // 1) Top filter split: "⏳ 等上游" shows ONLY 1 (#177), "⏰ 外部等待" shows 4!
  assert.ok(renderedHtml.includes('v0.10.0'))
  assert.ok(renderedHtml.includes('<span>⏳ 等上游</span><span class="cap-count">1</span>'))
  assert.ok(renderedHtml.includes('<span>⏰ 外部等待</span><span class="cap-count">4</span>'))

  // 2) Parallel standalone section contains ONLY #127 (1 / 1), NOT the 4 scheduled waiting items!
  assert.ok(renderedHtml.includes('🚀 并行独立工位'))
  assert.ok(renderedHtml.includes('1 / 1 个活跃独立任务'))
  assert.ok(renderedHtml.includes('Enveda CASMI26'))

  // 3) Waiting vault is collapsed by default with high-density summary pointing to nearest #148!
  assert.ok(renderedHtml.includes('⏰ 定时自动唤醒 / 外部等待（4 项 · 全已设自动启动 · 最近：#148 今晚 21:15 · 默认收纳以保持画布清爽）'))
  assert.ok(renderedHtml.includes('aria-expanded="false"'))
  assert.ok(!renderedHtml.includes('waiting-vault-body'), 'waiting vault cards must be collapsed by default')

  const makeTarget = (attrs: Record<string, string>) => ({
    getAttribute: (k: string) => attrs[k] ?? null,
    closest: (sel: string) => (sel === '[data-action]' ? makeTarget(attrs) : null)
  })

  // 4) Clicking top "⏰ 外部等待" capsule auto-expands the waiting vault sorted by wake time ascending!
  await clickListeners[0]({ target: makeTarget({ 'data-action': 'filter-status', 'data-status': 'waiting' }) })
  assert.ok(renderedHtml.includes('waiting-vault-body'))
  assert.ok(renderedHtml.includes('⏰ 今晚 21:15 自动启动'))
  assert.ok(renderedHtml.includes('⏰ 12-15 10:00 自动启动'))
  assert.ok(renderedHtml.includes('⏰ 12-15 10:15 自动启动'))
  assert.ok(renderedHtml.includes('⏰ 12-15 10:30 自动启动'))
  const idx148 = renderedHtml.indexOf('data-node="148"')
  const idx128 = renderedHtml.indexOf('data-node="128"')
  const idx136 = renderedHtml.indexOf('data-node="136"')
  const idx111 = renderedHtml.indexOf('data-node="111"')
  assert.ok(idx148 > 0 && idx148 < idx128 && idx128 < idx136 && idx136 < idx111, 'waiting vault cards must sort ascending by wake time')

  // 5) Clicking "⏳ 等上游" matches ONLY #177 and hides the waiting vault
  await clickListeners[0]({ target: makeTarget({ 'data-action': 'filter-status', 'data-status': 'blocked' }) })
  assert.ok(!renderedHtml.includes('waiting-vault-body'))

  // 6) Switch to Planning View -> imminent #148 is shown directly with auto-wake badge,
  // while multi-day scheduled #128/#136/#111 are collapsed into "⏰ 跨天定时挂起"!
  await clickListeners[0]({ target: makeTarget({ 'data-action': 'switch-view', 'data-view': 'planning' }) })
  assert.ok(renderedHtml.includes('⏰ 今晚 21:15 自启'))
  assert.ok(renderedHtml.includes('⏰ 跨天定时挂起（3 项 · 已设自动启动 · 最近：#128 12-15 10:00）'))
  assert.ok(!renderedHtml.includes('planning-waiting-sublist'), 'multi-day waiting items should be collapsed by default in Planning view')

  // Expand multi-day scheduled waiting in Planning view
  await clickListeners[0]({ target: makeTarget({ 'data-action': 'planning-toggle-group-waiting', 'data-group': 'rsi' }) })
  assert.ok(renderedHtml.includes('planning-waiting-sublist'))
  assert.ok(renderedHtml.includes('⏰ 12-15 10:30 自启'))

  // 7) Switch to Board View -> shows calm "⏰ 外部等待" capsule (collapsed by default) and expands on click
  await clickListeners[0]({ target: makeTarget({ 'data-action': 'switch-view', 'data-view': 'board' }) })
  await new Promise((r) => setTimeout(r, 20))
  assert.ok(renderedHtml.includes('data-action="board-toggle-waiting"'))
  assert.ok(!renderedHtml.includes('board-waiting-panel'))
  await clickListeners[0]({ target: makeTarget({ 'data-action': 'board-toggle-waiting' }) })
  assert.ok(renderedHtml.includes('board-waiting-panel'))
  assert.ok(renderedHtml.includes('⏰ 今晚 21:15 自启'))
  assert.ok(renderedHtml.includes('⏰ 跨天定时挂起（3 项 · 已设自动启动）'))
})
