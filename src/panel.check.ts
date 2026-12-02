import { defineCheck } from 'orca/testing'
import type { BoardSnapshot } from './protocol'

const now = 1700000500000

const checkSnapshot: BoardSnapshot = {
  bots: [
    {
      name: 'dashboard',
      workspaceId: 'folder:bot-dashboard',
      path: '/tmp/.orca/bots/dashboard',
      hostId: 'local',
      status: 'working',
      lastActivityAt: now,
      projects: [
        {
          id: 'repo::/tmp/bot-projects-board',
          name: 'skipjack',
          repo: 'bot-projects-board',
          branch: 'main',
          path: '/tmp/bot-projects-board',
          hostId: 'local',
          kind: 'worktree',
          status: 'working',
          unread: false,
          lastActivityAt: now,
          sessions: []
        }
      ],
      homeSessions: [],
      sessionStats: {
        total: 0,
        working: 0,
        subagents: 0,
        orca: 0,
        external: 0,
        byBucket: { agy: 0, claude: 0, codex: 0, other: 0 },
        byCategory: {}
      },
      config: null
    },
    {
      name: 'rsi-kaggle',
      workspaceId: 'folder:bot-rsi',
      path: '/tmp/.orca/bots/rsi-kaggle',
      hostId: 'local',
      status: 'active',
      lastActivityAt: now - 10_000,
      projects: [
        {
          id: 'repo::/tmp/kaggle-auto',
          name: 'kaggle-auto',
          repo: 'kaggle-auto',
          branch: 'main',
          path: '/tmp/kaggle-auto',
          hostId: 'local',
          kind: 'worktree',
          status: 'active',
          unread: false,
          lastActivityAt: now - 10_000,
          sessions: []
        }
      ],
      homeSessions: [],
      sessionStats: {
        total: 0,
        working: 0,
        subagents: 0,
        orca: 0,
        external: 0,
        byBucket: { agy: 0, claude: 0, codex: 0, other: 0 },
        byCategory: {}
      },
      config: null
    }
  ],
  unassigned: [
    {
      id: 'repo::/tmp/loose-repo',
      name: 'loose-repo',
      repo: 'loose-repo',
      branch: 'main',
      path: '/tmp/loose-repo',
      hostId: 'local',
      kind: 'worktree',
      status: 'inactive',
      unread: false,
      lastActivityAt: now - 50_000,
      sessions: []
    }
  ],
  sessions: [],
  sessionStats: {
    total: 0,
    working: 0,
    subagents: 0,
    orca: 0,
    external: 0,
    byBucket: { agy: 0, claude: 0, codex: 0, other: 0 },
    byCategory: {}
  },
  categories: [
    { id: 'dev', label: '开发实现', tone: 'accent', builtin: true },
    { id: 'debug', label: '排查修复', tone: 'danger', builtin: true },
    { id: 'inbox', label: '待接管', tone: 'warning', builtin: true }
  ],
  externalDiscoveryEnabled: true,
  externalSessionCount: 0,
  activeBotName: 'dashboard',
  focusedWorkspaceId: 'folder:bot-dashboard',
  showUnassigned: true,
  source: 'cli+host',
  note: null,
  updatedAt: now
}

export default defineCheck({
  fresh: {},
  currentBot: {
    requests: { 'board.get': () => checkSnapshot },
    persisted: { plugin: { tab: 'current', manualBot: 'dashboard' } }
  },
  allBotsWithTakeover: {
    requests: { 'board.get': () => checkSnapshot },
    persisted: { plugin: { tab: 'all', manualBot: 'dashboard' } }
  },
  sessionsView: {
    requests: { 'board.get': () => checkSnapshot },
    persisted: { plugin: { tab: 'sessions', manualBot: 'dashboard' } }
  }
})
