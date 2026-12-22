import test from 'node:test'
import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import { join } from 'node:path'
import vm from 'node:vm'
import {
  buildPlanningSummaries,
  computeDueInfo,
  extractItemPlanningMeta,
  parseDueDate,
  parsePriority,
  parseProjectAndTrack,
  sortPlanningNodes
} from './planning'
import { buildDagSnapshot, type CliBotItemRow } from './dag'
import { toStrictJsonValue } from './worker'

function assertNoUndefinedKeysDeep(value: unknown, path = 'root'): void {
  if (value === undefined) {
    assert.fail(`Unexpected undefined at ${path}`)
  }
  if (value === null || typeof value !== 'object') return
  if (Array.isArray(value)) {
    value.forEach((item, idx) => assertNoUndefinedKeysDeep(item, `${path}[${idx}]`))
    return
  }
  for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
    if (v === undefined) {
      assert.fail(`Unexpected undefined property ${path}.${k}`)
    }
    assertNoUndefinedKeysDeep(v, `${path}.${k}`)
  }
}

const FIXED_NOW = new Date(2026, 11, 8, 12, 30, 0) // 2026-12-08 12:30 local time

test('planning parser: project:/track:/title prefix/Bot fallback resolution and precedence', () => {
  // 1) Explicit project: wins over track: while preserving track
  const both = parseProjectAndTrack({
    title: '[P0 · rsi] Enveda 冲金',
    description: 'project: Enveda-Gold | track: rsi | priority: P0',
    botName: 'rsi-kaggle'
  })
  assert.deepEqual(both, {
    project: 'Enveda-Gold',
    projectSource: 'project',
    track: 'rsi'
  })

  // 2) Standard Orca DAG metadata header `depends_on: ... | priority: P1 | track: rsi2`
  const fromTrack = parseProjectAndTrack({
    title: '[P1 · rsi2] 发布 rsi-auto v8.6.0',
    description: 'depends_on: item:137 | priority: P1 | track: RSI2\n正文详情',
    botName: 'rsi-kaggle'
  })
  assert.deepEqual(fromTrack, {
    project: 'rsi2',
    projectSource: 'track',
    track: 'rsi2'
  })

  // 3) Title prefix fallback `[P1 · board]` & reversed `[rsi · P0]`
  const fromTitlePrefix = parseProjectAndTrack({
    title: '[P1 · board] bot-projects-board 规划视图升级',
    description: '纯文本说明，无首行元数据',
    botName: 'rsi-kaggle'
  })
  assert.deepEqual(fromTitlePrefix, {
    project: 'board',
    projectSource: 'track',
    track: 'board'
  })

  const fromReversedTitle = parseProjectAndTrack({
    title: '[RSI · P0] Enveda 冲刺',
    description: null,
    botName: 'rsi-kaggle'
  })
  assert.deepEqual(fromReversedTitle, {
    project: 'rsi',
    projectSource: 'track',
    track: 'rsi'
  })

  // 4) Bot fallback when no project/track tag exists
  const fromBot = parseProjectAndTrack({
    title: 'Quantum 冲金：DQI 结构大手术',
    description: '无显式 track 标签的普通描述',
    botName: 'rsi-kaggle'
  })
  assert.deepEqual(fromBot, {
    project: 'rsi-kaggle',
    projectSource: 'bot',
    track: null
  })

  // 5) Ungrouped fallback when botName is also absent or sentinel
  const ungrouped = parseProjectAndTrack({
    title: '孤立任务',
    description: 'project: none | track: -',
    botName: null
  })
  assert.deepEqual(ungrouped, {
    project: '未分组',
    projectSource: 'ungrouped',
    track: null
  })
})

test('planning parser: priority P0-P3 parsing and stability with unspecified after P3', () => {
  assert.equal(
    parsePriority({ description: 'depends_on: none | priority: P0 | track: rsi', title: '普通标题' }),
    'P0'
  )
  assert.equal(
    parsePriority({ description: '优先级：p1', title: '普通标题' }),
    'P1'
  )
  assert.equal(
    parsePriority({ description: null, title: '[P2 · rsi2] 放宽进化步幅' }),
    'P2'
  )
  assert.equal(
    parsePriority({ description: null, title: '[board · P3] 样式微调' }),
    'P3'
  )
  assert.equal(
    parsePriority({ description: '没有优先级，仅提到 v0.5.8 与 P99', title: '普通任务' }),
    null
  )
})

test('planning parser: due date extraction, false-positive guards, and countdown urgency tiers', () => {
  // 1) Explicit structured directives
  assert.equal(
    parseDueDate({ description: 'depends_on: none | priority: P0 | due: 2026-12-14' }, FIXED_NOW),
    '2026-12-14'
  )
  assert.equal(
    parseDueDate({ description: 'deadline: 2026/12/08\n正文' }, FIXED_NOW),
    '2026-12-08'
  )
  assert.equal(
    parseDueDate({ description: '截止: 2026-12-06' }, FIXED_NOW),
    '2026-12-06'
  )

  // 2) Contextual deadline phrases (like real Item 127)
  assert.equal(
    parseDueDate(
      {
        title: '[P0 · rsi] Enveda CASMI26 6天冲金',
        description: 'Enveda CASMI26（12-14 截止，仅剩 7 天，主号现榜 0.515 vs 0.527）'
      },
      FIXED_NOW
    ),
    '2026-12-14'
  )
  assert.equal(
    parseDueDate({ title: 'Santa 12-26 倒计时终交', description: null }, FIXED_NOW),
    '2026-12-26'
  )

  // 3) Year-end rollover: in Dec 2026, `01-10 截止` resolves to 2027-01-10
  assert.equal(
    parseDueDate({ description: '目标 01-10 截止完成上线' }, FIXED_NOW),
    '2027-01-10'
  )

  // 4) Strict false-positive rejection: versions, timestamps, wait pause notes, invalid dates
  assert.equal(
    parseDueDate(
      {
        title: 'bot-projects-board v0.5.8 升级 0.531→0.541',
        description: '2026-12-08 13:05 合并验收；暂停至 12-15 10:15(a799f7d3)；due: 2026-02-30'
      },
      FIXED_NOW
    ),
    null
  )

  // 5) Countdown urgency tiers & Chinese labels
  const overdue = computeDueInfo('2026-12-06', FIXED_NOW)!
  assert.equal(overdue.daysRemaining, -2)
  assert.equal(overdue.urgency, 'overdue')
  assert.equal(overdue.label, '逾期 2 天')

  const today = computeDueInfo('2026-12-08', FIXED_NOW)!
  assert.equal(today.daysRemaining, 0)
  assert.equal(today.urgency, 'today')
  assert.equal(today.label, '今天截止')

  const urgent = computeDueInfo('2026-12-14', FIXED_NOW)!
  assert.equal(urgent.daysRemaining, 6)
  assert.equal(urgent.urgency, 'urgent')
  assert.equal(urgent.label, '剩 6 天 · 12-14')

  const normal = computeDueInfo('2026-12-26', FIXED_NOW)!
  assert.equal(normal.daysRemaining, 18)
  assert.equal(normal.urgency, 'normal')
  assert.equal(normal.label, '剩 18 天 · 12-26')

  const fullMeta = extractItemPlanningMeta(
    {
      title: '[P0 · rsi] Enveda 冲金',
      description: 'depends_on: none | priority: P0 | track: rsi\nEnveda（12-14 截止）',
      botName: 'rsi-kaggle'
    },
    FIXED_NOW
  )
  assert.equal(fullMeta.project, 'rsi')
  assert.equal(fullMeta.priority, 'P0')
  assert.equal(fullMeta.due?.date, '2026-12-14')
  assert.equal(fullMeta.due?.urgency, 'urgent')
})

test('planning aggregator & sorter: Project completion rate (Done included, Cancelled excluded), 3 sort modes, and strict JSON', () => {
  const baseTs = FIXED_NOW.getTime()
  const items: CliBotItemRow[] = [
    {
      number: 127,
      uid: 'u-127',
      owner: { name: 'rsi-kaggle' },
      title: '[P0 · rsi] Enveda 冲金',
      description: 'depends_on: none | priority: P0 | track: rsi | due: 2026-12-14',
      status: 'in_progress',
      updatedAt: baseTs - 3_600_000,
      links: [{ kind: 'dispatch', ref: 'ctx_127', state: 'working', startedAt: baseTs - 600_000 }]
    },
    {
      number: 128,
      uid: 'u-128',
      owner: { name: 'rsi-kaggle' },
      title: '[P2 · rsi] Name-That-LLM',
      description: 'depends_on: none | priority: P2 | track: rsi | due: 2026-12-26',
      status: 'waiting',
      updatedAt: baseTs - 120_000
    },
    {
      number: 120,
      uid: 'u-120',
      owner: { name: 'rsi-kaggle' },
      title: '[P1 · rsi] Enveda 历史已结项 A',
      description: 'priority: P1 | track: rsi',
      status: 'done',
      closedAt: baseTs - 86_400_000
    },
    {
      number: 121,
      uid: 'u-121',
      owner: { name: 'rsi-kaggle' },
      title: '[P1 · rsi] Enveda 历史已结项 B',
      description: 'priority: P1 | track: rsi',
      status: 'done',
      closedAt: baseTs - 43_200_000
    },
    {
      number: 122,
      uid: 'u-122',
      owner: { name: 'rsi-kaggle' },
      title: '[P2 · rsi] 已取消的旧实验',
      description: 'track: rsi',
      status: 'cancelled'
    },
    {
      number: 137,
      uid: 'u-137',
      owner: { name: 'rsi-kaggle' },
      title: '[P1 · rsi2] Validation 验证',
      description: 'priority: P1 | track: rsi2 | due: 2026-12-06',
      status: 'planned',
      updatedAt: baseTs - 7_200_000
    },
    {
      number: 147,
      uid: 'u-147',
      owner: { name: 'rsi-kaggle' },
      title: '[P1 · rsi2] 发布 v8.6.0',
      description: 'depends_on: item:137 | priority: P1 | track: rsi2',
      status: 'planned',
      updatedAt: baseTs - 1_800_000
    },
    {
      number: 154,
      uid: 'u-154',
      owner: { name: 'egg' },
      title: '每日观察早报巡检',
      description: '无显式 track，按 Bot 兜底分组',
      status: 'needs_you',
      updatedAt: baseTs - 30_000
    }
  ]

  const snap = buildDagSnapshot({
    selectedBot: 'all',
    activeBotName: 'rsi-kaggle',
    bots: [],
    items,
    workers: [],
    updatedAt: baseTs
  })

  // Strict JSON check before and after toStrictJsonValue
  assertNoUndefinedKeysDeep(snap)
  assertNoUndefinedKeysDeep(toStrictJsonValue(snap))

  // Unspecified fields must be omitted (not undefined)
  const n154 = snap.nodes.find((n) => n.number === 154)!
  assert.equal('priority' in n154, false)
  assert.equal('due' in n154, false)
  assert.equal('track' in n154, false)
  assert.equal(n154.project, 'egg')
  assert.equal(n154.projectSource, 'bot')

  // Project progress summaries
  const projects = snap.projects!
  const rsiProj = projects.find((p) => p.key === 'rsi')!
  // 2 done + 2 open = 4 total (cancelled item #122 excluded) -> 50%
  assert.equal(rsiProj.done, 2)
  assert.equal(rsiProj.open, 2)
  assert.equal(rsiProj.total, 4)
  assert.equal(rsiProj.completionPct, 50)
  assert.equal(rsiProj.inProgress, 1)
  assert.equal(rsiProj.waiting, 1)
  assert.equal(rsiProj.overdueOrUrgent, 1)
  assert.equal(rsiProj.topPriority, 'P0')
  assert.equal(rsiProj.nextDue?.date, '2026-12-14')

  const rsi2Proj = projects.find((p) => p.key === 'rsi2')!
  assert.equal(rsi2Proj.done, 0)
  assert.equal(rsi2Proj.open, 2)
  assert.equal(rsi2Proj.blocked, 1) // #147 blocked by #137
  assert.equal(rsi2Proj.ready, 1) // #137 ready
  assert.equal(rsi2Proj.overdueOrUrgent, 1) // #137 overdue (-2d)
  assert.equal(rsi2Proj.nextDue?.urgency, 'overdue')

  // Bot grouping summaries
  const botSummaries = buildPlanningSummaries(snap.nodes, 'bot')
  assert.equal(botSummaries.length, 2)
  assert.ok(botSummaries.some((b) => b.key === 'rsi-kaggle' && b.done === 2 && b.open === 4))
  assert.ok(botSummaries.some((b) => b.key === 'egg' && b.needsYou === 1))

  // Sort modes on active nodes
  const openNodes = snap.nodes.filter((n) => n.dagStatus !== 'done' && n.dagStatus !== 'cancelled')

  // 1) Priority sort: P0 (#127) -> P1 overdue (#137) -> P1 no due (#147) -> P2 (#128) -> none (#154)
  const byPrio = sortPlanningNodes(openNodes, 'priority').map((n) => n.number)
  assert.deepEqual(byPrio, [127, 137, 147, 128, 154])

  // 2) Due date ascending: overdue -2d (#137) -> +6d (#127) -> +18d (#128) -> no due P1 (#147) -> no due none (#154)
  const byDue = sortPlanningNodes(openNodes, 'due').map((n) => n.number)
  assert.deepEqual(byDue, [137, 127, 128, 147, 154])

  // 3) Recent activity descending: #154 (-30s) -> #128 (-120s) -> #127 (worker -600s) -> #147 (-1800s) -> #137 (-7200s)
  const byRecent = sortPlanningNodes(openNodes, 'recent').map((n) => n.number)
  assert.deepEqual(byRecent, [154, 128, 127, 147, 137])
})

test('v0.5.8 panel UI: 3-tab view switch, Planning View progress bars, due countdowns, sorting/grouping/filtering, and DAG card badges', async () => {
  const appJs = await readFile(join(process.cwd(), 'panel', 'app.js'), 'utf8')
  const baseTs = FIXED_NOW.getTime()

  const snap = buildDagSnapshot({
    selectedBot: 'all',
    activeBotName: 'rsi-kaggle',
    bots: [
      {
        name: 'rsi-kaggle',
        openCount: 3,
        doneCount: 1,
        workingCount: 1,
        needsYouCount: 0,
        activeWorkerCount: 1,
        finishedWorkerCount: 0,
        totalWorkerCount: 1,
        runningChatCount: 0
      },
      {
        name: 'egg',
        openCount: 1,
        doneCount: 0,
        workingCount: 0,
        needsYouCount: 1,
        activeWorkerCount: 0,
        finishedWorkerCount: 0,
        totalWorkerCount: 0,
        runningChatCount: 0
      }
    ],
    items: [
      {
        number: 127,
        uid: 'u-127',
        owner: { name: 'rsi-kaggle' },
        title: '[P0 · rsi] Enveda 冲金',
        description: 'depends_on: none | priority: P0 | track: rsi | due: 2026-12-14',
        status: 'in_progress',
        updatedAt: baseTs - 300_000,
        links: [{ kind: 'url', ref: 'https://linear.app/egguo/issue/EGG-7' }]
      },
      {
        number: 120,
        uid: 'u-120',
        owner: { name: 'rsi-kaggle' },
        title: '[P1 · rsi] Enveda 基线已结项',
        description: 'priority: P1 | track: rsi',
        status: 'done',
        closedAt: baseTs - 86_400_000
      },
      {
        number: 137,
        uid: 'u-137',
        owner: { name: 'rsi-kaggle' },
        title: '[P1 · rsi2] 4PD Validation',
        description: 'priority: P1 | track: rsi2 | due: 2026-12-06',
        status: 'planned',
        updatedAt: baseTs - 600_000
      },
      {
        number: 147,
        uid: 'u-147',
        owner: { name: 'rsi-kaggle' },
        title: '[P2 · rsi2] 发布 v8.6.0',
        description: 'depends_on: item:137 | priority: P2 | track: rsi2',
        status: 'planned',
        updatedAt: baseTs - 120_000
      },
      {
        number: 201,
        uid: 'u-201',
        owner: { name: 'egg' },
        title: '每日观察早报审核',
        description: '待主人确认是否发布',
        status: 'needs_you',
        updatedAt: baseTs - 60_000
      }
    ],
    workers: [],
    updatedAt: baseTs
  })

  let html = ''
  const listeners = new Map<string, (ev: any) => any>()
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
    const fn = listeners.get('click')!
    await fn({
      target: makeTarget(attrs),
      stopPropagation: () => {},
      preventDefault: () => {}
    })
    await new Promise((r) => setTimeout(r, 10))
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
      innerWidth: 960,
      addEventListener: () => {},
      removeEventListener: () => {},
      orca: {
        shell: { openExternal: async () => {} },
        plugin: {
          request: async (name: string) => {
            if (name === 'dag.get') return { ...snap, updatedAt: baseTs }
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

  // 1) Top 3-way view toggle & v0.7.0 footer; DAG cards show P0 + due countdown; top Linear capsule removed
  assert.ok(html.includes('v0.10.0'))
  assert.ok(html.includes('data-view="dag"'))
  assert.ok(html.includes('data-view="planning"'))
  assert.ok(html.includes('data-view="board"'))
  assert.ok(!html.includes('data-status="linear"'), 'Linear capsule must be removed from top filter bar')
  assert.ok(html.includes('prio-p0'))
  assert.ok(html.includes('剩 6 天 · 12-14'))
  assert.ok(html.includes('EGG-7'), 'Linear badge still silently rendered on cards that have Linear links')

  // 2) Switch to Planning View (📅 规划视图)
  await click({ 'data-action': 'switch-view', 'data-view': 'planning' })
  assert.ok(html.includes('planning-summary-banner'))
  assert.ok(html.includes('planning-group-card'))
  assert.ok(html.includes('planning-progress-track'))
  // rsi group has 1 done / 2 total = 50%
  assert.ok(html.includes('<strong>1</strong>/2 · 50%'))
  // Overdue and urgent due countdown badges
  assert.ok(html.includes('逾期 2 天'))
  assert.ok(html.includes('剩 6 天 · 12-14'))
  // Blocked status chip for #147
  assert.ok(html.includes('等 #137'))
  // Done item #120 is collapsed by default, expanded on group toggle
  assert.ok(!html.includes('Enveda 基线已结项'))
  await click({ 'data-action': 'planning-toggle-group-done', 'data-group': 'rsi' })
  assert.ok(html.includes('Enveda 基线已结项'))

  // 3) Switch sort mode to due date ascending & recent activity
  await click({ 'data-action': 'planning-sort', 'data-sort': 'due' })
  assert.ok(html.includes('class="planning-seg-btn active" data-action="planning-sort" data-sort="due"'))
  await click({ 'data-action': 'planning-sort', 'data-sort': 'recent' })
  assert.ok(html.includes('class="planning-seg-btn active" data-action="planning-sort" data-sort="recent"'))

  // 4) Switch grouping to Bot
  await click({ 'data-action': 'planning-group', 'data-group-by': 'bot' })
  assert.ok(html.includes('data-project-key="rsi-kaggle"'))
  assert.ok(html.includes('data-project-key="egg"'))

  // 5) Quick filter: blocked only shows #147
  await click({ 'data-action': 'planning-filter', 'data-filter': 'blocked' })
  assert.ok(html.includes('发布 v8.6.0'))
  assert.ok(!html.includes('每日观察早报审核'))

  // 6) Clicking a task row opens the Detail Drawer with priority/due/project chips
  await click({ 'data-action': 'planning-filter', 'data-filter': 'all' })
  await click({ 'data-action': 'select-node', 'data-node': '127' })
  assert.ok(html.includes('detail-drawer'))
  assert.ok(html.includes('📁 rsi'))
  assert.ok(html.includes('2026-12-14'))
})
