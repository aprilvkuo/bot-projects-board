import { assert, test } from 'orca/testing'
import activate, {
  buildSnapshotFromCliRows,
  buildSnapshotFromHostOnly,
  normalizeAgentBucket,
  normalizeSessionState,
  parseAgentRows,
  sanitizeBotConfig
} from './worker'

test('groups worktrees under owning bot and resolves activeBotName from child worktree', () => {
  const cfg = sanitizeBotConfig({
    title: 'RSI Kaggle 看板',
    metrics: [{ label: '主项目', value: 'kaggle-auto', tone: 'accent' }]
  })
  assert.ok(cfg)

  const snap = buildSnapshotFromCliRows(
    [
      {
        displayName: 'rsi-kaggle',
        workspaceKind: 'folder-workspace',
        worktreeId: 'folder:bot-rsi',
        repo: 'Bots',
        bot: 'rsi-kaggle',
        botHome: true,
        status: 'working',
        hostId: 'local'
      },
      {
        displayName: 'kaggle-auto',
        workspaceKind: 'git',
        worktreeId: 'repo::/work/kaggle-auto',
        repo: 'kaggle-auto',
        branch: 'refs/heads/aprilvkuo/kaggle-auto',
        bot: 'rsi-kaggle',
        botHome: null,
        status: 'inactive',
        hostId: 'local'
      }
    ],
    new Map(),
    true,
    { workspaceId: 'repo::/work/kaggle-auto', displayName: 'kaggle-auto' },
    { 'rsi-kaggle': cfg! }
  )

  assert.equal(snap.activeBotName, 'rsi-kaggle')
  assert.equal(snap.bots[0].config?.title, 'RSI Kaggle 看板')
  assert.equal(snap.bots[0].projects.length, 1)
  assert.equal(snap.bots[0].sessionStats.total, 0)
  assert.deepEqual(snap.sessions, [])
})

test('parses antigravity, claude, codex, other agents and nested children subagents recursively', () => {
  assert.equal(normalizeAgentBucket('antigravity'), 'agy')
  assert.equal(normalizeAgentBucket('agy'), 'agy')
  assert.equal(normalizeAgentBucket('claude'), 'claude')
  assert.equal(normalizeAgentBucket('claude-code'), 'claude')
  assert.equal(normalizeAgentBucket('codex'), 'codex')
  assert.equal(normalizeAgentBucket('pi'), 'other')
  assert.equal(normalizeSessionState('blocked'), 'permission')
  assert.equal(normalizeSessionState('running'), 'working')

  const sessions = parseAgentRows(
    [
      {
        paneKey: 'pane-agy-1',
        address: 'orca_session_id:aaaa1111-2222-3333-4444-555566667777',
        orcaSessionId: 'aaaa1111-2222-3333-4444-555566667777',
        parentPaneKey: null,
        agentType: 'antigravity',
        state: 'working',
        taskTitle: 'Upgrade sessions view',
        prompt: 'Add sessions analysis tab',
        lastAssistantMessage: 'Working on protocol and worker parsing',
        toolName: 'run_command',
        interrupted: false,
        stateStartedAt: 1700000100000,
        updatedAt: 1700000200000,
        children: [
          {
            paneKey: 'pane-child-claude',
            address: 'orca_session_id:bbbb1111-2222-3333-4444-555566667777',
            orcaSessionId: 'bbbb1111-2222-3333-4444-555566667777',
            parentPaneKey: 'pane-agy-1',
            agentType: 'claude',
            state: 'done',
            displayName: 'Claude Researcher',
            prompt: 'Inspect SDK types',
            updatedAt: 1700000150000,
            children: [
              {
                paneKey: 'pane-grandchild-codex',
                agentType: 'codex',
                state: 'working',
                prompt: 'Verify schema extraction quickly',
                updatedAt: 1700000160000
              }
            ]
          }
        ]
      },
      {
        paneKey: 'pane-codex-2',
        agentType: 'codex',
        state: 'done',
        prompt: 'Fix unit tests for worker',
        interrupted: true,
        updatedAt: 1700000050000
      }
    ],
    {
      botName: '系统看板',
      worktreeId: 'wt-1',
      worktreeName: 'sessions-view',
      repo: 'bot-projects-board',
      branch: 'aprilvkuo/sessions-view',
      path: '/work/bot-projects-board/sessions-view',
      isBotHome: false
    }
  )

  assert.equal(sessions.length, 2)
  // Sorted by updatedAt desc
  const first = sessions[0]
  assert.equal(first.id, 'aaaa1111-2222-3333-4444-555566667777')
  assert.equal(first.agentBucket, 'agy')
  assert.equal(first.agentLabel, 'agy')
  assert.equal(first.title, 'Upgrade sessions view')
  assert.equal(first.toolName, 'run_command')
  assert.equal(first.subagentCount, 2)
  assert.equal(first.children.length, 1)
  assert.equal(first.children[0].agentBucket, 'claude')
  assert.equal(first.children[0].subagentCount, 1)
  assert.equal(first.children[0].children[0].agentBucket, 'codex')
  assert.equal(first.children[0].children[0].botName, '系统看板')
  assert.equal(first.children[0].children[0].repo, 'bot-projects-board')

  const second = sessions[1]
  assert.equal(second.id, 'pane-codex-2')
  assert.equal(second.agentBucket, 'codex')
  assert.equal(second.interrupted, true)
  assert.equal(second.title, 'Fix unit tests for worker')
})

test('aggregates homeSessions, mounted project sessions, unassigned sessions, and sessionStats', () => {
  const snap = buildSnapshotFromCliRows(
    [
      {
        displayName: '系统看板',
        workspaceKind: 'folder-workspace',
        worktreeId: 'folder:bot-sys',
        repo: 'Bots',
        path: '/home/user/.orca/bots/bot',
        bot: '系统看板',
        botHome: true,
        status: 'active',
        hostId: 'local',
        agents: [
          {
            orcaSessionId: 'home-agy-1',
            paneKey: 'pane-home-1',
            agentType: 'antigravity',
            state: 'done',
            conversationName: '系统看板',
            prompt: '帮我开发插件',
            updatedAt: 1700000300000
          }
        ]
      },
      {
        displayName: 'sessions-view',
        workspaceKind: 'git',
        worktreeId: 'repo::/work/sessions-view',
        repo: 'bot-projects-board',
        path: '/work/sessions-view',
        branch: 'refs/heads/aprilvkuo/sessions-view',
        bot: '系统看板',
        botHome: false,
        status: 'working',
        hostId: 'local',
        agents: [
          {
            orcaSessionId: 'proj-claude-1',
            paneKey: 'pane-proj-1',
            agentType: 'claude',
            state: 'working',
            taskTitle: 'Implement panel UI',
            toolName: 'edit_file',
            updatedAt: 1700000500000,
            children: [
              {
                orcaSessionId: 'sub-codex-1',
                agentType: 'codex',
                state: 'done',
                prompt: 'Check types',
                updatedAt: 1700000450000
              }
            ]
          },
          {
            orcaSessionId: 'proj-codex-2',
            paneKey: 'pane-proj-2',
            agentType: 'codex',
            state: 'permission',
            prompt: 'Run npm build',
            updatedAt: 1700000400000
          }
        ]
      },
      {
        displayName: 'standalone-wt',
        workspaceKind: 'git',
        worktreeId: 'repo::/work/standalone',
        repo: 'misc-repo',
        path: '/work/standalone',
        branch: 'main',
        bot: null,
        botHome: false,
        status: 'inactive',
        hostId: 'local',
        agents: [
          {
            orcaSessionId: 'unassigned-pi-1',
            agentType: 'pi',
            state: 'idle',
            prompt: 'Quick check',
            updatedAt: 1700000100000
          }
        ]
      }
    ],
    new Map(),
    true,
    { workspaceId: 'folder:bot-sys', displayName: '系统看板' }
  )

  assert.equal(snap.bots.length, 1)
  const bot = snap.bots[0]
  assert.equal(bot.homeSessions.length, 1)
  assert.equal(bot.homeSessions[0].isBotHome, true)
  assert.equal(bot.projects.length, 1)
  assert.equal(bot.projects[0].sessions.length, 2)
  assert.equal(bot.sessionStats.total, 3)
  assert.equal(bot.sessionStats.working, 2)
  assert.equal(bot.sessionStats.subagents, 1)
  assert.deepEqual(bot.sessionStats.byBucket, { agy: 1, claude: 1, codex: 1, other: 0 })

  assert.equal(snap.unassigned.length, 1)
  assert.equal(snap.unassigned[0].sessions.length, 1)
  assert.equal(snap.unassigned[0].sessions[0].botName, null)

  // Flattened snapshot sessions sorted by updatedAt desc
  assert.equal(snap.sessions.length, 4)
  assert.deepEqual(
    snap.sessions.map((s) => s.id),
    ['proj-claude-1', 'proj-codex-2', 'home-agy-1', 'unassigned-pi-1']
  )
  assert.deepEqual(snap.sessionStats.byBucket, { agy: 1, claude: 1, codex: 1, other: 1 })
})

test('preserves graceful host-only fallback with empty sessions and stats', () => {
  const snap = buildSnapshotFromHostOnly(
    [
      {
        id: 'folder:bot-rsi',
        kind: 'folder',
        name: 'rsi-kaggle',
        project: 'Bots',
        path: '/home/user/.orca/bots/rsi-kaggle',
        branch: null,
        hostId: 'local',
        status: { state: 'active', unread: false, lastActivityAt: 1700000000000 }
      },
      {
        id: 'wt-1',
        kind: 'worktree',
        name: 'kaggle-auto',
        project: 'kaggle-auto',
        path: '/work/kaggle-auto',
        branch: 'refs/heads/main',
        hostId: 'local'
      }
    ],
    true,
    { workspaceId: 'folder:bot-rsi', displayName: 'rsi-kaggle' },
    {},
    'CLI unavailable'
  )

  assert.equal(snap.source, 'host-only')
  assert.equal(snap.activeBotName, 'rsi-kaggle')
  assert.equal(snap.bots.length, 1)
  assert.deepEqual(snap.bots[0].homeSessions, [])
  assert.equal(snap.bots[0].sessionStats.total, 0)
  assert.equal(snap.unassigned.length, 1)
  assert.deepEqual(snap.unassigned[0].sessions, [])
  assert.deepEqual(snap.sessions, [])
  assert.equal(snap.sessionStats.total, 0)
  assert.equal(snap.note, 'CLI unavailable')
})

test('focusSession uses terminal.focus when available and falls back to workspace.open', async () => {
  const handlers = new Map<string, (input: any) => Promise<any>>()
  const calls: { method: string; params: any }[] = []
  let focusReturns = true

  const fakeApi: any = {
    panels: {
      handle(name: string, fn: (input: any) => Promise<any>) {
        handlers.set(name, fn)
      },
      post() {}
    },
    host: {
      has(method: string) {
        return method === 'terminal.focus'
      },
      async call(method: string, params: any) {
        calls.push({ method, params })
        if (method === 'terminal.focus') return { focused: focusReturns }
        return { opened: true }
      }
    },
    events: { on() {} },
    settings: { async get() { return '' }, onDidChange() {} }
  }

  activate(fakeApi)
  const focusHandler = handlers.get('board.focusSession')
  assert.ok(focusHandler)

  // Case 1: terminal.focus succeeds
  const res1 = await focusHandler!({ workspaceId: 'wt-1', paneKey: 'pane-1' })
  assert.deepEqual(res1, { ok: true, focusedTerminal: true })
  assert.deepEqual(calls, [{ method: 'terminal.focus', params: { terminalId: 'pane-1' } }])

  // Case 2: terminal.focus returns focused: false -> falls back to workspace.open
  calls.length = 0
  focusReturns = false
  const res2 = await focusHandler!({ workspaceId: 'wt-1', paneKey: 'pane-2' })
  assert.deepEqual(res2, { ok: true, focusedTerminal: false })
  assert.deepEqual(calls, [
    { method: 'terminal.focus', params: { terminalId: 'pane-2' } },
    { method: 'workspace.open', params: { workspaceId: 'wt-1' } }
  ])
})

