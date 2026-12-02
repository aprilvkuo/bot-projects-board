import { assert, mockHost, mount, test } from 'orca/testing'
import * as panel from './panel'
import type { BoardSnapshot } from './protocol'

const sampleSnapshot: BoardSnapshot = {
  bots: [
    {
      name: 'rsi-kaggle',
      workspaceId: 'folder:bot-rsi',
      path: '/tmp/.orca/bots/rsi-kaggle',
      hostId: 'local',
      status: 'working',
      lastActivityAt: Date.now(),
      projects: [
        {
          id: 'repo::/tmp/kaggle-auto',
          name: 'kaggle-auto',
          repo: 'kaggle-auto',
          branch: 'aprilvkuo/kaggle-auto',
          path: '/tmp/kaggle-auto',
          hostId: 'local',
          kind: 'worktree',
          status: 'active',
          unread: false,
          lastActivityAt: Date.now()
        }
      ],
      config: {
        title: 'RSI Kaggle 看板',
        subtitle: 'Kaggle 竞赛自动化',
        metrics: [{ label: '主项目', value: 'kaggle-auto', tone: 'accent' }]
      }
    }
  ],
  unassigned: [],
  activeBotName: 'rsi-kaggle',
  focusedWorkspaceId: 'folder:bot-rsi',
  showUnassigned: true,
  source: 'cli+host',
  note: null,
  updatedAt: Date.now()
}

test('auto-follows active bot and renders custom title and projects', async () => {
  const opened: string[] = []
  const host = mockHost({
    requests: {
      'board.get': () => sampleSnapshot,
      'board.open': ({ workspaceId }) => {
        opened.push(workspaceId)
        return { ok: true }
      }
    }
  })

  const view = await mount(panel, { host })
  assert.ok(view.find({ text: 'RSI Kaggle 看板' }))
  assert.ok(view.find({ text: 'kaggle-auto' }))

  await view.press({ text: 'kaggle-auto' })
  assert.deepEqual(opened, ['repo::/tmp/kaggle-auto'])
  assert.deepEqual(view.errors, [])
  assert.deepEqual(view.refusals, [])
  await view.unmount()
})
