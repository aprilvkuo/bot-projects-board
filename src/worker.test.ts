import { assert, test } from 'orca/testing'
import { buildSnapshotFromCliRows, sanitizeBotConfig } from './worker'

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
})
