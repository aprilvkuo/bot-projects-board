import { mkdtemp, readdir, rm, writeFile } from 'node:fs/promises'
import { readFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import vm from 'node:vm'
import { assert, test } from 'orca/testing'
import { mockHost, mountWorker } from 'orca/testing'
import type { BoardSnapshot, DagSnapshot } from './protocol'
import { buildDagSnapshot } from './dag'
import { clearDagCaches, queryBotItems, type DagCliRunner } from './dag-collector'
import { OPEN_PANEL_COMMAND_ID } from './status-bar'
import activate, {
  clearWorkerCaches,
  deactivate,
  fitDagSnapshotForTransport,
  projectDagSnapshotForScope,
  readDiskBoardSnapshot,
  readDiskDagSnapshot,
  writeDiskBoardSnapshot,
  writeDiskDagSnapshot
} from './worker'

function makeSampleDag(overrides: Partial<DagSnapshot> = {}): DagSnapshot {
  const base = buildDagSnapshot({
    selectedBot: 'all',
    selectedHost: 'all',
    activeBotName: 'rsi-kaggle',
    bots: [
      {
        name: 'rsi-kaggle',
        openCount: 1,
        doneCount: 0,
        workingCount: 1,
        needsYouCount: 0,
        activeWorkerCount: 1,
        finishedWorkerCount: 0,
        totalWorkerCount: 1,
        runningChatCount: 0
      },
      {
        name: 'orca',
        openCount: 1,
        doneCount: 0,
        workingCount: 0,
        needsYouCount: 1,
        activeWorkerCount: 0,
        finishedWorkerCount: 1,
        totalWorkerCount: 1,
        runningChatCount: 0
      }
    ],
    items: [
      {
        uid: 'u-1',
        number: 101,
        owner: { name: 'rsi-kaggle' },
        title: 'RSI 主线实验',
        status: 'in_progress',
        links: [{ kind: 'dispatch', ref: 'ctx_w1', state: 'working', title: 'RSI worker' }]
      },
      {
        uid: 'u-2',
        number: 202,
        owner: { name: 'orca' },
        title: '插件发版拍板',
        status: 'needs_you',
        question: { gist: '是否发版？' },
        links: []
      }
    ],
    workers: [
      { dispatchId: 'ctx_w1', state: 'working', title: 'RSI worker', itemNumber: 101 },
      { dispatchId: 'ctx_w2', state: 'completed', title: 'Old orca worker' }
    ]
  })
  return { ...base, includesClosed: false, ...overrides }
}

test('v0.9.1 queryBotItems: omits --all by default, passes --all when includeClosed=true, caches by key, and deduplicates in-flight calls', async () => {
  clearDagCaches()

  const cliCalls: string[][] = []
  let releaseOpenFetch: (() => void) | null = null
  let openFetchCount = 0

  const runner: DagCliRunner = async (_bin, args) => {
    cliCalls.push([...args])
    const hasAll = args.includes('--all')
    if (!hasAll) {
      openFetchCount++
      if (openFetchCount === 1) {
        await new Promise<void>((res) => {
          releaseOpenFetch = res
        })
      }
      return {
        stdout: JSON.stringify({
          ok: true,
          result: {
            items: [
              { uid: 'u-open', number: 10, owner: { name: 'orca' }, title: 'Open item', status: 'in_progress' }
            ]
          }
        }),
        stderr: ''
      }
    }
    return {
      stdout: JSON.stringify({
        ok: true,
        result: {
          items: [
            { uid: 'u-open', number: 10, owner: { name: 'orca' }, title: 'Open item', status: 'in_progress' },
            { uid: 'u-done', number: 5, owner: { name: 'orca' }, title: 'Closed item', status: 'done' }
          ]
        }
      }),
      stderr: ''
    }
  }

  // 1) Two concurrent calls with includeClosed=false must coalesce into ONE CLI invocation without --all
  const p1 = queryBotItems('orca', 'orca', process.env, runner, null, false, false)
  const p2 = queryBotItems('orca', 'orca', process.env, runner, null, false, false)
  await new Promise((r) => setTimeout(r, 10))
  assert.equal(cliCalls.length, 1, 'concurrent queryBotItems must share in-flight promise')
  assert.ok(!cliCalls[0].includes('--all'), 'default open-only query must omit --all')
  releaseOpenFetch?.()
  const [r1, r2] = await Promise.all([p1, p2])
  assert.equal(r1.length, 1)
  assert.equal(r2.length, 1)
  assert.notEqual(r1[0], r2[0], 'cached rows should be cloned to avoid cross-caller mutation')

  // 2) Third call within TTL hits cache -> 0 new CLI calls
  const r3 = await queryBotItems('orca', 'orca', process.env, runner, null, false, false)
  assert.equal(r3.length, 1)
  assert.equal(cliCalls.length, 1, 'subsequent call within TTL must hit cache')

  // 3) Switching to includeClosed=true uses separate cache key and passes --all
  const rAll1 = await queryBotItems('orca', 'orca', process.env, runner, null, false, true)
  assert.equal(rAll1.length, 2)
  assert.equal(cliCalls.length, 2)
  assert.ok(cliCalls[1].includes('--all'), 'includeClosed=true must pass --all')

  // 4) Second includeClosed=true hits its own 30s cache
  const rAll2 = await queryBotItems('orca', 'orca', process.env, runner, null, false, true)
  assert.equal(rAll2.length, 2)
  assert.equal(cliCalls.length, 2)

  // 5) force=true bypasses cache
  const rForced = await queryBotItems('orca', 'orca', process.env, runner, null, true, false)
  assert.equal(rForced.length, 1)
  assert.equal(cliCalls.length, 3)
  assert.ok(!cliCalls[2].includes('--all'))

  clearDagCaches()
})

test('v0.9.1 worker dag.get: reuses latestGlobalDag in 0ms, triggers SWR background revalidation + dag.updated push, and upgrades on showDone=true', async () => {
  clearWorkerCaches()
  clearDagCaches()

  let fakeNow = 1_700_000_000_000
  let itemListCalls = 0
  let itemListAllCalls = 0
  let round = 1

  const runner: DagCliRunner = async (_bin, args) => {
    const joined = args.join(' ')
    if (joined.startsWith('bot list')) {
      return {
        stdout: JSON.stringify({
          ok: true,
          result: { bots: [{ name: 'rsi-kaggle' }, { name: 'orca' }] }
        }),
        stderr: ''
      }
    }
    if (joined.startsWith('bot item list')) {
      itemListCalls++
      const hasAll = args.includes('--all')
      if (hasAll) itemListAllCalls++
      const bot = args[args.indexOf('--bot') + 1]
      if (bot === 'rsi-kaggle') {
        const items: unknown[] = [
          {
            uid: `u-rsi-${round}`,
            number: 101,
            owner: { name: 'rsi-kaggle' },
            title: `RSI 任务第 ${round} 轮`,
            status: 'in_progress',
            links: []
          }
        ]
        if (hasAll) {
          items.push({
            uid: 'u-rsi-done',
            number: 50,
            owner: { name: 'rsi-kaggle' },
            title: '历史已结项任务',
            status: 'done',
            links: []
          })
        }
        return { stdout: JSON.stringify({ ok: true, result: { items } }), stderr: '' }
      }
      return {
        stdout: JSON.stringify({
          ok: true,
          result: {
            items: [
              {
                uid: 'u-orca-1',
                number: 202,
                owner: { name: 'orca' },
                title: 'Orca 插件优化',
                status: 'planned',
                links: []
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
    if (joined.startsWith('orchestration')) {
      return { stdout: JSON.stringify({ ok: true, result: { workers: [] } }), stderr: '' }
    }
    if (joined.startsWith('automations list')) {
      return { stdout: JSON.stringify({ ok: true, result: { automations: [] } }), stderr: '' }
    }
    if (joined.startsWith('bot item show')) {
      return { stdout: JSON.stringify({ ok: true, result: { events: [] } }), stderr: '' }
    }
    if (joined.startsWith('worktree ps')) {
      return { stdout: JSON.stringify({ ok: true, result: { worktrees: [] } }), stderr: '' }
    }
    return { stdout: JSON.stringify({ ok: true, result: {} }), stderr: '' }
  }

  const host = mockHost({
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
          cliRunner: runner,
          statusBarInitialDelayMs: 0,
          statusBarPollMs: 60_000,
          statusBarNow: () => fakeNow
        }),
      deactivate
    },
    { host, commands: [OPEN_PANEL_COMMAND_ID] }
  )

  // Wait for initial statusBar refresh to populate latestGlobalDag and emit dag.updated
  await new Promise((r) => setTimeout(r, 40))
  const initialDagPosts = worker.posts.filter((p) => p.event === 'dag.updated')
  assert.ok(initialDagPosts.length >= 1, 'refreshStatusBar must push dag.updated')
  assert.equal(itemListCalls, 2, 'initial refresh calls bot item list once per bot')
  assert.equal(itemListAllCalls, 0, 'initial refresh must NOT pass --all')

  // 1) Fresh hit (<3,000ms): dag.get for specific bot returns instantly with 0 new CLI calls
  fakeNow += 1_000
  const scoped = (await worker.request('dag.get', { botName: 'rsi-kaggle' })) as DagSnapshot
  assert.equal(scoped.selectedBot, 'rsi-kaggle')
  assert.equal(scoped.nodes.length, 1)
  assert.equal(scoped.nodes[0].number, 101)
  assert.equal(scoped.nodes[0].title, 'RSI 任务第 1 轮')
  await new Promise((r) => setTimeout(r, 20))
  assert.equal(itemListCalls, 2, 'fresh SWR hit must NOT trigger new CLI calls')

  // 2) Stale hit (>3,000ms): returns cached snapshot immediately, then revalidates in background and pushes dag.updated
  round = 2
  clearDagCaches()
  fakeNow += 4_000
  const postsBeforeStale = worker.posts.filter((p) => p.event === 'dag.updated').length
  const staleResp = (await worker.request('dag.get', { botName: 'all' })) as DagSnapshot
  assert.equal(staleResp.selectedBot, 'all')
  assert.equal(
    staleResp.nodes.find((n) => n.number === 101)?.title,
    'RSI 任务第 1 轮',
    'SWR must return cached data immediately before background refresh completes'
  )
  await new Promise((r) => setTimeout(r, 40))
  const dagPostsAfterStale = worker.posts.filter((p) => p.event === 'dag.updated')
  assert.ok(dagPostsAfterStale.length > postsBeforeStale, 'background SWR refresh must push dag.updated')
  const pushedStale = dagPostsAfterStale.at(-1)?.payload as DagSnapshot
  assert.equal(pushedStale.nodes.find((n) => n.number === 101)?.title, 'RSI 任务第 2 轮')

  // 3) showDone=true when cache lacks closed items: returns immediately & upgrades in background with --all
  const postsBeforeShowDone = worker.posts.filter((p) => p.event === 'dag.updated').length
  const showDoneImmediate = (await worker.request('dag.get', {
    botName: 'all',
    showDone: true
  })) as DagSnapshot
  assert.equal(showDoneImmediate.includesClosed, false)
  await new Promise((r) => setTimeout(r, 40))
  assert.ok(itemListAllCalls >= 1, 'showDone=true must trigger --all item list query')
  const dagPostsAfterShowDone = worker.posts.filter((p) => p.event === 'dag.updated')
  assert.ok(dagPostsAfterShowDone.length > postsBeforeShowDone, 'showDone upgrade must push dag.updated')
  const pushedClosed = dagPostsAfterShowDone.at(-1)?.payload as DagSnapshot
  assert.equal(pushedClosed.includesClosed, true)
  assert.ok(
    pushedClosed.nodes.some((n) => n.number === 50 && n.dagStatus === 'done'),
    'pushed dag.updated must include historical closed item #50'
  )

  await worker.deactivate()
  clearDagCaches()
})

test('v0.9.1 shared inFlightDag deduplicates concurrent statusBar + multiple dag.get calls into one CLI wave', async () => {
  clearWorkerCaches()
  clearDagCaches()

  let botListCalls = 0
  let releaseBotList: (() => void) | null = null

  const runner: DagCliRunner = async (_bin, args) => {
    const joined = args.join(' ')
    if (joined.startsWith('bot list')) {
      botListCalls++
      await new Promise<void>((res) => {
        releaseBotList = res
      })
      return {
        stdout: JSON.stringify({
          ok: true,
          result: { bots: [{ name: 'rsi-kaggle' }, { name: 'orca' }] }
        }),
        stderr: ''
      }
    }
    if (joined.startsWith('bot item list --bot rsi-kaggle')) {
      return {
        stdout: JSON.stringify({
          ok: true,
          result: {
            items: [{ uid: 'u-1', number: 11, owner: { name: 'rsi-kaggle' }, title: 'RSI', status: 'in_progress' }]
          }
        }),
        stderr: ''
      }
    }
    if (joined.startsWith('bot item list --bot orca')) {
      return {
        stdout: JSON.stringify({
          ok: true,
          result: {
            items: [{ uid: 'u-2', number: 22, owner: { name: 'orca' }, title: 'Orca', status: 'planned' }]
          }
        }),
        stderr: ''
      }
    }
    return { stdout: JSON.stringify({ ok: true, result: { items: [], workers: [], automations: [], events: [], worktrees: [] } }), stderr: '' }
  }

  const host = mockHost({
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
          cliRunner: runner,
          statusBarInitialDelayMs: 0,
          statusBarPollMs: 60_000
        }),
      deactivate
    },
    { host, commands: [OPEN_PANEL_COMMAND_ID] }
  )

  // Allow initial statusBar refresh to enter inFlightDag
  await new Promise((r) => setTimeout(r, 15))
  // Simultaneously fire two cold dag.get requests for different scopes
  const reqAll = worker.request('dag.get', { botName: 'all' }) as Promise<DagSnapshot>
  const reqRsi = worker.request('dag.get', { botName: 'rsi-kaggle' }) as Promise<DagSnapshot>
  await new Promise((r) => setTimeout(r, 15))

  assert.equal(botListCalls, 1, 'statusBar + concurrent dag.get must coalesce into a single inFlightDag wave')
  releaseBotList?.()

  const [snapAll, snapRsi] = await Promise.all([reqAll, reqRsi])
  assert.equal(snapAll.selectedBot, 'all')
  assert.equal(snapAll.nodes.length, 2)
  assert.equal(snapRsi.selectedBot, 'rsi-kaggle')
  assert.equal(snapRsi.nodes.length, 1)
  assert.equal(snapRsi.nodes[0].number, 11)
  assert.equal(botListCalls, 1)

  await worker.deactivate()
  clearDagCaches()
})

test('v0.9.1 L2 disk cache: atomic write/read, startup warmup serves cold dag.get & board.get in <30ms, and fitDagSnapshotForTransport enforces byte cap', async () => {
  clearWorkerCaches()
  clearDagCaches()

  const dir = await mkdtemp(join(tmpdir(), 'bpb-disk-cache-'))
  try {
    const dagPath = join(dir, 'dag-snapshot-v1.json')
    const boardPath = join(dir, 'board-snapshot-v1.json')

    const sampleDag = makeSampleDag()
    assert.equal(writeDiskDagSnapshot(dagPath, sampleDag, false), true)
    const filesAfterWrite = await readdir(dir)
    assert.deepEqual(filesAfterWrite, ['dag-snapshot-v1.json'], 'atomic rename must leave no .tmp file')

    const loadedDag = readDiskDagSnapshot(dagPath)
    assert.ok(loadedDag)
    assert.equal(loadedDag.includesClosed, false)
    assert.equal(loadedDag.dag.nodes.length, 2)

    // Corrupt file falls back cleanly to null
    const badPath = join(dir, 'corrupt.json')
    await writeFile(badPath, '{not valid json', 'utf8')
    assert.equal(readDiskDagSnapshot(badPath), null)
    assert.equal(readDiskBoardSnapshot(badPath), null)

    // Write board disk snapshot
    const sampleBoard: BoardSnapshot = {
      source: 'cli',
      activeBotName: 'orca',
      bots: [
        {
          name: 'orca',
          isCurrent: true,
          workspaceId: 'ws-1',
          homeSessions: [],
          projects: [],
          counts: { total: 0, active: 0, working: 0, waiting: 0, attention: 0, idle: 0 }
        }
      ],
      unassigned: [],
      sessions: [],
      sessionStats: { total: 0, orca: 0, external: 0, active: 0, agy: 0, claude: 0, codex: 0, other: 0 },
      categories: [],
      externalSessionCount: 0,
      externalScanEnabled: false,
      note: null,
      updatedAt: Date.now()
    }
    assert.equal(writeDiskBoardSnapshot(boardPath, sampleBoard), true)
    assert.ok(readDiskBoardSnapshot(boardPath))

    // Mount worker with slow/hanging CLI to prove cold dag.get & board.get return instantly from L2 disk cache
    let cliResolved = false
    let releaseCli: (() => void) | null = null
    const slowRunner: DagCliRunner = async () => {
      await new Promise<void>((res) => {
        releaseCli = () => {
          cliResolved = true
          res()
        }
      })
      return { stdout: JSON.stringify({ ok: true, result: { bots: [], worktrees: [] } }), stderr: '' }
    }

    const host = mockHost({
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
            cliRunner: slowRunner,
            dagCachePath: dagPath,
            boardCachePath: boardPath,
            disableStatusBarPolling: true
          }),
        deactivate
      },
      { host, commands: [OPEN_PANEL_COMMAND_ID] }
    )

    const t0 = Date.now()
    const coldDag = (await worker.request('dag.get', { botName: 'orca' })) as DagSnapshot
    const dagElapsed = Date.now() - t0
    assert.equal(cliResolved, false, 'cold dag.get must return from disk warmup before slow CLI settles')
    assert.ok(dagElapsed < 100, `cold dag.get should be instant, took ${dagElapsed}ms`)
    assert.equal(coldDag.selectedBot, 'orca')
    assert.equal(coldDag.nodes.length, 1)
    assert.equal(coldDag.nodes[0].number, 202)

    const t1 = Date.now()
    const coldBoard = (await worker.request('board.get', undefined)) as BoardSnapshot
    const boardElapsed = Date.now() - t1
    assert.ok(boardElapsed < 100, `cold board.get should be instant, took ${boardElapsed}ms`)
    assert.equal(coldBoard.bots.length, 1)
    assert.equal(coldBoard.bots[0].name, 'orca')

    releaseCli?.()
    await worker.deactivate()

    // Verify fitDagSnapshotForTransport trims oversized snapshots while preserving ALL open nodes
    const hugeDag = makeSampleDag({
      nodes: [
        ...sampleDag.nodes,
        ...Array.from({ length: 300 }, (_, i) => ({
          ...sampleDag.nodes[0],
          number: 1000 + i,
          title: `Historical done item ${i}`,
          description: 'D'.repeat(800),
          doneMeans: 'M'.repeat(400),
          rawStatus: 'done' as const,
          dagStatus: 'done' as const,
          closedAt: 1_700_000_000_000 - i * 1000,
          comments: [{ id: `c-${i}`, at: 1_700_000_000_000, text: 'C'.repeat(400) }]
        }))
      ]
    })
    const maxBytes = 64 * 1024
    const fitted = fitDagSnapshotForTransport(hugeDag, maxBytes)
    const fittedBytes = Buffer.byteLength(JSON.stringify(fitted), 'utf8')
    assert.ok(fittedBytes <= maxBytes, `expected <= ${maxBytes} bytes, got ${fittedBytes}`)
    assert.ok(fitted.nodes.some((n) => n.number === 101), 'must preserve open node #101')
    assert.ok(fitted.nodes.some((n) => n.number === 202), 'must preserve open node #202')

    // Verify projectDagSnapshotForScope preserves global stats while scoping nodes
    const scopedProj = projectDagSnapshotForScope(sampleDag, { botName: 'rsi-kaggle' })
    assert.equal(scopedProj.selectedBot, 'rsi-kaggle')
    assert.equal(scopedProj.nodes.length, 1)
    assert.equal(scopedProj.stats.totalOpen, 1)
    assert.equal(scopedProj.stats.globalNeedsYou, 1)
  } finally {
    await rm(dir, { recursive: true, force: true })
    clearDagCaches()
  }
})

test('v0.9.1 panel L3 localStorage warmup eliminates boot-splash, dag.updated suppresses 45s watchdog pull, and toggle-done requests showDone=true', async () => {
  const root = join(import.meta.dirname, '..')
  const appJs = readFileSync(join(root, 'panel/app.js'), 'utf8')
  const cachedDag = makeSampleDag()

  const storage = new Map<string, string>()
  storage.set(
    'bot-projects-board.dag-snapshot.v1',
    JSON.stringify({ version: 1, savedAt: Date.now(), dag: cachedDag })
  )

  const listeners = new Map<string, (ev: any) => void>()
  const pluginListeners = new Map<string, (payload: any) => void>()
  const requests: Array<{ name: string; input: any }> = []
  const intervals: Array<{ fn: () => void; ms: number }> = []
  let renderedHtml = ''
  let releaseFirstDagGet: ((snap: DagSnapshot) => void) | null = null

  const rootEl: any = {
    innerHTML: '',
    addEventListener: (type: string, fn: (ev: any) => void) => listeners.set(type, fn),
    querySelector: () => null,
    querySelectorAll: () => []
  }
  Object.defineProperty(rootEl, 'innerHTML', {
    get: () => renderedHtml,
    set: (v: string) => {
      renderedHtml = String(v)
    }
  })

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
    setTimeout,
    clearTimeout,
    setInterval: (fn: () => void, ms: number) => {
      intervals.push({ fn, ms })
      return intervals.length
    },
    clearInterval: () => {},
    requestAnimationFrame: (fn: () => void) => {
      fn()
      return 1
    },
    cancelAnimationFrame: () => {},
    localStorage: {
      getItem: (k: string) => storage.get(k) ?? null,
      setItem: (k: string, v: string) => {
        storage.set(k, String(v))
      },
      removeItem: (k: string) => {
        storage.delete(k)
      }
    },
    document: {
      hidden: false,
      documentElement: {
        classList: { contains: () => true },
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
      innerWidth: 420,
      addEventListener: () => {},
      removeEventListener: () => {},
      orca: {
        on: () => ({ dispose: () => {} }),
        settings: {
          get: async () => ({}),
          onDidChange: () => ({ dispose: () => {} })
        },
        plugin: {
          on: (event: string, fn: (payload: any) => void) => {
            pluginListeners.set(event, fn)
            return { dispose: () => {} }
          },
          request: (name: string, input: any) => {
            requests.push({ name, input })
            if (name === 'dag.get' && requests.filter((r) => r.name === 'dag.get').length === 1) {
              return new Promise<DagSnapshot>((res) => {
                releaseFirstDagGet = res
              })
            }
            return Promise.resolve({ ...cachedDag, updatedAt: Date.now() })
          }
        }
      }
    }
  }
  sandbox.window.localStorage = sandbox.localStorage
  sandbox.window.document = sandbox.document
  sandbox.globalThis = sandbox

  vm.runInNewContext(appJs, sandbox)

  // 1) Immediately on mount (BEFORE first dag.get resolves!), L3 localStorage warmup renders real data without boot-splash!
  assert.ok(!renderedHtml.includes('boot-splash'), 'L3 localStorage warmup must eliminate boot-splash flicker')
  assert.ok(renderedHtml.includes('RSI 主线实验'), 'initial render must show cached DAG node immediately')
  assert.ok(renderedHtml.includes('v0.10.0'))

  // Settle initial dag.get
  releaseFirstDagGet?.({ ...cachedDag, updatedAt: Date.now() })
  await new Promise((r) => setTimeout(r, 10))

  // 2) Verify polling watchdog interval is relaxed to 45,000ms
  const pollEntry = intervals.find((i) => i.ms === 45_000)
  assert.ok(pollEntry, 'panel polling watchdog must be relaxed to 45,000ms')

  // 3) Worker pushes `dag.updated` -> updates DOM + persists to localStorage + suppresses watchdog pull within 30s
  const dagUpdatedHandler = pluginListeners.get('dag.updated')
  assert.ok(dagUpdatedHandler, 'panel must listen for dag.updated')
  const pushedDag = makeSampleDag({
    nodes: [
      { ...cachedDag.nodes[0], title: '推送实时更新任务' },
      cachedDag.nodes[1]
    ],
    updatedAt: Date.now()
  })
  dagUpdatedHandler!(pushedDag)
  assert.ok(renderedHtml.includes('推送实时更新任务'), 'dag.updated push must immediately re-render panel')
  const savedAfterPush = storage.get('bot-projects-board.dag-snapshot.v1')
  assert.ok(savedAfterPush && savedAfterPush.includes('推送实时更新任务'), 'dag.updated must refresh L3 localStorage cache')

  const reqCountBeforeWatchdog = requests.filter((r) => r.name === 'dag.get').length
  pollEntry!.fn()
  await new Promise((r) => setTimeout(r, 10))
  assert.equal(
    requests.filter((r) => r.name === 'dag.get').length,
    reqCountBeforeWatchdog,
    '45s watchdog must skip dag.get when dag.updated push arrived within 30s'
  )

  // 4) Clicking toggle-done when includesClosed=false triggers dag.get with showDone=true
  const clickHandler = listeners.get('click')
  assert.ok(clickHandler)
  const toggleDoneBtn = {
    getAttribute: (k: string) => (k === 'data-action' ? 'toggle-done' : null),
    closest: (sel: string) => (sel === '[data-action]' ? toggleDoneBtn : null)
  }
  await clickHandler!({ target: toggleDoneBtn, preventDefault: () => {}, stopPropagation: () => {} })
  await new Promise((r) => setTimeout(r, 10))
  const lastDagReq = requests.filter((r) => r.name === 'dag.get').at(-1)
  assert.equal(lastDagReq?.input?.showDone, true, 'toggling showDone=true must request dag.get with showDone: true')
})
