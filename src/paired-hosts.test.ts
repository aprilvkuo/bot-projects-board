import { assert, mockHost, mountWorker, test } from 'orca/testing'
import { readFile } from 'node:fs/promises'
import { join } from 'node:path'
import vm from 'node:vm'
import activate, { clearWorkerCaches, deactivate } from './worker'
import { clearActiveChatsCaches } from './active-chats'
import {
  clearDagCaches,
  collectDagSnapshotWithWorkers,
  withEnvironmentArgs
} from './dag-collector'
import { buildDagSnapshot } from './dag'
import type { BoardSnapshot, DagSnapshot } from './protocol'

function parseEnvFlag(args: readonly string[]): { env: string | null; stripped: string } {
  const idx = args.indexOf('--environment')
  const env = idx >= 0 ? (args[idx + 1] ?? null) : null
  const withoutEnv = idx >= 0 ? args.filter((_, i) => i !== idx && i !== idx + 1) : args
  const stripped = withoutEnv.filter((a) => a !== '--json').join(' ')
  return { env, stripped }
}

test('v0.5.7 paired-host regression: MacBook (0 local bots) paired to Mac mini populates dag.get, board.get, statusBar, Linear badges, active chats, and dag.openItem with --environment', async () => {
  clearWorkerCaches()
  clearDagCaches()
  clearActiveChatsCaches()

  const cliCalls: Array<{ env: string | null; stripped: string; raw: string[] }> = []

  const runner = async (_bin: string, args: string[]) => {
    const { env, stripped } = parseEnvFlag(args)
    cliCalls.push({ env, stripped, raw: [...args] })

    // Local MacBook runtime has ZERO local bots, only paired Mac mini bots via `server: { name, on }`
    if (!env) {
      if (stripped === 'bot list') {
        return {
          stdout: JSON.stringify({
            ok: true,
            result: {
              bots: [
                {
                  id: '61c1e2fd-7770-42e0-9bc1-fb9857b1c649',
                  name: 'rsi-kaggle',
                  agent: 'antigravity',
                  server: { name: 'egg的Mac mini', on: 'mac-mini' }
                },
                {
                  id: '81e6769c-ecaf-4c90-9f1c-ca8c3a356780',
                  name: 'egg',
                  agent: 'antigravity',
                  server: { name: 'egg的Mac mini', on: 'mac-mini' }
                }
              ],
              unreachable: []
            }
          }),
          stderr: ''
        }
      }
      if (stripped === 'host list') {
        return {
          stdout: JSON.stringify({
            ok: true,
            result: {
              hosts: [
                { kind: 'local', id: 'local', name: 'this machine', selector: '--host local' },
                {
                  kind: 'paired',
                  id: 'mac-mini-runtime-id',
                  name: 'egg的Mac mini',
                  selector: '--environment mac-mini'
                }
              ]
            }
          }),
          stderr: ''
        }
      }
      if (stripped === 'environment list') {
        return {
          stdout: JSON.stringify({
            ok: true,
            result: {
              environments: [{ id: 'mac-mini', name: 'mac-mini', displayName: 'egg的Mac mini' }]
            }
          }),
          stderr: ''
        }
      }
      if (stripped.startsWith('worktree ps')) {
        return {
          stdout: JSON.stringify({
            ok: true,
            result: {
              worktrees: [],
              hostScope: {
                hostIds: ['local'],
                omittedHostSelectors: [
                  { hostId: 'runtime:mac-mini-runtime-id', selector: '--environment mac-mini' }
                ]
              }
            }
          }),
          stderr: ''
        }
      }
      // Any per-bot command run WITHOUT --environment fails on MacBook because bots don't exist locally!
      return {
        stdout: JSON.stringify({ ok: false, error: { code: 'not_found', message: 'No such local bot' } }),
        stderr: ''
      }
    }

    // Paired Mac mini runtime (`--environment mac-mini`)
    if (env === 'mac-mini') {
      if (
        stripped === 'bot item list --bot rsi-kaggle --limit 100' ||
        stripped === 'bot item list --bot rsi-kaggle --all --limit 100'
      ) {
        return {
          stdout: JSON.stringify({
            ok: true,
            result: {
              items: [
                {
                  uid: 'u-137',
                  number: 137,
                  owner: { name: 'rsi-kaggle' },
                  title: '三仓架构升级主线',
                  status: 'in_progress',
                  chat: { id: 'chat-rsi-main', kind: 'chat', title: 'rsi2' },
                  links: [
                    { kind: 'dispatch', ref: 'ctx_remote_1', state: 'working', title: 'Item 137 worker' },
                    { kind: 'url', ref: 'https://linear.app/egguo/issue/EGG-7/arch-upgrade' }
                  ]
                },
                {
                  uid: 'u-148',
                  number: 148,
                  owner: { name: 'rsi-kaggle' },
                  title: '放宽 RSI2 进化步幅',
                  description: 'depends_on: item:137 | priority: P1',
                  status: 'planned',
                  links: [{ kind: 'url', ref: 'https://linear.app/egguo/issue/EGG-11/rsi2-step' }]
                }
              ]
            }
          }),
          stderr: ''
        }
      }
      if (
        stripped === 'bot item list --bot egg --limit 100' ||
        stripped === 'bot item list --bot egg --all --limit 100'
      ) {
        return {
          stdout: JSON.stringify({
            ok: true,
            result: {
              items: [
                {
                  uid: 'u-12',
                  number: 12,
                  owner: { name: 'egg' },
                  title: '每日观察发版拍板',
                  status: 'needs_you',
                  chat: { id: 'chat-egg-1', kind: 'chat', title: 'daily' },
                  question: {
                    gist: '是否立即发布？',
                    decisions: [{ question: '立即发布？', replies: [{ label: '发布', recommended: true }] }]
                  },
                  links: []
                }
              ]
            }
          }),
          stderr: ''
        }
      }
      if (stripped === 'bot work list --bot rsi-kaggle') {
        return {
          stdout: JSON.stringify({
            ok: true,
            result: {
              items: [
                {
                  id: 'w-1',
                  dispatchId: 'ctx_remote_1',
                  title: 'Item 137: 三仓架构升级',
                  agent: 'antigravity',
                  state: 'working',
                  startedAt: Date.now() - 60_000
                }
              ]
            }
          }),
          stderr: ''
        }
      }
      if (stripped === 'bot work list --bot egg') {
        return { stdout: JSON.stringify({ ok: true, result: { items: [] } }), stderr: '' }
      }
      if (stripped.startsWith('bot item show')) {
        return { stdout: JSON.stringify({ ok: true, result: { events: [] } }), stderr: '' }
      }
      if (stripped === 'bot chats --bot rsi-kaggle') {
        return {
          stdout: JSON.stringify({
            ok: true,
            result: {
              chats: [{ id: 'chat-rsi-main', title: 'bot看板' }]
            }
          }),
          stderr: ''
        }
      }
      if (stripped === 'bot chats open chat-rsi-main --bot rsi-kaggle --focus') {
        return { stdout: JSON.stringify({ ok: true, result: { opened: true } }), stderr: '' }
      }
      if (stripped.startsWith('worktree ps')) {
        return {
          stdout: JSON.stringify({
            ok: true,
            result: {
              worktrees: [
                {
                  workspaceKind: 'folder-workspace',
                  worktreeId: 'folder:remote-rsi',
                  hostId: 'local',
                  repo: 'Bots',
                  path: '/Users/egg/.orca/bots/rsi-kaggle',
                  bot: 'rsi-kaggle',
                  botHome: true,
                  displayName: 'rsi-kaggle',
                  status: 'working',
                  agents: [
                    {
                      paneKey: 'structured-agent-session-chat-rsi-main:pane1',
                      orcaSessionId: 'chat-rsi-main',
                      state: 'working',
                      agentType: 'antigravity',
                      conversationName: 'rsi-kaggle',
                      stateStartedAt: Date.now() - 12_000
                    }
                  ]
                },
                {
                  workspaceKind: 'folder-workspace',
                  worktreeId: 'folder:remote-egg',
                  hostId: 'local',
                  repo: 'Bots',
                  path: '/Users/egg/.orca/bots/egg',
                  bot: 'egg',
                  botHome: true,
                  displayName: 'egg',
                  status: 'active',
                  agents: []
                }
              ]
            }
          }),
          stderr: ''
        }
      }
    }

    return { stdout: JSON.stringify({ ok: false, error: { message: `Unhandled: ${args.join(' ')}` } }), stderr: '' }
  }

  const host = mockHost({
    settings: { discoverExternalSessions: false },
    results: {
      'workspace.list': {
        workspaces: [
          {
            id: 'folder:remote-rsi',
            kind: 'folder',
            name: 'rsi-kaggle',
            project: 'Bots',
            path: '/Users/egg/.orca/bots/rsi-kaggle',
            branch: null,
            hostId: 'runtime:mac-mini-runtime-id',
            status: { state: 'working', unread: false, terminalCount: 0, lastActivityAt: Date.now() }
          }
        ],
        truncated: false
      },
      'workspace.readContext': {
        workspaceId: 'folder:remote-rsi',
        branch: '',
        displayName: 'rsi-kaggle',
        terminals: []
      },
      'agents.list': { agents: [] },
      'workspace.open': { opened: true },
      'statusBar.update': { ok: true }
    }
  })

  const worker = await mountWorker(
    {
      default: (orca) =>
        activate(orca, {
          cliRunner: runner,
          sessionMetaPath: '/tmp/nonexistent-macbook-dir/session-meta.json',
          disableStatusBarPolling: true
        }),
      deactivate
    },
    { host, events: ['workspace.created', 'workspace.removed', 'workspace.changed'], commands: ['bot-projects-board.openPanel'] }
  )

  try {
    // 1) dag.get must populate ALL paired Mac mini bots, items, DAG edge 137->148, Linear badges, workers & active chats
    const dag = (await worker.request('dag.get', { botName: 'all', force: true })) as DagSnapshot
    assert.equal(dag.bots.length, 2)
    assert.deepEqual(dag.hosts, [
      { id: 'mac-mini', label: 'egg的Mac mini', isRemote: true, reachable: true, botCount: 2 }
    ])
    assert.equal(dag.stats.totalOpen, 3)
    assert.equal(dag.stats.working, 1)
    assert.equal(dag.stats.blocked, 1)
    assert.equal(dag.stats.needsYou, 1)
    assert.equal(dag.stats.activeWorkers, 1)
    assert.equal(dag.stats.linearLinkedCount, 2)
    assert.equal(dag.edges.length, 1)
    assert.equal(dag.edges[0].from, 137)
    assert.equal(dag.edges[0].to, 148)
    const node137 = dag.nodes.find((n) => n.number === 137)
    assert.ok(node137)
    assert.equal(node137!.environment, 'mac-mini')
    assert.equal(node137!.hostLabel, 'egg的Mac mini')
    assert.equal(node137!.linearIssue?.key, 'EGG-7')
    assert.equal(dag.chatStats?.running, 1)
    assert.equal(dag.chatStats?.items[0].title, 'bot看板')
    assert.equal(dag.chatStats?.items[0].environment, 'mac-mini')

    // Verify NO per-bot item/work/chat/show calls went to local runtime without --environment
    const leakedLocalBotCalls = cliCalls.filter(
      (c) =>
        !c.env &&
        (c.stripped.startsWith('bot item ') ||
          c.stripped.startsWith('bot work ') ||
          c.stripped.startsWith('bot chats'))
    )
    assert.deepEqual(leakedLocalBotCalls, [])

    // 2) Status bar must reflect Mac mini's live Needs You / Worker / Chat state (not empty/idle!)
    await new Promise((r) => setTimeout(r, 20))
    assert.deepEqual(worker.refusals, [])
    const statusBarUpdates = host.callsOf('statusBar.update') as Array<Record<string, unknown>>
    assert.ok(statusBarUpdates.length >= 1, 'statusBar.update called')
    const latestBar = statusBarUpdates[statusBarUpdates.length - 1]
    assert.equal(latestBar.tone, 'danger')
    assert.ok(String(latestBar.text).includes('1 待拍板') || String(latestBar.text).includes('1待拍板'))

    // 3) board.get must populate Mac mini bots, workerStats, chatStats, and host metadata
    const board = (await worker.request('board.get')) as BoardSnapshot
    assert.equal(board.bots.length, 2)
    const rsiBot = board.bots.find((b) => b.name === 'rsi-kaggle')
    assert.ok(rsiBot)
    assert.equal(rsiBot!.environment, 'mac-mini')
    assert.equal(rsiBot!.hostLabel, 'egg的Mac mini')
    assert.equal(rsiBot!.workerStats?.active, 1)
    assert.equal(board.workerStats?.active, 1)

    // 4) dag.openItem must pass --environment mac-mini to `bot chats open`
    const openRes = (await worker.request('dag.openItem', {
      botName: 'rsi-kaggle',
      environment: 'mac-mini',
      chatId: 'chat-rsi-main',
      itemNumber: 137
    })) as { ok: boolean; openedChat: boolean }
    assert.equal(openRes.ok, true)
    assert.equal(openRes.openedChat, true)
    assert.ok(
      cliCalls.some(
        (c) => c.env === 'mac-mini' && c.stripped === 'bot chats open chat-rsi-main --bot rsi-kaggle --focus'
      )
    )
  } finally {
    await worker.deactivate()
    clearWorkerCaches()
    clearDagCaches()
    clearActiveChatsCaches()
  }
})

test('v0.5.7 paired-host discovery: falls back to `orca host list` when root `bot list` omits paired server, and isolates offline hosts', async () => {
  clearDagCaches()

  const runner = async (_bin: string, args: string[]) => {
    const { env, stripped } = parseEnvFlag(args)
    if (!env) {
      if (stripped === 'bot list') {
        return {
          stdout: JSON.stringify({
            ok: true,
            result: { bots: [], unreachable: [{ name: 'offline-box', on: 'offline-box' }] }
          }),
          stderr: ''
        }
      }
      if (stripped === 'host list') {
        return {
          stdout: JSON.stringify({
            ok: true,
            result: {
              hosts: [
                { kind: 'local', id: 'local', name: 'this machine', selector: '--host local' },
                { kind: 'paired', id: 'mini-1', name: 'egg的Mac mini', selector: '--environment mac-mini' },
                { kind: 'paired', id: 'off-1', name: 'offline-box', selector: '--environment offline-box' }
              ]
            }
          }),
          stderr: ''
        }
      }
    }
    if (env === 'mac-mini') {
      if (stripped === 'bot list') {
        return {
          stdout: JSON.stringify({
            ok: true,
            result: { bots: [{ id: 'b-1', name: 'dashboard', agent: 'antigravity' }] }
          }),
          stderr: ''
        }
      }
      if (
        stripped === 'bot item list --bot dashboard --limit 100' ||
        stripped === 'bot item list --bot dashboard --all --limit 100'
      ) {
        return {
          stdout: JSON.stringify({
            ok: true,
            result: {
              items: [{ uid: 'u-9', number: 9, owner: { name: 'dashboard' }, title: '看板指标监控', status: 'planned' }]
            }
          }),
          stderr: ''
        }
      }
      if (stripped === 'bot work list --bot dashboard') {
        return { stdout: JSON.stringify({ ok: true, result: { items: [] } }), stderr: '' }
      }
      if (stripped.startsWith('bot item show')) {
        return { stdout: JSON.stringify({ ok: true, result: { events: [] } }), stderr: '' }
      }
    }
    throw new Error(`Should not query unreachable or unknown env: ${args.join(' ')}`)
  }

  const res = await collectDagSnapshotWithWorkers({
    orcaBin: 'orca',
    env: process.env,
    runner,
    activeBotName: null,
    input: { botName: 'all', force: true }
  })

  assert.equal(res.dag.bots.length, 1)
  assert.equal(res.dag.bots[0].name, 'dashboard')
  assert.equal(res.dag.bots[0].environment, 'mac-mini')
  assert.equal(res.dag.nodes.length, 1)
  assert.equal(res.dag.nodes[0].number, 9)
  assert.ok(res.dag.note?.includes('offline-box'))
  assert.equal(res.dag.hosts?.length, 2)
  assert.equal(res.dag.hosts?.find((h) => h.id === 'offline-box')?.reachable, false)
  clearDagCaches()
})

test('v0.5.7 multi-host disambiguation: same-name bots across local + paired server disambiguate cleanly and support host filtering', async () => {
  clearDagCaches()

  const runner = async (_bin: string, args: string[]) => {
    const { env, stripped } = parseEnvFlag(args)
    if (!env) {
      if (stripped === 'bot list') {
        return {
          stdout: JSON.stringify({
            ok: true,
            result: {
              bots: [
                { id: 'local-egg', name: 'egg', agent: 'antigravity' },
                {
                  id: 'remote-egg',
                  name: 'egg',
                  agent: 'antigravity',
                  server: { name: 'egg的Mac mini', on: 'mac-mini' }
                }
              ],
              unreachable: []
            }
          }),
          stderr: ''
        }
      }
      if (stripped === 'host list') {
        return { stdout: JSON.stringify({ ok: true, result: { hosts: [] } }), stderr: '' }
      }
      if (
        stripped === 'bot item list --bot egg --limit 100' ||
        stripped === 'bot item list --bot egg --all --limit 100'
      ) {
        return {
          stdout: JSON.stringify({
            ok: true,
            result: {
              items: [{ uid: 'loc-1', number: 1, owner: { name: 'egg' }, title: 'Local task', status: 'planned' }]
            }
          }),
          stderr: ''
        }
      }
      if (stripped === 'bot work list --bot egg') {
        return { stdout: JSON.stringify({ ok: true, result: { items: [] } }), stderr: '' }
      }
      if (stripped.startsWith('bot item show')) {
        return { stdout: JSON.stringify({ ok: true, result: { events: [] } }), stderr: '' }
      }
    }
    if (env === 'mac-mini') {
      if (
        stripped === 'bot item list --bot egg --limit 100' ||
        stripped === 'bot item list --bot egg --all --limit 100'
      ) {
        return {
          stdout: JSON.stringify({
            ok: true,
            result: {
              items: [
                {
                  uid: 'rem-20',
                  number: 20,
                  owner: { name: 'egg' },
                  title: 'Mac mini task',
                  description: 'depends_on: item:1', // #1 is on local, NOT mac-mini -> must NOT create cross-host edge!
                  status: 'planned'
                }
              ]
            }
          }),
          stderr: ''
        }
      }
      if (stripped === 'bot work list --bot egg') {
        return { stdout: JSON.stringify({ ok: true, result: { items: [] } }), stderr: '' }
      }
      if (stripped.startsWith('bot item show')) {
        return { stdout: JSON.stringify({ ok: true, result: { events: [] } }), stderr: '' }
      }
    }
    return { stdout: JSON.stringify({ ok: false }), stderr: '' }
  }

  const allRes = await collectDagSnapshotWithWorkers({
    orcaBin: 'orca',
    env: process.env,
    runner,
    activeBotName: null,
    input: { botName: 'all', force: true }
  })
  assert.deepEqual(
    allRes.dag.bots.map((b) => b.name),
    ['egg', 'egg (egg的Mac mini)']
  )
  assert.equal(allRes.dag.edges.length, 0, 'must not create bogus cross-host dependency edge')
  assert.equal(allRes.dag.hosts?.length, 2)

  // Filter strictly to paired mac-mini host
  const remoteOnly = await collectDagSnapshotWithWorkers({
    orcaBin: 'orca',
    env: process.env,
    runner,
    activeBotName: null,
    input: { botName: 'all', environment: 'mac-mini', force: false }
  })
  assert.equal(remoteOnly.dag.selectedHost, 'mac-mini')
  assert.equal(remoteOnly.dag.bots.length, 1)
  assert.equal(remoteOnly.dag.bots[0].name, 'egg (egg的Mac mini)')
  assert.equal(remoteOnly.dag.nodes.length, 1)
  assert.equal(remoteOnly.dag.nodes[0].number, 20)
  // Global snapshot still keeps both hosts
  assert.equal(remoteOnly.globalDag.nodes.length, 2)

  // Verify withEnvironmentArgs helper ignores local & prevents duplicate --environment
  assert.deepEqual(withEnvironmentArgs(['bot', 'list', '--json'], 'local'), ['bot', 'list', '--json'])
  assert.deepEqual(withEnvironmentArgs(['bot', 'list', '--json'], 'mac-mini'), [
    'bot',
    'list',
    '--environment',
    'mac-mini',
    '--json'
  ])
  clearDagCaches()
})

test('v0.5.7 panel UI: hides host controls on single-local-host, renders paired-host pill on MacBook->Mac mini, and switches host on multi-host', async () => {
  const appJs = await readFile(join(process.cwd(), 'panel', 'app.js'), 'utf8')

  const runPanel = async (dagSnap: DagSnapshot) => {
    let html = ''
    const listeners = new Map<string, (ev: any) => any>()
    const requests: Array<{ name: string; input: any }> = []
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
          shell: { openExternal: async () => ({ opened: true }) },
          on: () => ({ dispose: () => {} }),
          plugin: {
            on: () => ({ dispose: () => {} }),
            request: async (name: string, input: any) => {
              requests.push({ name, input })
              if (name === 'dag.get') return dagSnap
              if (name === 'dag.openItem') return { ok: true, openedChat: true, openedWorkspace: true, message: 'ok' }
              return null
            }
          }
        }
      }
    }
    sandbox.globalThis = sandbox
    vm.runInNewContext(appJs, sandbox)
    await new Promise((r) => setTimeout(r, 25))
    return {
      getHtml: () => html,
      requests,
      triggerChange: async (action: string, value: string) => {
        const fn = listeners.get('change')
        assert.ok(fn)
        await fn!({ target: { getAttribute: (k: string) => (k === 'data-action' ? action : null), value } })
        await new Promise((r) => setTimeout(r, 20))
      }
    }
  }

  // Case A: Single local host -> ZERO host pill or host dropdown
  const localSnap = buildDagSnapshot({
    selectedBot: 'all',
    selectedHost: 'all',
    activeBotName: 'rsi-kaggle',
    hosts: [{ id: 'local', label: '本机', isRemote: false, reachable: true, botCount: 1 }],
    bots: [
      {
        name: 'rsi-kaggle',
        openCount: 1,
        doneCount: 0,
        workingCount: 1,
        activeWorkerCount: 1,
        finishedWorkerCount: 0,
        totalWorkerCount: 1
      }
    ],
    items: [{ number: 1, uid: 'u-1', owner: { name: 'rsi-kaggle' }, title: 'Local task', status: 'in_progress' }],
    workers: []
  })
  const localUi = await runPanel(localSnap)
  assert.ok(localUi.getHtml().includes('v0.10.0'))
  assert.ok(!localUi.getHtml().includes('host-source-pill'))
  assert.ok(!localUi.getHtml().includes('dag-select-host'))

  // Case B: MacBook (0 local bots) viewing paired Mac mini -> crisp host-source-pill rendered
  const remoteOnlySnap = buildDagSnapshot({
    selectedBot: 'all',
    selectedHost: 'all',
    activeBotName: 'rsi-kaggle',
    hosts: [{ id: 'mac-mini', label: 'egg的Mac mini', isRemote: true, reachable: true, botCount: 1 }],
    bots: [
      {
        name: 'rsi-kaggle',
        environment: 'mac-mini',
        hostLabel: 'egg的Mac mini',
        openCount: 1,
        doneCount: 0,
        workingCount: 1,
        activeWorkerCount: 1,
        finishedWorkerCount: 0,
        totalWorkerCount: 1
      }
    ],
    items: [
      {
        number: 153,
        uid: 'u-153',
        owner: { name: 'rsi-kaggle' },
        _environment: 'mac-mini',
        _hostLabel: 'egg的Mac mini',
        title: 'MacBook 配对看板修复',
        status: 'in_progress',
        links: [{ kind: 'url', ref: 'https://linear.app/egguo/issue/EGG-12/paired' }]
      }
    ],
    workers: []
  })
  const remoteUi = await runPanel(remoteOnlySnap)
  assert.ok(remoteUi.getHtml().includes('host-source-pill'))
  assert.ok(remoteUi.getHtml().includes('🔗 egg的Mac mini'))
  assert.ok(remoteUi.getHtml().includes('EGG-12'))

  // Case C: Multi-host (local + Mac mini) -> host-select dropdown rendered and triggers dag.get with environment
  const multiSnap = buildDagSnapshot({
    selectedBot: 'all',
    selectedHost: 'all',
    activeBotName: 'rsi-kaggle',
    hosts: [
      { id: 'local', label: '本机', isRemote: false, reachable: true, botCount: 1 },
      { id: 'mac-mini', label: 'egg的Mac mini', isRemote: true, reachable: true, botCount: 1 }
    ],
    bots: [
      {
        name: 'local-bot',
        openCount: 0,
        doneCount: 0,
        workingCount: 0,
        activeWorkerCount: 0,
        finishedWorkerCount: 0,
        totalWorkerCount: 0
      },
      {
        name: 'rsi-kaggle',
        environment: 'mac-mini',
        hostLabel: 'egg的Mac mini',
        openCount: 1,
        doneCount: 0,
        workingCount: 1,
        activeWorkerCount: 1,
        finishedWorkerCount: 0,
        totalWorkerCount: 1
      }
    ],
    items: [
      {
        number: 153,
        uid: 'u-153',
        owner: { name: 'rsi-kaggle' },
        _environment: 'mac-mini',
        _hostLabel: 'egg的Mac mini',
        title: 'MacBook 配对看板修复',
        status: 'in_progress'
      }
    ],
    workers: []
  })
  const multiUi = await runPanel(multiSnap)
  assert.ok(multiUi.getHtml().includes('dag-select-host'))
  assert.ok(multiUi.getHtml().includes('全部主机 (2)'))
  await multiUi.triggerChange('dag-select-host', 'mac-mini')
  assert.ok(
    multiUi.requests.some((r) => r.name === 'dag.get' && r.input?.environment === 'mac-mini'),
    'selecting paired host sends environment to dag.get'
  )
})
