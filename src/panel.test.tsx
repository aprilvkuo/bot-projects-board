import { assert, mockHost, mount, test } from 'orca/testing'
import * as panel from './panel'
import type { BoardSnapshot } from './protocol'

const sampleSnapshot: BoardSnapshot = {
  bots: [
    {
      name: 'rsi-kaggle',
      workspaceId: 'folder:bot-rsi',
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
      ]
    }
  ],
  unassigned: [],
  showUnassigned: true,
  source: 'cli+host',
  note: null,
  updatedAt: Date.now()
}

test('renders bots and attached projects and opens workspace on click', async () => {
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
  assert.ok(view.find({ text: 'Bot 项目看板' }))
  assert.ok(view.find({ text: 'kaggle-auto' }))

  await view.press({ text: 'kaggle-auto' })
  assert.deepEqual(opened, ['repo::/tmp/kaggle-auto'])
  assert.deepEqual(view.errors, [])
  assert.deepEqual(view.refusals, [])
  await view.unmount()
})
