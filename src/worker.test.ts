import { assert, test } from 'orca/testing'
import { buildSnapshotFromCliRows } from './worker'

test('groups worktrees under their owning bot and leaves others unassigned', () => {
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
      },
      {
        displayName: 'main',
        workspaceKind: 'git',
        worktreeId: 'repo::/work/main',
        repo: 'kaggle-auto',
        branch: 'refs/heads/main',
        bot: null,
        botHome: null,
        status: 'active',
        hostId: 'local'
      }
    ],
    new Map(),
    true
  )

  assert.equal(snap.bots.length, 1)
  assert.equal(snap.bots[0].name, 'rsi-kaggle')
  assert.equal(snap.bots[0].projects.length, 1)
  assert.equal(snap.bots[0].projects[0].name, 'kaggle-auto')
  assert.equal(snap.bots[0].projects[0].branch, 'aprilvkuo/kaggle-auto')
  assert.equal(snap.unassigned.length, 1)
  assert.equal(snap.unassigned[0].name, 'main')
})
