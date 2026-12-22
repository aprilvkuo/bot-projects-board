import { readFile } from 'node:fs/promises'
import path from 'node:path'
import vm from 'node:vm'
import { assert, mockHost, mountWorker, test } from 'orca/testing'
import { clearDagCaches, type DagCliRunner } from './dag-collector'
import activate, { clearWorkerCaches, deactivate } from './worker'

function createPanelHarness(opts: {
  snap: any
  boardSnap?: any
  initialSettings?: Record<string, any>
  initialLocalStorage?: Record<string, string>
  lightTheme?: boolean
  probeImageOk?: boolean
}) {
  const listeners = new Map<string, (ev: any) => any>()
  const docClassSet = new Set<string>(opts.lightTheme ? ['light'] : [])
  const docDataset: Record<string, string> = {}
  const cssVars = new Map<string, string>()
  const storageMap = new Map<string, string>(Object.entries(opts.initialLocalStorage ?? {}))
  const settingsMap = new Map<string, any>(Object.entries(opts.initialSettings ?? {}))
  const settingsWrites: Array<{ key: string; value: any }> = []
  const settingsListeners: Array<(change: { key: string }) => void> = []
  const pluginEvents = new Map<string, Array<(payload: any) => void>>()
  const frameEvents = new Map<string, Array<(payload: any) => void>>()
  const requests: Array<{ name: string; input: any }> = []
  const copiedTexts: string[] = []
  const scrolledSelectors: string[] = []
  const readouts = new Map<string, { textContent: string }>([
    ['opacity', { textContent: '' }],
    ['blur', { textContent: '' }]
  ])

  let html = ''
  const rootEl = {
    get innerHTML() {
      return html
    },
    set innerHTML(val: string) {
      html = String(val)
    },
    addEventListener(type: string, fn: (ev: any) => any) {
      listeners.set(type, fn)
    },
    removeEventListener(type: string) {
      listeners.delete(type)
    },
    querySelector: () => null
  }

  const makeTarget = (attrs: Record<string, string>, extra: Record<string, any> = {}) => {
    const el: any = {
      ...extra,
      getAttribute: (k: string) => (k in attrs ? attrs[k] : null),
      closest: (sel: string) => {
        if (sel === '[data-action]' && 'data-action' in attrs) return el
        if (sel === '[data-appearance-popover]' && attrs['data-in-popover'] === '1') return el
        if (sel === '[data-action="toggle-appearance"]' && attrs['data-action'] === 'toggle-appearance') {
          return el
        }
        return null
      }
    }
    return el
  }

  class MockImage {
    onload: (() => void) | null = null
    onerror: (() => void) | null = null
    naturalWidth = 1280
    naturalHeight = 720
    set src(_v: string) {
      setTimeout(() => {
        if (opts.probeImageOk === false) this.onerror?.()
        else this.onload?.()
      }, 2)
    }
  }

  class MockFileReader {
    result: string | null = null
    onload: (() => void) | null = null
    onerror: (() => void) | null = null
    readAsDataURL(file: any) {
      setTimeout(() => {
        if (file && typeof file._dataUrl === 'string') {
          this.result = file._dataUrl
          this.onload?.()
        } else {
          this.onerror?.()
        }
      }, 2)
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
    Image: MockImage,
    FileReader: MockFileReader,
    localStorage: {
      getItem: (k: string) => (storageMap.has(k) ? storageMap.get(k)! : null),
      setItem: (k: string, v: string) => {
        storageMap.set(k, String(v))
      }
    },
    navigator: {
      clipboard: {
        writeText: async (txt: string) => {
          copiedTexts.push(txt)
        }
      }
    },
    document: {
      hidden: false,
      documentElement: {
        dataset: docDataset,
        classList: {
          contains: (c: string) => docClassSet.has(c),
          toggle: (c: string, force?: boolean) => {
            if (force === undefined) {
              if (docClassSet.has(c)) docClassSet.delete(c)
              else docClassSet.add(c)
            } else if (force) {
              docClassSet.add(c)
            } else {
              docClassSet.delete(c)
            }
          }
        },
        style: {
          setProperty: (k: string, v: string) => {
            cssVars.set(k, v)
          }
        }
      },
      getElementById: (id: string) => (id === 'app' ? rootEl : null),
      querySelector: (sel: string) => {
        if (sel === '[data-appearance-readout="opacity"]') return readouts.get('opacity')
        if (sel === '[data-appearance-readout="blur"]') return readouts.get('blur')
        if (sel === '.detail-drawer' || sel === '.board-needs-panel') {
          return {
            scrollIntoView: () => {
              scrolledSelectors.push(sel)
            }
          }
        }
        return null
      },
      addEventListener: () => {},
      removeEventListener: () => {}
    },
    window: {
      innerWidth: 980,
      addEventListener: () => {},
      removeEventListener: () => {},
      orca: {
        shell: { openExternal: async () => {} },
        settings: {
          get: async () => Object.fromEntries(settingsMap.entries()),
          set: async (key: string, value: any) => {
            settingsMap.set(key, value)
            settingsWrites.push({ key, value })
          },
          onDidChange: (cb: (change: { key: string }) => void) => {
            settingsListeners.push(cb)
            return { dispose: () => {} }
          }
        },
        plugin: {
          request: async (name: string, input?: any) => {
            requests.push({ name, input })
            if (name === 'dag.get') return { ...opts.snap, updatedAt: Date.now() }
            if (name === 'board.get') return opts.boardSnap ?? { bots: [], unassigned: [], sessions: [], needsYouItems: [], updatedAt: Date.now() }
            if (name === 'dag.openItem') {
              return { ok: true, openedChat: true, openedWorkspace: true, message: `已跳转至 ${input?.botName} #${input?.itemNumber ?? ''}` }
            }
            return { ok: true }
          },
          on: (event: string, cb: (payload: any) => void) => {
            const arr = pluginEvents.get(event) ?? []
            arr.push(cb)
            pluginEvents.set(event, arr)
            return { dispose: () => {} }
          }
        },
        on: (event: string, cb: (payload: any) => void) => {
          const arr = frameEvents.get(event) ?? []
          arr.push(cb)
          frameEvents.set(event, arr)
          return { dispose: () => {} }
        }
      }
    }
  }
  sandbox.window.window = sandbox.window
  sandbox.window.document = sandbox.document
  sandbox.window.navigator = sandbox.navigator
  sandbox.window.localStorage = sandbox.localStorage

  return {
    sandbox,
    getHtml: () => html,
    docClassSet,
    docDataset,
    cssVars,
    storageMap,
    settingsMap,
    settingsWrites,
    requests,
    copiedTexts,
    scrolledSelectors,
    readouts,
    async click(attrs: Record<string, string>) {
      const fn = listeners.get('click')!
      await fn({
        target: makeTarget(attrs),
        stopPropagation: () => {},
        preventDefault: () => {}
      })
      await new Promise((r) => setTimeout(r, 15))
    },
    async input(attrs: Record<string, string>, value: string, type = 'input', extra: Record<string, any> = {}) {
      const fn = listeners.get(type)!
      await fn({
        type,
        target: makeTarget(attrs, { value, ...extra })
      })
      await new Promise((r) => setTimeout(r, 15))
    },
    emitSettingChange(key: string) {
      for (const cb of settingsListeners) cb({ key })
    },
    emitPluginEvent(event: string, payload: any) {
      for (const cb of pluginEvents.get(event) ?? []) cb(payload)
    },
    emitTheme(scheme: 'light' | 'dark') {
      if (scheme === 'light') docClassSet.add('light')
      else docClassSet.delete('light')
      for (const cb of frameEvents.get('theme') ?? []) cb({ colorScheme: scheme })
    }
  }
}

test('v0.6.0 wallpaper & glassmorphism: presets, off mode, custom URL/upload, sliders, reset, Orca Settings persistence, and dark/light CSS', async () => {
  const [htmlIndex, css, appJs] = await Promise.all([
    readFile(path.resolve('panel/index.html'), 'utf8'),
    readFile(path.resolve('panel/styles.css'), 'utf8'),
    readFile(path.resolve('panel/app.js'), 'utf8')
  ])

  // Static checks: backdrop root outside #app, zero external URLs in CSS, all 6 presets in both dark & light
  assert.ok(htmlIndex.includes('id="wallpaper-root"'))
  assert.ok(htmlIndex.includes('class="wallpaper-image-layer"'))
  assert.ok(!/url\(\s*['"]?https?:\/\//i.test(css), 'CSS presets must be 100% offline with zero external URLs')
  for (const preset of ['aurora', 'abyss-grid', 'warm-paper', 'stardust', 'topo-geo', 'cyber-prism']) {
    assert.ok(css.includes(`html[data-wallpaper='${preset}']`), `dark preset ${preset} CSS missing`)
    assert.ok(css.includes(`html.light[data-wallpaper='${preset}']`), `light preset ${preset} CSS missing`)
  }
  assert.ok(css.includes('html.has-wallpaper'))
  assert.ok(css.includes('html.light.has-wallpaper'))
  assert.ok(css.includes('backdrop-filter: blur('))

  const baseSnap = {
    selectedBot: 'all',
    activeBotName: 'dashboard',
    bots: [{ name: 'dashboard', openCount: 1, doneCount: 0, workingCount: 0, needsYouCount: 0, activeWorkerCount: 0, finishedWorkerCount: 0, totalWorkerCount: 0 }],
    nodes: [],
    edges: [],
    stats: { totalOpen: 0, working: 0, ready: 0, blocked: 0, needsYou: 0, waiting: 0, done: 0, activeWorkers: 0, finishedWorkers: 0, totalWorkers: 0, edgeCount: 0 },
    note: null,
    updatedAt: Date.now()
  }

  const ui = createPanelHarness({ snap: baseSnap, probeImageOk: true })
  vm.runInNewContext(appJs, ui.sandbox)
  await new Promise((r) => setTimeout(r, 25))

  // Default boot (v0.7.0): anime-auto preset active, resolves to anime-twilight in dark mode
  assert.equal(ui.docDataset.wallpaper, 'anime-auto')
  assert.equal(ui.docDataset.wallpaperResolved, 'anime-twilight')
  assert.equal(ui.docClassSet.has('has-wallpaper'), true)
  assert.equal(ui.docClassSet.has('wallpaper-anime'), true)
  assert.equal(ui.cssVars.get('--wp-scrim-opacity'), '0.38')
  assert.equal(ui.cssVars.get('--wp-blur-px'), '2px')

  // Open appearance popover: verify 二次元精选 section is above 极简氛围
  await ui.click({ 'data-action': 'toggle-appearance' })
  assert.ok(ui.getHtml().includes('appearance-popover'))
  assert.ok(ui.getHtml().includes('深色主题'))
  const animeIdx = ui.getHtml().indexOf('✨ 二次元精选')
  const minimalIdx = ui.getHtml().indexOf('🎨 极简氛围')
  assert.ok(animeIdx > 0 && minimalIdx > animeIdx, '二次元精选 must appear above 极简氛围')

  // Switch through anime presets -> anime-cyber keeps wallpaper-anime=true
  await ui.click({ 'data-action': 'wallpaper-preset', 'data-preset': 'anime-cyber', 'data-in-popover': '1' })
  assert.equal(ui.docDataset.wallpaper, 'anime-cyber')
  assert.equal(ui.docClassSet.has('wallpaper-anime'), true)

  // Switch through minimalist preset -> stardust clears wallpaper-anime class
  await ui.click({ 'data-action': 'wallpaper-preset', 'data-preset': 'stardust', 'data-in-popover': '1' })
  assert.equal(ui.docDataset.wallpaper, 'stardust')
  assert.equal(ui.docClassSet.has('has-wallpaper'), true)
  assert.equal(ui.docClassSet.has('wallpaper-anime'), false)

  // Turn wallpaper OFF (none)
  await ui.click({ 'data-action': 'wallpaper-preset', 'data-preset': 'none', 'data-in-popover': '1' })
  assert.equal(ui.docDataset.wallpaper, 'none')
  assert.equal(ui.docClassSet.has('has-wallpaper'), false)

  // Custom URL invalid protocol rejected with friendly error
  await ui.input({ 'data-action': 'wallpaper-url-draft', 'data-in-popover': '1' }, 'javascript:alert(1)')
  await ui.click({ 'data-action': 'wallpaper-apply-url', 'data-in-popover': '1' })
  assert.ok(ui.getHtml().includes('仅支持 http(s):// 图片链接'))
  assert.equal(ui.docDataset.wallpaper, 'none')

  // Custom URL valid https applied + persisted
  await ui.input({ 'data-action': 'wallpaper-url-draft', 'data-in-popover': '1' }, 'https://cdn.example.com/bg.jpg')
  await ui.click({ 'data-action': 'wallpaper-apply-url', 'data-in-popover': '1' })
  assert.equal(ui.docDataset.wallpaper, 'custom')
  assert.equal(ui.docClassSet.has('has-wallpaper'), true)
  assert.equal(ui.cssVars.get('--wp-custom-image'), 'url("https://cdn.example.com/bg.jpg")')

  // Local file upload validation: non-image rejected, oversized >12MB rejected, valid small PNG accepted
  await ui.input({ 'data-action': 'wallpaper-file-input', 'data-in-popover': '1' }, '', 'change', {
    files: [{ type: 'text/plain', size: 120 }]
  })
  assert.ok(ui.getHtml().includes('请选择图片文件'))

  await ui.input({ 'data-action': 'wallpaper-file-input', 'data-in-popover': '1' }, '', 'change', {
    files: [{ type: 'image/png', size: 15 * 1024 * 1024 }]
  })
  assert.ok(ui.getHtml().includes('超过 12MB'))

  const tinyPng = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII='
  await ui.input({ 'data-action': 'wallpaper-file-input', 'data-in-popover': '1' }, '', 'change', {
    files: [{ type: 'image/png', size: 90, _dataUrl: tinyPng }]
  })
  assert.equal(ui.docDataset.wallpaper, 'custom')
  assert.equal(ui.cssVars.get('--wp-custom-image'), `url("${tinyPng}")`)

  // Sliders update CSS variables and readouts immediately
  await ui.input({ 'data-action': 'wallpaper-opacity', 'data-in-popover': '1' }, '64')
  await ui.input({ 'data-action': 'wallpaper-blur', 'data-in-popover': '1' }, '12')
  assert.equal(ui.cssVars.get('--wp-scrim-opacity'), '0.64')
  assert.equal(ui.cssVars.get('--wp-blur-px'), '12px')
  assert.equal(ui.readouts.get('opacity')!.textContent, '64%')
  assert.equal(ui.readouts.get('blur')!.textContent, '12px')

  // Wait for debounced Orca settings sync
  await new Promise((r) => setTimeout(r, 160))
  assert.equal(ui.settingsMap.get('wallpaperPreset'), 'custom')
  assert.equal(ui.settingsMap.get('wallpaperOverlayOpacity'), 64)
  assert.equal(ui.settingsMap.get('wallpaperBlur'), 12)
  assert.ok(ui.storageMap.get('bot-projects-board.appearance.v1')?.includes('"blur":12'))

  // Theme switch to light updates popover label and keeps wallpaper active
  ui.emitTheme('light')
  assert.equal(ui.docClassSet.has('light'), true)
  assert.ok(ui.getHtml().includes('浅色主题'))

  // External Orca Settings update hydrates cleanly
  ui.settingsMap.set('wallpaperPreset', 'warm-paper')
  ui.settingsMap.set('wallpaperOverlayOpacity', 34)
  ui.emitSettingChange('wallpaperPreset')
  await new Promise((r) => setTimeout(r, 20))
  assert.equal(ui.docDataset.wallpaper, 'warm-paper')
  assert.equal(ui.cssVars.get('--wp-scrim-opacity'), '0.34')

  // Reset restores v0.7.0 defaults (anime-auto, light theme resolves to anime-sakura!)
  await ui.click({ 'data-action': 'wallpaper-reset', 'data-in-popover': '1' })
  assert.equal(ui.docDataset.wallpaper, 'anime-auto')
  assert.equal(ui.docDataset.wallpaperResolved, 'anime-sakura')
  assert.equal(ui.docClassSet.has('wallpaper-anime'), true)
  assert.equal(ui.cssVars.get('--wp-scrim-opacity'), '0.38')
  assert.equal(ui.cssVars.get('--wp-blur-px'), '2px')

  // Switching theme back to dark automatically flips anime-auto to anime-twilight
  ui.emitTheme('dark')
  assert.equal(ui.docDataset.wallpaperResolved, 'anime-twilight')
})

test('v0.7.0 anime wallpaper assets & manifest integrity: all 4 offline WebP files exist, valid RIFF/WEBP, <500KB total, and manifest enum matches', async () => {
  const [manifestRaw, css] = await Promise.all([
    readFile(path.resolve('orca-plugin.json'), 'utf8'),
    readFile(path.resolve('panel/styles.css'), 'utf8')
  ])
  const manifest = JSON.parse(manifestRaw)
  assert.equal(manifest.version, '0.10.0')

  const presetSetting = manifest.contributes.settings.find((s: any) => s.key === 'wallpaperPreset')
  assert.ok(presetSetting, 'wallpaperPreset setting must exist')
  assert.equal(presetSetting.default, 'anime-auto')
  assert.equal(presetSetting.enum.length, presetSetting.enumLabels.length)
  for (const id of ['anime-auto', 'anime-twilight', 'anime-cyber', 'anime-sakura', 'anime-study']) {
    assert.ok(presetSetting.enum.includes(id), `manifest enum missing ${id}`)
    assert.ok(css.includes(`html[data-wallpaper='${id}']`), `CSS rule missing for ${id}`)
  }
  assert.ok(css.includes('html.has-wallpaper.wallpaper-anime'))
  assert.ok(css.includes('html.light.has-wallpaper.wallpaper-anime'))

  const expectedFiles = [
    'anime-twilight.webp',
    'anime-cyber.webp',
    'anime-sakura.webp',
    'anime-study.webp'
  ]
  let totalBytes = 0
  for (const fname of expectedFiles) {
    const buf = await readFile(path.resolve('panel/assets/wallpapers', fname))
    assert.equal(buf.subarray(0, 4).toString('ascii'), 'RIFF', `${fname} must be valid RIFF WebP`)
    assert.equal(buf.subarray(8, 12).toString('ascii'), 'WEBP', `${fname} must be valid WEBP`)
    assert.ok(buf.length > 10_000 && buf.length < 160_000, `${fname} size ${buf.length} out of budget`)
    totalBytes += buf.length
    assert.ok(
      css.includes(`./assets/wallpapers/${fname}`),
      `styles.css must reference ./assets/wallpapers/${fname}`
    )
  }
  assert.ok(totalBytes < 500_000, `Total anime WebP bundle ${totalBytes} bytes must be < 500 KB`)
})

test('v0.6.0 needs_you clickability across Planning View, Topbar, DAG View, Detail Drawer fallback & multi-host disambiguation', async () => {
  const appJs = await readFile(path.resolve('panel/app.js'), 'utf8')
  const now = Date.now()

  const needsStructured = {
    number: 88,
    uid: 'u-88',
    botName: 'dashboard',
    title: '[P0 · ops] 审批看板视觉与拍板升级',
    shortTitle: '审批看板视觉与拍板升级',
    description: 'project: ops',
    doneMeans: '确认发布',
    rawStatus: 'needs_you',
    dagStatus: 'needs_you',
    project: 'ops',
    projectSource: 'title_prefix',
    priority: 'P0',
    due: null,
    chatId: 'chat-dash-88',
    chatTitle: '看板升级',
    chatKind: 'chat',
    waitNote: null,
    questionText: '请选择发布策略',
    questionGist: '需要拍板是否直接发布 v0.6.0',
    questionDecisions: [
      {
        question: '立即发布 v0.6.0 吗？',
        multi: false,
        replies: [
          { label: '立即发布', recommended: true, detail: '含壁纸与待拍板修复' },
          { label: '先灰度观察', recommended: false, detail: null }
        ]
      }
    ],
    dependsOn: [],
    dependents: [],
    activeBlockers: [],
    cycleDependsOn: [],
    workers: [],
    activeWorkers: [],
    comments: [],
    linearIssue: null,
    layer: 0,
    x: 0,
    y: 0,
    updatedAt: now,
    closedAt: null
  }

  // Edge case: needs_you with NO questionDecisions and NO questionText (must still render decision-panel!)
  const needsPlain = {
    ...needsStructured,
    number: 92,
    uid: 'u-92',
    botName: 'egg',
    title: '[P1 · daily] 确认早报推送时间',
    shortTitle: '确认早报推送时间',
    project: 'daily',
    priority: 'P1',
    chatId: null,
    chatTitle: null,
    questionText: null,
    questionGist: null,
    questionDecisions: []
  }

  const workingNode = {
    ...needsStructured,
    number: 95,
    uid: 'u-95',
    botName: 'dashboard',
    title: '[P2 · ops] 常规巡检任务',
    shortTitle: '常规巡检任务',
    rawStatus: 'in_progress',
    dagStatus: 'working',
    priority: 'P2',
    questionText: null,
    questionGist: null,
    questionDecisions: []
  }

  const snap = {
    selectedBot: 'all',
    activeBotName: 'dashboard',
    bots: [
      { name: 'dashboard', openCount: 2, doneCount: 1, workingCount: 1, needsYouCount: 1, activeWorkerCount: 1, finishedWorkerCount: 0, totalWorkerCount: 1 },
      { name: 'egg', openCount: 1, doneCount: 0, workingCount: 0, needsYouCount: 1, activeWorkerCount: 0, finishedWorkerCount: 0, totalWorkerCount: 0 }
    ],
    nodes: [needsStructured, needsPlain, workingNode],
    edges: [],
    globalNeedsYouItems: [needsStructured, needsPlain],
    stats: {
      totalOpen: 3,
      working: 1,
      ready: 0,
      blocked: 0,
      needsYou: 2,
      waiting: 0,
      done: 0,
      activeWorkers: 1,
      finishedWorkers: 0,
      totalWorkers: 1,
      edgeCount: 0
    },
    note: null,
    updatedAt: now
  }

  const ui = createPanelHarness({ snap })
  vm.runInNewContext(appJs, ui.sandbox)
  await new Promise((r) => setTimeout(r, 25))

  // 1) Topbar shows clickable global "🟡 2 待拍板" button
  assert.ok(ui.getHtml().includes('data-action="global-focus-needs"'))
  assert.ok(ui.getHtml().includes('2 待拍板') && ui.getHtml().includes('qbadge-hot') && ui.getHtml().includes('sq-hot'))

  // 2) Switch to Planning View: verify dedicated "🟡 待拍板" filter capsule + clickable group header button (NOT static <span>)
  await ui.click({ 'data-action': 'switch-view', 'data-view': 'planning' })
  assert.ok(ui.getHtml().includes('data-action="planning-filter" data-filter="needs_you"'))
  assert.ok(
    ui.getHtml().includes('data-action="planning-focus-group-needs" data-group="ops"'),
    'Planning group header 待拍板 must be a clickable button'
  )
  assert.ok(
    !ui.getHtml().includes('<span class="plan-meta-pill pm-needs">'),
    'Static non-clickable pm-needs span must be eliminated'
  )
  assert.ok(ui.getHtml().includes('planning-row-needs-btn'), 'needs_you row should have quick 去拍板 CTA')

  // 3) Click group header "🟡 1 待拍板 ▸" on ops -> filters to needs_you, highlights ops group, opens #88 Decision Drawer!
  await ui.click({ 'data-action': 'planning-focus-group-needs', 'data-group': 'ops' })
  assert.ok(ui.getHtml().includes('planning-group-card  is-needs-focused') || ui.getHtml().includes('is-needs-focused'))
  assert.ok(ui.getHtml().includes('detail-drawer'))
  assert.ok(ui.getHtml().includes('decision-panel'))
  assert.ok(ui.getHtml().includes('decision-selection-preview'))
  assert.ok(ui.getHtml().includes('立即发布'))
  assert.ok(!ui.getHtml().includes('常规巡检任务'), 'non-needs_you item should be filtered out')

  // 4) Click "📄 仅复制答复" copies formatted answer with toast confirmation
  await ui.click({ 'data-action': 'copy-decision-only', 'data-bot': 'dashboard', 'data-node': '88' })
  assert.equal(ui.copiedTexts.length, 1)
  assert.ok(ui.copiedTexts[0].includes('立即发布'))
  assert.ok(ui.getHtml().includes('已复制 Item #88 所选拍板答复'))

  // 5) Select #92 (needs_you with NO questionDecisions & NO questionText) -> STILL renders decision-panel with CTA!
  await ui.click({ 'data-action': 'select-node', 'data-node': '92', 'data-bot': 'egg' })
  assert.ok(ui.getHtml().includes('decision-panel'))
  assert.ok(ui.getHtml().includes('前往 Bot 对话拍板'))

  // 6) Clicking topbar global-focus-needs from DAG view filters needs_you and opens first pending decision
  await ui.click({ 'data-action': 'switch-view', 'data-view': 'dag' })
  await ui.click({ 'data-action': 'close-drawer' })
  assert.ok(!ui.getHtml().includes('detail-drawer'))
  await ui.click({ 'data-action': 'global-focus-needs' })
  assert.ok(ui.getHtml().includes('detail-drawer'))
  assert.ok(ui.getHtml().includes('decision-panel'))

  // 7) Receiving panel.focusScope with focusNeedsYou=true focuses needs_you & selects first pending decision
  await ui.click({ 'data-action': 'filter-status', 'data-status': 'all' })
  await ui.click({ 'data-action': 'close-drawer' })
  ui.emitPluginEvent('panel.focusScope', { botName: 'all', view: 'dag', focusNeedsYou: true })
  await new Promise((r) => setTimeout(r, 20))
  assert.ok(ui.getHtml().includes('detail-drawer'))
})

test('v0.6.0 worker dag.openItem: resolves missing chatId via item show, falls back to home chat when closed, and ignores wallpaper settings noise', async () => {
  clearWorkerCaches()
  clearDagCaches()

  const cliCalls: string[][] = []
  let failExactChatOpen = false
  const runner: DagCliRunner = async (_bin, args) => {
    cliCalls.push([...args])
    const sub = args.filter((a) => !a.startsWith('--') && a !== 'gpu3_ali')
    if (sub[0] === 'bot' && sub[1] === 'item' && sub[2] === 'show') {
      return {
        stdout: JSON.stringify({
          ok: true,
          result: { item: { number: 92, chat: { id: 'chat-resolved-92' } } }
        }),
        stderr: ''
      }
    }
    if (sub[0] === 'bot' && sub[1] === 'chats' && sub[2] === 'open') {
      const targetId = sub[3]
      if (failExactChatOpen && targetId === 'chat-closed-92') {
        return {
          stdout: JSON.stringify({ ok: false, error: 'chat is closed' }),
          stderr: ''
        }
      }
      return { stdout: JSON.stringify({ ok: true, result: { opened: true } }), stderr: '' }
    }
    if (sub[0] === 'bot' && sub[1] === 'chats') {
      return {
        stdout: JSON.stringify({
          ok: true,
          result: {
            chats: [
              { id: 'chat-closed-92', kind: 'chat', closed: true },
              { id: 'chat-home-egg', kind: 'home', closed: false }
            ]
          }
        }),
        stderr: ''
      }
    }
    return { stdout: JSON.stringify({ ok: true, result: {} }), stderr: '' }
  }

  const host = mockHost({
    settings: {
      statusBar: false,
      wallpaperPreset: 'aurora'
    },
    results: {
      'workspace.list': {
        workspaces: [
          {
            id: 'ws-egg',
            kind: 'folder',
            name: 'egg',
            project: 'Bots',
            path: '/Users/egg/.orca/bots/egg',
            branch: null,
            hostId: 'local'
          }
        ],
        truncated: false
      },
      'workspace.readContext': null,
      'workspace.open': { opened: true },
      'statusBar.update': { ok: true }
    }
  })
  let capturedOrca: any = null
  const worker = await mountWorker(
    {
      default: (orca) => {
        capturedOrca = orca
        activate(orca, {
          cliRunner: runner,
          disableStatusBarPolling: true
        })
      },
      deactivate
    },
    { host }
  )

  // Case 1: chatId missing -> worker calls `bot item show 92 --json` and opens `chat-resolved-92`
  const res1 = (await worker.request('dag.openItem', {
    botName: 'egg',
    itemNumber: 92,
    chatId: null
  })) as any
  assert.equal(res1.ok, true)
  assert.equal(res1.openedChat, true)
  assert.equal(res1.resolvedChatId, 'chat-resolved-92')
  assert.equal(res1.fallbackUsed, false)
  assert.ok(cliCalls.some((a) => a.includes('item') && a.includes('show') && a.includes('92')))
  assert.ok(cliCalls.some((a) => a.includes('open') && a.includes('chat-resolved-92')))

  // Case 2: exact chatId is closed -> falls back to `bot chats` and opens `chat-home-egg` with honest message
  failExactChatOpen = true
  const res2 = (await worker.request('dag.openItem', {
    botName: 'egg@gpu3_ali',
    environment: 'gpu3_ali',
    itemNumber: 92,
    chatId: 'chat-closed-92'
  })) as any
  assert.equal(res2.ok, true)
  assert.equal(res2.openedChat, true)
  assert.equal(res2.fallbackUsed, true)
  assert.equal(res2.resolvedChatId, 'chat-home-egg')
  assert.ok(res2.message.includes('活跃主对话'))
  assert.ok(res2.message.includes('gpu3_ali'))
  assert.ok(
    cliCalls.some(
      (a) => a.includes('chat-home-egg') && a.includes('--bot') && a.includes('egg') && a.includes('--environment')
    ),
    'Disambiguated botName egg@gpu3_ali must pass rawBotName egg + --environment gpu3_ali'
  )

  // Case 3: wallpaper settings change must not trigger board refresh
  const callsBeforeSetting = cliCalls.length
  await capturedOrca.settings.set('wallpaperPreset', 'stardust')
  await new Promise((r) => setTimeout(r, 80))
  assert.equal(cliCalls.length, callsBeforeSetting, 'wallpaper settings change should not trigger CLI refresh')

  await worker.deactivate()
})


test('v0.9.0 Scheme A: 2-layer minimal header, collapsible filter drawer, frameless 3-cell KPI strip, hairline tree topology, 2-line rows, Matte Obsidian CSS, and zero new capabilities/settings', async () => {
  const [manifestRaw, css, appJs] = await Promise.all([
    readFile(path.resolve('orca-plugin.json'), 'utf8'),
    readFile(path.resolve('panel/styles.css'), 'utf8'),
    readFile(path.resolve('panel/app.js'), 'utf8')
  ])
  const manifest = JSON.parse(manifestRaw)
  assert.equal(manifest.version, '0.10.0')
  assert.deepEqual(
    manifest.capabilities.map((c: any) => c.kind),
    ['workspace:read', 'workspace:write', 'agent:read', 'settings:own']
  )
  assert.equal(manifest.contributes.settings.length, 15)

  // Matte Obsidian Design System tokens present
  assert.ok(css.includes('--bg-base: #0b0c0e'))
  assert.ok(css.includes('--bg-surface: #121417'))
  assert.ok(css.includes('--bg-surface-hover: #181a1f'))
  assert.ok(css.includes('--bg-canvas: #0e1013'))
  assert.ok(css.includes('rgba(18, 20, 23, 0.88)'))
  assert.ok(css.includes('font-variant-numeric: tabular-nums'))
  assert.ok(css.includes('.filter-drawer'))
  assert.ok(css.includes('.kpi-strip'))
  assert.ok(css.includes('.live-tree-branch'))

  const now = Date.now()
  const snap = {
    selectedBot: 'all',
    activeBotName: 'orca',
    bots: [
      { name: 'orca', openCount: 2, doneCount: 1, workingCount: 1, needsYouCount: 0, activeWorkerCount: 1, finishedWorkerCount: 0, totalWorkerCount: 1, runningChatCount: 1 },
      { name: 'dashboard', openCount: 0, doneCount: 3, workingCount: 0, needsYouCount: 0, activeWorkerCount: 0, finishedWorkerCount: 1, totalWorkerCount: 1, runningChatCount: 0 },
      { name: 'egg', openCount: 0, doneCount: 2, workingCount: 0, needsYouCount: 0, activeWorkerCount: 0, finishedWorkerCount: 0, totalWorkerCount: 0, runningChatCount: 0 }
    ],
    nodes: [
      {
        number: 214,
        uid: 'u-214',
        botName: 'orca',
        title: '[P1 · plugins] rsi-experiments-board v0.2.0',
        shortTitle: 'rsi-experiments-board v0.2.0',
        description: '',
        doneMeans: '上线',
        rawStatus: 'in_progress',
        dagStatus: 'working',
        project: 'plugins',
        projectSource: 'title_prefix',
        priority: 'P1',
        due: null,
        chatId: 'chat-214',
        chatTitle: 'RSI 看板',
        chatKind: 'chat',
        waitNote: null,
        questionText: null,
        questionGist: null,
        questionDecisions: [],
        dependsOn: [],
        dependents: [],
        activeBlockers: [],
        cycleDependsOn: [],
        workers: [],
        activeWorkers: [{ dispatchId: 'ctx_214', title: 'v0.2.0 polish', agent: 'antigravity', state: 'running', startedAt: now - 360_000 }],
        comments: [],
        linearIssue: null,
        layer: 0,
        x: 0,
        y: 0,
        updatedAt: now,
        closedAt: null
      },
      {
        number: 215,
        uid: 'u-215',
        botName: 'orca',
        title: 'host-resource-board v0.5.0',
        shortTitle: 'host-resource-board v0.5.0',
        description: '',
        doneMeans: '',
        rawStatus: 'open',
        dagStatus: 'ready',
        project: 'plugins',
        projectSource: 'bot',
        priority: null,
        due: null,
        chatId: null,
        chatTitle: null,
        chatKind: null,
        waitNote: null,
        questionText: null,
        questionGist: null,
        questionDecisions: [],
        dependsOn: [],
        dependents: [],
        activeBlockers: [],
        cycleDependsOn: [],
        workers: [],
        activeWorkers: [],
        comments: [],
        linearIssue: null,
        layer: 0,
        x: 0,
        y: 0,
        updatedAt: now,
        closedAt: null
      }
    ],
    edges: [],
    workers: [
      { dispatchId: 'ctx_214', botName: 'orca', title: 'v0.2.0 polish', agent: 'antigravity', model: 'gemini-4-neon-high', status: 'running', itemNumber: 214, startedAt: now - 360_000 }
    ],
    chatStats: {
      running: 1,
      globalRunning: 1,
      items: [{ botId: 'orca', sessionId: 'chat-live-1', title: 'bot 项目看板', startedAt: now - 120_000 }],
      globalItems: [{ botId: 'orca', sessionId: 'chat-live-1', title: 'bot 项目看板', startedAt: now - 120_000 }],
      byBot: { orca: { running: 1 } }
    },
    concurrency: {
      runningWorkers: 1,
      waitingWorkers: 0,
      activeChats: 1,
      totalConcurrency: 2,
      formula: '2 = 1W + 1 对话'
    },
    stats: {
      totalOpen: 2,
      working: 1,
      ready: 1,
      blocked: 0,
      needsYou: 0,
      waiting: 0,
      done: 0,
      activeWorkers: 1,
      finishedWorkers: 0,
      totalWorkers: 1,
      runningChats: 1,
      globalRunningChats: 1,
      totalConcurrency: 2,
      edgeCount: 0
    },
    note: null,
    updatedAt: now
  }

  const ui = createPanelHarness({ snap })
  vm.runInNewContext(appJs, ui.sandbox)
  await new Promise((r) => setTimeout(r, 25))

  const html = ui.getHtml()
  // Layer 1: single-line title + quiet 0 阻塞 badge + collapsed 筛选 toggle
  assert.ok(html.includes('Bot 项目看板'))
  assert.ok(html.includes('0 阻塞'))
  assert.ok(html.includes('data-action="toggle-filter-drawer"'))
  assert.ok(html.includes('class="filter-drawer "') || html.includes('class="filter-drawer"'))
  assert.ok(!html.includes('class="filter-drawer is-open"'), 'filter drawer must be collapsed by default')

  // Layer 2: frameless 3-cell KPI strip
  assert.ok(html.includes('class="kpi-strip"'))
  assert.ok(html.includes('运行并发'))
  assert.ok(html.includes('待拍板'))
  assert.ok(html.includes('可立刻并发'))
  assert.ok(html.includes('1W + 1 对话'))
  assert.ok(html.includes('无需介入'))

  // v0.9.3 default 3-column matte SVG live topology + 1-click toggle back to hairline tree list
  assert.ok(html.includes('live-topo-graph-shell'))
  assert.ok(html.includes('live-topo-svg'))
  assert.ok(html.includes('is-linear-row op-row'))
  await ui.click({ 'data-action': 'live-topo-view', 'data-view': 'list' })
  const listHtml = ui.getHtml()
  assert.ok(listHtml.includes('live-tree-list'))
  assert.ok(listHtml.includes('live-tree-branch'))
  await ui.click({ 'data-action': 'live-topo-view', 'data-view': 'graph' })

  // Toggle filter drawer open -> adds is-open class
  await ui.click({ 'data-action': 'toggle-filter-drawer' })
  assert.ok(ui.getHtml().includes('filter-drawer is-open'))
})
