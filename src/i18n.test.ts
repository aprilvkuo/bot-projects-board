import { createRequire } from 'node:module'
import { assert, mockHost, mountWorker, test } from 'orca/testing'
import { localizeStatusBarPayload, normalizeUiLanguage } from './i18n'
import { buildDegradedStatusBarPayload, OPEN_PANEL_COMMAND_ID, STATUS_BAR_ITEM_ID, type StatusBarPayload } from './status-bar'
import activate, { clearWorkerCaches, deactivate } from './worker'
import { clearDagCaches } from './dag-collector'

const load = createRequire(import.meta.url)
const { compile, translate } = load('../panel/i18n/translate.js')
const table = compile(load('../panel/i18n/en.js'))
const tr = (s: string) => translate(table, s)

test('i18n: language setting defaults to zh-CN and only "en" switches', () => {
  assert.equal(normalizeUiLanguage(undefined), 'zh-CN')
  assert.equal(normalizeUiLanguage('zh-CN'), 'zh-CN')
  assert.equal(normalizeUiLanguage('fr'), 'zh-CN')
  assert.equal(normalizeUiLanguage('en'), 'en')
})

test('i18n: panel translator maps exact strings, typed patterns and composites', () => {
  assert.equal(tr('运行中'), 'Running')
  assert.equal(tr('🔒 3 阻塞'), '🔒 3 blocked')
  assert.equal(tr('更新于 5m前 · 15s 同步'), 'Updated 5m ago · 15s sync')
  assert.equal(tr('已复制所选答复 · 已跳转至 Bot「rsi」'), 'Copied the selected reply · Jumped to bot "rsi"')
  assert.equal(tr('💬 运行中对话 '), '💬 Running chats ')
  assert.equal(tr('\n    待拍板\n  '), '\n    Needs you\n  ')
})

test('i18n: user data is never translated and output is idempotent', () => {
  assert.equal(tr('修复登录前的崩溃'), null)
  assert.equal(tr('等 用户反馈'), null)
  assert.equal(tr('Fix flaky PR #12'), null)
  assert.equal(tr('Bot「运营小助手」当前暂无运行中的对话窗口'), 'Bot "运营小助手" has no running chats')
  assert.equal(tr(tr('🔒 3 阻塞') as string), null)
})

test('i18n: zh-CN leaves status bar payloads untouched (same object)', () => {
  const payload = buildDegradedStatusBarPayload('boom', true)
  assert.equal(localizeStatusBarPayload(payload, 'zh-CN'), payload)
})

test('i18n: en translates status bar text and tooltip within Orca limits', () => {
  const payload: StatusBarPayload = {
    id: STATUS_BAR_ITEM_ID,
    text: '并发 3 (1W+2对话) · 卡点 1 待拍板',
    icon: 'warning',
    tone: 'danger',
    tooltip: '🟡 待拍板(1): #12 修复登录(等#3,#4+)\n⏰ 定时等待(1): #9(今晚 21:15)\n点击打开机器人任务拓扑工坊',
    visible: true
  }
  const en = localizeStatusBarPayload(payload, 'en')
  assert.equal(en.text, 'Conc 3 (1W+2 chat) · 1 need you')
  assert.equal(
    en.tooltip,
    '🟡 Needs you (1): #12 修复登录 (waits #3,#4+)\n⏰ Scheduled (1): #9 (Tonight 21:15)\nClick to open Bot Projects Board'
  )
  const degraded = localizeStatusBarPayload(buildDegradedStatusBarPayload('boom', true), 'en')
  assert.equal(degraded.text, 'Bot Board · sync error')
  assert.ok(degraded.tooltip.startsWith('Bot Board status sync failed: boom'))
  const long = localizeStatusBarPayload({ ...payload, tooltip: `${payload.tooltip}\n${'全部空闲\n'.repeat(80)}` }, 'en')
  assert.ok(long.tooltip.length <= 256)
})

test('i18n: worker pushes an English status bar when language=en', async () => {
  clearWorkerCaches()
  clearDagCaches()
  const host = mockHost({
    settings: { statusBar: false, language: 'en' },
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
          cliRunner: async () => ({ stdout: JSON.stringify({ ok: true, result: { bots: [] } }), stderr: '' }),
          statusBarInitialDelayMs: 0,
          statusBarPollMs: 60_000
        }),
      deactivate
    },
    { host, commands: [OPEN_PANEL_COMMAND_ID] }
  )
  await new Promise((r) => setTimeout(r, 40))
  const updates = host.callsOf('statusBar.update') as Array<{ text: string; tooltip: string }>
  assert.ok(updates.length >= 1)
  assert.equal(updates[updates.length - 1].text, 'Bot Board')
  assert.equal(updates[updates.length - 1].tooltip, 'Bot Board status bar is turned off in settings')
  await worker.deactivate()
})
