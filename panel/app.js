;(function () {
  'use strict'

  const POLL_INTERVAL_MS = 45_000
  const PUSH_FRESH_WINDOW_MS = 30_000
  const REQUEST_TIMEOUT_MS = 25_000
  const PANEL_VERSION = 'v0.10.0'
  const APPEARANCE_STORAGE_KEY = 'bot-projects-board.appearance.v1'
  const DAG_STORAGE_KEY = 'bot-projects-board.dag-snapshot.v1'
  const LIVE_TOPO_VIEW_STORAGE_KEY = 'bot-projects-board.live-topo-view.v1'
  const LIVE_TOPO_DIR_STORAGE_KEY = 'bot-projects-board.live-topo-dir.v1'
  const MAX_DAG_STORAGE_BYTES = 180_000
  const TOP_TAB_STORAGE_KEY = 'bot-projects-board.top-tab.v1'
  const SKILLS_STORAGE_KEY = 'bot-projects-board.skills-snapshot.v1'
  const MAX_SKILLS_STORAGE_BYTES = 160_000
  const MAX_CUSTOM_DATA_URL_LEN = 360_000

  const ANIME_WALLPAPER_PRESETS = [
    { id: 'anime-auto', name: '随主题', badge: '自动', title: '二次元 · 随主题（深色暮色星轨 / 浅色晴空樱雪）', thumbClass: 'wp-thumb-anime-auto' },
    { id: 'anime-twilight', name: '暮色星轨', badge: '深色', title: '暮色星轨 · 彗星星空海港（深色绝配）', thumbClass: 'wp-thumb-anime-twilight' },
    { id: 'anime-cyber', name: '霓虹雨夜', badge: '深色', title: '霓虹雨夜 · 赛博天台散景（深色推荐）', thumbClass: 'wp-thumb-anime-cyber' },
    { id: 'anime-sakura', name: '晴空樱雪', badge: '浅色', title: '晴空樱雪 · 镰仓海岸樱吹雪（浅色绝配）', thumbClass: 'wp-thumb-anime-sakura' },
    { id: 'anime-study', name: '午后窗景', badge: '浅色', title: '午后窗景 · 温暖白纱窗边（浅色推荐）', thumbClass: 'wp-thumb-anime-study' }
  ]
  const MINIMAL_WALLPAPER_PRESETS = [
    { id: 'aurora', name: '极光微光', thumbClass: 'wp-thumb-aurora' },
    { id: 'abyss-grid', name: '深海网格', thumbClass: 'wp-thumb-abyss-grid' },
    { id: 'warm-paper', name: '晨雾暖纸', thumbClass: 'wp-thumb-warm-paper' },
    { id: 'stardust', name: '星尘暮色', thumbClass: 'wp-thumb-stardust' },
    { id: 'topo-geo', name: '建筑等高', thumbClass: 'wp-thumb-topo-geo' },
    { id: 'cyber-prism', name: '棱镜光幕', thumbClass: 'wp-thumb-cyber-prism' },
    { id: 'none', name: '纯净关闭', thumbClass: 'wp-thumb-none' }
  ]
  const ANIME_PRESET_IDS = new Set(ANIME_WALLPAPER_PRESETS.map((p) => p.id))
  const WALLPAPER_PRESETS = [...ANIME_WALLPAPER_PRESETS, ...MINIMAL_WALLPAPER_PRESETS]
  const VALID_WALLPAPER_PRESETS = new Set([...WALLPAPER_PRESETS.map((p) => p.id), 'custom'])

  const DEFAULT_APPEARANCE = {
    preset: 'anime-auto',
    customUrl: '',
    overlayOpacity: 38,
    blur: 2
  }

  const state = {
    topTab: 'projects', // 'projects' | 'skills'
    view: 'dag', // 'dag' | 'workers' | 'planning' | 'board'
    // Appearance & Wallpaper state (v0.6.0)
    appearance: { ...DEFAULT_APPEARANCE },
    appearanceOpen: false,
    appearanceUrlDraft: '',
    filterDrawerOpen: false,
    dagSearch: '',
    appearanceError: null,
    appearanceNotice: null,
    // DAG state
    dag: null,
    dagLoading: true,
    dagError: null,
    selectedHost: 'all', // 'all' | 'local' | '<paired-env-selector>'
    selectedBot: 'all', // default to 'all' (全部 Bot) to match bottom status bar
    statusFilter: 'all', // 'all' | 'working' | 'ready' | 'blocked' | 'waiting' | 'needs_you' | 'done'
    showDone: false,
    showWaitingVault: false,
    layoutDir: 'LR', // 'LR' | 'TB'
    layoutDirManual: false,
    dagTopoMode: 'auto', // 'auto' | 'deps' | 'live'
    liveTopoView: 'graph', // 'graph' | 'list' (default 'graph' 3-column matte SVG)
    liveTopoDir: 'LR', // 'LR' | 'TB' (default 'LR' horizontal 3-column flow)
    // Workers View state (v0.8.0)
    workerStatusFilter: 'all', // 'all' | 'running' | 'waiting' | 'completed' | 'failed'
    workerBotFilter: 'all',
    workerSearch: '',
    workerShowActiveChats: false,
    workerActionNotice: null,
    workerActionError: null,
    openingWorkerKey: null,
    selectedNodeNum: null,
    selectedNodeBot: null,
    hoveredNodeNum: null,
    dagShowActiveChats: null, // null = auto-expand when running > 0; true/false = manual toggle
    dagActionNotice: null,
    dagActionError: null,
    openingItemKey: null,
    decisionPicks: {}, // { "<bot>:<nodeNum>:<qIdx>": string[] }
    // Planning View state (v0.5.8 -> v0.6.0)
    planningSort: 'priority', // 'priority' | 'due' | 'recent'
    planningGroupBy: 'project', // 'project' | 'bot'
    planningFilter: 'all', // 'all' | 'needs_you' | 'urgent_high' | 'blocked' | 'waiting'
    planningFocusedGroupKey: null,
    planningExpandedDoneGroups: {}, // { "<groupKey>": boolean }
    planningExpandedWaitingGroups: {}, // { "<groupKey>": boolean }
    planningShowCompletedGroups: false,
    // Board list state (100% legacy compatibility)
    board: null,
    boardLoading: false,
    boardError: null,
    boardNotice: null,
    boardTab: 'all', // 'all' | 'current' | 'sessions' (default 'all' 全部 Bot)
    boardManualBot: '',
    boardSearch: '',
    boardShowIdle: false,
    boardShowNeedsYou: false,
    boardShowWaiting: false,
    boardShowDeferredWaiting: false,
    boardShowActiveChats: null, // null = auto-expand when running > 0; true/false = manual toggle
    boardExpandedBotNeeds: {}, // { "<botName>": boolean }
    boardExpandedBotChats: {}, // { "<botName>": boolean }
    boardExpandedNeedsItemKey: null,
    // Sessions sub-view filters
    sessionScope: 'all', // 'all' | 'current'
    sessionSource: 'all', // 'all' | 'orca' | 'external'
    sessionAgent: 'all', // 'all' | 'agy' | 'claude' | 'codex' | 'other'
    sessionCategory: 'all',
    sessionGroupBy: 'category', // 'category' | 'project' | 'agent' | 'source' | 'none'
    sessionQuery: '',
    inspectedSessionKey: null,
    busyAction: false,
    // Skills Overview state (v0.10.0 Scheme B)
    skills: null,
    skillsLoading: false,
    skillsError: null,
    skillsQuery: '',
    skillsCardFilter: 'all', // 'all' | 'global' | 'gpu3' | 'project' | 'bot:<botDirName>'
    skillsExpandedId: null,
    skillsCopiedKey: null,
    skillsActionNotice: null,
    skillsActionError: null
  }

  let pollTimer = null
  let elapsedTimer = null
  let dagInFlight = false
  let pendingDagForce = false
  let boardInFlight = false
  let skillsInFlight = false
  let skillsCopyResetTimer = null
  let skillsNoticeTimer = null
  let disposables = []
  let lastDagPayloadKey = ''
  let lastBoardPayloadKey = ''
  let lastDagPushAt = 0

  // ---------------------------------------------------------------------------
  // Utilities
  // ---------------------------------------------------------------------------
  function esc(str) {
    if (str === null || str === undefined) return ''
    return String(str)
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;')
      .replace(/'/g, '&#39;')
  }

  function clampInt(val, min, max, fallback) {
    const n = Number.parseInt(String(val ?? ''), 10)
    if (!Number.isFinite(n)) return fallback
    return Math.max(min, Math.min(max, n))
  }

  function sanitizeCustomWallpaperUrl(raw) {
    if (typeof raw !== 'string') return ''
    const trimmed = raw.trim()
    if (!trimmed) return ''
    if (/^data:image\/(png|jpeg|jpg|webp|gif|svg\+xml);base64,/i.test(trimmed)) {
      return trimmed.length <= MAX_CUSTOM_DATA_URL_LEN ? trimmed : ''
    }
    if (/^https?:\/\//i.test(trimmed)) {
      return trimmed.length <= 2048 ? trimmed : ''
    }
    return ''
  }

  function normalizeAppearance(raw) {
    const src = raw && typeof raw === 'object' ? raw : {}
    let preset = typeof src.preset === 'string' ? src.preset.trim() : DEFAULT_APPEARANCE.preset
    if (!VALID_WALLPAPER_PRESETS.has(preset)) preset = DEFAULT_APPEARANCE.preset
    const customUrl = sanitizeCustomWallpaperUrl(src.customUrl || '')
    if (preset === 'custom' && !customUrl) {
      preset = DEFAULT_APPEARANCE.preset
    }
    return {
      preset,
      customUrl,
      overlayOpacity: clampInt(src.overlayOpacity, 0, 90, DEFAULT_APPEARANCE.overlayOpacity),
      blur: clampInt(src.blur, 0, 24, DEFAULT_APPEARANCE.blur)
    }
  }

  function isLightThemeActive() {
    try {
      return Boolean(
        document &&
          document.documentElement &&
          document.documentElement.classList &&
          document.documentElement.classList.contains('light')
      )
    } catch {
      return false
    }
  }

  function resolveEffectiveWallpaperId(preset, isLight) {
    if (preset === 'anime-auto') {
      return isLight ? 'anime-sakura' : 'anime-twilight'
    }
    return preset
  }

  function applyWallpaperToDom() {
    const docEl = document && document.documentElement
    if (!docEl) return
    const ap = state.appearance || DEFAULT_APPEARANCE
    const active = ap.preset !== 'none' && (ap.preset !== 'custom' || Boolean(ap.customUrl))
    const isAnime = active && ANIME_PRESET_IDS.has(ap.preset)
    const resolvedId = active ? resolveEffectiveWallpaperId(ap.preset, isLightThemeActive()) : 'none'
    if (docEl.dataset) {
      docEl.dataset.wallpaper = active ? ap.preset : 'none'
      docEl.dataset.wallpaperResolved = resolvedId
    } else if (typeof docEl.setAttribute === 'function') {
      docEl.setAttribute('data-wallpaper', active ? ap.preset : 'none')
      docEl.setAttribute('data-wallpaper-resolved', resolvedId)
    }
    if (docEl.classList && typeof docEl.classList.toggle === 'function') {
      docEl.classList.toggle('has-wallpaper', active)
      docEl.classList.toggle('wallpaper-anime', isAnime)
    }
    if (docEl.style && typeof docEl.style.setProperty === 'function') {
      const opacityFrac = Math.max(0, Math.min(0.9, (Number(ap.overlayOpacity) || 0) / 100))
      docEl.style.setProperty('--wp-scrim-opacity', opacityFrac.toFixed(2))
      docEl.style.setProperty('--wp-blur-px', `${clampInt(ap.blur, 0, 24, DEFAULT_APPEARANCE.blur)}px`)
      if (ap.preset === 'custom' && ap.customUrl) {
        const safeCssUrl = ap.customUrl.replace(/"/g, '%22').replace(/[\r\n]/g, '')
        docEl.style.setProperty('--wp-custom-image', `url("${safeCssUrl}")`)
      } else {
        docEl.style.setProperty('--wp-custom-image', 'none')
      }
    }
  }

  function persistAppearanceToLocalStorage() {
    try {
      if (typeof localStorage !== 'undefined' && localStorage && typeof localStorage.setItem === 'function') {
        localStorage.setItem(APPEARANCE_STORAGE_KEY, JSON.stringify(state.appearance))
      }
    } catch {
      // ignore storage quota errors
    }
  }

  let appearancePersistTimer = null
  const pendingAppearanceKeys = new Set()
  function persistAppearanceToOrcaSettings(keysToSave) {
    if (!window.orca || !window.orca.settings || typeof window.orca.settings.set !== 'function') {
      return
    }
    const keys = keysToSave || ['preset', 'customUrl', 'overlayOpacity', 'blur']
    for (const k of keys) pendingAppearanceKeys.add(k)
    const runWrite = () => {
      const flushKeys = Array.from(pendingAppearanceKeys)
      pendingAppearanceKeys.clear()
      const ap = state.appearance
      const map = {
        preset: ['wallpaperPreset', ap.preset],
        customUrl: ['wallpaperCustomUrl', ap.customUrl],
        overlayOpacity: ['wallpaperOverlayOpacity', ap.overlayOpacity],
        blur: ['wallpaperBlur', ap.blur]
      }
      for (const k of flushKeys) {
        const pair = map[k]
        if (!pair) continue
        try {
          Promise.resolve(window.orca.settings.set(pair[0], pair[1])).catch(() => {})
        } catch {
          // ignore
        }
      }
    }
    if (appearancePersistTimer != null) clearTimeout(appearancePersistTimer)
    appearancePersistTimer = setTimeout(() => {
      appearancePersistTimer = null
      runWrite()
    }, 120)
  }

  function updateAppearance(partial, opts) {
    const merged = normalizeAppearance({ ...state.appearance, ...(partial || {}) })
    state.appearance = merged
    if (merged.customUrl && !merged.customUrl.startsWith('data:')) {
      state.appearanceUrlDraft = merged.customUrl
    }
    applyWallpaperToDom()
    persistAppearanceToLocalStorage()
    if (!opts || opts.syncSettings !== false) {
      persistAppearanceToOrcaSettings(Object.keys(partial || {}))
    }
    if (!opts || opts.render !== false) {
      render()
    }
  }

  function loadAppearanceFromLocalStorage() {
    try {
      if (typeof localStorage !== 'undefined' && localStorage && typeof localStorage.getItem === 'function') {
        const raw = localStorage.getItem(APPEARANCE_STORAGE_KEY)
        if (raw) {
          const parsed = JSON.parse(raw)
          state.appearance = normalizeAppearance(parsed)
          if (state.appearance.customUrl && !state.appearance.customUrl.startsWith('data:')) {
            state.appearanceUrlDraft = state.appearance.customUrl
          }
        }
      }
    } catch {
      // ignore corrupt local cache
    }
    applyWallpaperToDom()
  }

  function loadLiveTopoPrefsFromLocalStorage() {
    try {
      if (typeof localStorage !== 'undefined' && localStorage && typeof localStorage.getItem === 'function') {
        const savedView = localStorage.getItem(LIVE_TOPO_VIEW_STORAGE_KEY)
        if (savedView === 'graph' || savedView === 'list') {
          state.liveTopoView = savedView
        }
        const savedDir = localStorage.getItem(LIVE_TOPO_DIR_STORAGE_KEY)
        if (savedDir === 'LR' || savedDir === 'TB') {
          state.liveTopoDir = savedDir
        }
      }
    } catch {
      // ignore storage errors
    }
  }

  function saveLiveTopoViewToLocalStorage(view) {
    try {
      if (typeof localStorage !== 'undefined' && localStorage && typeof localStorage.setItem === 'function') {
        localStorage.setItem(LIVE_TOPO_VIEW_STORAGE_KEY, view)
      }
    } catch {
      // ignore storage errors
    }
  }

  function saveLiveTopoDirToLocalStorage(dir) {
    try {
      if (typeof localStorage !== 'undefined' && localStorage && typeof localStorage.setItem === 'function') {
        localStorage.setItem(LIVE_TOPO_DIR_STORAGE_KEY, dir)
      }
    } catch {
      // ignore storage errors
    }
  }

  function loadTopTabFromLocalStorage() {
    try {
      if (typeof localStorage !== 'undefined' && localStorage && typeof localStorage.getItem === 'function') {
        const saved = localStorage.getItem(TOP_TAB_STORAGE_KEY)
        if (saved === 'projects' || saved === 'skills') {
          state.topTab = saved
        }
      }
    } catch {
      // ignore storage read errors
    }
  }

  function saveTopTabToLocalStorage(tab) {
    try {
      if (typeof localStorage !== 'undefined' && localStorage && typeof localStorage.setItem === 'function') {
        localStorage.setItem(TOP_TAB_STORAGE_KEY, tab)
      }
    } catch {
      // ignore storage write errors
    }
  }

  function saveSkillsToLocalStorage(snap) {
    try {
      if (typeof localStorage === 'undefined' || !localStorage || typeof localStorage.setItem !== 'function') {
        return
      }
      if (!snap || !Array.isArray(snap.skills)) return
      const raw = JSON.stringify(snap)
      if (raw.length > MAX_SKILLS_STORAGE_BYTES) return
      localStorage.setItem(SKILLS_STORAGE_KEY, raw)
    } catch {
      // ignore storage quota errors
    }
  }

  function loadSkillsFromLocalStorage() {
    try {
      if (typeof localStorage === 'undefined' || !localStorage || typeof localStorage.getItem !== 'function') {
        return false
      }
      const raw = localStorage.getItem(SKILLS_STORAGE_KEY)
      if (!raw || raw.length > MAX_SKILLS_STORAGE_BYTES) return false
      const parsed = JSON.parse(raw)
      if (!parsed || !Array.isArray(parsed.skills) || !parsed.counts) return false
      state.skills = parsed
      state.skillsLoading = false
      state.skillsError = null
      return true
    } catch {
      return false
    }
  }

  function compactDagNodeForStorage(n, maxTextLen) {
    if (!n || typeof n !== 'object') return n
    const trimStr = (s) =>
      typeof s === 'string' && s.length > maxTextLen ? s.slice(0, maxTextLen) + '…' : s
    return {
      ...n,
      description: maxTextLen > 0 ? trimStr(n.description) : null,
      doneMeans: maxTextLen > 0 ? trimStr(n.doneMeans) : null,
      closeNote: maxTextLen > 0 ? trimStr(n.closeNote) : null,
      comments: []
    }
  }

  function buildCompactDagForLocalStorage(snap) {
    if (!snap || typeof snap !== 'object' || !Array.isArray(snap.nodes) || !snap.stats) return null
    const openNodes = []
    const closedNodes = []
    for (const n of snap.nodes) {
      if (!n || typeof n !== 'object') continue
      if (n.dagStatus === 'done' || n.dagStatus === 'cancelled') {
        closedNodes.push(n)
      } else {
        openNodes.push(n)
      }
    }
    const buildPayload = (maxClosed, maxTextLen, includeFinishedWorkers) => {
      const keptNodes = [
        ...openNodes.map((n) => compactDagNodeForStorage(n, maxTextLen)),
        ...closedNodes.slice(0, maxClosed).map((n) => compactDagNodeForStorage(n, 0))
      ]
      const keptNums = new Set(keptNodes.map((n) => n.number))
      const keptEdges = Array.isArray(snap.edges)
        ? snap.edges.filter((e) => e && keptNums.has(e.from) && keptNums.has(e.to))
        : []
      const keptWorkers = Array.isArray(snap.workers)
        ? includeFinishedWorkers
          ? snap.workers.slice(0, 60)
          : snap.workers.filter((w) => w && (w.lifecycle === 'running' || w.lifecycle === 'waiting'))
        : []
      return {
        version: 1,
        savedAt: Date.now(),
        dag: {
          ...snap,
          nodes: keptNodes,
          edges: keptEdges,
          workers: keptWorkers,
          ...(Array.isArray(snap.globalNeedsYouItems)
            ? {
                globalNeedsYouItems: snap.globalNeedsYouItems.map((n) =>
                  compactDagNodeForStorage(n, maxTextLen)
                )
              }
            : {})
        }
      }
    }
    const candidates = [
      buildPayload(24, 160, true),
      buildPayload(0, 80, false),
      buildPayload(0, 0, false)
    ]
    for (const cand of candidates) {
      try {
        const raw = JSON.stringify(cand)
        if (raw.length <= MAX_DAG_STORAGE_BYTES) return raw
      } catch {
        // try tighter candidate
      }
    }
    return null
  }

  function saveDagToLocalStorage(snap) {
    try {
      if (typeof localStorage === 'undefined' || !localStorage || typeof localStorage.setItem !== 'function') {
        return
      }
      if (!snap || typeof snap !== 'object' || !Array.isArray(snap.nodes) || !snap.stats) return
      // Only persist the default global scope ('all' bots / 'all' hosts) so cold mount restores accurately
      const snapBot = snap.selectedBot || 'all'
      const snapHost = snap.selectedHost || 'all'
      if (snapBot !== 'all' || snapHost !== 'all') return
      const raw = buildCompactDagForLocalStorage(snap)
      if (!raw) return
      localStorage.setItem(DAG_STORAGE_KEY, raw)
    } catch {
      // ignore storage quota / private mode failures
    }
  }

  function loadDagFromLocalStorage() {
    try {
      if (typeof localStorage === 'undefined' || !localStorage || typeof localStorage.getItem !== 'function') {
        return false
      }
      const raw = localStorage.getItem(DAG_STORAGE_KEY)
      if (!raw || raw.length > MAX_DAG_STORAGE_BYTES * 2) return false
      const parsed = JSON.parse(raw)
      if (!parsed || parsed.version !== 1 || !parsed.dag || typeof parsed.dag !== 'object') {
        return false
      }
      const dag = parsed.dag
      if (!Array.isArray(dag.nodes) || !Array.isArray(dag.bots) || !dag.stats || typeof dag.stats !== 'object') {
        return false
      }
      if (dag.selectedBot && dag.selectedBot !== 'all') return false
      if (dag.selectedHost && dag.selectedHost !== 'all') return false
      state.dag = dag
      state.dagLoading = false
      state.dagError = null
      lastDagPayloadKey = snapshotDataSignature(dag)
      return true
    } catch {
      return false
    }
  }

  async function hydrateAppearanceFromOrcaSettings() {
    if (!window.orca || !window.orca.settings || typeof window.orca.settings.get !== 'function') {
      return
    }
    try {
      const all = await window.orca.settings.get()
      if (!all || typeof all !== 'object') return
      const hasSettingsValues =
        typeof all.wallpaperPreset === 'string' ||
        typeof all.wallpaperCustomUrl === 'string' ||
        typeof all.wallpaperOverlayOpacity === 'number' ||
        typeof all.wallpaperBlur === 'number'
      if (!hasSettingsValues) return
      const next = normalizeAppearance({
        preset: all.wallpaperPreset ?? state.appearance.preset,
        customUrl: all.wallpaperCustomUrl ?? state.appearance.customUrl,
        overlayOpacity: all.wallpaperOverlayOpacity ?? state.appearance.overlayOpacity,
        blur: all.wallpaperBlur ?? state.appearance.blur
      })
      state.appearance = next
      if (next.customUrl && !next.customUrl.startsWith('data:')) {
        state.appearanceUrlDraft = next.customUrl
      }
      applyWallpaperToDom()
      persistAppearanceToLocalStorage()
      render()
    } catch {
      // ignore if host doesn't expose settings yet
    }
  }

  function compressImageDataUrl(rawDataUrl) {
    return new Promise((resolve) => {
      if (rawDataUrl.length <= MAX_CUSTOM_DATA_URL_LEN) {
        resolve({ ok: true, dataUrl: rawDataUrl, compressed: false })
        return
      }
      if (typeof Image === 'undefined' || !document || typeof document.createElement !== 'function') {
        resolve({
          ok: false,
          error: '图片体积超过限制（需 ≤ 260KB），请先压缩图片后再选择'
        })
        return
      }
      const img = new Image()
      img.onload = () => {
        try {
          const maxDim = 1600
          let w = img.naturalWidth || img.width || 1280
          let h = img.naturalHeight || img.height || 720
          if (w > maxDim || h > maxDim) {
            const ratio = Math.min(maxDim / w, maxDim / h)
            w = Math.max(1, Math.round(w * ratio))
            h = Math.max(1, Math.round(h * ratio))
          }
          const canvas = document.createElement('canvas')
          canvas.width = w
          canvas.height = h
          const ctx = canvas.getContext && canvas.getContext('2d')
          if (!ctx) {
            resolve({ ok: false, error: '当前环境不支持自动压缩大图，请选择 ≤ 260KB 的图片' })
            return
          }
          ctx.drawImage(img, 0, 0, w, h)
          for (const q of [0.82, 0.68, 0.54]) {
            const out = canvas.toDataURL('image/jpeg', q)
            if (out && out.length <= MAX_CUSTOM_DATA_URL_LEN) {
              resolve({ ok: true, dataUrl: out, compressed: true })
              return
            }
          }
          // Second pass at smaller resolution for ultra-high-detail photos
          const w2 = Math.max(1, Math.round(w * 0.65))
          const h2 = Math.max(1, Math.round(h * 0.65))
          canvas.width = w2
          canvas.height = h2
          ctx.drawImage(img, 0, 0, w2, h2)
          const out2 = canvas.toDataURL('image/jpeg', 0.62)
          if (out2 && out2.length <= MAX_CUSTOM_DATA_URL_LEN) {
            resolve({ ok: true, dataUrl: out2, compressed: true })
            return
          }
          resolve({ ok: false, error: '图片压缩后仍超过持久化体积上限（~260KB），请换用更小图片或使用图片 URL' })
        } catch {
          resolve({ ok: false, error: '本地图片处理失败，请重试或改用图片链接' })
        }
      }
      img.onerror = () => {
        resolve({ ok: false, error: '无法解析所选图片文件，请确认其为常见图片格式（PNG/JPG/WebP）' })
      }
      img.src = rawDataUrl
    })
  }

  function probeRemoteImageUrl(url) {
    return new Promise((resolve) => {
      if (typeof Image === 'undefined') {
        resolve(true)
        return
      }
      let settled = false
      const done = (ok) => {
        if (settled) return
        settled = true
        resolve(ok)
      }
      const timer = setTimeout(() => done(true), 4500)
      const img = new Image()
      img.onload = () => {
        clearTimeout(timer)
        done(true)
      }
      img.onerror = () => {
        clearTimeout(timer)
        done(false)
      }
      img.src = url
    })
  }

  async function applyCustomWallpaperUrl(rawUrl) {
    const trimmed = typeof rawUrl === 'string' ? rawUrl.trim() : ''
    state.appearanceError = null
    state.appearanceNotice = null
    if (!trimmed) {
      state.appearanceError = '请输入有效的 https:// 图片链接，或点击下方选择本地图片'
      render()
      return
    }
    const safeUrl = sanitizeCustomWallpaperUrl(trimmed)
    if (!safeUrl) {
      state.appearanceError = '仅支持 http(s):// 图片链接或 ≤ 260KB 的 data:image 图片'
      render()
      return
    }
    if (/^https?:\/\//i.test(safeUrl)) {
      const ok = await probeRemoteImageUrl(safeUrl)
      if (!ok) {
        state.appearanceError = '图片链接加载失败（可能无法访问或非有效图片），已保留当前壁纸'
        render()
        return
      }
    }
    state.appearanceUrlDraft = safeUrl.startsWith('data:') ? '' : safeUrl
    state.appearanceNotice = '已应用自定义壁纸并同步保存'
    updateAppearance({ preset: 'custom', customUrl: safeUrl })
  }

  async function handleWallpaperFileUpload(file) {
    state.appearanceError = null
    state.appearanceNotice = null
    if (!file) return
    if (file.type && !file.type.startsWith('image/')) {
      state.appearanceError = '请选择图片文件（PNG / JPG / WebP / GIF）'
      render()
      return
    }
    if (typeof file.size === 'number' && file.size > 12 * 1024 * 1024) {
      state.appearanceError = '所选文件超过 12MB，请选择更轻量的壁纸图片'
      render()
      return
    }
    if (typeof FileReader === 'undefined') {
      state.appearanceError = '当前环境不支持读取本地图片文件'
      render()
      return
    }
    const rawDataUrl = await new Promise((resolve, reject) => {
      const reader = new FileReader()
      reader.onload = () => resolve(typeof reader.result === 'string' ? reader.result : '')
      reader.onerror = () => reject(new Error('读取本地图片失败'))
      reader.readAsDataURL(file)
    }).catch(() => '')
    if (!rawDataUrl) {
      state.appearanceError = '读取本地图片失败，请重试'
      render()
      return
    }
    const res = await compressImageDataUrl(rawDataUrl)
    if (!res.ok) {
      state.appearanceError = res.error
      render()
      return
    }
    state.appearanceNotice = res.compressed
      ? '已自动压缩并应用本地自定义壁纸'
      : '已应用本地自定义壁纸并同步保存'
    updateAppearance({ preset: 'custom', customUrl: res.dataUrl })
  }

  function renderAppearancePopover() {
    if (!state.appearanceOpen) return ''
    const ap = state.appearance || DEFAULT_APPEARANCE
    const isLight = isLightThemeActive()
    const hasCustom = Boolean(ap.customUrl)
    const customDisplayUrl =
      state.appearanceUrlDraft || (hasCustom && !ap.customUrl.startsWith('data:') ? ap.customUrl : '')

    return `
      <div class="appearance-popover" role="dialog" aria-label="外观与壁纸设置" data-appearance-popover="1">
        <div class="appearance-popover-head">
          <div class="appearance-popover-title">
            <span>🎨 外观与壁纸</span>
            <span class="mini-chip">${isLight ? '☀️ 浅色主题' : '🌙 深色主题'}</span>
          </div>
          <button type="button" class="drawer-close" data-action="close-appearance" title="关闭">×</button>
        </div>

        <div class="appearance-section">
          <div class="appearance-section-label">
            <span>✨ 二次元精选（高清离线插画）</span>
            <span class="section-meta">${
              ap.preset === 'anime-auto'
                ? isLight
                  ? '随主题 · 晴空樱雪'
                  : '随主题 · 暮色星轨'
                : ANIME_PRESET_IDS.has(ap.preset)
                  ? '二次元毛玻璃'
                  : '点击切换'
            }</span>
          </div>
          <div class="appearance-anime-grid">
            ${ANIME_WALLPAPER_PRESETS.map(
              (p) => `
              <button
                type="button"
                class="appearance-preset-btn is-anime-card ${ap.preset === p.id ? 'active' : ''}"
                data-action="wallpaper-preset"
                data-preset="${esc(p.id)}"
                aria-pressed="${ap.preset === p.id}"
                title="${esc(p.title || p.name)}"
              >
                <span class="appearance-swatch ${esc(p.thumbClass)}" aria-hidden="true">
                  ${p.badge ? `<span class="appearance-swatch-badge">${esc(p.badge)}</span>` : ''}
                </span>
                <span class="appearance-preset-name">${esc(p.name)}</span>
              </button>
            `
            ).join('')}
          </div>
        </div>

        <div class="appearance-section">
          <div class="appearance-section-label">
            <span>🎨 极简氛围（纯离线矢量）</span>
            <span class="section-meta">${ap.preset === 'none' ? '已关闭' : ap.preset === 'custom' ? '自定义图片' : '毛玻璃已开启'}</span>
          </div>
          <div class="appearance-preset-grid">
            ${MINIMAL_WALLPAPER_PRESETS.map(
              (p) => `
              <button
                type="button"
                class="appearance-preset-btn ${ap.preset === p.id ? 'active' : ''}"
                data-action="wallpaper-preset"
                data-preset="${esc(p.id)}"
                aria-pressed="${ap.preset === p.id}"
                title="${esc(p.name)}"
              >
                <span class="appearance-swatch ${esc(p.thumbClass)}" aria-hidden="true"></span>
                <span class="appearance-preset-name">${esc(p.name)}</span>
              </button>
            `
            ).join('')}
          </div>
        </div>

        <div class="appearance-section">
          <div class="appearance-section-label">
            <span>自定义壁纸（图片 URL 或本地选图）</span>
            ${hasCustom ? `<button type="button" class="plan-done-toggle" data-action="wallpaper-clear-custom">清除自定义</button>` : ''}
          </div>
          <div class="appearance-custom-box">
            <div class="appearance-url-row">
              <input
                type="url"
                class="appearance-url-input"
                data-action="wallpaper-url-draft"
                value="${esc(customDisplayUrl)}"
                placeholder="输入 https:// 图片链接…"
                aria-label="自定义壁纸图片链接"
              />
              <button type="button" class="action-btn primary" data-action="wallpaper-apply-url">应用</button>
            </div>
            <div class="appearance-upload-row">
              <label class="appearance-file-label" title="选择本地图片（大图将自动轻量压缩）">
                <span>📁 选择本地图片</span>
                <input
                  type="file"
                  accept="image/*"
                  class="appearance-file-input"
                  data-action="wallpaper-file-input"
                />
              </label>
              <span class="section-meta">${hasCustom && ap.preset === 'custom' ? '✅ 当前使用自定义图片' : '支持 PNG/JPG/WebP'}</span>
            </div>
          </div>
        </div>

        <div class="appearance-section">
          <div class="appearance-slider-row">
            <div class="appearance-section-label">
              <span>遮罩浓度（保障文字对比度）</span>
              <span class="section-meta" data-appearance-readout="opacity">${ap.overlayOpacity}%</span>
            </div>
            <input
              type="range"
              min="0"
              max="90"
              step="2"
              value="${ap.overlayOpacity}"
              class="appearance-slider"
              data-action="wallpaper-opacity"
              aria-label="壁纸遮罩透明度"
            />
          </div>
          <div class="appearance-slider-row">
            <div class="appearance-section-label">
              <span>背景模糊度</span>
              <span class="section-meta" data-appearance-readout="blur">${ap.blur}px</span>
            </div>
            <input
              type="range"
              min="0"
              max="24"
              step="1"
              value="${ap.blur}"
              class="appearance-slider"
              data-action="wallpaper-blur"
              aria-label="壁纸背景模糊度"
            />
          </div>
        </div>

        ${state.appearanceError ? `<div class="appearance-status-msg is-error">⚠️ ${esc(state.appearanceError)}</div>` : ''}
        ${state.appearanceNotice && !state.appearanceError ? `<div class="appearance-status-msg is-info">✓ ${esc(state.appearanceNotice)}</div>` : ''}

        <div class="appearance-popover-foot">
          <span class="section-meta">已与 Orca 插件设置同步持久化</span>
          <button type="button" class="action-btn" data-action="wallpaper-reset">↺ 恢复默认</button>
        </div>
      </div>
    `
  }

  function formatAgo(ts) {
    if (!ts || typeof ts !== 'number') return ''
    const diff = Math.max(0, Date.now() - ts)
    const sec = Math.floor(diff / 1000)
    if (sec < 60) return `${sec}s`
    const min = Math.floor(sec / 60)
    if (min < 60) return `${min}m`
    const hr = Math.floor(min / 60)
    if (hr < 24) return `${hr}h`
    return `${Math.floor(hr / 24)}d`
  }

  function statusMeta(st) {
    switch (st) {
      case 'working':
        return { label: '运行中', emoji: '🟢', pillClass: 'pill-working' }
      case 'ready':
        return { label: 'READY 可并发', emoji: '⚡', pillClass: 'pill-ready' }
      case 'blocked':
        return { label: '等待上游', emoji: '⏳', pillClass: 'pill-blocked' }
      case 'needs_you':
        return { label: '待你拍板', emoji: '🟡', pillClass: 'pill-needs_you' }
      case 'waiting':
        return { label: '外部等待', emoji: '🕒', pillClass: 'pill-waiting' }
      case 'done':
        return { label: '已结项', emoji: '✅', pillClass: 'pill-done' }
      case 'cancelled':
        return { label: '已取消', emoji: '⚪', pillClass: 'pill-done' }
      default:
        return { label: '待执行', emoji: '⚡', pillClass: 'pill-ready' }
    }
  }

  // ---------------------------------------------------------------------------
  // Inline SVG Animated Cyber Robots (5 distinct playful characters!)
  // ---------------------------------------------------------------------------
  function renderRobotSvg(status) {
    if (status === 'working') {
      return `
        <svg class="bot-svg robot-working" viewBox="0 0 48 48" aria-hidden="true">
          <circle class="bot-antenna-ring" cx="24" cy="5" r="3.5" fill="none" stroke="#22d3ee" stroke-width="1.3" />
          <line x1="24" y1="7" x2="24" y2="12" stroke="#10b981" stroke-width="2" stroke-linecap="round" />
          <circle class="bot-antenna-tip" cx="24" cy="5.5" r="2.7" fill="#22d3ee" />
          <g class="bot-body-group">
            <rect x="11" y="12" width="26" height="17" rx="6" fill="#0f172a" stroke="#10b981" stroke-width="1.8" />
            <rect x="14.5" y="15.5" width="19" height="9.5" rx="3.5" fill="#064e3b" />
            <g class="bot-eyes">
              <circle cx="19.5" cy="20.2" r="2.3" fill="#34d399" />
              <circle cx="28.5" cy="20.2" r="2.3" fill="#22d3ee" />
              <circle cx="20.2" cy="19.5" r="0.8" fill="#ffffff" />
              <circle cx="29.2" cy="19.5" r="0.8" fill="#ffffff" />
            </g>
            <rect x="14" y="30.5" width="20" height="11" rx="4.5" fill="#1e293b" stroke="#06b6d4" stroke-width="1.6" />
            <rect x="20" y="33.5" width="8" height="4.5" rx="1.6" fill="#10b981" />
            <line x1="21.5" y1="35.7" x2="26.5" y2="35.7" stroke="#ecfeff" stroke-width="1.2" stroke-linecap="round" />
            <path class="bot-arm-l" d="M13 33 L7 36.5 L10 40" fill="none" stroke="#34d399" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round" />
            <path class="bot-arm-r" d="M35 33 L41 36.5 L38 40" fill="none" stroke="#22d3ee" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round" />
          </g>
        </svg>
      `
    }
    if (status === 'ready') {
      return `
        <svg class="bot-svg robot-ready" viewBox="0 0 48 48" aria-hidden="true">
          <g class="bot-body-group">
            <line x1="24" y1="7" x2="24" y2="12" stroke="#22c55e" stroke-width="2" stroke-linecap="round" />
            <circle cx="24" cy="5.5" r="2.6" fill="#4ade80" />
            <rect x="11" y="12" width="26" height="17" rx="6" fill="#0f172a" stroke="#22c55e" stroke-width="1.8" />
            <rect x="14.5" y="15.5" width="19" height="9.5" rx="3.5" fill="#14532d" />
            <circle cx="19.5" cy="20" r="2.3" fill="#4ade80" />
            <circle cx="28.5" cy="20" r="2.3" fill="#4ade80" />
            <path d="M21 23 Q24 25 27 23" fill="none" stroke="#bbf7d0" stroke-width="1.3" stroke-linecap="round" />
            <rect x="14" y="30.5" width="20" height="11" rx="4.5" fill="#1e293b" stroke="#22c55e" stroke-width="1.6" />
            <path class="bot-spark" d="M25.2 32.3 L21.6 36.4 H24.2 L23.2 39.8 L26.8 35.6 H24.3 Z" fill="#4ade80" />
            <path d="M13 33 L7.5 28" fill="none" stroke="#4ade80" stroke-width="2.4" stroke-linecap="round" />
            <path d="M35 33 L40.5 28" fill="none" stroke="#4ade80" stroke-width="2.4" stroke-linecap="round" />
          </g>
        </svg>
      `
    }
    if (status === 'blocked' || status === 'waiting') {
      const accent = status === 'waiting' ? '#818cf8' : '#f59e0b'
      const visorBg = status === 'waiting' ? '#312e81' : '#78350f'
      return `
        <svg class="bot-svg robot-blocked" viewBox="0 0 48 48" aria-hidden="true">
          <g class="bot-body-group">
            <line x1="22" y1="8" x2="22" y2="12" stroke="${accent}" stroke-width="2" stroke-linecap="round" />
            <circle cx="22" cy="6.5" r="2.2" fill="${accent}" />
            <rect x="9" y="12" width="26" height="17" rx="6" fill="#0f172a" stroke="${accent}" stroke-width="1.8" />
            <!-- Protective Goggles -->
            <rect x="11.5" y="15.5" width="21" height="8.8" rx="4.2" fill="${visorBg}" stroke="${accent}" stroke-width="1.5" />
            <rect class="bot-visor-scan" x="19" y="17.3" width="6" height="5.2" rx="2.5" fill="#fde68a" />
            <rect x="12" y="30.5" width="20" height="11" rx="4.5" fill="#1e293b" stroke="${accent}" stroke-width="1.6" />
            <line x1="17" y1="36" x2="27" y2="36" stroke="${accent}" stroke-width="2" stroke-linecap="round" stroke-dasharray="3 2.5" />
            <path d="M12 34 L8 37" fill="none" stroke="${accent}" stroke-width="2.2" stroke-linecap="round" />
            <path d="M32 34 L36 37" fill="none" stroke="${accent}" stroke-width="2.2" stroke-linecap="round" />
          </g>
          <!-- Mini Signal Traffic Light -->
          <rect x="38" y="8" width="7" height="15" rx="3" fill="#0f172a" stroke="${accent}" stroke-width="1.2" />
          <circle cx="41.5" cy="11.8" r="1.5" fill="#ef4444" opacity="0.45" />
          <circle class="bot-signal-lamp" cx="41.5" cy="15.5" r="1.8" fill="${accent}" />
          <circle cx="41.5" cy="19.3" r="1.5" fill="#22c55e" opacity="0.3" />
        </svg>
      `
    }
    if (status === 'needs_you') {
      return `
        <svg class="bot-svg robot-needs_you" viewBox="0 0 48 48" aria-hidden="true">
          <circle class="bot-beacon" cx="22" cy="5.5" r="3" fill="#fbbf24" />
          <line x1="22" y1="8" x2="22" y2="12" stroke="#f59e0b" stroke-width="2" />
          <rect x="9" y="12" width="26" height="17" rx="6" fill="#0f172a" stroke="#fbbf24" stroke-width="1.9" />
          <rect x="12.5" y="15.5" width="19" height="9.5" rx="3.5" fill="#78350f" />
          <circle cx="17.5" cy="20" r="2.4" fill="#fde047" />
          <circle cx="26.5" cy="20" r="2.4" fill="#fde047" />
          <circle cx="17.5" cy="19.3" r="0.9" fill="#0f172a" />
          <circle cx="26.5" cy="19.3" r="0.9" fill="#0f172a" />
          <rect x="12" y="30.5" width="20" height="11" rx="4.5" fill="#1e293b" stroke="#f97316" stroke-width="1.6" />
          <text x="22" y="39" text-anchor="middle" fill="#fde047" font-size="9" font-weight="800">!</text>
          <path d="M12 34 L7.5 31" fill="none" stroke="#fbbf24" stroke-width="2.2" stroke-linecap="round" />
          <g class="bot-flag-arm">
            <line x1="33" y1="33" x2="39" y2="25" stroke="#fbbf24" stroke-width="2.2" stroke-linecap="round" />
            <line x1="39" y1="25" x2="39" y2="11" stroke="#f8fafc" stroke-width="1.6" stroke-linecap="round" />
            <polygon points="39,11 47,14.5 39,18.5" fill="#f97316" />
          </g>
        </svg>
      `
    }
    // Done / Completed robot with golden crown + victory hand
    return `
      <svg class="bot-svg robot-done" viewBox="0 0 48 48" aria-hidden="true">
        <polygon class="bot-crown" points="16,12 18,5.5 22,9.2 24,4.5 26,9.2 30,5.5 32,12" fill="#fbbf24" stroke="#f59e0b" stroke-width="1.1" stroke-linejoin="round" />
        <rect x="11" y="12.5" width="26" height="16.5" rx="6" fill="#0f172a" stroke="#34d399" stroke-width="1.7" />
        <rect x="14.5" y="16" width="19" height="9" rx="3.5" fill="#064e3b" />
        <!-- Happy ^ ^ Eyes -->
        <path d="M17.5 21 Q19.5 18.2 21.5 21" fill="none" stroke="#6ee7b7" stroke-width="1.9" stroke-linecap="round" />
        <path d="M26.5 21 Q28.5 18.2 30.5 21" fill="none" stroke="#6ee7b7" stroke-width="1.9" stroke-linecap="round" />
        <rect x="14" y="30.5" width="20" height="11" rx="4.5" fill="#1e293b" stroke="#34d399" stroke-width="1.5" />
        <path d="M20.5 36 L23 38.5 L28 33.5" fill="none" stroke="#6ee7b7" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" />
        <path d="M13 34 L8 37" fill="none" stroke="#34d399" stroke-width="2.1" stroke-linecap="round" />
        <!-- Victory V-sign raised -->
        <path d="M35 33 L40 27" fill="none" stroke="#34d399" stroke-width="2.2" stroke-linecap="round" />
        <path d="M39.5 27 L38 22.5 M40.5 27 L43 23" fill="none" stroke="#6ee7b7" stroke-width="1.8" stroke-linecap="round" />
      </svg>
    `
  }

  // ---------------------------------------------------------------------------
  // Client-side DAG Topological Layout (mirrors src/dag.ts geometry)
  // ---------------------------------------------------------------------------
  function computeClientDagLayout(visibleNodes, visibleEdges, direction) {
    const nodeWidth = direction === 'LR' ? 218 : 244
    const nodeHeight = 108
    const layerGap = direction === 'LR' ? 58 : 54
    const siblingGap = 18
    const paddingX = 18
    const paddingY = direction === 'LR' ? 32 : 18

    if (!visibleNodes.length) {
      return { direction, width: 320, height: 120, layerCount: 0, nodes: {}, edges: [] }
    }

    const visibleSet = new Set(visibleNodes.map((n) => n.number))
    const filteredEdges = visibleEdges.filter((e) => visibleSet.has(e.from) && visibleSet.has(e.to))
    const acyclic = filteredEdges.filter((e) => !e.isCycle)

    const inDeg = new Map()
    const outAdj = new Map()
    const inAdj = new Map()
    for (const n of visibleNodes) {
      inDeg.set(n.number, 0)
      outAdj.set(n.number, [])
      inAdj.set(n.number, [])
    }
    for (const e of acyclic) {
      outAdj.get(e.from).push(e.to)
      inAdj.get(e.to).push(e.from)
      inDeg.set(e.to, (inDeg.get(e.to) || 0) + 1)
    }

    const layers = new Map()
    const queue = []
    for (const n of visibleNodes) {
      layers.set(n.number, 0)
      if ((inDeg.get(n.number) || 0) === 0) queue.push(n.number)
    }
    let head = 0
    while (head < queue.length) {
      const u = queue[head++]
      const ul = layers.get(u) || 0
      for (const v of outAdj.get(u) || []) {
        if (ul + 1 > (layers.get(v) || 0)) layers.set(v, ul + 1)
        const nxt = (inDeg.get(v) || 1) - 1
        inDeg.set(v, nxt)
        if (nxt === 0) queue.push(v)
      }
    }

    const byLayer = new Map()
    let maxLayer = 0
    for (const n of visibleNodes) {
      const l = layers.get(n.number) || 0
      if (l > maxLayer) maxLayer = l
      if (!byLayer.has(l)) byLayer.set(l, [])
      byLayer.get(l).push(n)
    }

    const laneOrder = new Map()
    let maxCountInLayer = 1
    for (let l = 0; l <= maxLayer; l++) {
      const grp = byLayer.get(l) || []
      grp.sort((a, b) => {
        if (l > 0) {
          const pa = inAdj.get(a.number) || []
          const pb = inAdj.get(b.number) || []
          const avgA = pa.length ? pa.reduce((s, p) => s + (laneOrder.get(p) || 0), 0) / pa.length : 999
          const avgB = pb.length ? pb.reduce((s, p) => s + (laneOrder.get(p) || 0), 0) / pb.length : 999
          if (avgA !== avgB) return avgA - avgB
        }
        if (a.componentId !== b.componentId) return a.componentId - b.componentId
        return b.number - a.number
      })
      grp.forEach((n, idx) => laneOrder.set(n.number, idx))
      if (grp.length > maxCountInLayer) maxCountInLayer = grp.length
    }

    const layerCount = maxLayer + 1
    const pos = {}
    let width = 0
    let height = 0

    if (direction === 'LR') {
      const maxColH = maxCountInLayer * nodeHeight + Math.max(0, maxCountInLayer - 1) * siblingGap
      for (let l = 0; l < layerCount; l++) {
        const grp = byLayer.get(l) || []
        const colH = grp.length * nodeHeight + Math.max(0, grp.length - 1) * siblingGap
        const startY = paddingY + Math.round((maxColH - colH) / 2)
        const x = paddingX + l * (nodeWidth + layerGap)
        grp.forEach((n, idx) => {
          pos[n.number] = {
            number: n.number,
            layer: l,
            x,
            y: startY + idx * (nodeHeight + siblingGap),
            width: nodeWidth,
            height: nodeHeight
          }
        })
      }
      width = paddingX * 2 + layerCount * nodeWidth + Math.max(0, layerCount - 1) * layerGap
      height = paddingY + 18 + maxColH
    } else {
      const maxRowW = maxCountInLayer * nodeWidth + Math.max(0, maxCountInLayer - 1) * siblingGap
      for (let l = 0; l < layerCount; l++) {
        const grp = byLayer.get(l) || []
        const rowW = grp.length * nodeWidth + Math.max(0, grp.length - 1) * siblingGap
        const startX = paddingX + Math.round((maxRowW - rowW) / 2)
        const y = paddingY + l * (nodeHeight + layerGap)
        grp.forEach((n, idx) => {
          pos[n.number] = {
            number: n.number,
            layer: l,
            x: startX + idx * (nodeWidth + siblingGap),
            y,
            width: nodeWidth,
            height: nodeHeight
          }
        })
      }
      width = paddingX * 2 + maxRowW
      height = paddingY * 2 + layerCount * nodeHeight + Math.max(0, layerCount - 1) * layerGap
    }

    const layoutEdges = []
    for (const e of filteredEdges) {
      const src = pos[e.from]
      const dst = pos[e.to]
      if (!src || !dst) continue
      let startX, startY, endX, endY, path
      if (direction === 'LR') {
        startX = src.x + src.width
        startY = src.y + Math.round(src.height / 2)
        endX = dst.x
        endY = dst.y + Math.round(dst.height / 2)
        if (e.isCycle || endX <= startX) {
          const arcY = Math.min(src.y, dst.y) - 28
          path = `M ${startX} ${startY} C ${startX + 36} ${arcY}, ${endX - 36} ${arcY}, ${endX} ${endY}`
        } else {
          const dx = Math.max(28, Math.round((endX - startX) * 0.5))
          path = `M ${startX} ${startY} C ${startX + dx} ${startY}, ${endX - dx} ${endY}, ${endX} ${endY}`
        }
      } else {
        startX = src.x + Math.round(src.width / 2)
        startY = src.y + src.height
        endX = dst.x + Math.round(dst.width / 2)
        endY = dst.y
        if (e.isCycle || endY <= startY) {
          const arcX = Math.max(src.x + src.width, dst.x + dst.width) + 32
          path = `M ${startX} ${startY} C ${arcX} ${startY + 20}, ${arcX} ${endY - 20}, ${endX} ${endY}`
        } else {
          const dy = Math.max(24, Math.round((endY - startY) * 0.5))
          path = `M ${startX} ${startY} C ${startX} ${startY + dy}, ${endX} ${endY - dy}, ${endX} ${endY}`
        }
      }
      layoutEdges.push({ ...e, path, startX, startY, endX, endY })
    }

    return { direction, width, height, layerCount, nodes: pos, edges: layoutEdges, paddingX, nodeWidth, layerGap }
  }

  function collectRelatedSet(focusNum, edges) {
    if (focusNum == null) return null
    const related = new Set([focusNum])
    // BFS upstream
    const upQ = [focusNum]
    while (upQ.length) {
      const cur = upQ.shift()
      for (const e of edges) {
        if (e.to === cur && !related.has(e.from)) {
          related.add(e.from)
          upQ.push(e.from)
        }
      }
    }
    // BFS downstream
    const dnQ = [focusNum]
    while (dnQ.length) {
      const cur = dnQ.shift()
      for (const e of edges) {
        if (e.from === cur && !related.has(e.to)) {
          related.add(e.to)
          dnQ.push(e.to)
        }
      }
    }
    return related
  }

  // ---------------------------------------------------------------------------
  // Data Fetching via Orca Plugin Worker Bridge
  // ---------------------------------------------------------------------------
  async function requestWorker(name, input) {
    if (!window.orca || !window.orca.plugin || typeof window.orca.plugin.request !== 'function') {
      throw new Error('Orca plugin worker bridge unavailable')
    }
    return window.orca.plugin.request(name, input, { timeoutMs: REQUEST_TIMEOUT_MS })
  }

  function snapshotDataSignature(snap) {
    if (!snap || typeof snap !== 'object') return ''
    try {
      return JSON.stringify(snap, (k, v) => (k === 'updatedAt' ? 0 : v))
    } catch {
      return String(Date.now())
    }
  }

  function updateFooterTimestampOnly(ts) {
    const el = document.querySelector('.cmd-footer-sync')
    if (el && ts) {
      el.textContent = `更新于 ${formatAgo(ts)}前 · 15s 自动同步`
    }
  }

  function setRefreshButtonSpinning(spinning) {
    const btn = document.querySelector('[data-action="refresh-all"]')
    if (!btn) return
    btn.classList.toggle('spinning', Boolean(spinning))
    if (spinning) btn.setAttribute('disabled', '')
    else btn.removeAttribute('disabled')
  }

  function getGlobalNeedsYouItems() {
    const dagList =
      state.dag && Array.isArray(state.dag.globalNeedsYouItems)
        ? state.dag.globalNeedsYouItems
        : state.dag && Array.isArray(state.dag.nodes)
          ? state.dag.nodes.filter((n) => n.dagStatus === 'needs_you')
          : []
    const boardList =
      state.board && Array.isArray(state.board.needsYouItems) ? state.board.needsYouItems : []
    const dagTs = (state.dag && state.dag.updatedAt) || 0
    const boardTs = (state.board && state.board.updatedAt) || 0
    const primary = dagTs >= boardTs ? dagList : boardList
    const secondary = dagTs >= boardTs ? boardList : dagList
    if (primary.length > 0) return primary
    if (secondary.length > 0) return secondary
    return []
  }

  function decisionPickKey(node, qIdx) {
    return `${(node && node.botName) || ''}:${node ? node.number : ''}:${qIdx}`
  }

  function getDecisionPicksForQuestion(node, qIdx, dec) {
    const scopedKey = decisionPickKey(node, qIdx)
    if (Array.isArray(state.decisionPicks[scopedKey])) {
      return state.decisionPicks[scopedKey]
    }
    const legacyKey = `${node.number}:${qIdx}`
    if (Array.isArray(state.decisionPicks[legacyKey])) {
      return state.decisionPicks[legacyKey]
    }
    const rec = (dec.replies || []).find((r) => r && r.recommended)
    return rec ? [rec.label] : []
  }

  function findSelectedNode(allNodes) {
    if (state.selectedNodeNum == null || !Array.isArray(allNodes)) return null
    if (state.selectedNodeBot) {
      const exact = allNodes.find(
        (n) => n.number === state.selectedNodeNum && n.botName === state.selectedNodeBot
      )
      if (exact) return exact
    }
    return allNodes.find((n) => n.number === state.selectedNodeNum) || null
  }

  function scrollElementIntoViewSafe(selector) {
    try {
      if (!document || typeof document.querySelector !== 'function') return
      const el = document.querySelector(selector)
      if (el && typeof el.scrollIntoView === 'function') {
        el.scrollIntoView({ behavior: 'smooth', block: 'nearest' })
      }
    } catch {
      // ignore in non-DOM test environments
    }
  }

  function buildDecisionReplyText(node) {
    const decisions = Array.isArray(node.questionDecisions) ? node.questionDecisions : []
    if (!decisions.length) return ''
    const lines = []
    decisions.forEach((dec, idx) => {
      const picked = getDecisionPicksForQuestion(node, idx, dec)
      if (picked.length > 0) {
        lines.push(`${idx + 1}. ${dec.question}\n   → ${picked.join(' / ')}`)
      }
    })
    if (!lines.length) return ''
    return `关于 Item #${node.number}（${node.shortTitle || node.title}）的拍板选择：\n${lines.join('\n')}`
  }

  async function copyTextSafe(text) {
    if (!text) return false
    try {
      if (navigator.clipboard && typeof navigator.clipboard.writeText === 'function') {
        await navigator.clipboard.writeText(text)
        return true
      }
    } catch {
      // fall through to execCommand fallback
    }
    try {
      const ta = document.createElement('textarea')
      ta.value = text
      ta.setAttribute('readonly', '')
      ta.className = 'sr-copy-area'
      document.body.appendChild(ta)
      ta.select()
      const ok = document.execCommand('copy')
      document.body.removeChild(ta)
      return Boolean(ok)
    } catch {
      return false
    }
  }

  async function openItemInOrca(botName, chatId, itemNumber, copiedText, extra) {
    if (!botName && !(extra && extra.workspaceId)) {
      const errMsg = '缺少目标 Bot 或工作区信息，无法自动跳转'
      state.dagActionError = errMsg
      state.boardError = errMsg
      render()
      return
    }
    const itemKey = `${botName || ''}:${itemNumber != null ? itemNumber : chatId || ''}`
    state.openingItemKey = itemKey
    state.dagActionError = null
    state.boardError = null
    let copied = false
    if (copiedText) {
      copied = await copyTextSafe(copiedText)
    }
    try {
      const res = await requestWorker('dag.openItem', {
        botName: botName || '',
        environment: (extra && extra.environment) || null,
        chatId: chatId || null,
        itemNumber: Number.isInteger(itemNumber) ? itemNumber : null,
        workspaceId: (extra && extra.workspaceId) || null,
        terminalId: (extra && extra.terminalId) || null
      })
      const prefix = copied ? '已复制所选答复 · ' : copiedText ? '未能自动写入剪贴板 · ' : ''
      if (res && res.ok) {
        const msg = `${prefix}${res.message || `已跳转至 Bot「${botName}」`}`
        state.dagActionNotice = msg
        state.boardNotice = msg
      } else {
        const errMsg = `${prefix}${(res && res.message) || `未能自动打开 Bot「${botName}」`}`
        state.dagActionError = errMsg
        state.boardError = errMsg
      }
    } catch (err) {
      const msg = err && err.message ? err.message : String(err)
      state.dagActionError = `跳转失败：${msg}`
      state.boardError = `跳转失败：${msg}`
    } finally {
      if (state.openingItemKey === itemKey) state.openingItemKey = null
    }
    render()
  }

  function getGlobalChatStats() {
    const dagCs = state.dag && state.dag.chatStats ? state.dag.chatStats : null
    const boardCs = state.board && state.board.chatStats ? state.board.chatStats : null
    const dagTs = (state.dag && state.dag.updatedAt) || 0
    const boardTs = (state.board && state.board.updatedAt) || 0
    const primary = dagTs >= boardTs ? dagCs || boardCs : boardCs || dagCs
    if (!primary) {
      return { running: 0, items: [], globalRunning: 0, globalItems: [], byBot: {} }
    }
    const globalItems = Array.isArray(primary.globalItems)
      ? primary.globalItems
      : Array.isArray(primary.items)
        ? primary.items
        : []
    const globalRunning = Number.isFinite(primary.globalRunning)
      ? primary.globalRunning
      : globalItems.length
    return {
      running: globalRunning,
      items: globalItems,
      globalRunning,
      globalItems,
      byBot: primary.byBot || {}
    }
  }

  function isDagActiveChatsOpen() {
    if (state.dagShowActiveChats !== null) return Boolean(state.dagShowActiveChats)
    const dag = state.dag
    if (!dag) return false
    const cs = dag.chatStats || {}
    const scopedRunning = Number.isFinite(cs.running)
      ? cs.running
      : Array.isArray(cs.items)
        ? cs.items.length
        : Number(dag.stats && dag.stats.runningChats) || 0
    const globalItems = Array.isArray(cs.globalItems) ? cs.globalItems : []
    const otherCount =
      dag.selectedBot === 'all'
        ? 0
        : globalItems.filter((c) => c.botId !== dag.selectedBot).length
    return scopedRunning > 0 || otherCount > 0
  }

  function isBoardActiveChatsOpen() {
    if (state.boardShowActiveChats !== null) return Boolean(state.boardShowActiveChats)
    const cs = (state.board && state.board.chatStats) || getGlobalChatStats()
    const running = Number.isFinite(cs.globalRunning)
      ? cs.globalRunning
      : Number.isFinite(cs.running)
        ? cs.running
        : Array.isArray(cs.items)
          ? cs.items.length
          : 0
    return running > 0
  }

  function wantsClosedDagItems() {
    return Boolean(
      state.showDone ||
        state.statusFilter === 'done' ||
        state.planningShowCompletedGroups ||
        Object.values(state.planningExpandedDoneGroups || {}).some(Boolean)
    )
  }

  async function refreshDag(force) {
    if (dagInFlight) {
      if (force) pendingDagForce = true
      return
    }
    dagInFlight = true
    const hadData = Boolean(state.dag)
    if (!hadData) {
      state.dagLoading = true
      render()
    } else if (force) {
      setRefreshButtonSpinning(true)
    }
    let shouldRender = !hadData || Boolean(force)
    try {
      const input = { force: Boolean(force) }
      if (state.selectedBot) input.botName = state.selectedBot
      if (state.selectedHost && state.selectedHost !== 'all') {
        input.environment = state.selectedHost
      }
      if (wantsClosedDagItems()) {
        input.showDone = true
      }
      const snap = await requestWorker('dag.get', input)
      const nextKey = snapshotDataSignature(snap)
      const prevBot = state.selectedBot
      state.dag = snap
      state.dagError = null
      saveDagToLocalStorage(snap)
      if (snap && typeof snap.selectedHost === 'string' && snap.selectedHost) {
        state.selectedHost = snap.selectedHost
      }
      if (!state.selectedBot && snap && snap.selectedBot) {
        state.selectedBot = snap.selectedBot
      }
      // Clear selection if selected node vanished
      if (state.selectedNodeNum != null && snap && Array.isArray(snap.nodes)) {
        if (!snap.nodes.some((n) => n.number === state.selectedNodeNum)) {
          state.selectedNodeNum = null
          shouldRender = true
        }
      }
      if (nextKey !== lastDagPayloadKey || state.selectedBot !== prevBot) {
        lastDagPayloadKey = nextKey
        shouldRender = true
      }
    } catch (err) {
      state.dagError = err && err.message ? err.message : String(err)
      shouldRender = true
    } finally {
      dagInFlight = false
      state.dagLoading = false
      if (shouldRender) {
        render()
      } else {
        setRefreshButtonSpinning(false)
        updateFooterTimestampOnly(state.dag && state.dag.updatedAt)
      }
      if (pendingDagForce) {
        pendingDagForce = false
        void refreshDag(true)
      }
    }
  }

  async function refreshBoard(force) {
    if (boardInFlight) return
    boardInFlight = true
    const hadData = Boolean(state.board)
    if (!hadData) {
      state.boardLoading = true
      render()
    } else if (force) {
      setRefreshButtonSpinning(true)
    }
    let shouldRender = !hadData || Boolean(force)
    try {
      const snap = await requestWorker('board.get', undefined)
      const nextKey = snapshotDataSignature(snap)
      state.board = snap
      state.boardError = null
      if (nextKey !== lastBoardPayloadKey) {
        lastBoardPayloadKey = nextKey
        shouldRender = true
      }
    } catch (err) {
      state.boardError = err && err.message ? err.message : String(err)
      shouldRender = true
    } finally {
      boardInFlight = false
      state.boardLoading = false
      if (shouldRender) {
        render()
      } else {
        setRefreshButtonSpinning(false)
        updateFooterTimestampOnly(state.board && state.board.updatedAt)
      }
    }
  }

  // ---------------------------------------------------------------------------
  // Rendering: Robot Card
  // ---------------------------------------------------------------------------
  function shortAgentName(agent) {
    if (!agent) return ''
    const a = String(agent).trim().toLowerCase()
    if (a === 'antigravity') return 'agy'
    if (a === 'claude-code' || a === 'claude_code') return 'claude'
    return a
  }

  function renderLinearBadge(linearIssue, opts) {
    if (!linearIssue || !linearIssue.key || !linearIssue.url) return ''
    const variant = (opts && opts.variant) || 'compact'
    const key = String(linearIssue.key)
    const url = String(linearIssue.url)
    const label = variant === 'drawer' ? `Linear: ${key} ↗` : key
    const extraCls = variant === 'drawer' ? ' linear-badge-drawer' : ''
    return `<button type="button" class="linear-badge${extraCls}" data-action="open-linear" data-url="${esc(url)}" title="在 Linear 打开 ${esc(key)}"><span class="linear-badge-dot" aria-hidden="true"></span><span>${esc(label)}</span></button>`
  }

  function renderPriorityBadge(priority) {
    if (!priority) return ''
    const p = String(priority).toUpperCase()
    if (p !== 'P0' && p !== 'P1' && p !== 'P2' && p !== 'P3') return ''
    const cls = `prio-badge prio-${p.toLowerCase()}`
    const titleMap = {
      P0: 'P0 · 最高优先级',
      P1: 'P1 · 高优先级',
      P2: 'P2 · 中优先级',
      P3: 'P3 · 低优先级'
    }
    return `<span class="${cls}" title="${titleMap[p] || p}">${esc(p)}</span>`
  }

  function renderDueBadge(due, opts) {
    if (!due || !due.label) return ''
    const urgency = due.urgency || 'normal'
    const cls = `due-badge due-${esc(urgency)}`
    const icon =
      urgency === 'overdue' || urgency === 'today'
        ? '⏰'
        : urgency === 'urgent'
          ? '🔥'
          : '📅'
    const text =
      opts && opts.verbose && due.date
        ? `${due.label} (${due.date})`
        : due.label
    const tip = due.date ? `截止日期：${due.date}（${due.label}）` : due.label
    return `<span class="${cls}" title="${esc(tip)}"><span aria-hidden="true">${icon}</span><span>${esc(text)}</span></span>`
  }

  function isScheduledWaitingNode(node) {
    return Boolean(
      node &&
        node.dagStatus === 'waiting' &&
        node.autoWake &&
        node.autoWake.enabled &&
        node.autoWake.horizon !== 'none'
    )
  }

  function isMultiDayScheduledWaitingNode(node) {
    return Boolean(isScheduledWaitingNode(node) && node.autoWake.horizon === 'scheduled')
  }

  function shortAutoWakeTime(autoWake) {
    if (!autoWake || !autoWake.label) return ''
    return String(autoWake.label)
      .replace(/^⏰\s*/, '')
      .replace(/\s*自动启动$/, '')
      .trim()
  }

  function sortWaitingNodesByWake(nodes) {
    return [...(nodes || [])].sort((a, b) => {
      const aSched = isScheduledWaitingNode(a) ? 0 : 1
      const bSched = isScheduledWaitingNode(b) ? 0 : 1
      if (aSched !== bSched) return aSched - bSched
      const aMs =
        a && a.autoWake && Number.isFinite(a.autoWake.nextRunAtMs)
          ? a.autoWake.nextRunAtMs
          : Number.POSITIVE_INFINITY
      const bMs =
        b && b.autoWake && Number.isFinite(b.autoWake.nextRunAtMs)
          ? b.autoWake.nextRunAtMs
          : Number.POSITIVE_INFINITY
      if (aMs !== bMs) return aMs - bMs
      return (a.number || 0) - (b.number || 0)
    })
  }

  function renderAutoWakeBadge(autoWake, opts) {
    const compact = Boolean(opts && opts.compact)
    if (!autoWake || !autoWake.enabled || autoWake.horizon === 'none') {
      return `<span class="auto-wake-badge wake-none${compact ? ' is-compact' : ''}" title="未检测到已启用的定时自动唤醒任务，请检查是否需要人工跟进或补设 Automation">⚠️ 未设自动唤醒</span>`
    }
    const horizon = autoWake.horizon === 'imminent' ? 'imminent' : 'scheduled'
    const autoShortId =
      autoWake.automationId && typeof autoWake.automationId === 'string'
        ? autoWake.automationId.slice(0, 8)
        : ''
    const tipParts = [autoWake.label]
    if (autoWake.automationName) {
      tipParts.push(
        `定时任务：${autoWake.automationName}${autoShortId ? ` (${autoShortId})` : ''}`
      )
    } else if (autoShortId) {
      tipParts.push(`Automation: ${autoShortId}`)
    }
    if (horizon === 'imminent') tipParts.push('24h 内即将自动唤醒')
    else tipParts.push('跨天定时挂起 · 到点自动启动')
    const text = compact ? autoWake.label.replace(/\s*自动启动$/, ' 自启') : autoWake.label
    return `<span class="auto-wake-badge wake-${horizon}${compact ? ' is-compact' : ''}" title="${esc(tipParts.join(' · '))}">${esc(text)}</span>`
  }

  function getGlobalWaitingItems() {
    const nodes = (state.dag && Array.isArray(state.dag.nodes) ? state.dag.nodes : []).filter(
      (n) => n && n.dagStatus === 'waiting'
    )
    return sortWaitingNodesByWake(nodes)
  }

  const CLIENT_PRIO_RANK = { P0: 0, P1: 1, P2: 2, P3: 3 }
  const CLIENT_PLANNING_STATUS_RANK = {
    needs_you: 0,
    working: 1,
    ready: 2,
    blocked: 3,
    waiting: 4,
    done: 5,
    cancelled: 6
  }

  function clientPriorityRank(p) {
    return p && Object.prototype.hasOwnProperty.call(CLIENT_PRIO_RANK, p) ? CLIENT_PRIO_RANK[p] : 4
  }

  function clientLatestActivityMs(node) {
    let ts = Math.max(node.updatedAt || 0, node.createdAt || 0, node.closedAt || 0)
    if (Array.isArray(node.activeWorkers)) {
      for (const w of node.activeWorkers) {
        if (w && typeof w.startedAt === 'number' && w.startedAt > ts) ts = w.startedAt
      }
    }
    return ts
  }

  function sortPlanningNodesClient(nodes, sortMode) {
    return [...nodes].sort((a, b) => {
      const aTerm = a.dagStatus === 'done' || a.dagStatus === 'cancelled' ? 1 : 0
      const bTerm = b.dagStatus === 'done' || b.dagStatus === 'cancelled' ? 1 : 0
      if (aTerm !== bTerm) return aTerm - bTerm

      const aPrio = clientPriorityRank(a.priority)
      const bPrio = clientPriorityRank(b.priority)
      const aDue = a.due && typeof a.due.daysRemaining === 'number' ? a.due.daysRemaining : Infinity
      const bDue = b.due && typeof b.due.daysRemaining === 'number' ? b.due.daysRemaining : Infinity
      const aStat =
        Object.prototype.hasOwnProperty.call(CLIENT_PLANNING_STATUS_RANK, a.dagStatus)
          ? CLIENT_PLANNING_STATUS_RANK[a.dagStatus]
          : 9
      const bStat =
        Object.prototype.hasOwnProperty.call(CLIENT_PLANNING_STATUS_RANK, b.dagStatus)
          ? CLIENT_PLANNING_STATUS_RANK[b.dagStatus]
          : 9
      const aAct = clientLatestActivityMs(a)
      const bAct = clientLatestActivityMs(b)

      if (sortMode === 'due') {
        if (aDue !== bDue) return aDue - bDue
        if (aPrio !== bPrio) return aPrio - bPrio
        if (aStat !== bStat) return aStat - bStat
        if (aAct !== bAct) return bAct - aAct
        return b.number - a.number
      }

      if (sortMode === 'recent') {
        if (aAct !== bAct) return bAct - aAct
        if (aPrio !== bPrio) return aPrio - bPrio
        if (aDue !== bDue) return aDue - bDue
        return b.number - a.number
      }

      // Default: priority (P0 -> P3 -> unspecified)
      if (aPrio !== bPrio) return aPrio - bPrio
      if (aDue !== bDue) return aDue - bDue
      if (aStat !== bStat) return aStat - bStat
      if (aAct !== bAct) return bAct - aAct
      return b.number - a.number
    })
  }

  function resolveNodeGroupKey(node, groupBy) {
    if (groupBy === 'bot') {
      return ((node.botName || '').trim() || '未分组').toLowerCase()
    }
    return ((node.project || node.botName || '').trim() || '未分组').toLowerCase()
  }

  function buildClientPlanningGroups(dag, groupBy) {
    const allNodes = (dag && Array.isArray(dag.nodes) ? dag.nodes : []).filter(
      (n) => n && n.dagStatus !== 'cancelled'
    )
    const precomputed =
      groupBy === 'bot'
        ? dag && Array.isArray(dag.botProjects)
          ? dag.botProjects
          : null
        : dag && Array.isArray(dag.projects)
          ? dag.projects
          : null

    const nodesByKey = new Map()
    for (const n of allNodes) {
      const key = resolveNodeGroupKey(n, groupBy)
      if (!nodesByKey.has(key)) nodesByKey.set(key, [])
      nodesByKey.get(key).push(n)
    }

    if (precomputed && precomputed.length > 0) {
      return precomputed.map((summary) => ({
        summary,
        nodes: nodesByKey.get(summary.key) || []
      }))
    }

    // Fallback aggregation when snapshot has no precomputed summaries (e.g. older snapshots)
    const groups = []
    for (const [key, list] of nodesByKey.entries()) {
      const first = list[0]
      const label =
        groupBy === 'bot'
          ? (first && first.botName) || '未分组'
          : (first && (first.project || first.botName)) || '未分组'
      const source =
        groupBy === 'bot'
          ? label === '未分组'
            ? 'ungrouped'
            : 'bot'
          : (first && first.projectSource) || (first && first.botName ? 'bot' : 'ungrouped')
      let done = 0
      let open = 0
      let inProgress = 0
      let needsYou = 0
      let blocked = 0
      let waiting = 0
      let ready = 0
      let overdueOrUrgent = 0
      let topPriority = null
      let nextDue = null
      for (const n of list) {
        if (n.dagStatus === 'done') {
          done += 1
          continue
        }
        open += 1
        if (n.dagStatus === 'working') inProgress += 1
        else if (n.dagStatus === 'needs_you') needsYou += 1
        else if (n.dagStatus === 'blocked') blocked += 1
        else if (n.dagStatus === 'waiting') waiting += 1
        else ready += 1
        if (n.priority && clientPriorityRank(n.priority) < clientPriorityRank(topPriority)) {
          topPriority = n.priority
        }
        if (n.due && typeof n.due.daysRemaining === 'number') {
          if (n.due.daysRemaining <= 7) overdueOrUrgent += 1
          if (!nextDue || n.due.daysRemaining < nextDue.daysRemaining) nextDue = n.due
        }
      }
      const total = done + open
      groups.push({
        summary: {
          key,
          label,
          source,
          done,
          total,
          open,
          completionPct: total > 0 ? Math.round((done / total) * 100) : 0,
          inProgress,
          needsYou,
          blocked,
          waiting,
          ready,
          overdueOrUrgent,
          topPriority,
          nextDue
        },
        nodes: list
      })
    }
    groups.sort((a, b) => {
      const ao = a.summary.open > 0 ? 0 : 1
      const bo = b.summary.open > 0 ? 0 : 1
      if (ao !== bo) return ao - bo
      if (a.summary.overdueOrUrgent !== b.summary.overdueOrUrgent) {
        return b.summary.overdueOrUrgent - a.summary.overdueOrUrgent
      }
      const ap = clientPriorityRank(a.summary.topPriority)
      const bp = clientPriorityRank(b.summary.topPriority)
      if (ap !== bp) return ap - bp
      return b.summary.open - a.summary.open
    })
    return groups
  }

  function renderLinearStatusBadge(node, liveWorker) {
    if (liveWorker) {
      const age = liveWorker.startedAt ? formatAgo(liveWorker.startedAt) : ''
      return `<span class="qbadge op-status-badge"><span class="sq sq-ok"></span><span>Worker${age ? ` · ${esc(age)}` : ''}</span></span>`
    }
    if (node.dagStatus === 'working') {
      return `<span class="qbadge op-status-badge"><span class="sq sq-ok"></span><span>Running</span></span>`
    }
    if (node.dagStatus === 'needs_you') {
      return `<span class="qbadge qbadge-hot op-status-badge"><span class="sq sq-hot"></span><span>待拍板</span></span>`
    }
    if (node.dagStatus === 'blocked') {
      return `<span class="qbadge qbadge-warn op-status-badge"><span class="sq sq-warn"></span><span>阻塞</span></span>`
    }
    if (node.dagStatus === 'waiting') {
      const wakeShort = node.autoWake && node.autoWake.enabled ? shortAutoWakeTime(node.autoWake) : ''
      return `<span class="qbadge op-status-badge"><span class="sq ${node.autoWake && node.autoWake.enabled ? 'sq-mute' : 'sq-warn'}"></span><span>${wakeShort ? esc(wakeShort) : '等待'}</span></span>`
    }
    if (node.dagStatus === 'ready') {
      return `<span class="qbadge op-status-badge"><span class="sq sq-mute"></span><span>可并发</span></span>`
    }
    return `<span class="qbadge op-status-badge"><span class="sq sq-mute"></span><span>已结项</span></span>`
  }

  function renderRobotCard(node, opts) {
    const meta = statusMeta(node.dagStatus)
    const isSelected = state.selectedNodeNum === node.number
    const dimmed = opts && opts.dimmed ? 'dimmed' : ''
    const selectedCls = isSelected ? 'selected' : ''

    const liveWorker = node.activeWorkers && node.activeWorkers[0]
    const linearBadgeHtml = renderLinearBadge(node.linearIssue)
    const priorityBadgeHtml = renderPriorityBadge(node.priority)
    const dueBadgeHtml =
      node.dagStatus !== 'done' && node.dagStatus !== 'cancelled'
        ? renderDueBadge(node.due)
        : ''

    // Compact 2-line Linear list row for non-SVG list containers (Scheme A v0.9.0)
    if (!(opts && opts.showPorts)) {
      const subParts = []
      if (node.botName) subParts.push(`bot:${node.botName}`)
      if (liveWorker) {
        const ag = liveWorker.agent ? shortAgentName(liveWorker.agent) : ''
        if (ag) subParts.push(ag)
        if (liveWorker.title && liveWorker.title !== node.shortTitle) subParts.push(liveWorker.title.slice(0, 32))
      } else if (node.activeBlockers && node.activeBlockers.length > 0) {
        subParts.push(`等 ${node.activeBlockers.map((b) => `#${b}`).join(', ')}`)
      } else if (node.dagStatus === 'needs_you') {
        subParts.push(node.questionGist ? node.questionGist.slice(0, 38) : '等待你的决策 · 点击拍板')
      } else if (node.dagStatus === 'waiting') {
        if (node.autoWake && node.autoWake.enabled) {
          subParts.push(node.autoWake.label || '已设自动唤醒')
        } else {
          subParts.push('⚠️ 未设自动唤醒')
        }
      } else if (node.dagStatus === 'done') {
        subParts.push(node.closedAt ? `${formatAgo(node.closedAt)}前结项` : '已完成')
      } else if (node.chatTitle) {
        subParts.push(node.chatTitle)
      } else if (node.project) {
        subParts.push(node.project)
      } else if (node.dagStatus === 'ready') {
        subParts.push('无阻塞 · 可随时派发')
      }
      if (node.dependents && node.dependents.length > 0) {
        subParts.push(`→ ${node.dependents.length} 下游`)
      }

      const statusBadgeHtml = renderLinearStatusBadge(node, liveWorker)
      return `
        <div
          role="button"
          tabindex="0"
          class="robot-card is-linear-row op-row status-${esc(node.dagStatus)} ${selectedCls} ${dimmed}"
          data-action="select-node"
          data-node="${node.number}"
          data-bot="${esc(node.botName || '')}"
        >
          <div class="op-row-body">
            <div class="op-row-top">
              <div class="op-row-title-wrap">
                <span class="item-num mono">#${node.number}</span>
                <span class="card-title op-row-main" title="${esc(node.title)}">${esc(node.shortTitle || node.title)}</span>
              </div>
              ${statusBadgeHtml}
            </div>
            <div class="op-row-bottom">
              <div class="op-row-sub">${priorityBadgeHtml}<span class="op-row-meta-text">${esc(subParts.join(' · '))}</span></div>
              <div class="op-row-extras">${dueBadgeHtml}${linearBadgeHtml}</div>
            </div>
          </div>
        </div>
      `
    }

    let footLeft = ''
    if (liveWorker) {
      const ag = liveWorker.agent ? `${shortAgentName(liveWorker.agent)} · ` : ''
      const age = liveWorker.startedAt ? ` ${formatAgo(liveWorker.startedAt)}` : ''
      footLeft = `<span class="mini-chip worker-live" title="${esc(liveWorker.title)}">⚙ ${esc(ag)}${esc(liveWorker.state)}${esc(age)}</span>`
    } else if (node.activeBlockers && node.activeBlockers.length > 0) {
      const bStr = node.activeBlockers.map((b) => `#${b}`).join(', ')
      footLeft = `<span class="mini-chip blocker-chip">🔒 等 ${esc(bStr)}</span>`
    } else if (node.dagStatus === 'ready') {
      footLeft = `<span class="mini-chip worker-live">🚀 无阻塞 · 可派发</span>`
    } else if (node.dagStatus === 'needs_you') {
      footLeft = `<span class="mini-chip blocker-chip">⚑ 待你拍板 · 点击查看</span>`
    } else if (node.dagStatus === 'waiting') {
      footLeft = renderAutoWakeBadge(node.autoWake)
    } else if (node.dagStatus === 'done') {
      footLeft = `<span class="mini-chip">✓ ${node.closedAt ? formatAgo(node.closedAt) + '前结项' : '已完成'}</span>`
    } else if (node.chatTitle) {
      footLeft = `<span class="mini-chip">#${esc(node.chatTitle)}</span>`
    }

    let footRight = ''
    if (node.cycleDependsOn && node.cycleDependsOn.length > 0) {
      footRight = `<span class="mini-chip cycle-chip" title="检测到循环依赖并自动断开">⚠ 环路</span>`
    } else if (node.dependents && node.dependents.length > 0) {
      footRight = `<span class="mini-chip">→ ${node.dependents.length} 下游</span>`
    } else if (node.chatTitle && liveWorker) {
      footRight = `<span class="mini-chip">${esc(node.chatTitle)}</span>`
    }

    const portsHtml = `
      ${node.dependsOn && node.dependsOn.length ? `<span class="dag-port dag-port-in-${opts.dir.toLowerCase()}"></span>` : ''}
      ${node.dependents && node.dependents.length ? `<span class="dag-port dag-port-out-${opts.dir.toLowerCase()}"></span>` : ''}
    `

    return `
      <div
        role="button"
        tabindex="0"
        class="robot-card status-${esc(node.dagStatus)} ${selectedCls} ${dimmed}"
        data-action="select-node"
        data-node="${node.number}"
        data-bot="${esc(node.botName || '')}"
      >
        ${portsHtml}
        <div class="card-top">
          <div class="robot-avatar-box">
            ${renderRobotSvg(node.dagStatus)}
          </div>
          <div class="card-head-info">
            <div class="card-id-row">
              <span class="item-num mono">#${node.number}</span>
              ${priorityBadgeHtml}
              ${state.dag && state.dag.selectedBot === 'all' && node.botName ? `<span class="mini-chip">${esc(node.botName)}</span>` : ''}
              <span class="state-pill ${meta.pillClass}">${meta.label}</span>
            </div>
            <div class="card-title" title="${esc(node.title)}">${esc(node.shortTitle || node.title)}</div>
          </div>
        </div>
        <div class="card-foot">
          <div class="foot-chips foot-chips-left">${footLeft}</div>
          <div class="foot-chips foot-chips-right">${dueBadgeHtml}${linearBadgeHtml}${footRight}</div>
        </div>
      </div>
    `
  }

  function renderWaitingVaultCard(node, opts) {
    const isSelected =
      state.selectedNodeNum === node.number &&
      (!state.selectedNodeBot || state.selectedNodeBot === node.botName)
    const dimmed = opts && opts.dimmed ? 'dimmed' : ''
    const selectedCls = isSelected ? 'selected' : ''
    const horizon =
      node.autoWake && node.autoWake.enabled && node.autoWake.horizon === 'imminent'
        ? 'imminent'
        : 'scheduled'
    const priorityBadgeHtml = renderPriorityBadge(node.priority)
    const dueBadgeHtml = renderDueBadge(node.due)
    const linearBadgeHtml = renderLinearBadge(node.linearIssue)
    const autoShortId =
      node.autoWake && node.autoWake.automationId
        ? String(node.autoWake.automationId).slice(0, 8)
        : ''
    const waitReason = node.waitNote ? String(node.waitNote) : ''

    return `
      <div
        role="button"
        tabindex="0"
        class="robot-card waiting-vault-card status-waiting horizon-${horizon} ${selectedCls} ${dimmed}"
        data-action="select-node"
        data-node="${node.number}"
        data-bot="${esc(node.botName || '')}"
      >
        <div class="waiting-card-head">
          <div class="card-id-row">
            <span class="item-num">#${node.number}</span>
            ${priorityBadgeHtml}
            ${state.dag && state.dag.selectedBot === 'all' && node.botName ? `<span class="mini-chip">${esc(node.botName)}</span>` : ''}
          </div>
          <div class="waiting-card-wake-row">${renderAutoWakeBadge(node.autoWake)}</div>
          <div class="card-title" title="${esc(node.title)}">${esc(node.shortTitle || node.title)}</div>
        </div>
        ${
          waitReason
            ? `<div class="waiting-card-reason" title="${esc(waitReason)}">${esc(waitReason)}</div>`
            : ''
        }
        <div class="card-foot">
          <div class="foot-chips foot-chips-left">
            ${autoShortId ? `<span class="mini-chip" title="已绑定 Automation ${esc(node.autoWake.automationName || autoShortId)}">⏱ ${esc(autoShortId)}</span>` : ''}
            ${node.chatTitle ? `<span class="mini-chip">#${esc(node.chatTitle)}</span>` : ''}
          </div>
          <div class="foot-chips foot-chips-right">${dueBadgeHtml}${linearBadgeHtml}</div>
        </div>
      </div>
    `
  }

  // ---------------------------------------------------------------------------
  // Rendering: DAG Command Deck Main View
  // ---------------------------------------------------------------------------
  function matchesDagSearch(node) {
    const q = (state.dagSearch || '').trim().toLowerCase()
    if (!q) return true
    const hay = `${node.number} #${node.number} ${node.title || ''} ${node.shortTitle || ''} ${node.botName || ''} ${node.project || ''} ${node.chatTitle || ''} ${node.waitNote || ''}`.toLowerCase()
    return hay.includes(q)
  }

  function matchesStatusFilter(node, filter) {
    if (!matchesDagSearch(node)) return false
    if (filter === 'all') return true
    if (filter === 'working') return node.dagStatus === 'working'
    if (filter === 'ready') return node.dagStatus === 'ready'
    if (filter === 'blocked') return node.dagStatus === 'blocked'
    if (filter === 'waiting') return node.dagStatus === 'waiting'
    if (filter === 'needs_you') return node.dagStatus === 'needs_you'
    if (filter === 'linear') return Boolean(node.linearIssue && node.linearIssue.key)
    if (filter === 'done') return node.dagStatus === 'done' || node.dagStatus === 'cancelled'
    return true
  }

  function renderDagView() {
    if (state.dagLoading && !state.dag) {
      return `
        <div class="boot-splash">
          <div class="boot-spinner"></div>
          <span>正在解析实时 Orca Items、活跃 Workers 与依赖拓扑…</span>
        </div>
      `
    }

    const dag = state.dag
    if (!dag) {
      return `
        <div class="empty-box">
          <div>暂未加载到任务拓扑数据</div>
          <div style="margin-top:8px;">
            <button type="button" class="action-btn primary" data-action="refresh-all">重新加载</button>
          </div>
        </div>
      `
    }

    const stats = dag.stats || {
      totalOpen: 0,
      working: 0,
      ready: 0,
      blocked: 0,
      needsYou: 0,
      waiting: 0,
      done: 0,
      activeWorkers: 0,
      finishedWorkers: 0,
      totalWorkers: 0,
      globalActiveWorkers: 0,
      globalFinishedWorkers: 0,
      globalTotalWorkers: 0,
      edgeCount: 0
    }

    const activeWorkers = Number(stats.activeWorkers) || 0
    const totalWorkers = Math.max(activeWorkers, Number(stats.totalWorkers) || 0)
    const finishedWorkers = Number.isFinite(stats.finishedWorkers)
      ? stats.finishedWorkers
      : Math.max(0, totalWorkers - activeWorkers)
    const globalActiveWorkers = Number.isFinite(stats.globalActiveWorkers)
      ? stats.globalActiveWorkers
      : activeWorkers
    const globalTotalWorkers = Math.max(
      globalActiveWorkers,
      Number.isFinite(stats.globalTotalWorkers) ? stats.globalTotalWorkers : totalWorkers
    )

    const dagChatStats = dag.chatStats || {
      running: Number(stats.runningChats) || 0,
      items: [],
      globalRunning: Number(stats.globalRunningChats) || 0,
      globalItems: [],
      byBot: {}
    }
    const scopedChatItems = Array.isArray(dagChatStats.items) ? dagChatStats.items : []
    const globalChatItems = Array.isArray(dagChatStats.globalItems)
      ? dagChatStats.globalItems
      : scopedChatItems
    const scopedChatRunning = Number.isFinite(dagChatStats.running)
      ? dagChatStats.running
      : scopedChatItems.length
    const globalChatRunning = Number.isFinite(dagChatStats.globalRunning)
      ? dagChatStats.globalRunning
      : globalChatItems.length
    const otherBotChatItems =
      dag.selectedBot === 'all'
        ? []
        : globalChatItems.filter((c) => c.botId !== dag.selectedBot)

    const dagConc = resolveConcurrencyForDag(dag)
    const workerOverviewHtml = renderWorkerOverviewBar({
      scopeLabel: dag.selectedBot === 'all' ? '全部 Bot Worker' : `${dag.selectedBot} Worker`,
      active: activeWorkers,
      total: totalWorkers,
      finished: finishedWorkers,
      totalConcurrency: dagConc.totalConcurrency,
      formula: dagConc.formula,
      globalActive: globalActiveWorkers,
      globalTotal: globalTotalWorkers,
      showGlobal: dag.selectedBot !== 'all' && Array.isArray(dag.bots) && dag.bots.length > 1,
      chatLabel: '运行中对话',
      chatRunning: scopedChatRunning,
      globalChatRunning,
      showGlobalChatHint: dag.selectedBot !== 'all' && globalChatRunning > scopedChatRunning,
      chatsOpen: isDagActiveChatsOpen(),
      toggleChatsAction: 'dag-toggle-active-chats',
      chatItems: scopedChatItems,
      otherBotChatItems,
      showBotTagInChats: true,
      emptyChatsMessage:
        dag.selectedBot === 'all'
          ? '当前暂无运行中的 Bot 对话窗口'
          : `Bot「${dag.selectedBot}」当前暂无运行中的对话窗口`
    })

    const blockedCount = stats.blocked || 0
    const waitingCount = stats.waiting || 0
    const globalNeedsYou = getGlobalNeedsYouItems()
    const otherBotNeedsYou =
      dag.selectedBot === 'all'
        ? []
        : globalNeedsYou.filter((n) => n.botName !== dag.selectedBot)

    const crossBotNeedsBarHtml =
      otherBotNeedsYou.length > 0
        ? `
          <div class="needs-spotlight-bar" role="region" aria-label="其他 Bot 待你拍板提醒">
            <span class="needs-spotlight-label">🟡 其他 Bot 有 <strong>${otherBotNeedsYou.length}</strong> 项需要你拍板：</span>
            <div class="needs-spotlight-chips">
              ${otherBotNeedsYou
                .slice(0, 4)
                .map(
                  (item) => `
                <button
                  type="button"
                  class="needs-spotlight-chip"
                  data-action="jump-to-dag-node"
                  data-bot="${esc(item.botName)}"
                  data-node="${item.number}"
                  title="点击切换到 ${esc(item.botName)} 并打开 #${item.number} 拍板详情"
                >
                  <span>${esc(item.botName)} · #${item.number} ${esc((item.shortTitle || item.title).slice(0, 22))}</span>
                  <span aria-hidden="true">→</span>
                </button>
              `
                )
                .join('')}
            </div>
          </div>
        `
        : ''

    // Stat Capsules Strip (v0.5.8: Linear capsule removed from top bar; EGG-xx stays silently on cards/drawer)
    const capsulesHtml = `
      <div class="stat-capsules" role="toolbar" aria-label="任务状态筛选">
        <button type="button" aria-pressed="${state.statusFilter === 'all'}" class="capsule ${state.statusFilter === 'all' ? 'active' : ''}" data-action="filter-status" data-status="all">
          <span>全部活跃</span><span class="cap-count">${stats.totalOpen}</span>
        </button>
        <button type="button" aria-pressed="${state.statusFilter === 'working'}" class="capsule cap-working ${state.statusFilter === 'working' ? 'active' : ''}" data-action="filter-status" data-status="working">
          <span>🟢 运行中</span><span class="cap-count">${stats.working}</span>
        </button>
        <button type="button" aria-pressed="${state.statusFilter === 'ready'}" class="capsule cap-ready ${state.statusFilter === 'ready' ? 'active' : ''}" data-action="filter-status" data-status="ready">
          <span>⚡ 可立刻并发</span><span class="cap-count">${stats.ready}</span>
        </button>
        <button type="button" aria-pressed="${state.statusFilter === 'blocked'}" class="capsule cap-blocked ${state.statusFilter === 'blocked' ? 'active' : ''}" data-action="filter-status" data-status="blocked" title="仅筛选真正被活跃上游依赖边阻塞的任务">
          <span>⏳ 等上游</span><span class="cap-count">${blockedCount}</span>
        </button>
        <button type="button" aria-pressed="${state.statusFilter === 'waiting'}" class="capsule cap-waiting ${state.statusFilter === 'waiting' ? 'active' : ''}" data-action="filter-status" data-status="waiting" title="筛选外部等待 / 定时自动唤醒任务，点击自动展开收纳抽屉">
          <span>⏰ 外部等待</span><span class="cap-count">${waitingCount}</span>
        </button>
        <button type="button" aria-pressed="${state.statusFilter === 'needs_you'}" class="capsule cap-needs ${state.statusFilter === 'needs_you' ? 'active' : ''}" data-action="filter-status" data-status="needs_you" title="筛选需要你拍板的任务">
          <span>🟡 待你拍板</span><span class="cap-count">${stats.needsYou}</span>${
            stats.needsYou === 0 && otherBotNeedsYou.length > 0
              ? `<span class="cap-sub-hint">+${otherBotNeedsYou.length}其他</span>`
              : ''
          }
        </button>
        <button type="button" aria-pressed="${state.showDone}" class="capsule cap-done ${state.showDone ? 'active' : ''}" data-action="toggle-done">
          <span>✅ 已结项 ${state.showDone ? '▴' : '▾'}</span><span class="cap-count">${stats.done}</span>
        </button>
      </div>
    `

    const allNodes = dag.nodes || []
    const allEdges = dag.edges || []

    const openNodes = allNodes.filter((n) => n.dagStatus !== 'done' && n.dagStatus !== 'cancelled')
    const doneNodes = allNodes.filter((n) => n.dagStatus === 'done' || n.dagStatus === 'cancelled')

    // Determine visible edges based on whether Done is expanded
    const visiblePool = state.showDone ? allNodes : openNodes
    const visiblePoolSet = new Set(visiblePool.map((n) => n.number))
    const visibleEdges = allEdges.filter((e) => visiblePoolSet.has(e.from) && visiblePoolSet.has(e.to))

    // Nodes participating in at least one visible edge form the DAG Chain Canvas
    const chainedNums = new Set()
    for (const e of visibleEdges) {
      chainedNums.add(e.from)
      chainedNums.add(e.to)
    }

    const chainNodes = visiblePool.filter((n) => chainedNums.has(n.number))
    const standaloneOpenNodes = openNodes.filter((n) => !chainedNums.has(n.number))
    const standaloneDoneNodes = doneNodes.filter((n) => !chainedNums.has(n.number))

    // Denoise: separate scheduled auto-wake waiting items into a dedicated collapsible drawer
    // while keeping active standalone lanes + any unscheduled/orphan waiting items visible up front.
    const standaloneScheduledWaiting = sortWaitingNodesByWake(
      standaloneOpenNodes.filter((n) => isScheduledWaitingNode(n))
    )
    const standaloneActiveNodes = standaloneOpenNodes.filter((n) => !isScheduledWaitingNode(n))

    const focusRelated = collectRelatedSet(state.selectedNodeNum, visibleEdges)

    const isNodeDimmed = (n) => {
      if (state.statusFilter !== 'all' && !matchesStatusFilter(n, state.statusFilter)) return true
      if (focusRelated && !focusRelated.has(n.number)) return true
      return false
    }

    const matchingChainNodes =
      state.statusFilter === 'all'
        ? chainNodes
        : chainNodes.filter((n) => matchesStatusFilter(n, state.statusFilter))
    const filteredStandalone =
      state.statusFilter === 'all'
        ? standaloneActiveNodes
        : standaloneActiveNodes.filter((n) => matchesStatusFilter(n, state.statusFilter))
    const matchingWaitingVault =
      state.statusFilter === 'all' || state.statusFilter === 'waiting'
        ? standaloneScheduledWaiting
        : []
    const totalFilterMatches =
      matchingChainNodes.length +
      filteredStandalone.length +
      (state.statusFilter === 'waiting' ? matchingWaitingVault.length : 0)

    const filterLabelMap = {
      all: '全部活跃',
      working: '运行中',
      ready: '可立刻并发',
      blocked: '等上游',
      waiting: '外部等待',
      needs_you: '待你拍板 / 需要你',
      linear: '已关联 Linear',
      done: '已结项'
    }
    const activeFilterLabel = filterLabelMap[state.statusFilter] || state.statusFilter

    const liveTopo = computeClientLiveTopology(dag)
    const hasLiveTopo = liveTopo && Array.isArray(liveTopo.nodes) && liveTopo.nodes.length > 0

    let filterEmptyHtml = ''
    if (
      state.statusFilter !== 'all' &&
      totalFilterMatches === 0 &&
      !(state.statusFilter === 'working' && hasLiveTopo) &&
      openNodes.length > 0
    ) {
      const otherBotHintsHtml =
        state.statusFilter === 'needs_you' && otherBotNeedsYou.length > 0
          ? `
            <div class="filter-empty-links">
              <div class="section-meta">其他 Bot 当前有 ${otherBotNeedsYou.length} 项待你拍板，点击直达：</div>
              <div class="needs-spotlight-chips" style="justify-content:center;">
                ${otherBotNeedsYou
                  .map(
                    (item) => `
                  <button
                    type="button"
                    class="needs-spotlight-chip"
                    data-action="jump-to-dag-node"
                    data-bot="${esc(item.botName)}"
                    data-node="${item.number}"
                  >
                    <span>🟡 ${esc(item.botName)} · #${item.number} ${esc((item.shortTitle || item.title).slice(0, 26))}</span>
                    <span aria-hidden="true">→</span>
                  </button>
                `
                  )
                  .join('')}
                <button type="button" class="action-btn" data-action="switch-dag-bot" data-bot="all">查看全部 Bot</button>
              </div>
            </div>
          `
          : ''
      filterEmptyHtml = `
        <div class="empty-box filter-empty-box">
          <div style="font-weight:600;color:var(--text-primary);">Bot「${esc(dag.selectedBot)}」当前暂无「${esc(activeFilterLabel)}」任务</div>
          ${otherBotHintsHtml}
          <div style="margin-top:8px;">
            <button type="button" class="action-btn" data-action="filter-status" data-status="all">显示全部活跃任务 (${openNodes.length})</button>
          </div>
        </div>
      `
    }

    // 1) Render Topology Canvas:
    //    - In "运行中" (working) filter: ALWAYS show Live Execution Topology (Bot -> Running Item -> Worker / Chat)
    //      even when running items have depends_on: none (0 explicit item-to-item edges)!
    //    - In "全部活跃" (all): show dependency chain when present (with toggle to live topology),
    //      or automatically show Live Execution Topology when 0 dependency edges exist but workers/items are running.
    let dagCanvasSection = ''
    const showLiveInWorking = state.statusFilter === 'working' && hasLiveTopo
    const canToggleTopoModes = state.statusFilter === 'all' && chainNodes.length > 0 && hasLiveTopo
    const preferLiveInAll =
      state.statusFilter === 'all' &&
      hasLiveTopo &&
      (chainNodes.length === 0 || state.dagTopoMode === 'live')

    if (showLiveInWorking) {
      dagCanvasSection = renderLiveExecutionTopologySection(liveTopo, {
        showModeToggle: matchingChainNodes.length > 0,
        activeMode: state.dagTopoMode === 'deps' && matchingChainNodes.length > 0 ? 'deps' : 'live'
      })
    }

    if (
      (!showLiveInWorking || (state.dagTopoMode === 'deps' && matchingChainNodes.length > 0)) &&
      !preferLiveInAll &&
      chainNodes.length > 0 &&
      (state.statusFilter === 'all' || matchingChainNodes.length > 0)
    ) {
      const effectiveDir = state.layoutDirManual
        ? state.layoutDir
        : window.innerWidth && window.innerWidth < 540
          ? 'TB'
          : 'LR'
      const layout = computeClientDagLayout(chainNodes, visibleEdges, effectiveDir)
      const layerLabels = ['L0 源头执行', 'L1 一级接力', 'L2 二级接力', 'L3 三级接力', 'L4 深度接力']

      let layerHeadersHtml = ''
      if (effectiveDir === 'LR') {
        for (let l = 0; l < layout.layerCount; l++) {
          const lx = layout.paddingX + l * (layout.nodeWidth + layout.layerGap)
          const label = layerLabels[l] || `L${l} 拓扑层`
          layerHeadersHtml += `<span class="dag-layer-tag" style="left:${lx}px;">${label}</span>`
        }
      }

      const svgEdgesHtml = layout.edges
        .map((e) => {
          const isRel =
            !focusRelated || (focusRelated.has(e.from) && focusRelated.has(e.to))
          const relCls = focusRelated ? (isRel ? 'edge-highlight' : 'edge-dim') : ''
          const markerId =
            e.state === 'active'
              ? 'arrow-active'
              : e.state === 'blocked'
                ? 'arrow-blocked'
                : e.state === 'cycle'
                  ? 'arrow-cycle'
                  : 'arrow-done'
          const orbColor =
            e.state === 'active' ? '#67e8f9' : e.state === 'blocked' ? '#fde68a' : ''
          const pulseOrbHtml = orbColor
            ? `<circle r="3.5" fill="${orbColor}" opacity="0.95"><animateMotion dur="${e.state === 'active' ? '1.8s' : '2.6s'}" repeatCount="indefinite" path="${e.path}" /></circle>`
            : ''
          return `
            <g class="edge-group edge-${esc(e.state)} ${relCls}">
              <path class="edge-glow" d="${e.path}" />
              <path class="edge-base" d="${e.path}" marker-end="url(#${markerId})" />
              ${e.state === 'active' || e.state === 'blocked' ? `<path class="edge-flow-overlay" d="${e.path}" />` : ''}
              ${pulseOrbHtml}
            </g>
          `
        })
        .join('')

      const stageNodesHtml = chainNodes
        .map((n) => {
          const p = layout.nodes[n.number]
          if (!p) return ''
          return `
            <div class="dag-node-wrap" style="left:${p.x}px;top:${p.y}px;width:${p.width}px;height:${p.height}px;">
              ${renderRobotCard(n, { dimmed: isNodeDimmed(n), showPorts: true, dir: effectiveDir })}
            </div>
          `
        })
        .join('')

      dagCanvasSection = `
        <section class="deck-section">
          <div class="section-bar">
            <div class="section-title">
              <span>⚡ 依赖拓扑流水线</span>
              <span class="section-meta">${chainNodes.length} 节点 · ${visibleEdges.length} 条依赖边 · ${layout.layerCount} 层</span>
            </div>
            <div style="display:flex;gap:5px;align-items:center;flex-wrap:wrap;">
              ${
                canToggleTopoModes || (showLiveInWorking && matchingChainNodes.length > 0)
                  ? `<div class="topo-mode-switch" role="tablist" aria-label="拓扑模式">
                      <button type="button" class="topo-mode-btn active" data-action="dag-topo-mode" data-mode="deps">🔗 依赖链</button>
                      <button type="button" class="topo-mode-btn" data-action="dag-topo-mode" data-mode="live">🔥 实时并发</button>
                    </div>`
                  : ''
              }
              <button type="button" class="icon-btn" data-action="toggle-dir" title="切换拓扑流向">
                ${effectiveDir === 'LR' ? '⇄ 水平流' : '⇅ 垂直流'}
              </button>
            </div>
          </div>
          <div class="dag-canvas-shell">
            <div class="dag-stage" style="width:${layout.width}px;height:${layout.height}px;min-width:100%;">
              ${layerHeadersHtml}
              <svg class="dag-edges-svg live-topo-edges-svg" style="width:${layout.width}px;height:${layout.height}px;" viewBox="0 0 ${layout.width} ${layout.height}" width="${layout.width}" height="${layout.height}">
                <defs>
                  <marker id="arrow-active" viewBox="0 0 10 10" refX="8" refY="5" markerWidth="6.5" markerHeight="6.5" orient="auto-start-reverse">
                    <path d="M 1 1.5 L 8.5 5 L 1 8.5 z" fill="#10b981" />
                  </marker>
                  <marker id="arrow-blocked" viewBox="0 0 10 10" refX="8" refY="5" markerWidth="6.5" markerHeight="6.5" orient="auto-start-reverse">
                    <path d="M 1 1.5 L 8.5 5 L 1 8.5 z" fill="#f59e0b" />
                  </marker>
                  <marker id="arrow-done" viewBox="0 0 10 10" refX="8" refY="5" markerWidth="6" markerHeight="6" orient="auto-start-reverse">
                    <path d="M 1 1.5 L 8.5 5 L 1 8.5 z" fill="#34d399" />
                  </marker>
                  <marker id="arrow-cycle" viewBox="0 0 10 10" refX="8" refY="5" markerWidth="6.5" markerHeight="6.5" orient="auto-start-reverse">
                    <path d="M 1 1.5 L 8.5 5 L 1 8.5 z" fill="#f43f5e" />
                  </marker>
                </defs>
                ${svgEdgesHtml}
              </svg>
              ${stageNodesHtml}
            </div>
          </div>
        </section>
      `
    } else if (preferLiveInAll) {
      dagCanvasSection = renderLiveExecutionTopologySection(liveTopo, {
        showModeToggle: canToggleTopoModes,
        activeMode: 'live'
      })
    } else if (openNodes.length > 0 && state.statusFilter === 'all') {
      dagCanvasSection = `
        <div class="notice-bar warning">
          <span>当前活跃任务间暂无显式依赖边（在任务描述或备注写 <code>depends_on: #98</code> / <code>依赖 Item 98</code> / <code>排在 Item 98</code> 即可自动连线）</span>
        </div>
      `
    }

    // 2) Parallel Standalone Active Lanes (active independent tasks + orphan unscheduled waiting only)
    const parallelSectionTitle =
      state.statusFilter === 'needs_you'
        ? '🟡 待你拍板任务'
        : state.statusFilter === 'waiting'
          ? '⚠️ 未设自动唤醒的异常等待'
          : '🚀 并行独立工位'
    const parallelSection =
      standaloneActiveNodes.length > 0 && (state.statusFilter === 'all' || filteredStandalone.length > 0)
        ? `
          <section class="deck-section">
            <div class="section-bar">
              <div class="section-title">
                <span>${parallelSectionTitle}</span>
                <span class="section-meta">${filteredStandalone.length} / ${standaloneActiveNodes.length} 个活跃独立任务</span>
              </div>
            </div>
            ${
              filteredStandalone.length > 0
                ? `<div class="parallel-grid">${filteredStandalone
                    .map((n) => renderRobotCard(n, { dimmed: focusRelated ? !focusRelated.has(n.number) : false }))
                    .join('')}</div>`
                : `<div class="empty-box">当前筛选条件下无匹配并行任务</div>`
            }
          </section>
        `
        : ''

    // 2.5) Collapsible Scheduled External Waiting Vault (default collapsed to keep canvas clean)
    const isWaitingVaultOpen = Boolean(state.showWaitingVault || state.statusFilter === 'waiting')
    const nearestWaiting = matchingWaitingVault[0] || null
    const nearestWakeShort =
      nearestWaiting && nearestWaiting.autoWake ? shortAutoWakeTime(nearestWaiting.autoWake) : ''
    const waitingSummaryParts = [
      `${matchingWaitingVault.length} 项`,
      '全已设自动启动'
    ]
    if (nearestWaiting && nearestWakeShort) {
      waitingSummaryParts.push(`最近：#${nearestWaiting.number} ${nearestWakeShort}`)
    }
    if (!isWaitingVaultOpen) {
      waitingSummaryParts.push('默认收纳以保持画布清爽')
    }
    const waitingVaultSection =
      matchingWaitingVault.length > 0
        ? `
          <section class="waiting-vault ${isWaitingVaultOpen ? 'is-open' : ''}" aria-label="定时自动唤醒与外部等待抽屉">
            <button type="button" class="waiting-vault-header" data-action="toggle-waiting-vault" aria-expanded="${isWaitingVaultOpen}">
              <span class="waiting-vault-title">⏰ 定时自动唤醒 / 外部等待（${esc(waitingSummaryParts.join(' · '))}）</span>
              <span class="waiting-vault-toggle">${isWaitingVaultOpen ? '收起 ▴' : '展开查看 ▾'}</span>
            </button>
            ${
              isWaitingVaultOpen
                ? `<div class="waiting-vault-body">${matchingWaitingVault
                    .map((n) =>
                      renderWaitingVaultCard(n, {
                        dimmed: focusRelated ? !focusRelated.has(n.number) : false
                      })
                    )
                    .join('')}</div>`
                : ''
            }
          </section>
        `
        : ''

    // Empty state if zero open items
    const noOpenHtml =
      openNodes.length === 0
        ? `<div class="empty-box">Bot「${esc(dag.selectedBot)}」当前暂无活跃任务${doneNodes.length > 0 ? `（下方可展开 ${doneNodes.length} 个已结项任务）` : ''}</div>`
        : ''

    // 3) Collapsible Done Vault
    const doneSection =
      doneNodes.length > 0
        ? `
          <section class="done-vault">
            <button type="button" class="done-vault-header" data-action="toggle-done">
              <span>👑 已结项任务库（${doneNodes.length} 项${state.showDone ? ' · 已同步展开至拓扑链' : ' · 默认收纳以保持画布清爽'}）</span>
              <span>${state.showDone ? '收起 ▴' : '展开查看 ▾'}</span>
            </button>
            ${
              state.showDone
                ? `<div class="done-vault-body">${standaloneDoneNodes
                    .slice(0, 36)
                    .map((n) => renderRobotCard(n, { dimmed: false }))
                    .join('')}${
                    standaloneDoneNodes.length > 36
                      ? `<div class="empty-box" style="grid-column:1/-1;padding:10px;">还有 ${standaloneDoneNodes.length - 36} 项历史已结项任务</div>`
                      : ''
                  }</div>`
                : ''
            }
          </section>
        `
        : ''

    // 4) Node Detail Drawer
    const selectedNode = findSelectedNode(allNodes)
    const drawerHtml = selectedNode ? renderNodeDrawer(selectedNode, allNodes) : ''

    return `
      ${state.dagError ? `<div class="notice-bar error"><span>读取拓扑异常：${esc(state.dagError)}</span></div>` : ''}
      ${state.dagActionError ? `<div class="notice-bar error"><span>${esc(state.dagActionError)}</span><button type="button" class="drawer-close" data-action="dismiss-dag-notice" title="关闭">×</button></div>` : ''}
      ${state.dagActionNotice && !state.dagActionError ? `<div class="notice-bar success"><span>${esc(state.dagActionNotice)}</span><button type="button" class="drawer-close" data-action="dismiss-dag-notice" title="关闭">×</button></div>` : ''}
      ${dag.note ? `<div class="notice-bar warning"><span>${esc(dag.note)}</span></div>` : ''}
      ${workerOverviewHtml}
      ${crossBotNeedsBarHtml}
      ${filterEmptyHtml}
      ${dagCanvasSection}
      ${parallelSection}
      ${waitingVaultSection}
      ${noOpenHtml}
      ${doneSection}
      ${drawerHtml}
    `
  }

  function renderDecisionPanel(node) {
    const decisions = Array.isArray(node.questionDecisions) ? node.questionDecisions : []
    const isNeeds = node.dagStatus === 'needs_you'
    if (!decisions.length && !node.questionText && !isNeeds) return ''

    const itemKey = `${node.botName || ''}:${node.number}`
    const isOpening = state.openingItemKey === itemKey

    if (decisions.length > 0) {
      const blocksHtml = decisions
        .map((dec, qIdx) => {
          const picked = getDecisionPicksForQuestion(node, qIdx, dec)
          const optsHtml = (dec.replies || [])
            .map((rep) => {
              const isSelected = picked.includes(rep.label)
              return `
                <button
                  type="button"
                  class="decision-opt-btn ${isSelected ? 'selected' : ''} ${rep.recommended ? 'is-recommended' : ''}"
                  data-action="pick-decision"
                  data-bot="${esc(node.botName || '')}"
                  data-node="${node.number}"
                  data-qidx="${qIdx}"
                  data-opt="${esc(rep.label)}"
                  data-multi="${dec.multi ? '1' : '0'}"
                  aria-pressed="${isSelected}"
                >
                  <span class="decision-opt-check" aria-hidden="true">${isSelected ? '●' : '○'}</span>
                  <span class="decision-opt-label">${esc(rep.label)}</span>
                  ${rep.recommended ? `<span class="decision-rec-tag">推荐</span>` : ''}
                  ${rep.detail ? `<span class="decision-opt-detail">${esc(rep.detail)}</span>` : ''}
                </button>
              `
            })
            .join('')
          return `
            <div class="decision-question-block">
              <div class="decision-question-title">${qIdx + 1}. ${esc(dec.question)}${dec.multi ? ' <span class="section-meta">(可多选)</span>' : ''}</div>
              <div class="decision-options">${optsHtml}</div>
            </div>
          `
        })
        .join('')

      const previewText = buildDecisionReplyText(node)

      return `
        <div class="drawer-block decision-panel">
          <div class="drawer-block-label" style="color:var(--neon-needs);">🟡 需要你拍板（点击预选方案，一键复制并跳转对话拍板）</div>
          ${node.questionGist ? `<div class="drawer-text">${esc(node.questionGist)}</div>` : ''}
          <div class="decision-list">${blocksHtml}</div>
          ${previewText ? `<div class="decision-selection-preview">${esc(previewText)}</div>` : ''}
          <div class="drawer-actions">
            <button
              type="button"
              class="action-btn needs-cta"
              data-action="copy-and-open-item"
              data-bot="${esc(node.botName)}"
              data-env="${esc(node.environment || '')}"
              data-chat="${esc(node.chatId || '')}"
              data-node="${node.number}"
              ${isOpening ? 'disabled' : ''}
            >${isOpening ? '⏳ 正在跳转…' : '📋 复制所选并前往对话拍板'}</button>
            <button
              type="button"
              class="action-btn"
              data-action="copy-decision-only"
              data-bot="${esc(node.botName)}"
              data-node="${node.number}"
            >📄 仅复制答复</button>
            <button
              type="button"
              class="action-btn"
              data-action="open-item-chat"
              data-bot="${esc(node.botName)}"
              data-env="${esc(node.environment || '')}"
              data-chat="${esc(node.chatId || '')}"
              data-node="${node.number}"
              ${isOpening ? 'disabled' : ''}
            >💬 直接打开对话窗口</button>
          </div>
          <div class="section-meta">注：当前 Orca 插件 API 仅允许你在原生对话 / Item 卡片中以主人身份提交拍板；点击上方按钮将自动复制所选方案并直达对应 Bot 对话。</div>
        </div>
      `
    }

    const fallbackPrompt =
      node.questionText ||
      node.questionGist ||
      node.description ||
      '该事项正等待你的确认或拍板，请点击下方按钮直达对应 Bot 对话 / Item 卡片完成答复。'

    return `
      <div class="drawer-block ${isNeeds ? 'decision-panel' : ''}">
        <div class="drawer-block-label" style="color:var(--neon-needs);">🟡 待你确认 / 拍板说明</div>
        <div class="drawer-text" style="color:var(--neon-needs);">${esc(fallbackPrompt)}</div>
        <div class="drawer-actions">
          <button
            type="button"
            class="action-btn needs-cta"
            data-action="open-item-chat"
            data-bot="${esc(node.botName)}"
            data-env="${esc(node.environment || '')}"
            data-chat="${esc(node.chatId || '')}"
            data-node="${node.number}"
            ${isOpening ? 'disabled' : ''}
          >${isOpening ? '⏳ 正在跳转…' : '💬 前往 Bot 对话拍板'}</button>
        </div>
      </div>
    `
  }

  function renderNodeDrawer(node, allNodes) {
    const byNum = new Map(allNodes.map((n) => [n.number, n]))
    const meta = statusMeta(node.dagStatus)

    const upstreamChips =
      node.dependsOn && node.dependsOn.length
        ? node.dependsOn
            .map((depNum) => {
              const dep = byNum.get(depNum)
              const isBlocker = node.activeBlockers.includes(depNum)
              const isDone = dep && (dep.dagStatus === 'done' || dep.dagStatus === 'cancelled')
              const cls = isBlocker ? 'is-blocker' : isDone ? 'is-done' : ''
              const icon = isBlocker ? '🔒' : isDone ? '✅' : '→'
              return `<button type="button" class="dep-jump-chip ${cls}" data-action="select-node" data-node="${depNum}">${icon} #${depNum} ${dep ? esc(dep.shortTitle.slice(0, 26)) : ''}</button>`
            })
            .join('')
        : `<span class="section-meta">无上游依赖（可直接并发执行）</span>`

    const downstreamChips =
      node.dependents && node.dependents.length
        ? node.dependents
            .map((childNum) => {
              const ch = byNum.get(childNum)
              return `<button type="button" class="dep-jump-chip" data-action="select-node" data-node="${childNum}">↳ #${childNum} ${ch ? esc(ch.shortTitle.slice(0, 26)) : ''}</button>`
            })
            .join('')
        : `<span class="section-meta">无下游被阻塞项</span>`

    const workersHtml =
      node.workers && node.workers.length
        ? node.workers
            .slice(0, 5)
            .map((w) => {
              const isLive = w.state === 'working' || w.state === 'running' || w.state === 'active'
              return `
                <div class="worker-row">
                  <span style="min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;" title="${esc(w.title)}">
                    <strong>${esc(w.agent || 'worker')}</strong> · ${esc(w.title)}
                  </span>
                  <span class="state-pill ${isLive ? 'pill-working' : 'pill-done'}">${esc(w.state)}${w.startedAt ? ' · ' + formatAgo(w.startedAt) : ''}</span>
                </div>
              `
            })
            .join('')
        : `<span class="section-meta">暂未关联活跃 Worker</span>`

    const latestCommentsHtml =
      node.comments && node.comments.length
        ? node.comments
            .slice(-2)
            .reverse()
            .map(
              (c) => `
              <div class="drawer-text" style="padding:5px 7px;border-radius:6px;background:rgba(148,163,184,0.08);margin-top:4px;">
                <span class="section-meta">${c.id ? esc(c.id) + ' · ' : ''}${c.at ? formatAgo(c.at) + '前' : ''}</span><br/>
                ${esc(c.text)}
              </div>
            `
            )
            .join('')
        : ''

    return `
      <aside class="detail-drawer" aria-label="任务详情抽屉">
        <div class="drawer-header">
          <div class="drawer-title-group">
            <div class="robot-avatar-box" style="width:40px;height:40px;">
              ${renderRobotSvg(node.dagStatus)}
            </div>
            <div style="min-width:0;">
              <div style="display:flex;align-items:center;gap:6px;flex-wrap:wrap;margin-bottom:2px;">
                <span class="item-num">Item #${node.number}</span>
                ${renderPriorityBadge(node.priority)}
                <span class="state-pill ${meta.pillClass}">${meta.emoji} ${meta.label}</span>
                ${renderDueBadge(node.due, { verbose: true })}
                ${node.project ? `<span class="mini-chip project-chip" title="所属 Project / Track">📁 ${esc(node.project)}</span>` : ''}
                <span class="mini-chip">L${node.layer}</span>
                ${renderLinearBadge(node.linearIssue, { variant: 'drawer' })}
                ${
                  node.chatTitle
                    ? `<button type="button" class="mini-chip clickable-chip" data-action="open-item-chat" data-bot="${esc(node.botName)}" data-env="${esc(node.environment || '')}" data-chat="${esc(node.chatId || '')}" data-node="${node.number}" title="点击打开该任务所属对话窗口">💬 ${esc(node.chatTitle)}</button>`
                    : ''
                }
                <button type="button" class="mini-chip clickable-chip" data-action="open-item-chat" data-bot="${esc(node.botName)}" data-env="${esc(node.environment || '')}" data-chat="${esc(node.chatId || '')}" data-node="${node.number}" title="点击打开 Bot「${esc(node.botName)}」">🤖 ${esc(node.botName)}</button>
                ${node.hostLabel ? `<span class="mini-chip host-chip" title="来源配对主机：${esc(node.hostLabel)}">🔗 ${esc(node.hostLabel)}</span>` : ''}
              </div>
              <div class="drawer-title">${esc(node.title)}</div>
            </div>
          </div>
          <div style="display:flex;align-items:center;gap:6px;flex-shrink:0;">
            <button
              type="button"
              class="action-btn ${node.dagStatus === 'needs_you' ? 'needs-cta' : ''}"
              data-action="open-item-chat"
              data-bot="${esc(node.botName)}"
              data-env="${esc(node.environment || '')}"
              data-chat="${esc(node.chatId || '')}"
              data-node="${node.number}"
              title="打开所属 Bot 工作区并聚焦该任务对话窗口"
            >${node.dagStatus === 'needs_you' ? '💬 前往拍板' : '💬 打开对话'}</button>
            <button type="button" class="drawer-close" data-action="close-drawer" title="关闭详情">×</button>
          </div>
        </div>

        ${renderDecisionPanel(node)}

        <div class="drawer-grid">
          <div class="drawer-block">
            <div class="drawer-block-label">上游阻塞 / 依赖项 (${node.dependsOn.length})</div>
            <div class="dep-chip-list">${upstreamChips}</div>
          </div>
          <div class="drawer-block">
            <div class="drawer-block-label">下游被阻塞项 (${node.dependents.length})</div>
            <div class="dep-chip-list">${downstreamChips}</div>
          </div>
        </div>

        <div class="drawer-block">
          <div class="drawer-block-label">关联 Worker 实时状态 (${node.activeWorkers.length} 活跃 / ${node.workers.length} 总计)</div>
          <div style="display:flex;flex-direction:column;gap:4px;">${workersHtml}</div>
        </div>

        ${
          node.doneMeans
            ? `<div class="drawer-block">
                <div class="drawer-block-label">Done Means（验收标准）</div>
                <div class="drawer-text">${esc(node.doneMeans)}</div>
              </div>`
            : ''
        }

        ${
          node.description || node.waitNote || node.autoWake
            ? `<div class="drawer-block">
                <div class="drawer-block-label">背景 / 等待说明</div>
                ${
                  node.autoWake
                    ? `<div class="drawer-autowake-row">
                        ${renderAutoWakeBadge(node.autoWake)}
                        ${
                          node.autoWake.automationName
                            ? `<span class="section-meta">${esc(node.autoWake.automationName)}${node.autoWake.automationId ? ` (${esc(String(node.autoWake.automationId).slice(0, 8))})` : ''}</span>`
                            : ''
                        }
                      </div>`
                    : ''
                }
                ${node.waitNote ? `<div class="drawer-text" style="color:var(--neon-waiting);">等待条件：${esc(node.waitNote)}</div>` : ''}
                ${node.description ? `<div class="drawer-text">${esc(node.description)}</div>` : ''}
              </div>`
            : ''
        }

        ${
          latestCommentsHtml
            ? `<div class="drawer-block">
                <div class="drawer-block-label">最新进展备注</div>
                ${latestCommentsHtml}
              </div>`
            : ''
        }
      </aside>
    `
  }

  function renderActiveChatsRows(items, opts) {
    const showBotTag = !opts || opts.showBotTag !== false
    if (!items || items.length === 0) return ''
    return `
      <div class="active-chats-list">
        ${items
          .map((chat) => {
            const elapsed = chat.stateStartedAt ? formatAgo(chat.stateStartedAt) : ''
            return `
              <button
                type="button"
                class="active-chat-row"
                data-action="open-active-chat"
                data-bot="${esc(chat.botId || '')}"
                data-env="${esc(chat.environment || '')}"
                data-workspace="${esc(chat.workspaceId || '')}"
                data-session="${esc(chat.sessionId || '')}"
                data-terminal="${esc(chat.terminalId || '')}"
                title="点击跳转到 ${esc(chat.botId)} 工作区并聚焦「${esc(chat.title)}」对话"
              >
                <span class="chat-row-dot" aria-hidden="true"></span>
                <span class="active-chat-main">
                  <span class="active-chat-title">
                    ${showBotTag ? `<span class="mini-chip chat-bot-chip">${esc(chat.botId)}</span>` : ''}
                    <span class="active-chat-name">${esc(chat.title || '未命名对话')}</span>
                  </span>
                  <span class="active-chat-meta">
                    ${chat.agent ? `<span class="mini-chip">${esc(chat.agent)}</span>` : ''}
                    <span>${elapsed ? `运行中 · ${esc(elapsed)}` : '运行中'}</span>
                  </span>
                </span>
                <span class="active-chat-jump" aria-hidden="true">跳转 →</span>
              </button>
            `
          })
          .join('')}
      </div>
    `
  }

  function renderActiveChatsPanel(opts) {
    const items = Array.isArray(opts.items) ? opts.items : []
    const otherItems = Array.isArray(opts.otherItems) ? opts.otherItems : []
    const closeAction = opts.closeAction || ''
    const title = opts.title || `💬 运行中对话 (${items.length})`
    const emptyMsg = opts.emptyMessage || '当前暂无运行中的对话窗口'
    const headHtml = closeAction
      ? `<button type="button" class="active-chats-panel-head is-collapsible" data-action="${esc(closeAction)}" aria-expanded="true" title="点击折叠/展开运行中对话列表">
           <span class="active-chats-panel-title">${esc(title)}</span>
           <span class="active-chats-collapse-hint">收起 ▴</span>
         </button>`
      : `<div class="active-chats-panel-head">
           <span class="active-chats-panel-title">${esc(title)}</span>
         </div>`
    return `
      <div class="active-chats-panel" role="region" aria-label="运行中对话窗口列表">
        ${headHtml}
        ${
          items.length > 0
            ? renderActiveChatsRows(items, { showBotTag: opts.showBotTag !== false })
            : `<div class="section-meta" style="padding:4px 2px;">✅ ${esc(emptyMsg)}</div>`
        }
        ${
          otherItems.length > 0
            ? `
              <div class="active-chats-other-block">
                <div class="active-chats-subhead">其他 Bot 运行中对话 (${otherItems.length})</div>
                ${renderActiveChatsRows(otherItems, { showBotTag: true })}
              </div>
            `
            : ''
        }
      </div>
    `
  }

  // ---------------------------------------------------------------------------
  // v0.8.0 Helpers: Elapsed Timers, Real Concurrency, Live Topology & Worker View
  // ---------------------------------------------------------------------------
  function formatLiveElapsed(startedAt) {
    if (!startedAt || !Number.isFinite(Number(startedAt))) return '刚启动'
    const diffSec = Math.max(0, Math.floor((Date.now() - Number(startedAt)) / 1000))
    if (diffSec < 60) return `${diffSec}s`
    const mins = Math.floor(diffSec / 60)
    const secs = diffSec % 60
    if (mins < 60) return `${mins}m ${String(secs).padStart(2, '0')}s`
    const hours = Math.floor(mins / 60)
    const remMins = mins % 60
    if (hours < 24) return `${hours}h ${String(remMins).padStart(2, '0')}m`
    const days = Math.floor(hours / 24)
    return `${days}d ${hours % 24}h`
  }

  function formatWorkerDurationBetween(startedAt, endedAt) {
    if (!startedAt || !endedAt) return ''
    const diffSec = Math.max(1, Math.floor((Number(endedAt) - Number(startedAt)) / 1000))
    if (diffSec < 60) return `${diffSec}s`
    const mins = Math.floor(diffSec / 60)
    if (mins < 60) return `${mins}m`
    const hours = Math.floor(mins / 60)
    const remMins = mins % 60
    return remMins > 0 ? `${hours}h ${remMins}m` : `${hours}h`
  }

  function formatWorkerTimingBadge(w) {
    if (w.status === 'running' || w.status === 'waiting') {
      const label = w.status === 'waiting' ? '等待' : '已运行'
      const text = w.startedAt ? `${label} ${formatLiveElapsed(w.startedAt)}` : `${label}中`
      return `<span class="worker-duration is-live" ${w.startedAt ? `data-live-elapsed-since="${Number(w.startedAt)}" data-live-elapsed-prefix="${label} "` : ''}>⏱ ${esc(text)}</span>`
    }
    const dur = formatWorkerDurationBetween(w.startedAt, w.endedAt)
    if (w.endedAt) {
      const ago = `${formatAgo(w.endedAt)}前结束`
      return `<span class="worker-duration">${dur ? `耗时 ${esc(dur)} · ` : ''}${esc(ago)}</span>`
    }
    if (w.startedAt) {
      return `<span class="worker-duration">${esc(formatAgo(w.startedAt))}前启动</span>`
    }
    return `<span class="worker-duration">时间未知</span>`
  }

  function refreshLiveElapsedDomNodes() {
    if (typeof document === 'undefined' || !document || document.hidden) return
    if (typeof document.querySelectorAll !== 'function') return
    const nodes = document.querySelectorAll('[data-live-elapsed-since]')
    if (!nodes || !nodes.length) return
    for (let i = 0; i < nodes.length; i += 1) {
      const el = nodes[i]
      const ts = Number(el.getAttribute('data-live-elapsed-since'))
      if (!Number.isFinite(ts) || ts <= 0) continue
      const prefix = el.getAttribute('data-live-elapsed-prefix') || ''
      el.textContent = `⏱ ${prefix}${formatLiveElapsed(ts)}`
    }
  }

  function resolveConcurrencyForDag(dag) {
    if (dag && dag.concurrency) return dag.concurrency
    const activeW = Number(dag && dag.stats && dag.stats.activeWorkers) || 0
    const waitingW = Number(dag && dag.stats && dag.stats.waitingWorkers) || 0
    const totalW = Number(dag && dag.stats && dag.stats.totalWorkers) || activeW
    const activeChats =
      dag && dag.chatStats && Number.isFinite(dag.chatStats.running)
        ? dag.chatStats.running
        : Number(dag && dag.stats && dag.stats.runningChats) || 0
    const gActiveW = Number(dag && dag.stats && dag.stats.globalActiveWorkers)
    const gChats = Number(dag && dag.stats && dag.stats.globalRunningChats)
    const totalConc = activeW + activeChats
    const globalTotalConc =
      (Number.isFinite(gActiveW) ? gActiveW : activeW) +
      (Number.isFinite(gChats) ? gChats : activeChats)
    return {
      runningWorkers: activeW,
      waitingWorkers: waitingW,
      completedWorkers: Math.max(0, totalW - activeW - waitingW),
      failedWorkers: 0,
      totalWorkers: totalW,
      activeChats,
      totalConcurrency: totalConc,
      dedupedOverlapCount: 0,
      formula: `真实总并发 ${totalConc} = ${activeW} 运行中 Worker + ${activeChats} 活跃对话（已与 Worker 严格去重）`,
      byBot: {},
      globalRunningWorkers: Number.isFinite(gActiveW) ? gActiveW : activeW,
      globalWaitingWorkers: waitingW,
      globalActiveChats: Number.isFinite(gChats) ? gChats : activeChats,
      globalTotalConcurrency: globalTotalConc
    }
  }

  function resolveWorkersFromDag(dag) {
    if (dag && Array.isArray(dag.workers) && dag.workers.length > 0) {
      return dag.workers
    }
    // Fallback synthesis from dag.nodes[].workers for older snapshots/tests
    const map = new Map()
    const nodes = (dag && Array.isArray(dag.nodes) && dag.nodes) || []
    for (const node of nodes) {
      for (const w of node.workers || []) {
        if (!w || !w.dispatchId || map.has(w.dispatchId)) continue
        const rawSt = String(w.state || 'unknown').toLowerCase()
        const status =
          rawSt === 'working' || rawSt === 'running' || rawSt === 'active' || rawSt === 'starting'
            ? 'running'
            : rawSt === 'waiting' || rawSt === 'pending'
              ? 'waiting'
              : rawSt === 'completed' || rawSt === 'succeeded' || rawSt === 'done'
                ? 'completed'
                : 'failed'
        map.set(w.dispatchId, {
          id: w.dispatchId,
          dispatchId: w.dispatchId,
          taskId: null,
          botName: node.botName || 'default',
          rawBotName: node.botName || 'default',
          hostLabel: node.hostLabel || null,
          title: w.title || node.title,
          shortTitle: (w.title || node.shortTitle || node.title || '').slice(0, 64),
          rawState: w.state || 'unknown',
          status,
          agent: w.agent || null,
          model: null,
          agentDisplay: w.agent || null,
          itemNumber: node.number,
          itemTitle: node.title,
          itemStatus: node.dagStatus,
          chatId: node.chatId || null,
          sourceTitle: w.sourceTitle || node.chatTitle || null,
          terminalId: null,
          terminalState: null,
          liveness: status === 'running' ? 'live' : 'exited',
          workspaceId: null,
          workspaceName: null,
          repo: null,
          branch: null,
          pr: w.pr || null,
          startedAt: w.startedAt || null,
          endedAt: null,
          reportSubject: null
        })
      }
    }
    return Array.from(map.values())
  }

  function getGlobalLiveWorkerCount() {
    const dag = state.dag
    if (dag && dag.concurrency && Number.isFinite(dag.concurrency.globalRunningWorkers)) {
      return dag.concurrency.globalRunningWorkers
    }
    if (dag && dag.stats && Number.isFinite(dag.stats.globalActiveWorkers)) {
      return dag.stats.globalActiveWorkers
    }
    if (state.board && state.board.concurrency && Number.isFinite(state.board.concurrency.runningWorkers)) {
      return state.board.concurrency.runningWorkers
    }
    if (state.board && state.board.workerStats && Number.isFinite(state.board.workerStats.active)) {
      return state.board.workerStats.active
    }
    return 0
  }

  // ---------------------------------------------------------------------------
  // Live Running Execution Topology (Bot -> Running Item -> Worker / Chat)
  // ---------------------------------------------------------------------------
  function computeClientLiveTopology(dag) {
    if (dag && dag.liveTopology && Array.isArray(dag.liveTopology.nodes)) {
      return dag.liveTopology
    }
    const nodes = (dag && Array.isArray(dag.nodes) && dag.nodes) || []
    const edges = (dag && Array.isArray(dag.edges) && dag.edges) || []
    const workers = resolveWorkersFromDag(dag).filter((w) => w.status === 'running' || w.status === 'waiting')
    const rawChats = (dag && dag.chatStats && Array.isArray(dag.chatStats.items) && dag.chatStats.items) || []
    const activeChats = rawChats.filter((c) => c && c.state === 'working')

    const liveWorkerItems = new Set(workers.filter((w) => w.itemNumber != null).map((w) => w.itemNumber))
    const runningItems = nodes.filter((n) => n.dagStatus === 'working' || liveWorkerItems.has(n.number))
    const runningItemSet = new Set(runningItems.map((n) => n.number))

    const botMap = new Map()
    const touchBot = (name, hostLabel) => {
      const k = name || '未归属'
      if (!botMap.has(k)) {
        botMap.set(k, { botName: k, hostLabel: hostLabel || null, runningItems: 0, runningWorkers: 0, waitingWorkers: 0, activeChats: 0 })
      }
      return botMap.get(k)
    }
    for (const it of runningItems) touchBot(it.botName, it.hostLabel).runningItems += 1
    for (const w of workers) {
      const rec = touchBot(w.botName, w.hostLabel)
      if (w.status === 'running') rec.runningWorkers += 1
      else rec.waitingWorkers += 1
    }
    for (const c of activeChats) touchBot(c.botId, c.hostLabel).activeChats += 1

    const topoNodes = []
    const topoEdges = []
    const bots = Array.from(botMap.values()).sort(
      (a, b) => (b.runningWorkers + b.activeChats) - (a.runningWorkers + a.activeChats)
    )
    for (const b of bots) {
      const conc = b.runningWorkers + b.activeChats
      topoNodes.push({
        id: `bot:${b.botName}`,
        kind: 'bot',
        column: 0,
        botName: b.botName,
        hostLabel: b.hostLabel,
        title: b.botName,
        subtitle: [b.runningWorkers ? `${b.runningWorkers}W` : '', b.activeChats ? `${b.activeChats}对话` : '', b.runningItems ? `${b.runningItems}任务` : ''].filter(Boolean).join(' · ') || '活跃中',
        status: conc > 0 ? 'working' : 'waiting',
        badge: `并发 ${conc}`,
        runningWorkers: b.runningWorkers,
        activeChats: b.activeChats,
        totalConcurrency: conc
      })
    }
    const botOrder = new Map()
    bots.forEach((b, idx) => botOrder.set(b.botName, idx))
    const getBotRank = (name) => (botOrder.has(name) ? botOrder.get(name) : 9999)
    runningItems.sort((a, b) => {
      const rd = getBotRank(a.botName) - getBotRank(b.botName)
      return rd !== 0 ? rd : a.number - b.number
    })
    const itemOrder = new Map()
    runningItems.forEach((it, idx) => itemOrder.set(`${it.botName}:${it.number}`, idx))
    workers.sort((a, b) => {
      const rd = getBotRank(a.botName) - getBotRank(b.botName)
      if (rd !== 0) return rd
      const ia = a.itemNumber != null && itemOrder.has(`${a.botName}:${a.itemNumber}`) ? itemOrder.get(`${a.botName}:${a.itemNumber}`) : 9999
      const ib = b.itemNumber != null && itemOrder.has(`${b.botName}:${b.itemNumber}`) ? itemOrder.get(`${b.botName}:${b.itemNumber}`) : 9999
      if (ia !== ib) return ia - ib
      return (b.startedAt || 0) - (a.startedAt || 0)
    })
    activeChats.sort((a, b) => getBotRank(a.botId) - getBotRank(b.botId))

    const itemIdByNum = new Map()
    for (const it of runningItems) {
      const id = `item:${it.botName}:${it.number}`
      itemIdByNum.set(it.number, id)
      const lw = workers.filter((w) => w.itemNumber === it.number && w.botName === it.botName).length
      topoNodes.push({
        id,
        kind: 'item',
        column: 1,
        botName: it.botName,
        hostLabel: it.hostLabel || null,
        title: `#${it.number} ${it.shortTitle || it.title}`,
        subtitle: it.project || it.chatTitle || it.botName,
        status: it.dagStatus,
        badge: lw > 0 ? `${lw}W 运行` : '进行中',
        priority: it.priority || null,
        itemNumber: it.number,
        chatId: it.chatId || null,
        runningWorkers: lw
      })
      topoEdges.push({ id: `owns:bot:${it.botName}->${id}`, from: `bot:${it.botName}`, to: id, kind: 'owns' })
    }
    let depEdges = 0
    for (const e of edges) {
      if (runningItemSet.has(e.from) && runningItemSet.has(e.to)) {
        const fid = itemIdByNum.get(e.from)
        const tid = itemIdByNum.get(e.to)
        if (fid && tid && fid !== tid) {
          topoEdges.push({ id: `dep:${fid}->${tid}`, from: fid, to: tid, kind: 'depends', label: '依赖' })
          depEdges += 1
        }
      }
    }
    for (const w of workers) {
      const wid = `worker:${w.dispatchId}`
      const parentId =
        w.itemNumber != null && runningItemSet.has(w.itemNumber) && itemIdByNum.has(w.itemNumber)
          ? itemIdByNum.get(w.itemNumber)
          : `bot:${w.botName}`
      topoNodes.push({
        id: wid,
        kind: 'worker',
        column: 2,
        botName: w.botName,
        hostLabel: w.hostLabel || null,
        title: w.shortTitle || w.title,
        subtitle: w.agentDisplay || w.agent || w.dispatchId,
        status: w.status,
        badge: w.status === 'waiting' ? '等待中' : '运行中',
        itemNumber: w.itemNumber,
        dispatchId: w.dispatchId,
        terminalId: w.terminalId,
        workspaceId: w.workspaceId,
        chatId: w.chatId,
        agentDisplay: w.agentDisplay,
        startedAt: w.startedAt
      })
      topoEdges.push({ id: `exec:${parentId}->${wid}`, from: parentId, to: wid, kind: 'executes' })
    }
    for (let i = 0; i < activeChats.length; i += 1) {
      const c = activeChats[i]
      const cid = `chat:${c.sessionId || c.terminalId || `${c.botId}-${i}`}`
      topoNodes.push({
        id: cid,
        kind: 'chat',
        column: 2,
        botName: c.botId,
        hostLabel: c.hostLabel || null,
        title: c.title || '活跃对话',
        subtitle: c.agent || '对话窗口',
        status: c.state,
        badge: '💬 对话',
        terminalId: c.terminalId,
        workspaceId: c.workspaceId,
        chatId: c.sessionId,
        agentDisplay: c.agent,
        startedAt: c.stateStartedAt
      })
      topoEdges.push({ id: `chat:bot:${c.botId}->${cid}`, from: `bot:${c.botId}`, to: cid, kind: 'chat' })
    }
    const rW = workers.filter((w) => w.status === 'running').length
    const wW = workers.filter((w) => w.status === 'waiting').length
    return {
      nodes: topoNodes,
      edges: topoEdges,
      summary: {
        activeBots: bots.length,
        runningItems: runningItems.length,
        runningWorkers: rW,
        waitingWorkers: wW,
        activeChats: activeChats.length,
        totalConcurrency: rW + activeChats.length,
        itemDependencyEdges: depEdges
      }
    }
  }

  function collectLiveTopologyLineage(edges, focusNodeId) {
    const nodeIds = new Set()
    const edgeIds = new Set()
    if (!focusNodeId || !Array.isArray(edges)) {
      return { nodeIds, edgeIds }
    }
    nodeIds.add(focusNodeId)

    // Traverse upstream (to -> from)
    const upQueue = [focusNodeId]
    const upVisited = new Set([focusNodeId])
    while (upQueue.length > 0) {
      const cur = upQueue.shift()
      for (const e of edges) {
        if (!e || e.to !== cur) continue
        edgeIds.add(e.id)
        if (e.from && !upVisited.has(e.from)) {
          upVisited.add(e.from)
          nodeIds.add(e.from)
          upQueue.push(e.from)
        }
      }
    }

    // Traverse downstream (from -> to)
    const downQueue = [focusNodeId]
    const downVisited = new Set([focusNodeId])
    while (downQueue.length > 0) {
      const cur = downQueue.shift()
      for (const e of edges) {
        if (!e || e.from !== cur) continue
        edgeIds.add(e.id)
        if (e.to && !downVisited.has(e.to)) {
          downVisited.add(e.to)
          nodeIds.add(e.to)
          downQueue.push(e.to)
        }
      }
    }

    return { nodeIds, edgeIds }
  }

  function buildLiveTopologyHierarchy(topo) {
    const nodes = Array.isArray(topo && topo.nodes) ? topo.nodes : []
    const edges = Array.isArray(topo && topo.edges) ? topo.edges : []
    const byId = new Map(nodes.map((n) => [n.id, n]))
    const bots = nodes.filter((n) => n.kind === 'bot' || n.column === 0)
    const items = nodes.filter((n) => n.kind === 'item' || n.column === 1)
    const execs = nodes.filter((n) => n.kind === 'worker' || n.kind === 'chat' || n.column === 2)

    const itemsByBot = new Map()
    const leavesByItem = new Map()
    const directLeavesByBot = new Map()
    const assignedLeafIds = new Set()
    const assignedItemIds = new Set()

    for (const e of edges) {
      const src = byId.get(e.from)
      const dst = byId.get(e.to)
      if (!src || !dst) continue
      if (src.kind === 'bot' && dst.kind === 'item') {
        if (!itemsByBot.has(src.id)) itemsByBot.set(src.id, [])
        if (!itemsByBot.get(src.id).some((x) => x.id === dst.id)) itemsByBot.get(src.id).push(dst)
        assignedItemIds.add(dst.id)
      } else if (src.kind === 'item' && (dst.kind === 'worker' || dst.kind === 'chat')) {
        if (!leavesByItem.has(src.id)) leavesByItem.set(src.id, [])
        if (!leavesByItem.get(src.id).some((x) => x.id === dst.id)) leavesByItem.get(src.id).push(dst)
        assignedLeafIds.add(dst.id)
      } else if (src.kind === 'bot' && (dst.kind === 'worker' || dst.kind === 'chat')) {
        if (!directLeavesByBot.has(src.id)) directLeavesByBot.set(src.id, [])
        if (!directLeavesByBot.get(src.id).some((x) => x.id === dst.id)) directLeavesByBot.get(src.id).push(dst)
        assignedLeafIds.add(dst.id)
      }
    }

    const botByName = new Map(bots.map((b) => [b.botName, b]))
    for (const n of nodes) {
      if (n.kind === 'item' && !assignedItemIds.has(n.id)) {
        const b = botByName.get(n.botName)
        if (b) {
          if (!itemsByBot.has(b.id)) itemsByBot.set(b.id, [])
          if (!itemsByBot.get(b.id).some((x) => x.id === n.id)) itemsByBot.get(b.id).push(n)
          assignedItemIds.add(n.id)
        }
      } else if ((n.kind === 'worker' || n.kind === 'chat') && !assignedLeafIds.has(n.id)) {
        const b = botByName.get(n.botName)
        if (b) {
          if (!directLeavesByBot.has(b.id)) directLeavesByBot.set(b.id, [])
          directLeavesByBot.get(b.id).push(n)
          assignedLeafIds.add(n.id)
        }
      }
    }

    // Remove duplicates if a leaf was somehow listed under both an item and directly under a bot
    for (const b of bots) {
      const bItems = itemsByBot.get(b.id) || []
      const itemLeafIds = new Set()
      for (const it of bItems) {
        for (const lf of leavesByItem.get(it.id) || []) itemLeafIds.add(lf.id)
      }
      if (directLeavesByBot.has(b.id)) {
        directLeavesByBot.set(
          b.id,
          directLeavesByBot.get(b.id).filter((lf) => !itemLeafIds.has(lf.id))
        )
      }
    }

    return { nodes, edges, byId, bots, items, execs, itemsByBot, leavesByItem, directLeavesByBot }
  }

  function computeLiveTopologyLayout(topo, direction) {
    const isLR = direction !== 'TB'
    const h = buildLiveTopologyHierarchy(topo)
    const allNodes = h.nodes
    const allEdges = h.edges

    if (allNodes.length === 0) {
      return {
        direction: isLR ? 'LR' : 'TB',
        width: 348,
        height: 112,
        tierHeaders: [],
        posById: {},
        edges: []
      }
    }

    const hasItemsTier = h.items.length > 0
    const hasExecTier = h.execs.length > 0
    const hasDependsEdges = allEdges.some((e) => e.kind === 'depends')

    const tiersRaw = [
      { col: 0, label: 'L0 · BOT', shortLabel: 'L0 BOT', nodes: h.bots },
      { col: 1, label: 'L1 · 运行中任务', shortLabel: 'L1 任务', nodes: h.items },
      { col: 2, label: 'L2 · WORKER / 活跃对话', shortLabel: 'L2 执行', nodes: h.execs }
    ]
    const activeTiers = tiersRaw.filter((t) => t.nodes.length > 0)

    const posById = {}
    const tierHeaders = []
    let maxW = 348
    let maxH = 112
    const colX = {}
    const colW = {}
    const gapX = hasItemsTier ? 46 : 48

    if (isLR) {
      const padX = 14
      const padTop = 34
      const padBottom = 14
      const nodeH = 64
      const gapY = 10
      const laneGap = 18

      colW[0] = hasItemsTier ? 138 : 134
      colW[1] = 178
      colW[2] = hasItemsTier ? 190 : 196

      let curX = padX
      for (const tier of activeTiers) {
        colX[tier.col] = curX
        tierHeaders.push({
          col: tier.col,
          label: tier.label,
          shortLabel: tier.shortLabel,
          count: tier.nodes.length,
          x: curX,
          y: 10,
          width: colW[tier.col]
        })
        curX += colW[tier.col] + gapX
      }
      const rightEdge = curX - gapX + padX + (hasDependsEdges && !hasExecTier ? 16 : 0)
      maxW = Math.max(hasItemsTier ? 360 : 348, rightEdge)

      let cursorY = padTop
      for (const bot of h.bots) {
        const bItems = h.itemsByBot.get(bot.id) || []
        const bDirect = h.directLeavesByBot.get(bot.id) || []
        const laneStartY = cursorY
        let rowY = cursorY

        // 1) Item sub-lanes: each Item vertically centered alongside its own Workers/Leaves
        for (const it of bItems) {
          const itLeaves = h.leavesByItem.get(it.id) || []
          const subRows = Math.max(1, itLeaves.length)
          const subH = subRows * nodeH + Math.max(0, subRows - 1) * gapY
          if (colX[1] != null) {
            posById[it.id] = {
              x: colX[1],
              y: rowY + Math.round((subH - nodeH) / 2),
              width: colW[1],
              height: nodeH
            }
          }
          if (colX[2] != null) {
            itLeaves.forEach((lf, idx) => {
              if (!posById[lf.id]) {
                posById[lf.id] = {
                  x: colX[2],
                  y: rowY + idx * (nodeH + gapY),
                  width: colW[2],
                  height: nodeH
                }
              }
            })
          }
          rowY += subH + gapY
        }

        // 2) Direct Bot -> Leaf rows (active chats / orphan workers): placed BELOW this Bot's items
        //    so their L1 horizontal corridor is 100% empty and bypass curves never cross L1 cards!
        for (const lf of bDirect) {
          if (colX[2] != null && !posById[lf.id]) {
            posById[lf.id] = {
              x: colX[2],
              y: rowY,
              width: colW[2],
              height: nodeH
            }
            rowY += nodeH + gapY
          }
        }

        if (rowY === laneStartY) {
          rowY += nodeH + gapY
        }
        const laneH = Math.max(nodeH, rowY - gapY - laneStartY)
        posById[bot.id] = {
          x: colX[0],
          y: laneStartY + Math.round((laneH - nodeH) / 2),
          width: colW[0],
          height: nodeH
        }
        cursorY = laneStartY + laneH + laneGap
        maxH = Math.max(maxH, laneStartY + laneH + padBottom)
      }

      // Safety placement for any unplaced orphan nodes (guarantees zero drop & zero overlap)
      for (const tier of activeTiers) {
        for (const n of tier.nodes) {
          if (!posById[n.id]) {
            posById[n.id] = {
              x: colX[tier.col],
              y: cursorY,
              width: colW[tier.col],
              height: nodeH
            }
            cursorY += nodeH + gapY
            maxH = Math.max(maxH, cursorY - gapY + padBottom)
          }
        }
      }
    } else {
      // TB (Vertical Flow): Compact left-rail indented SVG flow fitting cleanly inside 380px / 420px
      // with ZERO horizontal scroll and ZERO card overlap!
      const stageW = 348
      const padX = 12
      const padRight = hasDependsEdges ? 24 : 12
      const padTop = 32
      const padBottom = 14
      const indent = 24
      const botH = 54
      const itemH = 58
      const leafH = 58
      const gapY = 10
      const laneGap = 16

      const botX = padX
      const botW = stageW - botX - padRight
      const itemX = padX + indent
      const itemW = stageW - itemX - padRight
      const leafUnderItemX = padX + indent * 2
      const leafUnderItemW = stageW - leafUnderItemX - padRight
      const directLeafX = padX + indent
      const directLeafW = stageW - directLeafX - padRight

      maxW = stageW
      for (const tier of activeTiers) {
        tierHeaders.push({
          col: tier.col,
          label: tier.label,
          shortLabel: tier.shortLabel,
          count: tier.nodes.length,
          x: padX,
          y: 10,
          width: stageW - padX * 2
        })
      }

      let cursorY = padTop
      for (const bot of h.bots) {
        posById[bot.id] = { x: botX, y: cursorY, width: botW, height: botH }
        cursorY += botH + gapY

        const bItems = h.itemsByBot.get(bot.id) || []
        for (const it of bItems) {
          posById[it.id] = { x: itemX, y: cursorY, width: itemW, height: itemH }
          cursorY += itemH + gapY

          const itLeaves = h.leavesByItem.get(it.id) || []
          for (const lf of itLeaves) {
            if (!posById[lf.id]) {
              posById[lf.id] = { x: leafUnderItemX, y: cursorY, width: leafUnderItemW, height: leafH }
              cursorY += leafH + gapY
            }
          }
        }

        const bDirect = h.directLeavesByBot.get(bot.id) || []
        for (const lf of bDirect) {
          if (!posById[lf.id]) {
            posById[lf.id] = { x: directLeafX, y: cursorY, width: directLeafW, height: leafH }
            cursorY += leafH + gapY
          }
        }

        maxH = Math.max(maxH, cursorY - gapY + padBottom)
        cursorY += laneGap - gapY
      }

      // Safety placement for orphan nodes
      for (const tier of activeTiers) {
        const tx = tier.col === 0 ? botX : tier.col === 1 ? itemX : directLeafX
        const tw = tier.col === 0 ? botW : tier.col === 1 ? itemW : directLeafW
        const th = tier.col === 0 ? botH : tier.col === 1 ? itemH : leafH
        for (const n of tier.nodes) {
          if (!posById[n.id]) {
            posById[n.id] = { x: tx, y: cursorY, width: tw, height: th }
            cursorY += th + gapY
            maxH = Math.max(maxH, cursorY - gapY + padBottom)
          }
        }
      }
    }

    const laidEdges = []
    for (const e of allEdges) {
      const a = posById[e.from]
      const b = posById[e.to]
      if (!a || !b) continue
      const srcNode = h.byId.get(e.from)
      const dstNode = h.byId.get(e.to)
      const isWaiting = Boolean(dstNode && dstNode.kind === 'worker' && dstNode.status === 'waiting')
      const isDirectBypass = Boolean(
        isLR &&
          hasItemsTier &&
          srcNode &&
          srcNode.kind === 'bot' &&
          dstNode &&
          (dstNode.kind === 'worker' || dstNode.kind === 'chat')
      )

      let x1 = 0
      let y1 = 0
      let x2 = 0
      let y2 = 0
      let path = ''

      if (e.kind === 'depends') {
        x1 = a.x + a.width
        y1 = a.y + a.height * 0.5
        x2 = b.x + b.width
        y2 = b.y + b.height * 0.5
        const ctrlX = Math.max(x1, x2) + (isLR ? 22 : 16)
        path = `M ${x1} ${y1} C ${ctrlX} ${y1}, ${ctrlX} ${y2}, ${x2} ${y2}`
      } else if (isLR) {
        x1 = a.x + a.width
        y1 = a.y + a.height * 0.5
        x2 = b.x
        y2 = b.y + b.height * 0.5
        const botHasItems = (h.itemsByBot.get(e.from) || []).length > 0
        if (isDirectBypass && botHasItems && colX[1] != null) {
          // C1-smooth gutter bypass: curve down inside L0-L1 gap, then glide straight through empty L1 corridor
          const gutterX = x1 + Math.round(gapX * 0.52)
          const entryX = colX[1] - 4
          path = `M ${x1} ${y1} C ${gutterX} ${y1}, ${gutterX} ${y2}, ${entryX} ${y2} L ${x2} ${y2}`
        } else {
          const dx = Math.max(20, (x2 - x1) * 0.48)
          path = `M ${x1} ${y1} C ${x1 + dx} ${y1}, ${x2 - dx} ${y2}, ${x2} ${y2}`
        }
      } else {
        // TB rounded circuit elbow: parent bottom-left rail -> child left-center port
        x1 = a.x + 12
        y1 = a.y + a.height
        x2 = b.x
        y2 = b.y + b.height * 0.5
        const r = Math.min(10, Math.max(4, (y2 - y1) * 0.45), Math.max(4, (x2 - x1) * 0.7))
        if (y2 > y1 + r && x2 > x1 + r) {
          path = `M ${x1} ${y1} L ${x1} ${y2 - r} Q ${x1} ${y2}, ${x1 + r} ${y2} L ${x2} ${y2}`
        } else {
          const dy = Math.max(16, Math.abs(y2 - y1) * 0.48)
          path = `M ${x1} ${y1} C ${x1} ${y1 + dy}, ${x2} ${y2 - dy}, ${x2} ${y2}`
        }
      }

      const isAnimated = (e.kind === 'executes' && !isWaiting) || e.kind === 'chat'
      laidEdges.push({
        ...e,
        x1,
        y1,
        x2,
        y2,
        path,
        isWaiting,
        isDirectBypass,
        isAnimated
      })
    }

    return {
      direction: isLR ? 'LR' : 'TB',
      width: Math.max(348, Math.round(maxW)),
      height: Math.max(112, Math.round(maxH)),
      tierHeaders,
      posById,
      edges: laidEdges
    }
  }

  function renderLiveTopologyNodeCard(n) {
    if (n.kind === 'bot') {
      const isSelectedBot = state.selectedBot === n.botName
      const isActive = (n.totalConcurrency || 0) > 0 || n.status === 'working'
      return `
        <button
          type="button"
          class="live-topo-node kind-bot live-topo-card ${isSelectedBot ? 'is-focused' : ''}"
          data-action="live-topo-bot"
          data-bot="${esc(n.botName)}"
          title="点击按 Bot「${esc(n.botName)}」筛选（再次点击恢复全部）"
        >
          <div class="ltc-top">
            <span class="ltc-tag-wrap">
              <span class="sq ${isActive ? 'sq-ok' : 'sq-mute'}"></span>
              <span class="ltc-kind mono">BOT</span>
              ${n.hostLabel ? `<span class="lt-host-tag mono">${esc(n.hostLabel)}</span>` : ''}
            </span>
            <span class="ltc-metric mono">${esc(n.badge || '活跃')}</span>
          </div>
          <div class="ltc-title">bot:${esc(n.title || n.botName)}</div>
          <div class="ltc-sub mono">${esc(n.subtitle || '活跃中')}</div>
        </button>
      `
    }
    if (n.kind === 'item') {
      const isSelected = state.selectedNodeNum === n.itemNumber
      const cleanTitle = (n.title || '').replace(/^#\d+\s*/, '')
      const subText = [n.subtitle || n.botName, n.hostLabel].filter(Boolean).join(' · ')
      return `
        <button
          type="button"
          class="live-topo-node kind-item live-topo-card ${isSelected ? 'is-focused' : ''}"
          data-action="select-node"
          data-node="${n.itemNumber}"
          data-bot="${esc(n.botName)}"
          title="点击查看 Item #${n.itemNumber} 详情与关联 Worker"
        >
          <div class="ltc-top">
            <span class="ltc-tag-wrap">
              <span class="sq sq-ok"></span>
              <span class="ltc-kind mono">#${n.itemNumber}${n.priority ? ` · ${esc(n.priority)}` : ''}</span>
            </span>
            <span class="ltc-metric mono">${esc(n.badge || '进行中')}</span>
          </div>
          <div class="ltc-title">${esc(cleanTitle)}</div>
          <div class="ltc-sub">${esc(subText)}</div>
        </button>
      `
    }
    if (n.kind === 'worker') {
      const isWaiting = n.status === 'waiting'
      const elapsed = n.startedAt ? formatLiveElapsed(n.startedAt) : ''
      const subText = [n.agentDisplay || n.subtitle || n.dispatchId || '', n.hostLabel].filter(Boolean).join(' · ')
      return `
        <button
          type="button"
          class="live-topo-node kind-worker live-topo-card ${isWaiting ? 'is-waiting' : 'is-running'}"
          data-action="open-worker"
          data-dispatch="${esc(n.dispatchId || '')}"
          data-bot="${esc(n.botName || '')}"
          data-terminal="${esc(n.terminalId || '')}"
          data-workspace="${esc(n.workspaceId || '')}"
          data-item="${n.itemNumber != null ? n.itemNumber : ''}"
          data-chat="${esc(n.chatId || '')}"
          title="点击定位 Worker 终端或关联对话（${esc(n.dispatchId || '')}）"
        >
          <div class="ltc-top">
            <span class="ltc-tag-wrap">
              <span class="sq ${isWaiting ? 'sq-warn' : 'sq-ok'}"></span>
              <span class="ltc-kind mono">${isWaiting ? 'Wait' : 'Worker'}</span>
            </span>
            ${
              elapsed
                ? `<span class="ltc-metric lt-elapsed mono" data-live-elapsed-since="${Number(n.startedAt)}" data-live-elapsed-prefix="">${esc(elapsed)}</span>`
                : `<span class="ltc-metric mono">${esc(n.badge || '')}</span>`
            }
          </div>
          <div class="ltc-title">${esc(n.title)}</div>
          <div class="ltc-sub mono">${esc(subText)}</div>
        </button>
      `
    }
    // kind === 'chat'
    const chatElapsed = n.startedAt ? formatLiveElapsed(n.startedAt) : ''
    const chatSub = [n.botName, n.agentDisplay || '活跃对话', n.hostLabel].filter(Boolean).join(' · ')
    return `
      <button
        type="button"
        class="live-topo-node kind-chat live-topo-card"
        data-action="open-active-chat"
        data-bot="${esc(n.botName)}"
        data-chat="${esc(n.chatId || '')}"
        data-session="${esc(n.chatId || '')}"
        data-workspace="${esc(n.workspaceId || '')}"
        data-terminal="${esc(n.terminalId || '')}"
        title="点击直达 Bot「${esc(n.botName)}」运行中对话窗口"
      >
        <div class="ltc-top">
          <span class="ltc-tag-wrap">
            <span class="sq sq-blue"></span>
            <span class="ltc-kind mono">对话</span>
          </span>
          ${
            chatElapsed
              ? `<span class="ltc-metric lt-elapsed mono" data-live-elapsed-since="${Number(n.startedAt)}" data-live-elapsed-prefix="">${esc(chatElapsed)}</span>`
              : `<span class="ltc-metric mono">活跃</span>`
          }
        </div>
        <div class="ltc-title">${esc(n.title)}</div>
        <div class="ltc-sub">${esc(chatSub)}</div>
      </button>
    `
  }

  function renderLiveTreeLeaf(n) {
    if (n.kind === 'worker') {
      const isWaiting = n.status === 'waiting'
      const elapsed = n.startedAt ? formatLiveElapsed(n.startedAt) : ''
      return `
        <button
          type="button"
          class="live-topo-node kind-worker live-tree-row live-tree-leaf ${isWaiting ? 'is-waiting' : 'is-running'}"
          data-action="open-worker"
          data-dispatch="${esc(n.dispatchId || '')}"
          data-bot="${esc(n.botName || '')}"
          data-terminal="${esc(n.terminalId || '')}"
          data-workspace="${esc(n.workspaceId || '')}"
          data-item="${n.itemNumber != null ? n.itemNumber : ''}"
          data-chat="${esc(n.chatId || '')}"
          title="点击定位 Worker 终端或关联对话（${esc(n.dispatchId || '')}）"
        >
          <div class="op-row-body">
            <div class="op-row-top">
              <span class="lt-row-title">${esc(n.title)}</span>
              <span class="qbadge op-status-badge mono">
                <span class="sq ${isWaiting ? 'sq-warn' : 'sq-ok'}"></span>
                <span>${isWaiting ? 'Wait' : 'Worker'}${elapsed ? ` · <span class="lt-elapsed" data-live-elapsed-since="${Number(n.startedAt)}" data-live-elapsed-prefix="">${esc(elapsed)}</span>` : ''}</span>
              </span>
            </div>
            <div class="op-row-sub">${esc(n.agentDisplay || n.subtitle || n.dispatchId || '')}</div>
          </div>
        </button>
      `
    }
    const chatElapsed = n.startedAt ? formatLiveElapsed(n.startedAt) : ''
    return `
      <button
        type="button"
        class="live-topo-node kind-chat live-tree-row live-tree-leaf"
        data-action="open-active-chat"
        data-bot="${esc(n.botName)}"
        data-chat="${esc(n.chatId || '')}"
        data-session="${esc(n.chatId || '')}"
        data-workspace="${esc(n.workspaceId || '')}"
        data-terminal="${esc(n.terminalId || '')}"
        title="点击直达 Bot「${esc(n.botName)}」运行中对话窗口"
      >
        <div class="op-row-body">
          <div class="op-row-top">
            <span class="lt-row-title">${esc(n.title)}</span>
            <span class="qbadge op-status-badge mono">
              <span class="sq sq-blue"></span>
              <span>对话${chatElapsed ? ` · <span class="lt-elapsed" data-live-elapsed-since="${Number(n.startedAt)}" data-live-elapsed-prefix="">${esc(chatElapsed)}</span>` : ''}</span>
            </span>
          </div>
          <div class="op-row-sub">${esc(n.botName)}${n.agentDisplay ? ` · ${esc(n.agentDisplay)}` : ' · 活跃对话'}</div>
        </div>
      </button>
    `
  }

  function renderLiveTopologySvgGraph(topo) {
    const sum = topo.summary || {}
    const h = buildLiveTopologyHierarchy(topo)
    const dir = state.liveTopoDir === 'TB' ? 'TB' : 'LR'
    const layout = computeLiveTopologyLayout(topo, dir)

    // Pre-highlight selected Item lineage if an Item is selected
    let selectedFocusId = ''
    if (state.selectedNodeNum != null) {
      const matchedItem = h.items.find(
        (it) =>
          it.itemNumber === state.selectedNodeNum &&
          (!state.selectedNodeBot || it.botName === state.selectedNodeBot)
      )
      if (matchedItem) selectedFocusId = matchedItem.id
    }
    const selectedLineage = selectedFocusId
      ? collectLiveTopologyLineage(layout.edges, selectedFocusId)
      : { nodeIds: new Set(), edgeIds: new Set() }
    const hasSelectedFocus = Boolean(selectedFocusId)

    let headersHtml = ''
    if (layout.direction === 'LR') {
      headersHtml = layout.tierHeaders
        .map(
          (th) => `
            <div class="lt-tier-label" style="left:${th.x}px;top:${th.y}px;width:${th.width}px;">
              <span>${esc(th.label)}</span>
              <span class="lt-tier-cnt mono">${th.count}</span>
            </div>
          `
        )
        .join('')
    } else if (layout.tierHeaders.length > 0) {
      headersHtml = `
        <div class="lt-tb-breadcrumb" style="left:12px;top:9px;width:${layout.width - 24}px;">
          ${layout.tierHeaders
            .map(
              (th) =>
                `<span class="lt-tb-crumb"><span>${esc(th.shortLabel || th.label)}</span><span class="lt-tier-cnt mono">${th.count}</span></span>`
            )
            .join('<span class="lt-tb-sep" aria-hidden="true">→</span>')}
        </div>
      `
    }

    const svgEdgesHtml = layout.edges
      .map((e, idx) => {
        const edgeId = `lt-ep-${idx}`
        const isActiveEdge = hasSelectedFocus && selectedLineage.edgeIds.has(e.id)
        let toneCls = 'lt-tone-owns'
        let markerId = 'lt-arrow-owns'
        let dotCls = 'lt-dot-ok'
        if (e.kind === 'depends') {
          toneCls = 'lt-tone-dep'
          markerId = 'lt-arrow-dep'
          dotCls = 'lt-dot-warn'
        } else if (e.kind === 'chat') {
          toneCls = 'lt-tone-chat'
          markerId = 'lt-arrow-chat'
          dotCls = 'lt-dot-chat'
        } else if (e.kind === 'executes') {
          if (e.isWaiting) {
            toneCls = 'lt-tone-warn'
            markerId = 'lt-arrow-warn'
            dotCls = 'lt-dot-warn'
          } else {
            toneCls = 'lt-tone-ok'
            markerId = 'lt-arrow-ok'
            dotCls = 'lt-dot-ok'
          }
        }
        const pulseDotHtml = e.isAnimated
          ? `<circle r="2.1" class="lt-pulse-dot ${dotCls}">
              <animateMotion dur="${e.kind === 'chat' ? '3.6s' : '3.2s'}" repeatCount="indefinite" begin="${((idx % 5) * 0.45).toFixed(2)}s">
                <mpath href="#${edgeId}" />
              </animateMotion>
            </circle>`
          : ''
        return `
          <g
            class="lt-edge-group ${toneCls} ${isActiveEdge ? 'is-lt-active' : ''}"
            data-edge-id="${esc(e.id)}"
            data-from="${esc(e.from)}"
            data-to="${esc(e.to)}"
          >
            <path
              id="${edgeId}"
              class="lt-edge-path ${toneCls}"
              d="${e.path}"
              marker-end="url(#${markerId})"
            />
            <circle class="lt-port-dot ${toneCls}" cx="${e.x1}" cy="${e.y1}" r="2" />
            ${pulseDotHtml}
          </g>
        `
      })
      .join('')

    const nodesHtml = h.nodes
      .map((n) => {
        const p = layout.posById[n.id]
        if (!p) return ''
        const isActiveNode = hasSelectedFocus && selectedLineage.nodeIds.has(n.id)
        return `
          <div
            class="live-topo-node-wrap ${isActiveNode ? 'is-lt-active' : ''}"
            data-lt-node-id="${esc(n.id)}"
            style="left:${p.x}px;top:${p.y}px;width:${p.width}px;height:${p.height}px;"
          >
            ${renderLiveTopologyNodeCard(n)}
          </div>
        `
      })
      .join('')

    const workerCount = (sum.runningWorkers || 0) + (sum.waitingWorkers || 0)
    const waitingCount = sum.waitingWorkers || 0
    const chatCount = sum.activeChats || h.execs.filter((n) => n.kind === 'chat').length
    const summaryText = [
      `${sum.activeBots || h.bots.length} Bot`,
      `${sum.runningItems || h.items.length} 任务`,
      workerCount > 0 ? `${workerCount}W` : '',
      chatCount > 0 ? `${chatCount} 对话` : ''
    ]
      .filter(Boolean)
      .join(' · ')

    return `
      <div class="live-topo-graph-shell" data-live-topo-dir="${layout.direction}">
        <div class="live-topo-graph-scroll">
          <div
            class="live-topo-stage ${hasSelectedFocus ? 'has-lt-focus' : ''}"
            data-live-topo-dir="${layout.direction}"
            data-selected-lt-id="${esc(selectedFocusId)}"
            style="width:${layout.width}px;height:${layout.height}px;"
            role="group"
            aria-label="Bot → 运行中任务 → Worker / 活跃对话 3 列实时拓扑图"
          >
            ${headersHtml}
            <svg
              class="live-topo-svg"
              style="width:${layout.width}px;height:${layout.height}px;"
              viewBox="0 0 ${layout.width} ${layout.height}"
              width="${layout.width}"
              height="${layout.height}"
              aria-hidden="true"
            >
              <defs>
                <marker id="lt-arrow-owns" viewBox="0 0 6 6" refX="5.5" refY="3" markerWidth="5.5" markerHeight="5.5" orient="auto">
                  <path d="M 0.5 1 L 5.5 3 L 0.5 5 z" class="lt-marker-owns" />
                </marker>
                <marker id="lt-arrow-ok" viewBox="0 0 6 6" refX="5.5" refY="3" markerWidth="5.5" markerHeight="5.5" orient="auto">
                  <path d="M 0.5 1 L 5.5 3 L 0.5 5 z" class="lt-marker-ok" />
                </marker>
                <marker id="lt-arrow-warn" viewBox="0 0 6 6" refX="5.5" refY="3" markerWidth="5.5" markerHeight="5.5" orient="auto">
                  <path d="M 0.5 1 L 5.5 3 L 0.5 5 z" class="lt-marker-warn" />
                </marker>
                <marker id="lt-arrow-chat" viewBox="0 0 6 6" refX="5.5" refY="3" markerWidth="5.5" markerHeight="5.5" orient="auto">
                  <path d="M 0.5 1 L 5.5 3 L 0.5 5 z" class="lt-marker-chat" />
                </marker>
                <marker id="lt-arrow-dep" viewBox="0 0 6 6" refX="5.5" refY="3" markerWidth="5.5" markerHeight="5.5" orient="auto">
                  <path d="M 0.5 1 L 5.5 3 L 0.5 5 z" class="lt-marker-dep" />
                </marker>
              </defs>
              ${svgEdgesHtml}
            </svg>
            ${nodesHtml}
          </div>
        </div>
        <div class="lt-graph-legend">
          <div class="lt-legend-items">
            <span class="lt-leg-item"><span class="lt-leg-line is-solid-ok"></span>Worker</span>
            ${waitingCount > 0 ? '<span class="lt-leg-item"><span class="lt-leg-line is-solid-warn"></span>等待</span>' : ''}
            <span class="lt-leg-item"><span class="lt-leg-line is-dashed-chat"></span>对话</span>
          </div>
          <span class="lt-legend-summary mono">${esc(summaryText)}</span>
        </div>
      </div>
    `
  }

  function renderLiveTopologyTreeList(topo) {
    const h = buildLiveTopologyHierarchy(topo)

    const treeGroupsHtml = h.bots
      .map((b) => {
        const isSelectedBot = state.selectedBot === b.botName
        const botItems = h.itemsByBot.get(b.id) || []
        const botDirectLeaves = h.directLeavesByBot.get(b.id) || []

        const itemsHtml = botItems
          .map((it) => {
            const isSelected = state.selectedNodeNum === it.itemNumber
            const leaves = h.leavesByItem.get(it.id) || []
            const cleanTitle = (it.title || '').replace(/^#\d+\s*/, '')
            const metaText = [it.priority, it.subtitle].filter(Boolean).join(' · ')
            return `
              <div class="live-tree-item-group">
                <button
                  type="button"
                  class="live-topo-node kind-item live-tree-row live-tree-item ${isSelected ? 'is-focused' : ''}"
                  data-action="select-node"
                  data-node="${it.itemNumber}"
                  data-bot="${esc(it.botName)}"
                  title="点击查看 Item #${it.itemNumber} 详情与关联 Worker"
                >
                  <div class="op-row-body">
                    <div class="op-row-top">
                      <div class="op-row-title-wrap">
                        <span class="item-num mono">#${it.itemNumber}</span>
                        <span class="lt-row-title">${esc(cleanTitle)}</span>
                      </div>
                      <span class="qbadge op-status-badge"><span class="sq sq-ok"></span><span>${esc(it.badge || 'Running')}</span></span>
                    </div>
                    ${metaText ? `<div class="op-row-sub">${esc(metaText)}</div>` : ''}
                  </div>
                </button>
                ${
                  leaves.length > 0
                    ? `<div class="live-tree-leaves">${leaves.map((lf) => renderLiveTreeLeaf(lf)).join('')}</div>`
                    : ''
                }
              </div>
            `
          })
          .join('')

        const directLeavesHtml =
          botDirectLeaves.length > 0
            ? `<div class="live-tree-direct-leaves">${botDirectLeaves.map((lf) => renderLiveTreeLeaf(lf)).join('')}</div>`
            : ''

        return `
          <div class="live-tree-bot-group">
            <button
              type="button"
              class="live-topo-node kind-bot live-tree-row live-tree-bot ${isSelectedBot ? 'is-focused' : ''}"
              data-action="live-topo-bot"
              data-bot="${esc(b.botName)}"
              title="点击按 Bot「${esc(b.botName)}」筛选（再次点击恢复全部）"
            >
              <div class="lt-bot-left">
                <span class="sq sq-ok"></span>
                <span class="lt-bot-name">bot:${esc(b.botName)}</span>
                ${b.hostLabel ? `<span class="lt-host-tag mono">${esc(b.hostLabel)}</span>` : ''}
              </div>
              <span class="qbadge mono">${esc(b.badge || '活跃')}</span>
            </button>
            ${
              itemsHtml || directLeavesHtml
                ? `<div class="live-tree-branch">${itemsHtml}${directLeavesHtml}</div>`
                : ''
            }
          </div>
        `
      })
      .join('')

    return `
      <div class="op-list live-tree-list" role="tree" aria-label="Bot → 任务 → Worker / 对话三层实时拓扑">
        ${treeGroupsHtml}
      </div>
    `
  }

  function renderLiveExecutionTopologySection(topo, opts) {
    const options = opts || {}
    const sum = topo.summary || {}
    const liveView = state.liveTopoView === 'list' ? 'list' : 'graph'
    const liveDir = state.liveTopoDir === 'TB' ? 'TB' : 'LR'

    const modeSwitchHtml = options.showModeToggle
      ? `
        <div class="topo-mode-switch" role="tablist" aria-label="拓扑模式">
          <button type="button" class="topo-mode-btn ${options.activeMode === 'deps' ? 'active' : ''}" data-action="dag-topo-mode" data-mode="deps">依赖链</button>
          <button type="button" class="topo-mode-btn ${options.activeMode === 'live' ? 'active' : ''}" data-action="dag-topo-mode" data-mode="live">实时拓扑</button>
        </div>
      `
      : ''

    const viewSwitchHtml = `
      <div class="lt-view-switch" role="tablist" aria-label="实时拓扑展示形态">
        <button type="button" class="lt-view-btn ${liveView === 'list' ? 'active' : ''}" role="tab" aria-selected="${liveView === 'list'}" data-action="live-topo-view" data-view="list">清单</button>
        <button type="button" class="lt-view-btn ${liveView === 'graph' ? 'active' : ''}" role="tab" aria-selected="${liveView === 'graph'}" data-action="live-topo-view" data-view="graph">拓扑图</button>
      </div>
    `

    const dirToggleHtml =
      liveView === 'graph'
        ? `
          <button
            type="button"
            class="lt-dir-btn"
            data-action="toggle-live-topo-dir"
            title="${liveDir === 'LR' ? '当前 3 列水平流，点击切换垂直流（窄屏免横向滚动）' : '当前垂直流，点击切换 3 列水平流'}"
          >${liveDir === 'LR' ? '⇄ 水平流' : '⇅ 垂直流'}</button>
        `
        : ''

    const bodyHtml =
      liveView === 'list' ? renderLiveTopologyTreeList(topo) : renderLiveTopologySvgGraph(topo)

    return `
      <section class="deck-section live-topo-section" data-live-topo-view="${liveView}">
        <div class="sec-lbl live-topo-sec-lbl">
          <span class="live-topo-sec-title" title="⚡ 实时运行并发拓扑图">⚡ 实时运行并发拓扑图</span>
          <div class="live-topo-sec-actions">
            ${modeSwitchHtml}
            ${viewSwitchHtml}
            ${dirToggleHtml}
            <span class="mono live-tag">LIVE · ${sum.totalConcurrency || 0}</span>
          </div>
        </div>
        ${bodyHtml}
      </section>
    `
  }

  function applyLiveTopoFocusToStage(stage, focusNodeId) {
    if (!stage || typeof stage.querySelectorAll !== 'function') return
    const effectiveId = focusNodeId || (stage.getAttribute ? stage.getAttribute('data-selected-lt-id') : '') || ''
    const nodeWraps = stage.querySelectorAll('.live-topo-node-wrap[data-lt-node-id]')
    const edgeGroups = stage.querySelectorAll('.lt-edge-group[data-edge-id]')
    if (!effectiveId) {
      if (stage.classList) stage.classList.remove('has-lt-focus')
      for (const nw of nodeWraps) {
        if (nw.classList) nw.classList.remove('is-lt-active')
      }
      for (const eg of edgeGroups) {
        if (eg.classList) eg.classList.remove('is-lt-active')
      }
      return
    }
    const edges = []
    for (const eg of edgeGroups) {
      edges.push({
        id: eg.getAttribute('data-edge-id') || '',
        from: eg.getAttribute('data-from') || '',
        to: eg.getAttribute('data-to') || ''
      })
    }
    const lineage = collectLiveTopologyLineage(edges, effectiveId)
    if (stage.classList) stage.classList.add('has-lt-focus')
    for (const nw of nodeWraps) {
      const nid = nw.getAttribute('data-lt-node-id') || ''
      if (nw.classList) nw.classList.toggle('is-lt-active', lineage.nodeIds.has(nid))
    }
    for (const eg of edgeGroups) {
      const eid = eg.getAttribute('data-edge-id') || ''
      if (eg.classList) eg.classList.toggle('is-lt-active', lineage.edgeIds.has(eid))
    }
  }

  function handleLiveTopoPointerOver(ev) {
    const target = ev && ev.target && ev.target.closest ? ev.target.closest('.live-topo-node-wrap[data-lt-node-id]') : null
    if (!target) return
    const stage = target.closest('.live-topo-stage')
    if (!stage) return
    const nodeId = target.getAttribute('data-lt-node-id') || ''
    if (nodeId) applyLiveTopoFocusToStage(stage, nodeId)
  }

  function handleLiveTopoPointerOut(ev) {
    const target = ev && ev.target && ev.target.closest ? ev.target.closest('.live-topo-node-wrap[data-lt-node-id]') : null
    if (!target) return
    const stage = target.closest('.live-topo-stage')
    if (!stage) return
    const related = ev && ev.relatedTarget && ev.relatedTarget.closest ? ev.relatedTarget.closest('.live-topo-node-wrap[data-lt-node-id]') : null
    if (related && related.closest && related.closest('.live-topo-stage') === stage) {
      const nextId = related.getAttribute('data-lt-node-id') || ''
      if (nextId) {
        applyLiveTopoFocusToStage(stage, nextId)
        return
      }
    }
    applyLiveTopoFocusToStage(stage, '')
  }

  // ---------------------------------------------------------------------------
  // Rendering: Workers Concurrency View (⚙ Worker 维度与真实并发监控)
  // ---------------------------------------------------------------------------
  function renderWorkerCard(w) {
    const statusMeta = {
      running: { label: '运行中', cls: 'ws-running', icon: '🟢' },
      waiting: { label: '等待中', cls: 'ws-waiting', icon: '🟡' },
      completed: { label: '近期完成', cls: 'ws-completed', icon: '✅' },
      failed: { label: '失败/停止', cls: 'ws-failed', icon: '🔴' }
    }[w.status] || { label: w.rawState || '未知', cls: 'ws-failed', icon: '⚪' }

    const isOpening = state.openingWorkerKey === w.dispatchId
    const hasLiveTerminal = Boolean(
      w.terminalId && (w.status === 'running' || w.status === 'waiting' || w.terminalState === 'active')
    )
    const wsLabel = [w.repo, w.workspaceName].filter(Boolean).join(' / ')

    return `
      <article class="worker-card ${statusMeta.cls}" data-worker-dispatch="${esc(w.dispatchId)}">
        <div class="worker-card-top">
          <div class="worker-card-badges">
            <span class="worker-status-badge ${statusMeta.cls}" title="原始状态：${esc(w.rawState || w.status)}${w.liveness ? ` · liveness=${esc(w.liveness)}` : ''}">
              ${w.status === 'running' ? '<span class="worker-pulse-dot"></span>' : statusMeta.icon}
              <span>${statusMeta.label}</span>
            </span>
            <button
              type="button"
              class="worker-bot-pill"
              data-action="worker-filter-bot-chip"
              data-bot="${esc(w.botName)}"
              title="点击仅看 Bot「${esc(w.botName)}」的 Worker"
            >🤖 ${esc(w.botName)}${w.hostLabel ? ` · ${esc(w.hostLabel)}` : ''}</button>
            ${
              w.agentDisplay
                ? `<span class="worker-agent-pill" title="执行 Agent 与模型：${esc(w.agentDisplay)}">⚡ ${esc(w.agent || '')}${w.model ? `<span class="worker-model-tag">${esc(w.model)}</span>` : ''}</span>`
                : ''
            }
          </div>
          ${formatWorkerTimingBadge(w)}
        </div>

        <div class="worker-card-title" title="${esc(w.title)}">${esc(w.shortTitle || w.title)}</div>

        <div class="worker-card-meta">
          ${
            w.itemNumber != null
              ? `<button
                  type="button"
                  class="worker-meta-chip chip-item"
                  data-action="jump-to-dag-node"
                  data-bot="${esc(w.botName)}"
                  data-node="${w.itemNumber}"
                  title="点击查看关联 Item #${w.itemNumber} 详情"
                >📋 #${w.itemNumber}${w.itemTitle ? ` ${esc(w.itemTitle.slice(0, 28))}` : ''}</button>`
              : ''
          }
          <span class="worker-meta-chip chip-dispatch" title="Dispatch ID: ${esc(w.dispatchId)}${w.taskId ? ` · Task ID: ${esc(w.taskId)}` : ''}">🆔 ${esc(w.dispatchId)}</span>
          ${
            wsLabel
              ? `<span class="worker-meta-chip chip-ws" title="工作区：${esc(wsLabel)}${w.branch ? ` (${esc(w.branch)})` : ''}">📁 ${esc(wsLabel)}${w.branch ? ` · 🌿 ${esc(w.branch)}` : ''}</span>`
              : w.branch
                ? `<span class="worker-meta-chip chip-ws">🌿 ${esc(w.branch)}</span>`
                : ''
          }
          ${
            w.sourceTitle
              ? `<span class="worker-meta-chip chip-source" title="发起对话：${esc(w.sourceTitle)}">💬 ${esc(w.sourceTitle)}</span>`
              : ''
          }
          ${
            w.pr
              ? `<button type="button" class="worker-meta-chip chip-pr" data-action="open-external" data-url="${esc(w.pr)}" title="打开关联 PR">🔗 PR ↗</button>`
              : ''
          }
        </div>

        <div class="worker-card-actions">
          <button
            type="button"
            class="action-btn ${hasLiveTerminal ? 'primary' : ''}"
            ${isOpening ? 'disabled' : ''}
            data-action="open-worker"
            data-dispatch="${esc(w.dispatchId)}"
            data-bot="${esc(w.botName)}"
            data-env="${esc(w.environment || '')}"
            data-terminal="${esc(w.terminalId || '')}"
            data-workspace="${esc(w.workspaceId || '')}"
            data-item="${w.itemNumber != null ? w.itemNumber : ''}"
            data-chat="${esc(w.chatId || '')}"
          >
            ${isOpening ? '定位中…' : hasLiveTerminal ? '🎯 定位实时终端' : '↗ 定位对话/工作区'}
          </button>
          ${
            w.itemNumber != null
              ? `<button
                  type="button"
                  class="action-btn"
                  data-action="jump-to-dag-node"
                  data-bot="${esc(w.botName)}"
                  data-node="${w.itemNumber}"
                >查看 #${w.itemNumber}</button>`
              : ''
          }
        </div>
      </article>
    `
  }

  function renderWorkersView() {
    if (state.dagLoading && !state.dag) {
      return `
        <div class="boot-splash">
          <div class="boot-spinner"></div>
          <span>正在同步全 Bot Worker 状态与真实并发数据…</span>
        </div>
      `
    }

    const dag = state.dag
    if (!dag) {
      return `
        <div class="empty-box">
          <div>暂未加载到 Worker 并发数据</div>
          <div style="margin-top:8px;">
            <button type="button" class="action-btn primary" data-action="refresh-all">重新加载</button>
          </div>
        </div>
      `
    }

    const allWorkers = resolveWorkersFromDag(dag)
    const conc = resolveConcurrencyForDag(dag)
    const dagChatStats = dag.chatStats || { running: conc.activeChats || 0, items: [], globalItems: [] }
    const activeChatItems = Array.isArray(dagChatStats.items) ? dagChatStats.items : []

    // Count buckets across current scope
    let cRunning = 0
    let cWaiting = 0
    let cCompleted = 0
    let cFailed = 0
    for (const w of allWorkers) {
      if (w.status === 'running') cRunning += 1
      else if (w.status === 'waiting') cWaiting += 1
      else if (w.status === 'completed') cCompleted += 1
      else cFailed += 1
    }

    // Per-bot concurrency strip
    const botNames = new Set((dag.bots || []).map((b) => b.name))
    for (const w of allWorkers) if (w.botName) botNames.add(w.botName)
    for (const k of Object.keys(conc.byBot || {})) botNames.add(k)

    const botConcChips = Array.from(botNames)
      .map((name) => {
        const bc = (conc.byBot && conc.byBot[name]) || {
          runningWorkers: allWorkers.filter((w) => w.botName === name && w.status === 'running').length,
          waitingWorkers: allWorkers.filter((w) => w.botName === name && w.status === 'waiting').length,
          activeChats: activeChatItems.filter((c) => c.botId === name && c.state === 'working').length,
          totalConcurrency: 0
        }
        const totalConc = Number.isFinite(bc.totalConcurrency)
          ? bc.totalConcurrency
          : bc.runningWorkers + bc.activeChats
        const wTotal = allWorkers.filter((w) => w.botName === name).length
        return { name, ...bc, totalConcurrency: totalConc, wTotal }
      })
      .sort((a, b) => {
        if (b.totalConcurrency !== a.totalConcurrency) return b.totalConcurrency - a.totalConcurrency
        if (b.runningWorkers !== a.runningWorkers) return b.runningWorkers - a.runningWorkers
        return b.wTotal - a.wTotal
      })

    // Apply Worker View local filters (status, bot chip, keyword)
    const q = (state.workerSearch || '').trim().toLowerCase()
    const filtered = allWorkers.filter((w) => {
      if (state.workerStatusFilter !== 'all' && w.status !== state.workerStatusFilter) return false
      if (state.workerBotFilter !== 'all' && w.botName !== state.workerBotFilter) return false
      if (q) {
        const hay = [
          w.title,
          w.botName,
          w.dispatchId,
          w.taskId || '',
          w.agentDisplay || w.agent || '',
          w.itemNumber != null ? `#${w.itemNumber}` : '',
          w.itemTitle || '',
          w.workspaceName || '',
          w.repo || '',
          w.branch || '',
          w.sourceTitle || ''
        ]
          .join(' ')
          .toLowerCase()
        if (!hay.includes(q)) return false
      }
      return true
    })

    const liveFiltered = filtered.filter((w) => w.status === 'running' || w.status === 'waiting')
    const histFiltered = filtered.filter((w) => w.status !== 'running' && w.status !== 'waiting')

    const chatsDrawerHtml = state.workerShowActiveChats
      ? renderActiveChatsPanel({
          title: `💬 活跃对话窗口 (${activeChatItems.length}，已与 Worker 严格去重)`,
          items: activeChatItems,
          showBotTag: true,
          closeAction: 'worker-toggle-chats',
          emptyMessage: '当前暂无运行中的活跃对话窗口'
        })
      : ''

    const noticeHtml = state.workerActionError
      ? `<div class="notice-bar error"><span>${esc(state.workerActionError)}</span><button type="button" class="drawer-close" data-action="dismiss-worker-notice" title="关闭">×</button></div>`
      : state.workerActionNotice
        ? `<div class="notice-bar success"><span>${esc(state.workerActionNotice)}</span><button type="button" class="drawer-close" data-action="dismiss-worker-notice" title="关闭">×</button></div>`
        : ''

    let listHtml = ''
    if (filtered.length === 0) {
      listHtml = `
        <div class="empty-box">
          <div style="font-weight:600;color:var(--text-primary);">当前筛选条件下暂无匹配 Worker</div>
          <div class="section-meta" style="margin-top:4px;">可尝试清除关键词或切换回「全部」查看全部 ${allWorkers.length} 条记录</div>
          ${
            state.workerStatusFilter !== 'all' || state.workerBotFilter !== 'all' || q
              ? `<div style="margin-top:8px;"><button type="button" class="action-btn" data-action="worker-reset-filters">重置筛选</button></div>`
              : ''
          }
        </div>
      `
    } else if (state.workerStatusFilter === 'all' && liveFiltered.length > 0 && histFiltered.length > 0) {
      listHtml = `
        <section class="deck-section">
          <div class="section-bar">
            <div class="section-title">
              <span>⚡ 运行中 / 等待中 Worker（置顶）</span>
              <span class="section-meta">${liveFiltered.length} 个活跃执行体</span>
            </div>
          </div>
          <div class="workers-grid">${liveFiltered.map(renderWorkerCard).join('')}</div>
        </section>
        <section class="deck-section">
          <div class="section-bar">
            <div class="section-title">
              <span>🕘 近期历史 Worker</span>
              <span class="section-meta">${histFiltered.length} 条近期记录</span>
            </div>
          </div>
          <div class="workers-grid">${histFiltered.map(renderWorkerCard).join('')}</div>
        </section>
      `
    } else {
      listHtml = `<div class="workers-grid">${filtered.map(renderWorkerCard).join('')}</div>`
    }

    return `
      ${noticeHtml}
      <section class="concurrency-hero" role="region" aria-label="Worker 并发监控 · 真实并发汇总">
        <button type="button" class="conc-kpi-card kpi-total ${conc.totalConcurrency > 0 ? 'is-hot' : ''}" data-action="jump-running-topology" title="${esc(conc.formula)} — 点击查看实时运行拓扑图">
          <div class="conc-kpi-label">🔥 真实总并发</div>
          <div class="conc-kpi-val">${conc.totalConcurrency}</div>
          <div class="conc-kpi-sub">${conc.runningWorkers}W + ${conc.activeChats}对话 · 查看拓扑 →</div>
        </button>
        <button type="button" class="conc-kpi-card kpi-workers ${cRunning > 0 ? 'is-live' : ''}" data-action="worker-status-filter" data-status="running" title="点击只看运行中 Worker">
          <div class="conc-kpi-label">⚙ 运行中 Worker</div>
          <div class="conc-kpi-val">${cRunning}</div>
          <div class="conc-kpi-sub">等待 ${cWaiting} · 总记录 ${allWorkers.length}</div>
        </button>
        <button type="button" class="conc-kpi-card kpi-chats ${conc.activeChats > 0 ? 'is-live' : ''}" data-action="worker-toggle-chats" title="点击展开/收起正在执行中的活跃对话（已排除空闲/历史与重叠 Worker）">
          <div class="conc-kpi-label">💬 活跃对话</div>
          <div class="conc-kpi-val">${conc.activeChats}</div>
          <div class="conc-kpi-sub">已与 Worker 去重 ${state.workerShowActiveChats ? '▴' : '▾'}</div>
        </button>
        <button type="button" class="conc-kpi-card kpi-history" data-action="worker-status-filter" data-status="${cFailed > 0 ? 'failed' : 'completed'}" title="近期完成 ${cCompleted} · 失败或停止 ${cFailed}">
          <div class="conc-kpi-label">📊 近期结算</div>
          <div class="conc-kpi-val">${cCompleted}<span class="conc-kpi-slash">/${cFailed}</span></div>
          <div class="conc-kpi-sub">✅ ${cCompleted} 完成 · 🔴 ${cFailed} 异常</div>
        </button>
      </section>

      <div class="concurrency-formula-bar" title="${esc(conc.formula)}">
        <span>📐 ${esc(conc.formula)}</span>
      </div>

      ${chatsDrawerHtml}

      ${
        botConcChips.length > 0
          ? `
            <div class="bot-concurrency-strip" role="region" aria-label="各 Bot 实时并发分布">
              <button
                type="button"
                class="bot-conc-chip ${state.workerBotFilter === 'all' ? 'active' : ''}"
                data-action="worker-filter-bot-chip"
                data-bot="all"
              >
                <span>全部 Bot</span>
                <span class="bcc-num">${conc.totalConcurrency} 并发</span>
              </button>
              ${botConcChips
                .map(
                  (b) => `
                  <button
                    type="button"
                    class="bot-conc-chip ${b.totalConcurrency > 0 ? 'is-live' : ''} ${state.workerBotFilter === b.name ? 'active' : ''}"
                    data-action="worker-filter-bot-chip"
                    data-bot="${esc(b.name)}"
                    title="${esc(b.name)}：运行中 ${b.runningWorkers}W · 等待 ${b.waitingWorkers}W · 活跃对话 ${b.activeChats} · 总并发 ${b.totalConcurrency}"
                  >
                    <span class="bcc-dot"></span>
                    <span>${esc(b.name)}</span>
                    <span class="bcc-num">${b.runningWorkers}W${b.activeChats > 0 ? `+${b.activeChats}💬` : ''}</span>
                  </button>
                `
                )
                .join('')}
            </div>
          `
          : ''
      }

      <div class="workers-toolbar">
        <div class="stat-capsules" role="toolbar" aria-label="Worker 状态筛选">
          <button type="button" class="capsule ${state.workerStatusFilter === 'all' ? 'active' : ''}" data-action="worker-status-filter" data-status="all">
            <span>全部</span><span class="cap-count">${allWorkers.length}</span>
          </button>
          <button type="button" class="capsule cap-working ${state.workerStatusFilter === 'running' ? 'active' : ''}" data-action="worker-status-filter" data-status="running">
            <span>🟢 运行中</span><span class="cap-count">${cRunning}</span>
          </button>
          <button type="button" class="capsule cap-blocked ${state.workerStatusFilter === 'waiting' ? 'active' : ''}" data-action="worker-status-filter" data-status="waiting">
            <span>🟡 等待中</span><span class="cap-count">${cWaiting}</span>
          </button>
          <button type="button" class="capsule cap-done ${state.workerStatusFilter === 'completed' ? 'active' : ''}" data-action="worker-status-filter" data-status="completed">
            <span>✅ 近期完成</span><span class="cap-count">${cCompleted}</span>
          </button>
          <button type="button" class="capsule cap-needs ${state.workerStatusFilter === 'failed' ? 'active' : ''}" data-action="worker-status-filter" data-status="failed">
            <span>🔴 失败/停止</span><span class="cap-count">${cFailed}</span>
          </button>
        </div>
        <div class="workers-search-wrap">
          <input
            type="search"
            class="search-input"
            aria-label="搜索 Worker"
            placeholder="搜索任务标题 / Bot / dispatchId / 模型 / #Item…"
            value="${esc(state.workerSearch)}"
            data-action="worker-search"
          />
        </div>
      </div>

      ${listHtml}
    `
  }

  function renderWorkerOverviewBar(opts) {
    const active = Number(opts.active) || 0
    const total = Math.max(active, Number(opts.total) || 0)
    const finished = Number.isFinite(opts.finished)
      ? Math.max(0, opts.finished)
      : Math.max(0, total - active)
    const showGlobal = Boolean(opts.showGlobal)
    const gActive = Number(opts.globalActive) || 0
    const gTotal = Math.max(gActive, Number(opts.globalTotal) || 0)

    const chatRunning = Number(opts.chatRunning) || 0
    const globalChatRunning = Number.isFinite(opts.globalChatRunning)
      ? Number(opts.globalChatRunning)
      : chatRunning
    const chatLabel = opts.chatLabel || '运行中对话'
    const chatsOpen = Boolean(opts.chatsOpen)
    const toggleChatsAction = opts.toggleChatsAction || ''
    const showGlobalChatHint = Boolean(opts.showGlobalChatHint) && globalChatRunning > chatRunning
    const chatPillLive = chatRunning > 0 || (showGlobalChatHint && globalChatRunning > 0)
    const chatTooltip =
      chatRunning > 0
        ? `当前有 ${chatRunning} 个对话窗口正在运行（与后台 Worker 已严格去重），点击展开并一键跳转`
        : showGlobalChatHint
          ? `当前 Bot 暂无运行中对话（全局共 ${globalChatRunning} 个运行中对话），点击查看`
          : '当前无运行中对话窗口，点击展开详情'

    const chatsPanelHtml = chatsOpen
      ? renderActiveChatsPanel({
          title: `💬 ${chatLabel} (${chatRunning})`,
          items: opts.chatItems || [],
          otherItems: opts.otherBotChatItems || [],
          showBotTag: opts.showBotTagInChats !== false,
          closeAction: toggleChatsAction,
          emptyMessage: opts.emptyChatsMessage
        })
      : ''

    return `
      <div class="worker-overview-wrap">
        <div class="worker-overview-strip" role="region" aria-label="真实并发、Worker 与运行中对话统计总览">
          <div class="worker-overview-main">
            <button
              type="button"
              class="concurrency-pill ${(active + chatRunning) > 0 ? 'is-live' : ''}"
              data-action="jump-running-topology"
              title="${esc(opts.formula || `真实总并发 ${active + chatRunning} = ${active} 运行中 Worker + ${chatRunning} 活跃对话（已去重）`)} · 点击查看实时运行拓扑图"
            >
              <span>🔥 真实并发 <strong>${Number.isFinite(opts.totalConcurrency) ? opts.totalConcurrency : active + chatRunning}</strong></span>
            </button>
            <button
              type="button"
              class="worker-metric-pill is-clickable ${active > 0 ? 'is-live' : ''}"
              data-action="open-workers-view"
              data-filter="${active > 0 ? 'running' : 'all'}"
              title="点击切换到「Worker」维度查看全部运行中与近期 Worker 明细"
            >
              <span class="worker-metric-dot"></span>
              <span>⚙ Worker <strong>${active}</strong>/${total}</span>
            </button>
            <button
              type="button"
              aria-pressed="${chatsOpen}"
              class="chat-metric-pill ${chatPillLive ? 'is-live' : ''} ${chatsOpen ? 'is-open' : ''}"
              data-action="${esc(toggleChatsAction)}"
              title="${esc(chatTooltip)}"
            >
              <span class="chat-metric-dot"></span>
              <span>💬 ${esc(chatLabel)} <strong>${chatRunning}</strong></span>
              ${showGlobalChatHint ? `<span class="chat-global-hint">全局 ${globalChatRunning}</span>` : ''}
              <span class="chat-caret" aria-hidden="true">${chatsOpen ? '▴' : '▾'}</span>
            </button>
            <span class="worker-metric-sub">已结束 ${finished}</span>
          </div>
          ${
            showGlobal
              ? `<div class="worker-overview-global" title="全部 Bot 汇总去重真实并发、运行中 Worker 与活跃对话数">全部 Bot 🔥<strong>${gActive + globalChatRunning}</strong> (${gActive}/${gTotal}W · 💬${globalChatRunning})</div>`
              : ''
          }
        </div>
        ${chatsPanelHtml}
      </div>
    `
  }

  // ---------------------------------------------------------------------------
  // Rendering: Planning View (📅 规划视图 — Project Progress + Due Countdown + Sorting)
  // ---------------------------------------------------------------------------
  function matchesPlanningFilter(node, filter) {
    if (filter === 'needs_you') {
      return node.dagStatus === 'needs_you'
    }
    if (filter === 'urgent_high') {
      const isUrgentDue = Boolean(node.due && typeof node.due.daysRemaining === 'number' && node.due.daysRemaining <= 7)
      return node.priority === 'P0' || isUrgentDue || node.dagStatus === 'needs_you'
    }
    if (filter === 'blocked') {
      return (
        node.dagStatus === 'blocked' ||
        (Array.isArray(node.activeBlockers) && node.activeBlockers.length > 0)
      )
    }
    if (filter === 'waiting') {
      return node.dagStatus === 'waiting'
    }
    return true
  }

  function renderPlanningStatusChip(node) {
    if (node.dagStatus === 'working') {
      const liveWorker = node.activeWorkers && node.activeWorkers[0]
      const ag = liveWorker && liveWorker.agent ? ` · ${shortAgentName(liveWorker.agent)}` : ''
      return `<span class="plan-status plan-st-working"><span class="plan-dot"></span>运行中${esc(ag)}</span>`
    }
    if (node.dagStatus === 'needs_you') {
      return `<span class="plan-status plan-st-needs_you"><span class="plan-dot"></span>待拍板</span>`
    }
    if (node.dagStatus === 'blocked') {
      const blockers =
        Array.isArray(node.activeBlockers) && node.activeBlockers.length > 0
          ? `等 ${node.activeBlockers.slice(0, 2).map((b) => `#${b}`).join(',')}${node.activeBlockers.length > 2 ? '…' : ''}`
          : '阻塞中'
      return `<span class="plan-status plan-st-blocked" title="被上游任务阻塞：${esc((node.activeBlockers || []).map((b) => `#${b}`).join(', '))}">🔒 ${esc(blockers)}</span>`
    }
    if (node.dagStatus === 'waiting') {
      if (node.autoWake) {
        return renderAutoWakeBadge(node.autoWake, { compact: true })
      }
      return `<span class="plan-status plan-st-waiting"><span class="plan-dot"></span>等待中</span>`
    }
    if (node.dagStatus === 'done') {
      return `<span class="plan-status plan-st-done">✓ 已结项</span>`
    }
    if (node.dagStatus === 'cancelled') {
      return `<span class="plan-status plan-st-done">⚪ 已取消</span>`
    }
    return `<span class="plan-status plan-st-ready"><span class="plan-dot"></span>Ready</span>`
  }

  function renderPlanningTaskRow(node, opts) {
    const isSelected =
      state.selectedNodeNum === node.number &&
      (!state.selectedNodeBot || state.selectedNodeBot === node.botName)
    const isDone = node.dagStatus === 'done' || node.dagStatus === 'cancelled'
    const isNeeds = node.dagStatus === 'needs_you'
    const prioHtml = renderPriorityBadge(node.priority)
    const dueHtml = isDone ? '' : renderDueBadge(node.due)
    const linearHtml = renderLinearBadge(node.linearIssue)
    const showBot = opts && opts.showBot && node.botName
    return `
      <div
        role="button"
        tabindex="0"
        class="planning-task-row ${isSelected ? 'selected' : ''} ${isDone ? 'is-done' : ''} ${isNeeds ? 'is-needs-you' : ''}"
        data-action="select-node"
        data-node="${node.number}"
        data-bot="${esc(node.botName || '')}"
      >
        <div class="planning-row-main">
          <span class="planning-row-id">#${node.number}</span>
          ${prioHtml}
          ${renderPlanningStatusChip(node)}
          <span class="planning-row-title" title="${esc(node.title)}">${esc(node.shortTitle || node.title)}</span>
        </div>
        <div class="planning-row-meta">
          ${
            isNeeds
              ? `<button
                  type="button"
                  class="action-btn needs-cta planning-row-needs-btn"
                  data-action="open-item-chat"
                  data-bot="${esc(node.botName || '')}"
                  data-env="${esc(node.environment || '')}"
                  data-chat="${esc(node.chatId || '')}"
                  data-node="${node.number}"
                  title="直接前往对应 Bot 对话拍板"
                >💬 去拍板</button>`
              : ''
          }
          ${dueHtml}
          ${linearHtml}
          ${showBot ? `<span class="mini-chip planning-bot-tag">${esc(node.botName)}</span>` : ''}
          ${isDone && node.closedAt ? `<span class="section-meta">${formatAgo(node.closedAt)}前</span>` : ''}
        </div>
      </div>
    `
  }

  function renderPlanningGroupCard(group, opts) {
    const s = group.summary
    const allGroupNodes = Array.isArray(group.nodes) ? group.nodes : []
    const openNodes = allGroupNodes.filter((n) => n.dagStatus !== 'done' && n.dagStatus !== 'cancelled')
    const doneNodes = allGroupNodes.filter((n) => n.dagStatus === 'done')

    const filteredOpen =
      state.planningFilter === 'all'
        ? openNodes
        : openNodes.filter((n) => matchesPlanningFilter(n, state.planningFilter))
    const sortedOpen =
      state.planningFilter === 'waiting'
        ? sortWaitingNodesByWake(filteredOpen)
        : sortPlanningNodesClient(filteredOpen, state.planningSort)
    const sortedDone = sortPlanningNodesClient(doneNodes, 'recent')

    // In default Planning view, tuck multi-day scheduled waiting items into a clean collapsible bar
    // while keeping active work, <=24h imminent wakes, and orphan unscheduled waits directly visible.
    const primaryOpen =
      state.planningFilter === 'all'
        ? sortedOpen.filter((n) => !isMultiDayScheduledWaitingNode(n))
        : sortedOpen
    const deferredWaiting =
      state.planningFilter === 'all'
        ? sortWaitingNodesByWake(sortedOpen.filter((n) => isMultiDayScheduledWaitingNode(n)))
        : []
    const isWaitingExpanded = Boolean(state.planningExpandedWaitingGroups[s.key])
    const nearestDeferred = deferredWaiting[0] || null
    const nearestDeferredShort =
      nearestDeferred && nearestDeferred.autoWake
        ? shortAutoWakeTime(nearestDeferred.autoWake)
        : ''

    const isDoneExpanded = Boolean(state.planningExpandedDoneGroups[s.key])
    const sourceBadgeMap = {
      project: 'Project',
      track: 'Track',
      bot: 'Bot',
      ungrouped: '默认'
    }
    const sourceLabel = sourceBadgeMap[s.source] || ''
    const pct = Math.max(0, Math.min(100, Number(s.completionPct) || 0))
    const progressTone =
      pct >= 100
        ? 'tone-complete'
        : s.overdueOrUrgent > 0
          ? 'tone-urgent'
          : s.inProgress > 0
            ? 'tone-active'
            : 'tone-neutral'

    const isNeedsGroupFocused =
      state.planningFocusedGroupKey === s.key && state.planningFilter === 'needs_you'
    const statusPills = []
    if (s.inProgress > 0) statusPills.push(`<span class="plan-meta-pill pm-working">🟢 ${s.inProgress} 运行中</span>`)
    if (s.needsYou > 0) {
      statusPills.push(
        `<button type="button" class="plan-meta-pill pm-needs is-clickable ${isNeedsGroupFocused ? 'is-active' : ''}" data-action="planning-focus-group-needs" data-group="${esc(s.key)}" aria-pressed="${isNeedsGroupFocused}" title="点击聚焦「${esc(s.label)}」的 ${s.needsYou} 项待拍板并打开拍板面板">🟡 ${s.needsYou} 待拍板 ▸</button>`
      )
    }
    if (s.blocked > 0) {
      statusPills.push(
        `<button type="button" class="plan-meta-pill pm-blocked is-clickable" data-action="planning-filter" data-filter="blocked" title="点击筛选阻塞项">🔒 ${s.blocked} 阻塞</button>`
      )
    }
    if (s.ready > 0) statusPills.push(`<span class="plan-meta-pill pm-ready">⚡ ${s.ready} Ready</span>`)
    if (s.waiting > 0) {
      statusPills.push(
        `<button type="button" class="plan-meta-pill pm-waiting is-clickable" data-action="planning-filter" data-filter="waiting" title="点击筛选外部等待 / 定时自动唤醒任务">⏰ ${s.waiting} 等待</button>`
      )
    }
    if (s.overdueOrUrgent > 0) {
      statusPills.push(
        `<button type="button" class="plan-meta-pill pm-urgent is-clickable" data-action="planning-filter" data-filter="urgent_high" title="点击筛选临期与高优事项">🔥 ${s.overdueOrUrgent} 临期</button>`
      )
    }

    const doneToggleHtml =
      doneNodes.length > 0
        ? `<button
            type="button"
            class="plan-done-toggle ${isDoneExpanded ? 'active' : ''}"
            data-action="planning-toggle-group-done"
            data-group="${esc(s.key)}"
            aria-expanded="${isDoneExpanded}"
            title="点击展开或收起该分组的已结项任务"
          >✅ 已结项 ${doneNodes.length} ${isDoneExpanded ? '▴' : '▾'}</button>`
        : ''

    return `
      <section class="planning-group-card ${s.open === 0 ? 'is-completed-group' : ''} ${isNeedsGroupFocused ? 'is-needs-focused' : ''}" data-project-key="${esc(s.key)}">
        <div class="planning-group-head">
          <div class="planning-group-title-row">
            <div class="planning-group-name-wrap">
              <span class="planning-group-dot ${progressTone}" aria-hidden="true"></span>
              <span class="planning-group-name">${esc(s.label)}</span>
              ${sourceLabel ? `<span class="planning-source-tag">${esc(sourceLabel)}</span>` : ''}
              ${s.topPriority ? renderPriorityBadge(s.topPriority) : ''}
            </div>
            <div class="planning-progress-wrap" title="已完成 ${s.done} / 总计 ${s.total} 项（${pct}%）">
              <div class="planning-progress-track" role="progressbar" aria-valuenow="${pct}" aria-valuemin="0" aria-valuemax="100">
                <div class="planning-progress-fill ${progressTone}" style="width:${pct}%;"></div>
              </div>
              <span class="planning-progress-label"><strong>${s.done}</strong>/${s.total} · ${pct}%</span>
            </div>
          </div>
          <div class="planning-group-meta-row">
            <div class="planning-group-pills">
              ${statusPills.length > 0 ? statusPills.join('') : `<span class="plan-meta-pill pm-done">✅ 全部已完成</span>`}
            </div>
            ${doneToggleHtml}
          </div>
        </div>
        ${
          primaryOpen.length > 0
            ? `<div class="planning-task-list">
                ${primaryOpen.map((n) => renderPlanningTaskRow(n, { showBot: opts && opts.showBot })).join('')}
              </div>`
            : deferredWaiting.length > 0
              ? ''
              : s.open === 0
                ? ''
                : `<div class="planning-group-empty">当前筛选下无匹配活跃任务</div>`
        }
        ${
          deferredWaiting.length > 0
            ? `<div class="planning-waiting-vault">
                <button
                  type="button"
                  class="planning-waiting-toggle ${isWaitingExpanded ? 'active' : ''}"
                  data-action="planning-toggle-group-waiting"
                  data-group="${esc(s.key)}"
                  aria-expanded="${isWaitingExpanded}"
                  title="默认收纳跨天定时挂起任务，点击展开查看自动启动时间"
                >
                  <span>⏰ 跨天定时挂起（${deferredWaiting.length} 项 · 已设自动启动${nearestDeferred && nearestDeferredShort ? ` · 最近：#${nearestDeferred.number} ${esc(nearestDeferredShort)}` : ''}）</span>
                  <span>${isWaitingExpanded ? '收起 ▴' : '展开 ▾'}</span>
                </button>
                ${
                  isWaitingExpanded
                    ? `<div class="planning-task-list planning-waiting-sublist">
                        ${deferredWaiting
                          .map((n) => renderPlanningTaskRow(n, { showBot: opts && opts.showBot }))
                          .join('')}
                      </div>`
                    : ''
                }
              </div>`
            : ''
        }
        ${
          isDoneExpanded && sortedDone.length > 0
            ? `<div class="planning-done-sublist">
                <div class="planning-done-subhead">已结项任务 (${sortedDone.length})</div>
                ${sortedDone
                  .slice(0, 20)
                  .map((n) => renderPlanningTaskRow(n, { showBot: opts && opts.showBot }))
                  .join('')}
                ${
                  sortedDone.length > 20
                    ? `<div class="section-meta" style="padding:4px 8px;">还有 ${sortedDone.length - 20} 项历史已结项任务</div>`
                    : ''
                }
              </div>`
            : ''
        }
      </section>
    `
  }

  function renderPlanningView() {
    if (state.dagLoading && !state.dag) {
      return `
        <div class="boot-splash">
          <div class="boot-spinner"></div>
          <span>正在加载 Project 规划进度、优先级与截止日倒计时…</span>
        </div>
      `
    }

    const dag = state.dag
    if (!dag) {
      return `
        <div class="empty-box">
          <div>暂未加载到任务规划数据</div>
          <div style="margin-top:8px;">
            <button type="button" class="action-btn primary" data-action="refresh-all">重新加载</button>
          </div>
        </div>
      `
    }

    const allNodes = Array.isArray(dag.nodes) ? dag.nodes : []
    const groups = buildClientPlanningGroups(dag, state.planningGroupBy)
    const totalDone = groups.reduce((acc, g) => acc + (g.summary.done || 0), 0)
    const totalCount = groups.reduce((acc, g) => acc + (g.summary.total || 0), 0)
    const totalOpen = groups.reduce((acc, g) => acc + (g.summary.open || 0), 0)
    const overallPct = totalCount > 0 ? Math.round((totalDone / totalCount) * 100) : 0
    const needsYouCount = allNodes.filter(
      (n) =>
        n.dagStatus !== 'done' &&
        n.dagStatus !== 'cancelled' &&
        matchesPlanningFilter(n, 'needs_you')
    ).length
    const urgentHighCount = allNodes.filter(
      (n) =>
        n.dagStatus !== 'done' &&
        n.dagStatus !== 'cancelled' &&
        matchesPlanningFilter(n, 'urgent_high')
    ).length
    const blockedCount = allNodes.filter(
      (n) =>
        n.dagStatus !== 'done' &&
        n.dagStatus !== 'cancelled' &&
        matchesPlanningFilter(n, 'blocked')
    ).length
    const waitingCount = allNodes.filter(
      (n) =>
        n.dagStatus !== 'done' &&
        n.dagStatus !== 'cancelled' &&
        matchesPlanningFilter(n, 'waiting')
    ).length
    const globalNeedsYou = getGlobalNeedsYouItems()
    const otherBotNeedsYou =
      dag.selectedBot === 'all'
        ? []
        : globalNeedsYou.filter((n) => n.botName !== dag.selectedBot)

    const multiBotVisible =
      state.planningGroupBy === 'project' &&
      dag.selectedBot === 'all' &&
      Array.isArray(dag.bots) &&
      dag.bots.length > 1

    const summaryBannerHtml = `
      <div class="planning-summary-banner" role="region" aria-label="规划总进度">
        <div class="planning-summary-top">
          <div class="planning-summary-title">
            <span>📅 整体完成进度</span>
            <span class="section-meta">${groups.length} 个${state.planningGroupBy === 'bot' ? 'Bot' : 'Project'} · ${totalOpen} 活跃</span>
            ${
              needsYouCount > 0
                ? `<button type="button" class="plan-meta-pill pm-needs is-clickable planning-summary-needs-btn ${state.planningFilter === 'needs_you' ? 'is-active' : ''}" data-action="planning-filter" data-filter="needs_you" aria-pressed="${state.planningFilter === 'needs_you'}" title="点击筛选全部待拍板事项并打开拍板面板">🟡 ${needsYouCount} 待拍板 ▸</button>`
                : ''
            }
          </div>
          <div class="planning-progress-wrap is-lg">
            <div class="planning-progress-track" role="progressbar" aria-valuenow="${overallPct}" aria-valuemin="0" aria-valuemax="100">
              <div class="planning-progress-fill ${overallPct >= 100 ? 'tone-complete' : 'tone-active'}" style="width:${overallPct}%;"></div>
            </div>
            <span class="planning-progress-label"><strong>${totalDone}</strong>/${totalCount} · ${overallPct}%</span>
          </div>
        </div>
      </div>
    `

    const controlsHtml = `
      <div class="planning-controls" role="toolbar" aria-label="规划视图排序与筛选">
        <div class="planning-control-row">
          <div class="planning-seg" role="group" aria-label="排序方式">
            <button type="button" class="planning-seg-btn ${state.planningSort === 'priority' ? 'active' : ''}" data-action="planning-sort" data-sort="priority">优先级 (P0→P3)</button>
            <button type="button" class="planning-seg-btn ${state.planningSort === 'due' ? 'active' : ''}" data-action="planning-sort" data-sort="due">截止日升序</button>
            <button type="button" class="planning-seg-btn ${state.planningSort === 'recent' ? 'active' : ''}" data-action="planning-sort" data-sort="recent">最近活跃</button>
          </div>
          <div class="planning-seg" role="group" aria-label="分组维度">
            <button type="button" class="planning-seg-btn ${state.planningGroupBy === 'project' ? 'active' : ''}" data-action="planning-group" data-group-by="project">按 Project / Track</button>
            <button type="button" class="planning-seg-btn ${state.planningGroupBy === 'bot' ? 'active' : ''}" data-action="planning-group" data-group-by="bot">按 Bot</button>
          </div>
        </div>
        <div class="planning-filter-row">
          <button type="button" aria-pressed="${state.planningFilter === 'all'}" class="capsule ${state.planningFilter === 'all' ? 'active' : ''}" data-action="planning-filter" data-filter="all">
            <span>全部活跃</span><span class="cap-count">${totalOpen}</span>
          </button>
          <button type="button" aria-pressed="${state.planningFilter === 'needs_you'}" class="capsule cap-needs ${state.planningFilter === 'needs_you' ? 'active' : ''}" data-action="planning-filter" data-filter="needs_you" title="筛选全部需要你拍板的事项">
            <span>🟡 待拍板</span><span class="cap-count">${needsYouCount}</span>${
              needsYouCount === 0 && otherBotNeedsYou.length > 0
                ? `<span class="cap-sub-hint">+${otherBotNeedsYou.length}其他</span>`
                : ''
            }
          </button>
          <button type="button" aria-pressed="${state.planningFilter === 'urgent_high'}" class="capsule cap-urgent ${state.planningFilter === 'urgent_high' ? 'active' : ''}" data-action="planning-filter" data-filter="urgent_high">
            <span>🔥 临期 / 高优</span><span class="cap-count">${urgentHighCount}</span>
          </button>
          <button type="button" aria-pressed="${state.planningFilter === 'blocked'}" class="capsule cap-blocked ${state.planningFilter === 'blocked' ? 'active' : ''}" data-action="planning-filter" data-filter="blocked">
            <span>⏳ 阻塞项</span><span class="cap-count">${blockedCount}</span>
          </button>
          <button type="button" aria-pressed="${state.planningFilter === 'waiting'}" class="capsule cap-waiting ${state.planningFilter === 'waiting' ? 'active' : ''}" data-action="planning-filter" data-filter="waiting" title="筛选外部等待与定时自动唤醒事项">
            <span>⏰ 外部等待</span><span class="cap-count">${waitingCount}</span>
          </button>
        </div>
      </div>
    `

    const activeGroups = []
    const completedOnlyGroups = []
    for (const g of groups) {
      if (state.planningFilter !== 'all') {
        const matchOpen = g.nodes.some(
          (n) =>
            n.dagStatus !== 'done' &&
            n.dagStatus !== 'cancelled' &&
            matchesPlanningFilter(n, state.planningFilter)
        )
        if (matchOpen) activeGroups.push(g)
      } else if (g.summary.open > 0) {
        activeGroups.push(g)
      } else {
        completedOnlyGroups.push(g)
      }
    }

    let groupsBodyHtml = ''
    if (activeGroups.length > 0) {
      groupsBodyHtml = `<div class="planning-groups-list">${activeGroups
        .map((g) => renderPlanningGroupCard(g, { showBot: multiBotVisible }))
        .join('')}</div>`
    } else if (state.planningFilter !== 'all') {
      const otherBotHintsHtml =
        state.planningFilter === 'needs_you' && otherBotNeedsYou.length > 0
          ? `
            <div class="filter-empty-links">
              <div class="section-meta">其他 Bot 当前有 ${otherBotNeedsYou.length} 项待你拍板，点击直达：</div>
              <div class="needs-spotlight-chips" style="justify-content:center;">
                ${otherBotNeedsYou
                  .map(
                    (item) => `
                  <button
                    type="button"
                    class="needs-spotlight-chip"
                    data-action="jump-to-dag-node"
                    data-bot="${esc(item.botName)}"
                    data-node="${item.number}"
                  >
                    <span>🟡 ${esc(item.botName)} · #${item.number} ${esc((item.shortTitle || item.title).slice(0, 26))}</span>
                    <span aria-hidden="true">→</span>
                  </button>
                `
                  )
                  .join('')}
              </div>
            </div>
          `
          : ''
      groupsBodyHtml = `
        <div class="empty-box">
          <div>${state.planningFilter === 'needs_you' ? '当前视角暂无「待拍板」任务' : '当前筛选条件下暂无匹配任务'}</div>
          ${otherBotHintsHtml}
          <div style="margin-top:8px;">
            <button type="button" class="action-btn" data-action="planning-filter" data-filter="all">查看全部活跃项目 (${totalOpen})</button>
          </div>
        </div>
      `
    } else if (completedOnlyGroups.length > 0) {
      groupsBodyHtml = `<div class="planning-groups-list">${completedOnlyGroups
        .map((g) => renderPlanningGroupCard(g, { showBot: multiBotVisible }))
        .join('')}</div>`
    } else {
      groupsBodyHtml = `<div class="empty-box">当前暂无任务规划数据</div>`
    }

    const completedVaultHtml =
      activeGroups.length > 0 && completedOnlyGroups.length > 0 && state.planningFilter === 'all'
        ? `
          <section class="done-vault">
            <button type="button" class="done-vault-header" data-action="planning-toggle-completed-groups">
              <span>👑 已全部结项的 ${state.planningGroupBy === 'bot' ? 'Bot' : 'Project'}（${completedOnlyGroups.length} 组）</span>
              <span>${state.planningShowCompletedGroups ? '收起 ▴' : '展开查看 ▾'}</span>
            </button>
            ${
              state.planningShowCompletedGroups
                ? `<div class="planning-groups-list" style="padding:8px 10px 10px;border-top:1px solid var(--border-subtle);">${completedOnlyGroups
                    .map((g) => renderPlanningGroupCard(g, { showBot: multiBotVisible }))
                    .join('')}</div>`
                : ''
            }
          </section>
        `
        : ''

    const selectedNode = findSelectedNode(allNodes)
    const drawerHtml = selectedNode ? renderNodeDrawer(selectedNode, allNodes) : ''

    return `
      ${state.dagError ? `<div class="notice-bar error"><span>读取规划数据异常：${esc(state.dagError)}</span></div>` : ''}
      ${state.dagActionError ? `<div class="notice-bar error"><span>${esc(state.dagActionError)}</span><button type="button" class="drawer-close" data-action="dismiss-dag-notice" title="关闭">×</button></div>` : ''}
      ${state.dagActionNotice && !state.dagActionError ? `<div class="notice-bar success"><span>${esc(state.dagActionNotice)}</span><button type="button" class="drawer-close" data-action="dismiss-dag-notice" title="关闭">×</button></div>` : ''}
      ${dag.note ? `<div class="notice-bar warning"><span>${esc(dag.note)}</span></div>` : ''}
      ${summaryBannerHtml}
      ${controlsHtml}
      ${groupsBodyHtml}
      ${completedVaultHtml}
      ${drawerHtml}
    `
  }

  // ---------------------------------------------------------------------------
  // Rendering: Board List View (📋 看板列表 — 100% Legacy Feature Parity)
  // ---------------------------------------------------------------------------
  function isWorktreeActive(wt) {
    if (!wt) return false
    if (wt.status === 'working' || wt.status === 'permission' || wt.status === 'active') return true
    return Array.isArray(wt.sessions) && wt.sessions.some((s) => s.state === 'working' || s.state === 'permission')
  }

  function resolveSelectedBoardBot(data) {
    if (!data || !Array.isArray(data.bots) || data.bots.length === 0) return null
    if (state.boardManualBot) {
      const m = data.bots.find((b) => b.name === state.boardManualBot)
      if (m) return m
    }
    if (data.activeBotName) {
      const a = data.bots.find((b) => b.name === data.activeBotName)
      if (a) return a
    }
    return data.bots[0]
  }

  function renderBoardNeedsYouList(items, opts) {
    const emptyMsg = (opts && opts.emptyMessage) || '当前暂无「需要你 / 待你拍板」任务'
    const showBotTag = !opts || opts.showBotTag !== false
    if (!items || items.length === 0) {
      return `<div class="empty-box" style="padding:12px;">✅ ${esc(emptyMsg)}</div>`
    }
    return `
      <div class="board-list">
        ${items
          .map((item) => {
            const nkey = `${item.botName}:${item.number}`
            const isExpanded = state.boardExpandedNeedsItemKey === nkey
            const summary = item.questionGist || item.questionText || item.description || ''
            return `
              <div class="board-needs-item ${isExpanded ? 'is-expanded' : ''}">
                <div class="board-item">
                  <div
                    class="board-item-main clickable"
                    role="button"
                    tabindex="0"
                    data-action="board-toggle-needs-detail"
                    data-nkey="${esc(nkey)}"
                    title="点击展开/收起拍板详情"
                  >
                    <div class="board-item-title">
                      <span class="item-num">#${item.number}</span>
                      ${renderLinearBadge(item.linearIssue)}
                      ${showBotTag ? `<span class="mini-chip">🤖 ${esc(item.botName)}</span>` : ''}
                      ${item.chatTitle ? `<span class="mini-chip">💬 ${esc(item.chatTitle)}</span>` : ''}
                      <span>${esc(item.shortTitle || item.title)}</span>
                    </div>
                    ${summary ? `<div class="board-item-desc" style="color:var(--neon-needs);">${esc(summary.slice(0, 110))}</div>` : ''}
                  </div>
                  <div style="display:flex;gap:5px;flex-shrink:0;align-items:center;">
                    <button
                      type="button"
                      class="action-btn needs-cta"
                      data-action="open-item-chat"
                      data-bot="${esc(item.botName)}"
                      data-env="${esc(item.environment || '')}"
                      data-chat="${esc(item.chatId || '')}"
                      data-node="${item.number}"
                    >💬 去拍板</button>
                    <button
                      type="button"
                      class="action-btn"
                      data-action="jump-to-dag-node"
                      data-bot="${esc(item.botName)}"
                      data-node="${item.number}"
                    >拓扑详情</button>
                  </div>
                </div>
                ${
                  isExpanded
                    ? `<div class="board-needs-detail">
                        ${renderDecisionPanel(item)}
                        ${
                          item.doneMeans
                            ? `<div class="drawer-block">
                                <div class="drawer-block-label">Done Means（验收标准）</div>
                                <div class="drawer-text">${esc(item.doneMeans)}</div>
                              </div>`
                            : ''
                        }
                      </div>`
                    : ''
                }
              </div>
            `
          })
          .join('')}
      </div>
    `
  }

  function renderBoardView() {
    if (state.boardLoading && !state.board) {
      return `
        <div class="boot-splash">
          <div class="boot-spinner"></div>
          <span>正在读取 Bot、项目与 Agent 会话列表…</span>
        </div>
      `
    }
    const data = state.board
    if (!data) {
      return `
        <div class="empty-box">
          <div>尚未加载看板数据</div>
          <div style="margin-top:8px;">
            <button type="button" class="action-btn primary" data-action="refresh-board">加载看板</button>
          </div>
        </div>
      `
    }

    const currentBot = resolveSelectedBoardBot(data)
    const globalWs = data.workerStats || { active: 0, finished: 0, total: 0 }
    const globalCs = data.chatStats || getGlobalChatStats()
    const globalChatItems = Array.isArray(globalCs.globalItems)
      ? globalCs.globalItems
      : Array.isArray(globalCs.items)
        ? globalCs.items
        : []
    const globalChatRunning = Number.isFinite(globalCs.globalRunning)
      ? globalCs.globalRunning
      : Number.isFinite(globalCs.running)
        ? globalCs.running
        : globalChatItems.length
    const allNeedsYou = getGlobalNeedsYouItems()
    const allWaiting = getGlobalWaitingItems()
    const boardConc = data.concurrency || {
      totalConcurrency: (globalWs.active || 0) + (globalChatRunning || 0),
      formula: `真实总并发 ${(globalWs.active || 0) + (globalChatRunning || 0)} = ${globalWs.active || 0} 运行中 Worker + ${globalChatRunning || 0} 活跃对话（已去重）`
    }
    const boardWorkerOverviewHtml = renderWorkerOverviewBar({
      scopeLabel: '全局 Worker',
      active: globalWs.active,
      total: globalWs.total,
      finished: globalWs.finished,
      totalConcurrency: boardConc.totalConcurrency,
      formula: boardConc.formula,
      showGlobal: false,
      chatLabel: '对话运行中',
      chatRunning: globalChatRunning,
      globalChatRunning,
      showGlobalChatHint: false,
      chatsOpen: isBoardActiveChatsOpen(),
      toggleChatsAction: 'board-toggle-active-chats',
      chatItems: globalChatItems,
      showBotTagInChats: true,
      emptyChatsMessage: '全部 Bot 当前暂无运行中的对话窗口'
    })
    const subtabsHtml = `
      <div class="board-subtabs">
        <button type="button" class="subtab-btn ${state.boardTab === 'all' ? 'active' : ''}" data-action="board-tab" data-tab="all">🗂 全部 Bot (${data.bots.length})</button>
        <button type="button" class="subtab-btn ${state.boardTab === 'current' ? 'active' : ''}" data-action="board-tab" data-tab="current">🤖 当前 Bot</button>
        <button type="button" class="subtab-btn ${state.boardTab === 'sessions' ? 'active' : ''}" data-action="board-tab" data-tab="sessions">⚡ 会话分析 (${data.sessionStats ? data.sessionStats.total : 0})</button>
        <button
          type="button"
          aria-pressed="${state.boardShowNeedsYou}"
          class="capsule cap-needs board-needs-btn ${state.boardShowNeedsYou ? 'active' : ''}"
          data-action="board-toggle-needs"
          title="展开或收起所有需要你拍板的任务"
        >
          <span>🟡 需要你</span><span class="cap-count">${allNeedsYou.length}</span>
        </button>
        ${
          allWaiting.length > 0
            ? `<button
                type="button"
                aria-pressed="${state.boardShowWaiting}"
                class="capsule cap-waiting board-waiting-btn ${state.boardShowWaiting ? 'active' : ''}"
                data-action="board-toggle-waiting"
                title="展开或收起外部等待 / 定时自动唤醒事项（默认收纳降噪）"
              >
                <span>⏰ 外部等待</span><span class="cap-count">${allWaiting.length}</span>
              </button>`
            : ''
        }
      </div>
    `

    const globalNeedsPanelHtml = state.boardShowNeedsYou
      ? `
        <div class="board-card board-needs-panel">
          <div class="board-row">
            <div class="section-title">🟡 需要你 / 待你拍板 (${allNeedsYou.length})</div>
            <button type="button" class="action-btn" data-action="board-toggle-needs">收起</button>
          </div>
          ${renderBoardNeedsYouList(allNeedsYou, {
            showBotTag: true,
            emptyMessage: '全部 Bot 当前暂无「需要你 / 待你拍板」任务'
          })}
        </div>
      `
      : ''

    const boardImmediateWaiting = allWaiting.filter((n) => !isMultiDayScheduledWaitingNode(n))
    const boardDeferredWaiting = allWaiting.filter((n) => isMultiDayScheduledWaitingNode(n))
    const renderBoardWaitingRow = (node) => `
      <div class="board-item board-waiting-row">
        <div class="board-item-main clickable" data-action="jump-to-dag-node" data-bot="${esc(node.botName || '')}" data-node="${node.number}">
          <div class="board-item-title">
            <span class="planning-row-id">#${node.number}</span>
            ${node.botName ? `<span class="mini-chip">${esc(node.botName)}</span>` : ''}
            ${renderAutoWakeBadge(node.autoWake, { compact: true })}
            <span>${esc(node.shortTitle || node.title)}</span>
          </div>
          ${node.waitNote ? `<div class="board-item-desc">${esc(node.waitNote)}</div>` : ''}
        </div>
        <button
          type="button"
          class="action-btn"
          data-action="open-item-chat"
          data-bot="${esc(node.botName || '')}"
          data-env="${esc(node.environment || '')}"
          data-chat="${esc(node.chatId || '')}"
          data-node="${node.number}"
        >💬 对话</button>
      </div>
    `
    const showDeferredInBoard = Boolean(state.boardShowDeferredWaiting || boardImmediateWaiting.length === 0)
    const globalWaitingPanelHtml =
      state.boardShowWaiting && allWaiting.length > 0
        ? `
          <div class="board-card board-waiting-panel">
            <div class="board-row">
              <div class="section-title">⏰ 定时自动唤醒 / 外部等待 (${allWaiting.length})</div>
              <button type="button" class="action-btn" data-action="board-toggle-waiting">收起</button>
            </div>
            ${
              boardImmediateWaiting.length > 0
                ? `<div class="board-list">${boardImmediateWaiting.map(renderBoardWaitingRow).join('')}</div>`
                : ''
            }
            ${
              boardDeferredWaiting.length > 0
                ? `<div class="planning-waiting-vault">
                    <button type="button" class="planning-waiting-toggle ${showDeferredInBoard ? 'active' : ''}" data-action="board-toggle-deferred-waiting" aria-expanded="${showDeferredInBoard}">
                      <span>⏰ 跨天定时挂起（${boardDeferredWaiting.length} 项 · 已设自动启动）</span>
                      <span>${showDeferredInBoard ? '收起 ▴' : '展开 ▾'}</span>
                    </button>
                    ${
                      showDeferredInBoard
                        ? `<div class="board-list" style="padding:6px 8px 8px;">${boardDeferredWaiting.map(renderBoardWaitingRow).join('')}</div>`
                        : ''
                    }
                  </div>`
                : ''
            }
          </div>
        `
        : ''

    let bodyHtml = ''
    if (state.boardTab === 'current') {
      bodyHtml = renderBoardCurrentBot(data, currentBot, allNeedsYou)
    } else if (state.boardTab === 'sessions') {
      bodyHtml = renderBoardSessions(data, currentBot)
    } else {
      bodyHtml = renderBoardAllBots(data, currentBot, allNeedsYou)
    }

    return `
      ${state.boardError ? `<div class="notice-bar error"><span>${esc(state.boardError)}</span><button type="button" class="drawer-close" data-action="dismiss-board-notice" title="关闭">×</button></div>` : ''}
      ${state.boardNotice && !state.boardError ? `<div class="notice-bar success"><span>${esc(state.boardNotice)}</span><button type="button" class="drawer-close" data-action="dismiss-board-notice" title="关闭">×</button></div>` : ''}
      ${data.note ? `<div class="notice-bar warning"><span>${esc(data.note)}</span></div>` : ''}
      ${boardWorkerOverviewHtml}
      ${subtabsHtml}
      ${globalNeedsPanelHtml}
      ${globalWaitingPanelHtml}
      ${bodyHtml}
    `
  }

  function renderBoardCurrentBot(data, bot, allNeedsYou) {
    if (!bot) {
      return `<div class="empty-box">未发现 Bot，创建 Bot 后即可在此自动切换对应看板。</div>`
    }
    const active = (bot.projects || []).filter(isWorktreeActive)
    const idle = (bot.projects || []).filter((w) => !isWorktreeActive(w))
    const uniqueRepos = new Set((bot.projects || []).map((w) => w.repo)).size
    const cfg = bot.config
    const botNeeds = (allNeedsYou || []).filter((n) => n.botName === bot.name)
    const otherBotNeedsCount = Math.max(0, (allNeedsYou || []).length - botNeeds.length)
    const isBotNeedsOpen = Boolean(state.boardExpandedBotNeeds[bot.name])
    const botChatStats =
      bot.chatStats ||
      (data.chatStats && data.chatStats.byBot && data.chatStats.byBot[bot.name]) || {
        running: 0,
        items: []
      }
    const botChatItems = Array.isArray(botChatStats.items) ? botChatStats.items : []
    const botChatRunning = Number.isFinite(botChatStats.running)
      ? botChatStats.running
      : botChatItems.length
    const isBotChatsOpen = Boolean(state.boardExpandedBotChats[bot.name])
    const botOptions = data.bots
      .map((b) => `<option value="${esc(b.name)}" ${b.name === bot.name ? 'selected' : ''}>${esc(b.name)}</option>`)
      .join('')

    const renderWtRow = (wt) => {
      const agents = Array.from(new Set((wt.sessions || []).map((s) => s.agentBucket))).slice(0, 4)
      const badges = agents.map((a) => `<span class="mini-chip">${esc(a)}</span>`).join('')
      return `
        <div class="board-item clickable" data-action="open-workspace" data-workspace="${esc(wt.id)}">
          <div class="board-item-main">
            <div class="board-item-title">${esc(wt.repo)} / ${esc(wt.name)} ${wt.branch ? `<span class="mini-chip">${esc(wt.branch)}</span>` : ''}</div>
            <div class="board-item-desc">${esc(wt.status)}${wt.path ? ' · ' + esc(wt.path) : ''}</div>
          </div>
          <div class="foot-chips">${badges}</div>
        </div>
      `
    }

    return `
      <div class="board-card">
        <div class="board-row">
          <div>
            <div style="font-size:13.5px;font-weight:700;display:flex;align-items:center;gap:6px;flex-wrap:wrap;">
              <span>${esc((cfg && cfg.title) || bot.name)}</span>
              ${bot.hostLabel ? `<span class="mini-chip host-chip" title="配对主机：${esc(bot.hostLabel)}">🔗 ${esc(bot.hostLabel)}</span>` : ''}
            </div>
            ${cfg && cfg.subtitle ? `<div class="section-meta">${esc(cfg.subtitle)}</div>` : ''}
          </div>
          <div style="display:flex;gap:6px;align-items:center;">
            <select class="bot-select" data-action="board-select-bot">${botOptions}</select>
            ${
              bot.workspaceId
                ? `<button type="button" class="action-btn" data-action="open-workspace" data-workspace="${esc(bot.workspaceId)}">打开 Bot</button>`
                : ''
            }
          </div>
        </div>
        <div class="stat-capsules">
          <button
            type="button"
            aria-pressed="${isBotNeedsOpen}"
            class="capsule cap-needs board-needs-btn ${isBotNeedsOpen ? 'active' : ''}"
            data-action="board-toggle-bot-needs"
            data-bot="${esc(bot.name)}"
            title="点击展开/收起「${esc(bot.name)}」需要你拍板的任务"
          >
            <span>🟡 需要你</span><span class="cap-count">${botNeeds.length}</span>
          </button>
          <button
            type="button"
            class="capsule cap-conc ${((bot.concurrency && bot.concurrency.totalConcurrency) || ((bot.workerStats ? bot.workerStats.active : 0) + botChatRunning)) > 0 ? 'is-live' : ''}"
            data-action="open-workers-view"
            data-bot="${esc(bot.name)}"
            data-filter="${bot.workerStats && bot.workerStats.active > 0 ? 'running' : 'all'}"
            title="点击查看「${esc(bot.name)}」Worker 并发详情（运行中 ${bot.workerStats ? bot.workerStats.active : 0}W + 活跃对话 ${botChatRunning}）"
          >
            <span>🔥 并发</span><span class="cap-count">${(bot.concurrency && Number.isFinite(bot.concurrency.totalConcurrency)) ? bot.concurrency.totalConcurrency : (bot.workerStats ? bot.workerStats.active : 0) + botChatRunning}</span>
          </button>
          <button
            type="button"
            class="mini-chip is-clickable ${bot.workerStats && bot.workerStats.active > 0 ? 'worker-live' : ''}"
            data-action="open-workers-view"
            data-bot="${esc(bot.name)}"
            data-filter="${bot.workerStats && bot.workerStats.active > 0 ? 'running' : 'all'}"
            title="运行中 ${bot.workerStats ? bot.workerStats.active : 0} / 总 Worker ${bot.workerStats ? bot.workerStats.total : 0} · 点击查看明细"
          >⚙ Worker ${bot.workerStats ? bot.workerStats.active : 0}/${bot.workerStats ? bot.workerStats.total : 0}</button>
          <button
            type="button"
            aria-pressed="${isBotChatsOpen}"
            class="capsule cap-chats board-chats-btn ${botChatRunning > 0 ? 'is-live' : ''} ${isBotChatsOpen ? 'active' : ''}"
            data-action="board-toggle-bot-chats"
            data-bot="${esc(bot.name)}"
            title="点击展开/收起「${esc(bot.name)}」运行中对话窗口（与 Worker 去重）"
          >
            <span>💬 对话运行中</span><span class="cap-count">${botChatRunning}</span>
          </button>
          <span class="mini-chip worker-live">${active.length} 活跃工作区</span>
          <span class="mini-chip">${uniqueRepos} 项目</span>
          <span class="mini-chip">${idle.length} 空闲</span>
          <span class="mini-chip">会话 ${bot.sessionStats ? bot.sessionStats.total : 0}</span>
          ${
            cfg && Array.isArray(cfg.metrics)
              ? cfg.metrics.map((m) => `<span class="mini-chip">${esc(m.label)}: ${esc(m.value)}</span>`).join('')
              : ''
          }
        </div>
        ${
          isBotChatsOpen
            ? `
              <div class="board-chats-inline">
                ${
                  botChatItems.length > 0
                    ? renderActiveChatsRows(botChatItems, { showBotTag: false })
                    : `<div class="section-meta" style="padding:4px 2px;">✅ Bot「${esc(bot.name)}」当前暂无运行中的对话窗口</div>`
                }
              </div>
            `
            : ''
        }
        ${
          isBotNeedsOpen
            ? `
              <div class="board-needs-inline">
                ${renderBoardNeedsYouList(botNeeds, {
                  showBotTag: false,
                  emptyMessage: `Bot「${bot.name}」当前暂无需要你拍板的任务`
                })}
                ${
                  botNeeds.length === 0 && otherBotNeedsCount > 0
                    ? `<div style="margin-top:6px;display:flex;justify-content:center;">
                        <button type="button" class="action-btn needs-cta" data-action="board-open-all-needs">查看其他 Bot 的 ${otherBotNeedsCount} 项待拍板任务</button>
                      </div>`
                    : ''
                }
              </div>
            `
            : ''
        }
      </div>

      <div class="board-card">
        <div class="section-title">活跃工作区 (${active.length})</div>
        ${
          active.length > 0
            ? `<div class="board-list">${active.map(renderWtRow).join('')}</div>`
            : `<div class="section-meta">当前暂无活跃工作区</div>`
        }
        ${
          idle.length > 0
            ? `
              <button type="button" class="action-btn" style="align-self:flex-start;" data-action="board-toggle-idle">
                ${state.boardShowIdle ? '收起' : '展开'}空闲 / 历史工作区 (${idle.length})
              </button>
              ${state.boardShowIdle ? `<div class="board-list">${idle.map(renderWtRow).join('')}</div>` : ''}
            `
            : ''
        }
      </div>

      ${
        cfg && Array.isArray(cfg.sections) && cfg.sections.length
          ? cfg.sections
              .map(
                (sec) => `
              <div class="board-card">
                <div class="section-title">${esc(sec.title)}</div>
                <div class="board-list">
                  ${(sec.items || [])
                    .map(
                      (it) => `
                    <div class="board-item ${it.url || it.workspaceId ? 'clickable' : ''}"
                      ${it.workspaceId ? `data-action="open-workspace" data-workspace="${esc(it.workspaceId)}"` : it.url ? `data-action="open-external" data-url="${esc(it.url)}"` : ''}>
                      <div class="board-item-main">
                        <div class="board-item-title">${esc(it.title)}</div>
                        ${it.description || it.url ? `<div class="board-item-desc">${esc(it.description || it.url)}</div>` : ''}
                      </div>
                    </div>
                  `
                    )
                    .join('')}
                </div>
              </div>
            `
              )
              .join('')
          : ''
      }
    `
  }

  function renderBoardAllBots(data, currentBot, allNeedsYou) {
    const q = state.boardSearch.trim().toLowerCase()
    const matchWt = (w) =>
      !q ||
      (w.name || '').toLowerCase().includes(q) ||
      (w.repo || '').toLowerCase().includes(q) ||
      (w.branch || '').toLowerCase().includes(q)

    const botsHtml = data.bots
      .map((bot) => {
        const projects = (bot.projects || []).filter(matchWt)
        const canTakeover = currentBot && currentBot.name !== bot.name
        const bw = bot.workerStats || { active: 0, finished: 0, total: 0 }
        const bc =
          bot.chatStats ||
          (data.chatStats && data.chatStats.byBot && data.chatStats.byBot[bot.name]) || {
            running: 0,
            items: []
          }
        const bcItems = Array.isArray(bc.items) ? bc.items : []
        const bcRunning = Number.isFinite(bc.running) ? bc.running : bcItems.length
        const isBotChatsOpen = Boolean(state.boardExpandedBotChats[bot.name])
        const botNeeds = (allNeedsYou || []).filter((n) => n.botName === bot.name)
        const isBotNeedsOpen = Boolean(state.boardExpandedBotNeeds[bot.name])
        return `
          <div class="board-card">
            <div class="board-row">
              <div class="section-title">🤖 ${esc(bot.name)}${bot.hostLabel ? ` <span class="mini-chip host-chip" title="配对主机：${esc(bot.hostLabel)}">🔗 ${esc(bot.hostLabel)}</span>` : ''} <span class="section-meta">(${projects.length} 工作区 · ⚙ ${bw.active}/${bw.total} Worker · 💬 ${bcRunning} 对话 · ${bot.sessionStats ? bot.sessionStats.total : 0} 会话)</span></div>
              <div style="display:flex;gap:6px;align-items:center;flex-wrap:wrap;">
                <button
                  type="button"
                  class="capsule cap-conc ${(bw.active + bcRunning) > 0 ? 'is-live' : ''}"
                  data-action="open-workers-view"
                  data-bot="${esc(bot.name)}"
                  data-filter="${bw.active > 0 ? 'running' : 'all'}"
                  title="「${esc(bot.name)}」真实并发：${bw.active} Worker + ${bcRunning} 活跃对话 · 点击查看该 Bot 的 Worker 列表"
                >
                  <span>${(bw.active + bcRunning) > 0 ? '🔥' : '⚙'} 并发 ${bw.active + bcRunning}</span><span class="cap-count">${bw.active}W</span>
                </button>
                <button
                  type="button"
                  aria-pressed="${isBotChatsOpen}"
                  class="capsule cap-chats board-chats-btn ${bcRunning > 0 ? 'is-live' : ''} ${isBotChatsOpen ? 'active' : ''}"
                  data-action="board-toggle-bot-chats"
                  data-bot="${esc(bot.name)}"
                  title="点击展开/收起「${esc(bot.name)}」运行中对话窗口"
                >
                  <span>💬 对话运行中</span><span class="cap-count">${bcRunning}</span>
                </button>
                <button
                  type="button"
                  aria-pressed="${isBotNeedsOpen}"
                  class="capsule cap-needs board-needs-btn ${isBotNeedsOpen ? 'active' : ''}"
                  data-action="board-toggle-bot-needs"
                  data-bot="${esc(bot.name)}"
                  title="点击展开/收起「${esc(bot.name)}」需要你拍板的任务"
                >
                  <span>🟡 需要你</span><span class="cap-count">${botNeeds.length}</span>
                </button>
                ${bot.workspaceId ? `<button type="button" class="action-btn" data-action="open-workspace" data-workspace="${esc(bot.workspaceId)}">打开</button>` : ''}
              </div>
            </div>
            ${
              isBotChatsOpen
                ? `<div class="board-chats-inline">
                    ${
                      bcItems.length > 0
                        ? renderActiveChatsRows(bcItems, { showBotTag: false })
                        : `<div class="section-meta" style="padding:4px 2px;">✅ Bot「${esc(bot.name)}」当前暂无运行中的对话窗口</div>`
                    }
                  </div>`
                : ''
            }
            ${
              isBotNeedsOpen
                ? `<div class="board-needs-inline">
                    ${renderBoardNeedsYouList(botNeeds, {
                      showBotTag: false,
                      emptyMessage: `Bot「${bot.name}」当前暂无需要你拍板的任务`
                    })}
                  </div>`
                : ''
            }
            <div class="board-list">
              ${
                projects.length
                  ? projects
                      .slice(0, 25)
                      .map(
                        (wt) => `
                    <div class="board-item">
                      <div class="board-item-main clickable" data-action="open-workspace" data-workspace="${esc(wt.id)}">
                        <div class="board-item-title">${esc(wt.repo)} / ${esc(wt.name)}</div>
                        <div class="board-item-desc">${esc(wt.status)}${wt.branch ? ' · ' + esc(wt.branch) : ''}</div>
                      </div>
                      ${
                        canTakeover && wt.kind === 'worktree'
                          ? `<button type="button" class="action-btn" ${state.busyAction ? 'disabled' : ''} data-action="takeover-worktree" data-worktree="${esc(wt.id)}" data-target-bot="${esc(currentBot.name)}">接管到 ${esc(currentBot.name)}</button>`
                          : ''
                      }
                    </div>
                  `
                      )
                      .join('')
                  : `<div class="section-meta">无匹配工作区</div>`
              }
            </div>
          </div>
        `
      })
      .join('')

    const unassigned = (data.unassigned || []).filter(matchWt)
    const unassignedHtml = unassigned.length
      ? `
        <div class="board-card">
          <div class="section-title">未归属工作区 (${unassigned.length})</div>
          <div class="board-list">
            ${unassigned
              .slice(0, 30)
              .map(
                (wt) => `
              <div class="board-item">
                <div class="board-item-main clickable" data-action="open-workspace" data-workspace="${esc(wt.id)}">
                  <div class="board-item-title">${esc(wt.repo)} / ${esc(wt.name)}</div>
                  <div class="board-item-desc">${esc(wt.status)}${wt.branch ? ' · ' + esc(wt.branch) : ''}</div>
                </div>
                ${
                  currentBot && wt.kind === 'worktree'
                    ? `<button type="button" class="action-btn primary" ${state.busyAction ? 'disabled' : ''} data-action="takeover-worktree" data-worktree="${esc(wt.id)}" data-target-bot="${esc(currentBot.name)}">接管到当前 Bot</button>`
                    : ''
                }
              </div>
            `
              )
              .join('')}
          </div>
        </div>
      `
      : ''

    return `
      <div class="filter-row">
        <input type="search" class="text-input" placeholder="筛选项目 / worktree / 分支…" value="${esc(state.boardSearch)}" data-action="board-search" />
      </div>
      ${botsHtml}
      ${unassignedHtml}
    `
  }

  function renderBoardSessions(data, currentBot) {
    const allSessions = Array.isArray(data.sessions) ? data.sessions : []
    const q = state.sessionQuery.trim().toLowerCase()
    const filtered = allSessions.filter((s) => {
      if (state.sessionScope === 'current' && currentBot) {
        const owner = s.assignedBot || s.botName || s.matchedBotName
        if (owner !== currentBot.name) return false
      }
      if (state.sessionSource !== 'all' && s.source !== state.sessionSource) return false
      if (state.sessionAgent !== 'all' && s.agentBucket !== state.sessionAgent) return false
      if (state.sessionCategory !== 'all' && s.category !== state.sessionCategory) return false
      if (q) {
        const hay = `${s.title || ''} ${s.prompt || ''} ${s.repo || ''} ${s.botName || ''} ${s.id || ''}`.toLowerCase()
        if (!hay.includes(q)) return false
      }
      return true
    })

    const catDefs = data.categories || []
    const catMap = new Map(catDefs.map((c) => [c.id, c.label]))

    const inspected =
      state.inspectedSessionKey != null
        ? allSessions.find((s) => (s.externalSessionId || s.orcaSessionId || s.id) === state.inspectedSessionKey) || null
        : null

    const rowsHtml = filtered
      .slice(0, 60)
      .map((s) => {
        const skey = s.externalSessionId || s.orcaSessionId || s.id
        const catLabel = catMap.get(s.category) || s.category
        return `
          <div class="board-item">
            <div class="board-item-main clickable" data-action="inspect-session" data-skey="${esc(skey)}">
              <div class="board-item-title">[${esc(s.agentBucket)}] ${esc(s.title)}</div>
              <div class="board-item-desc">${s.source === 'external' ? '外部待接管' : 'Orca'} · ${esc(catLabel)} · ${esc(s.repo || s.cwd || '')} · ${esc(s.state)}</div>
            </div>
            <div style="display:flex;gap:4px;">
              ${
                s.source === 'external'
                  ? `<button type="button" class="action-btn primary" ${state.busyAction ? 'disabled' : ''} data-action="takeover-external" data-skey="${esc(skey)}">Resume 接管</button>`
                  : `<button type="button" class="action-btn" data-action="focus-session" data-workspace="${esc(s.worktreeId)}" data-pane="${esc(s.paneKey || '')}">跳转</button>`
              }
            </div>
          </div>
        `
      })
      .join('')

    const inspectorHtml = inspected
      ? `
        <div class="board-card">
          <div class="board-row">
            <div class="section-title">会话详情：[${esc(inspected.agentBucket)}] ${esc(inspected.title)}</div>
            <button type="button" class="drawer-close" data-action="close-session-inspector">×</button>
          </div>
          <div class="section-meta">ID: ${esc(inspected.id)} · 来源: ${esc(inspected.source)} · 状态: ${esc(inspected.state)}</div>
          ${inspected.prompt ? `<div class="drawer-text">Prompt: ${esc(inspected.prompt)}</div>` : ''}
          <div class="dep-chip-list">
            ${catDefs
              .map(
                (c) =>
                  `<button type="button" class="dep-jump-chip ${inspected.category === c.id ? 'is-done' : ''}" data-action="set-session-cat" data-skey="${esc(inspected.externalSessionId || inspected.orcaSessionId || inspected.id)}" data-cat="${esc(c.id)}">${esc(c.label)}</button>`
              )
              .join('')}
          </div>
        </div>
      `
      : ''

    return `
      <div class="filter-row">
        <input type="search" class="text-input" placeholder="搜索会话标题 / Prompt / Repo…" value="${esc(state.sessionQuery)}" data-action="session-search" />
        <select class="bot-select" data-action="session-source">
          <option value="all" ${state.sessionSource === 'all' ? 'selected' : ''}>全部来源</option>
          <option value="orca" ${state.sessionSource === 'orca' ? 'selected' : ''}>Orca 托管</option>
          <option value="external" ${state.sessionSource === 'external' ? 'selected' : ''}>外部待接管</option>
        </select>
        <select class="bot-select" data-action="session-agent">
          <option value="all" ${state.sessionAgent === 'all' ? 'selected' : ''}>全部 Agent</option>
          <option value="agy" ${state.sessionAgent === 'agy' ? 'selected' : ''}>agy</option>
          <option value="claude" ${state.sessionAgent === 'claude' ? 'selected' : ''}>claude</option>
          <option value="codex" ${state.sessionAgent === 'codex' ? 'selected' : ''}>codex</option>
        </select>
        <button type="button" class="action-btn" data-action="export-sessions-json">导出 JSON</button>
      </div>
      ${inspectorHtml}
      <div class="board-card">
        <div class="section-title">会话列表 (${filtered.length}${filtered.length > 60 ? ' · 显示前 60' : ''})</div>
        ${filtered.length ? `<div class="board-list">${rowsHtml}</div>` : `<div class="empty-box">当前筛选条件下暂无 Agent 会话</div>`}
      </div>
    `
  }

  // ---------------------------------------------------------------------------
  // Master Render
  // ---------------------------------------------------------------------------
  // ---------------------------------------------------------------------------
  // Skills Overview (v0.10.0 — Scheme B: Ownership Overview Cards + Drill-down)
  // ---------------------------------------------------------------------------
  const KNOWN_BOT_TONES = {
    'rsi-kaggle': 0,
    '内容出版': 1,
    'ops': 2,
    'orca 插件': 3
  }

  function getSkillBotToneIndex(botName) {
    const key = String(botName || '').trim()
    if (Object.prototype.hasOwnProperty.call(KNOWN_BOT_TONES, key)) {
      return KNOWN_BOT_TONES[key]
    }
    let hash = 0
    for (let i = 0; i < key.length; i += 1) {
      hash = (hash * 31 + key.charCodeAt(i)) >>> 0
    }
    return hash % 6
  }

  function shellSingleQuoteClient(value) {
    return `'${String(value || '').replace(/'/g, "'\\''")}'`
  }

  function buildRemoteViewCommandClient(canonicalPath, connectedVia) {
    const stripped = String(canonicalPath || '').replace(/^gpu3:/, '')
    const host = connectedVia && /^[A-Za-z0-9._-]+$/.test(connectedVia) ? connectedVia : 'gpu3_ali'
    const remoteCmd = stripped.startsWith('~/')
      ? `cat -- "$HOME"${shellSingleQuoteClient('/' + stripped.slice(2))}`
      : `cat -- ${shellSingleQuoteClient(stripped)}`
    return `ssh ${host} ${shellSingleQuoteClient(remoteCmd)}`
  }

  function buildSkillsOverviewCards(snap) {
    if (!snap || !snap.counts) return []
    const counts = snap.counts
    const bots = Array.isArray(snap.bots) ? snap.bots : []
    const remote = snap.remote || {}
    const cards = []

    for (let i = 0; i < bots.length; i += 1) {
      const b = bots[i]
      if (!b || !b.count) continue
      const toneIdx = getSkillBotToneIndex(b.botName)
      cards.push({
        id: `bot:${b.botDirName || b.botName}`,
        label: b.botName || b.botDirName || 'Bot',
        count: Number(b.count) || 0,
        sub: 'Bot 私有',
        toneClass: `sk-tone-${toneIdx}`,
        tagClass: `sk-tag-tone-${toneIdx}`
      })
    }

    cards.push({
      id: 'global',
      label: '本机全局',
      count: Number(counts.global) || 0,
      sub: '已合并镜像',
      toneClass: 'sk-tone-global',
      tagClass: 'sk-tag-global'
    })

    const isDegraded = remote.status === 'degraded'
    const isOffline = remote.status === 'offline'
    const isPending = remote.status === 'pending'
    let gpuSub = '在线缓存'
    if (isDegraded) {
      gpuSub = remote.fetchedAt ? `缓存 ${formatAgo(remote.fetchedAt)}前` : '离线缓存'
    } else if (isOffline) {
      gpuSub = '离线无缓存'
    } else if (isPending) {
      gpuSub = '同步中…'
    }

    cards.push({
      id: 'gpu3',
      label: '远端 gpu3',
      count: Number(counts.gpu3) || 0,
      sub: gpuSub,
      toneClass: isDegraded || isOffline ? 'sk-tone-warn' : 'sk-tone-gpu3',
      tagClass: 'sk-tag-gpu3'
    })

    if ((Number(counts.project) || 0) > 0) {
      cards.push({
        id: 'project',
        label: '本机项目',
        count: Number(counts.project) || 0,
        sub: '仓库技能',
        toneClass: 'sk-tone-project',
        tagClass: 'sk-tag-project'
      })
    }

    return cards
  }

  function skillMatchesQuery(item, qLower) {
    if (!qLower) return true
    const hayParts = [
      item.name || '',
      item.description || '',
      item.botName || '',
      item.botDirName || '',
      item.projectName || '',
      item.canonicalPath || '',
      Array.isArray(item.mirrors) ? item.mirrors.join(' ') : '',
      Array.isArray(item.sharedWithLocalScopes) ? item.sharedWithLocalScopes.join(' ') : ''
    ]
    if (item.scope === 'gpu3' || item.alsoOnGpu3) hayParts.push('gpu3 远端')
    if (item.scope === 'global') hayParts.push('全局 global')
    if (item.scope === 'bot') hayParts.push('bot 私有')
    if (item.scope === 'project') hayParts.push('项目 project')
    return hayParts.join(' ').toLowerCase().includes(qLower)
  }

  function filterSkillsForSchemeB(snap, cardFilter, rawQuery) {
    if (!snap || !Array.isArray(snap.skills)) return []
    const skills = snap.skills
    const q = String(rawQuery || '').trim().toLowerCase()

    const botOrderMap = new Map()
    const bots = Array.isArray(snap.bots) ? snap.bots : []
    bots.forEach((b, idx) => {
      if (b && b.botDirName) botOrderMap.set(b.botDirName, idx)
    })

    const rankItem = (s) => {
      if (s.scope === 'bot') return 0
      if (s.scope === 'project') return 1
      if (s.scope === 'gpu3') return 2
      return 3
    }
    const sortSkills = (list) =>
      [...list].sort((a, b) => {
        const ra = rankItem(a)
        const rb = rankItem(b)
        if (ra !== rb) return ra - rb
        if (a.scope === 'bot' && b.scope === 'bot') {
          const oa = botOrderMap.has(a.botDirName) ? botOrderMap.get(a.botDirName) : 999
          const ob = botOrderMap.has(b.botDirName) ? botOrderMap.get(b.botDirName) : 999
          if (oa !== ob) return oa - ob
        }
        return String(a.name || '').localeCompare(String(b.name || ''))
      })

    if (q) {
      const matched = skills.filter((s) => s && skillMatchesQuery(s, q))
      // Deduplicate cross-machine shared items cleanly when searching unless query targets remote path explicitly
      const explicitRemotePath = q.includes('gpu3:')
      const localMatchedNames = new Set(
        matched.filter((s) => s.scope !== 'gpu3').map((s) => String(s.name || '').toLowerCase())
      )
      const deduped = matched.filter((s) => {
        if (s.scope !== 'gpu3') return true
        if (explicitRemotePath) return true
        return !localMatchedNames.has(String(s.name || '').toLowerCase())
      })
      return sortSkills(deduped)
    }

    const filter = cardFilter || 'all'
    if (filter === 'all') {
      // Summary list: all cross-machine unique skills (Bot private -> Project -> gpu3-only -> Local global)
      return sortSkills(
        skills.filter((s) => s && (s.scope !== 'gpu3' || s.gpu3Only === true))
      )
    }
    if (filter === 'global') {
      return sortSkills(skills.filter((s) => s && s.scope === 'global'))
    }
    if (filter === 'project') {
      return sortSkills(skills.filter((s) => s && s.scope === 'project'))
    }
    if (filter === 'gpu3') {
      return sortSkills(skills.filter((s) => s && s.scope === 'gpu3'))
    }
    if (filter.startsWith('bot:')) {
      const dirName = filter.slice(4)
      return sortSkills(
        skills.filter(
          (s) => s && s.scope === 'bot' && (s.botDirName === dirName || s.botName === dirName)
        )
      )
    }
    return sortSkills(skills.filter((s) => s && (s.scope !== 'gpu3' || s.gpu3Only === true)))
  }

  function renderSkillSourceTags(s, inGpu3Filter) {
    const tags = []
    if (s.scope === 'bot') {
      const label = s.botName || s.botDirName || 'Bot'
      const toneIdx = getSkillBotToneIndex(label)
      tags.push(`<span class="sk-tag sk-tag-tone-${toneIdx}">${esc(label)}</span>`)
    } else if (s.scope === 'project') {
      tags.push(`<span class="sk-tag sk-tag-project">${esc(s.projectName || '项目')}</span>`)
    } else if (s.scope === 'gpu3') {
      if (s.gpu3Only) {
        tags.push(`<span class="sk-tag sk-tag-gpu3">gpu3 独有</span>`)
      } else {
        tags.push(`<span class="sk-tag sk-tag-gpu3">gpu3</span>`)
        const shared = Array.isArray(s.sharedWithLocalScopes) ? s.sharedWithLocalScopes : []
        if (shared.length > 0 && inGpu3Filter) {
          tags.push(`<span class="sk-tag sk-tag-shared">共有 · ${esc(shared[0])}</span>`)
        }
      }
    } else {
      tags.push(`<span class="sk-tag sk-tag-global">全局</span>`)
    }

    if (s.scope !== 'gpu3' && s.alsoOnGpu3) {
      tags.push(`<span class="sk-tag sk-tag-gpu3">gpu3</span>`)
    }
    return tags.join('')
  }

  function renderSkillRow(s, inGpu3Filter, connectedVia) {
    const isOpen = state.skillsExpandedId === s.id
    const pathCopied = state.skillsCopiedKey === `path:${s.id}`
    const cmdCopied = state.skillsCopiedKey === `cmd:${s.id}`
    const mirrors = Array.isArray(s.mirrors) ? s.mirrors : []
    const mirrorLabel =
      s.scope === 'gpu3'
        ? `远端来源：${mirrors.length ? mirrors.join(' · ') : 'gpu3'}`
        : mirrors.length > 1
          ? `已合并镜像：${mirrors.join(' · ')}`
          : `位置：${mirrors[0] || 'local'}`

    const actionsHtml =
      s.scope === 'gpu3'
        ? `
            <button type="button" class="sk-act-btn ${pathCopied ? 'is-ok' : ''}" data-action="skills-copy-path" data-skill-id="${esc(s.id)}">${pathCopied ? '已复制' : '复制路径'}</button>
            <button type="button" class="sk-act-btn ${cmdCopied ? 'is-ok' : ''}" data-action="skills-copy-cmd" data-skill-id="${esc(s.id)}" title="${esc(s.remoteCommand || buildRemoteViewCommandClient(s.canonicalPath, connectedVia))}">${cmdCopied ? '已复制命令' : '复制查看命令'}</button>
          `
        : `
            <button type="button" class="sk-act-btn ${pathCopied ? 'is-ok' : ''}" data-action="skills-copy-path" data-skill-id="${esc(s.id)}">${pathCopied ? '已复制' : '复制路径'}</button>
            <button type="button" class="sk-act-btn" data-action="skills-open-file" data-skill-id="${esc(s.id)}">打开 SKILL.md</button>
            <button type="button" class="sk-act-btn" data-action="skills-open-dir" data-skill-id="${esc(s.id)}">打开目录</button>
          `

    return `
      <div class="sk-row ${isOpen ? 'is-open' : ''}" data-action="skills-toggle-row" data-skill-id="${esc(s.id)}" data-key="sk:${esc(s.id)}" role="button" tabindex="0" aria-expanded="${isOpen}">
        <div class="sk-top">
          <span class="sk-name mono">${esc(s.name)}</span>
          <span class="sk-tags">${renderSkillSourceTags(s, inGpu3Filter)}</span>
        </div>
        ${isOpen ? '' : `<div class="sk-desc">${esc(s.description)}</div>`}
        ${
          isOpen
            ? `<div class="sk-detail" data-skills-detail="1">
                <div class="sk-full-desc">${esc(s.description)}</div>
                <div class="sk-path mono">${esc(s.canonicalPath)}</div>
                <div class="sk-meta-line">
                  <span class="sk-mirror-info">${esc(mirrorLabel)}</span>
                </div>
                <div class="sk-actions">${actionsHtml}</div>
              </div>`
            : ''
        }
      </div>
    `
  }

  function renderSkillsDynamicBody() {
    const snap = state.skills
    if (!snap) {
      if (state.skillsError) {
        return `<div class="skills-empty-tip is-error">⚠️ 加载技能快照失败：${esc(state.skillsError)}</div>`
      }
      return `<div class="skills-empty-tip">正在扫描本机与 gpu3 技能…</div>`
    }

    const remote = snap.remote || { status: 'offline', fetchedAt: null, error: null, fromCache: false }
    const counts = snap.counts || { total: 0, scopeTotal: 0, bot: 0, global: 0, project: 0, gpu3: 0, gpu3Only: 0 }
    const isDegraded = remote.status === 'degraded'
    const isOffline = remote.status === 'offline'
    const isPending = remote.status === 'pending'

    let cacheLeft = ''
    let cacheRight = `${counts.total} 去重`
    if (isDegraded) {
      const ago = remote.fetchedAt ? `${formatAgo(remote.fetchedAt)}前` : '历史'
      cacheLeft = `⚠️ gpu3 断连 · 已降级展示 ${ago}缓存快照`
      cacheRight = '离线缓存'
    } else if (isOffline) {
      cacheLeft = '⚠️ gpu3 离线 · 仅展示本机技能'
      cacheRight = `${counts.total} 本机`
    } else if (isPending) {
      cacheLeft = '☁️ 本机已就绪 · 正在连接 gpu3…'
      cacheRight = `${counts.total} 本机`
    } else {
      const ago = remote.fetchedAt ? `${formatAgo(remote.fetchedAt)}前` : '刚刚'
      cacheLeft = `☁️ gpu3 在线 · ${ago}同步 · 已合并软链镜像`
      cacheRight = `${counts.total} 去重`
    }

    const cacheBarTitle = remote.error ? ` title="${esc(remote.error)}"` : ''
    const degradedErrLine =
      (isDegraded || isOffline) && remote.error
        ? `<div class="skills-degraded-reason" title="${esc(remote.error)}">原因：${esc(remote.error)}</div>`
        : ''

    const cards = buildSkillsOverviewCards(snap)
    const q = String(state.skillsQuery || '').trim()
    // Ensure selected card still exists (e.g. if project count dropped to 0)
    const activeFilter =
      state.skillsCardFilter !== 'all' && cards.some((c) => c.id === state.skillsCardFilter)
        ? state.skillsCardFilter
        : 'all'

    const cardsHtml = cards
      .map((c) => {
        const isSelected = !q && activeFilter === c.id
        return `
          <button type="button" class="skills-ov-card ${isSelected ? 'is-on' : ''}" data-action="skills-pick-card" data-card-id="${esc(c.id)}" data-key="skc:${esc(c.id)}" aria-pressed="${isSelected}">
            <div class="skills-ov-name"><span class="sk-bdot ${esc(c.toneClass)}" aria-hidden="true"></span><span class="skills-ov-label">${esc(c.label)}</span></div>
            <div class="skills-ov-num mono">${c.count}</div>
            <div class="skills-ov-sub">${esc(c.sub)}</div>
          </button>
        `
      })
      .join('')

    const filtered = filterSkillsForSchemeB(snap, activeFilter, q)
    const activeCard = cards.find((c) => c.id === activeFilter)
    const inGpu3Filter = !q && activeFilter === 'gpu3'

    let metaHtml = ''
    if (q) {
      metaHtml = `
        <div class="skills-list-meta">
          <span>搜索「${esc(q)}」命中 <strong class="mono">${filtered.length}</strong> 项 · 跨全部 Bot 与双机</span>
          <button type="button" class="skills-meta-link" data-action="skills-clear-search">清除</button>
        </div>
      `
    } else if (activeFilter !== 'all' && activeCard) {
      metaHtml = `
        <div class="skills-list-meta">
          <span>当前：<strong>${esc(activeCard.label)}</strong> (<span class="mono">${filtered.length}</span>) · 再点卡片返回汇总</span>
          <button type="button" class="skills-meta-link" data-action="skills-reset-card">返回汇总</button>
        </div>
      `
    } else {
      metaHtml = `
        <div class="skills-list-meta">
          <span>全部汇总 (<span class="mono">${filtered.length}</span> 去重 · Bot 私有优先)</span>
          <span class="skills-meta-hint">点卡片钻取分组</span>
        </div>
      `
    }

    const listHtml =
      filtered.length > 0
        ? `<div class="sk-list">${filtered
            .map((s) => renderSkillRow(s, inGpu3Filter, remote.connectedVia))
            .join('')}</div>`
        : `<div class="skills-empty-tip">${
            q
              ? `没有匹配「${esc(q)}」的技能`
              : activeFilter === 'gpu3' && isOffline
                ? '远端 gpu3 当前离线且暂无本地缓存快照'
                : '当前分组暂无技能'
          }</div>`

    return `
      <div class="skills-cache-bar ${isDegraded || isOffline ? 'is-degraded' : ''}"${cacheBarTitle}>
        <span class="skills-cache-msg">${esc(cacheLeft)}</span>
        <span class="skills-cache-stat mono">${esc(cacheRight)}</span>
      </div>
      ${degradedErrLine}
      <div class="skills-ov-grid" role="group" aria-label="技能归属概览卡片">
        ${cardsHtml}
      </div>
      ${metaHtml}
      ${listHtml}
      <div class="skills-foot-tip">
        <span>点任意行展开路径与快捷操作</span>
        <span>只读总览</span>
      </div>
    `
  }

  function renderSkillsView() {
    const refreshErrHtml =
      state.skills && state.skillsError
        ? `<div class="skills-notice is-error">⚠️ 刷新失败（当前展示缓存）：${esc(state.skillsError)}</div>`
        : ''
    const snapNoteHtml =
      state.skills && state.skills.note
        ? `<div class="skills-notice is-error">⚠️ ${esc(state.skills.note)}</div>`
        : ''
    const noticeHtml =
      refreshErrHtml +
      snapNoteHtml +
      (state.skillsActionError
        ? `<div class="skills-notice is-error">⚠️ ${esc(state.skillsActionError)}</div>`
        : state.skillsActionNotice
          ? `<div class="skills-notice is-ok">✓ ${esc(state.skillsActionNotice)}</div>`
          : '')

    return `
      <section class="skills-view" aria-label="技能总览">
        <div class="skills-search-row">
          <input
            type="search"
            class="skills-search-input"
            data-action="skills-search"
            value="${esc(state.skillsQuery || '')}"
            placeholder="跨全部 Bot 与双机搜索技能名或用途…"
            aria-label="搜索全部技能"
          />
          <button
            type="button"
            class="skills-refresh-btn ${skillsInFlight ? 'spinning' : ''}"
            data-action="skills-refresh"
            title="刷新本机与 gpu3 技能快照"
            aria-label="刷新技能快照"
          ><span class="spin-glyph">↻</span></button>
        </div>
        ${noticeHtml}
        <div id="skills-dynamic-body">
          ${renderSkillsDynamicBody()}
        </div>
      </section>
    `
  }

  function patchSkillsDynamicBodyInPlace() {
    if (typeof document !== 'undefined' && document && typeof document.getElementById === 'function') {
      const container = document.getElementById('skills-dynamic-body')
      if (container) {
        container.innerHTML = renderSkillsDynamicBody()
        return
      }
    }
    render()
  }

  async function refreshSkills(force) {
    if (skillsInFlight && !force) return
    skillsInFlight = true
    if (!state.skills) state.skillsLoading = true
    state.skillsError = null
    if (state.topTab === 'skills') {
      patchSkillsDynamicBodyInPlace()
    }
    try {
      const snap = await requestWorker('skills.get', { force: Boolean(force) })
      if (snap && Array.isArray(snap.skills)) {
        state.skills = snap
        state.skillsLoading = false
        state.skillsError = null
        saveSkillsToLocalStorage(snap)
      }
    } catch (err) {
      state.skillsLoading = false
      state.skillsError = err && err.message ? err.message : String(err)
    } finally {
      skillsInFlight = false
      if (state.topTab === 'skills') {
        render()
      }
    }
  }

  function render() {
    const root = document.getElementById('app')
    if (!root) return

    let restoreFocusAction = null
    let restoreSelStart = null
    let restoreSelEnd = null
    try {
      const activeEl = typeof document !== 'undefined' ? document.activeElement : null
      if (activeEl && activeEl.getAttribute) {
        const act = activeEl.getAttribute('data-action')
        if (act === 'skills-search' || act === 'dag-search' || act === 'worker-search') {
          restoreFocusAction = act
          restoreSelStart = typeof activeEl.selectionStart === 'number' ? activeEl.selectionStart : null
          restoreSelEnd = typeof activeEl.selectionEnd === 'number' ? activeEl.selectionEnd : null
        }
      }
    } catch {
      // ignore in minimal test DOMs
    }

    const dag = state.dag
    const bots = (dag && Array.isArray(dag.bots) && dag.bots) || []
    const hosts =
      (dag && Array.isArray(dag.hosts) && dag.hosts.length > 0 && dag.hosts) ||
      (state.board && Array.isArray(state.board.hosts) && state.board.hosts.length > 0 && state.board.hosts) ||
      []
    const remoteHosts = hosts.filter((h) => h && h.isRemote)
    const selectedHost = state.selectedHost || (dag && dag.selectedHost) || 'all'
    const selectedBot = state.selectedBot || (dag && dag.selectedBot) || 'all'
    const totalOpenAll = bots.reduce((s, b) => s + (b.openCount || 0), 0)
    const totalNeedsAll = bots.reduce((s, b) => s + (b.needsYouCount || 0), 0)
    const totalActWAll = bots.reduce((s, b) => s + (b.activeWorkerCount || 0), 0)
    const totalWAll = bots.reduce((s, b) => s + (b.totalWorkerCount || 0), 0)
    const totalChatsAll = bots.reduce((s, b) => s + (b.runningChatCount || 0), 0)

    const isDagBackedView = state.view === 'dag' || state.view === 'workers' || state.view === 'planning'
    const showHostSelect = isDagBackedView && hosts.length > 1 && remoteHosts.length > 0
    const showSingleRemoteBadge = hosts.length === 1 && remoteHosts.length === 1
    const hostControlHtml = showHostSelect
      ? `<select class="bot-select host-select" aria-label="选择主机" data-action="dag-select-host">
          <option value="all" ${selectedHost === 'all' ? 'selected' : ''}>全部主机 (${hosts.length})</option>
          ${hosts
            .map(
              (h) =>
                `<option value="${esc(h.id)}" ${h.id === selectedHost ? 'selected' : ''}>${h.isRemote ? '🔗 ' : '💻 '}${esc(h.label)} (${h.botCount} Bot${h.reachable === false ? ' · 离线' : ''})</option>`
            )
            .join('')}
        </select>`
      : showSingleRemoteBadge
        ? `<span class="host-source-pill" title="已通过 Orca 配对连接远端主机 ${esc(remoteHosts[0].label)}（${remoteHosts[0].botCount} 个 Bot）">🔗 ${esc(remoteHosts[0].label)}</span>`
        : ''

    const botSelectOptions = bots.length
      ? `<option value="all" ${selectedBot === 'all' ? 'selected' : ''}>全部 Bot (${totalOpenAll}项${totalNeedsAll ? ` · 🟡${totalNeedsAll}待拍板` : ''} · ${totalActWAll}/${totalWAll}W${totalChatsAll ? ` · 💬${totalChatsAll}对话` : ''})</option>` +
        bots
          .map((b) => {
            const hostTag =
              showHostSelect && selectedHost === 'all' && b.hostLabel ? ` [${b.hostLabel}]` : ''
            return `<option value="${esc(b.name)}" ${b.name === selectedBot ? 'selected' : ''}>${esc(b.name)}${esc(hostTag)} (${b.openCount}项${b.needsYouCount ? ` · 🟡${b.needsYouCount}待拍板` : ''} · ${b.activeWorkerCount || 0}/${b.totalWorkerCount || 0}W${b.runningChatCount ? ` · 💬${b.runningChatCount}对话` : ''})</option>`
          })
          .join('')
      : `<option value="all" selected>全部 Bot</option>`

    const isRefreshing = dagInFlight || boardInFlight
    const updatedAt = isDagBackedView ? dag && dag.updatedAt : state.board && state.board.updatedAt

    let visibleEdgeCount = 0
    if (dag && Array.isArray(dag.nodes) && Array.isArray(dag.edges)) {
      const pool = state.showDone
        ? dag.nodes
        : dag.nodes.filter((n) => n.dagStatus !== 'done' && n.dagStatus !== 'cancelled')
      const set = new Set(pool.map((n) => n.number))
      visibleEdgeCount = dag.edges.filter((e) => set.has(e.from) && set.has(e.to)).length
    }

    const boardWs = state.board && state.board.workerStats
    const dagChatCount =
      dag && dag.chatStats && Number.isFinite(dag.chatStats.running)
        ? dag.chatStats.running
        : dag && dag.stats && Number.isFinite(dag.stats.runningChats)
          ? dag.stats.runningChats
          : 0
    const boardChatCount =
      state.board && state.board.chatStats && Number.isFinite(state.board.chatStats.running)
        ? state.board.chatStats.running
        : 0

    let planningSubText = 'Project 进度、优先级与截止日规划'
    if (state.view === 'planning' && dag) {
      const pGroups = buildClientPlanningGroups(dag, state.planningGroupBy)
      const pDone = pGroups.reduce((acc, g) => acc + (g.summary.done || 0), 0)
      const pTot = pGroups.reduce((acc, g) => acc + (g.summary.total || 0), 0)
      const pPct = pTot > 0 ? Math.round((pDone / pTot) * 100) : 0
      const pUrg = Number(dag.stats && dag.stats.overdueOrUrgent) || 0
      planningSubText = `${pGroups.filter((g) => g.summary.open > 0).length} 活跃组 · ${pDone}/${pTot} 已完成 (${pPct}%)${pUrg > 0 ? ` · 🔥 ${pUrg} 临期` : ''}`
    }

    const headerConc = resolveConcurrencyForDag(dag)
    const liveWorkerBadgeCount = getGlobalLiveWorkerCount()
    const boardTotalConc =
      state.board && state.board.concurrency && Number.isFinite(state.board.concurrency.totalConcurrency)
        ? state.board.concurrency.totalConcurrency
        : (boardWs ? boardWs.active : 0) + boardChatCount

    const dagStats = (dag && dag.stats) || {
      totalOpen: 0,
      working: 0,
      ready: 0,
      blocked: 0,
      needsYou: 0,
      waiting: 0,
      done: 0
    }
    const blockedCountAll = Number(dagStats.blocked) || 0
    const waitingCountAll = Number(dagStats.waiting) || 0
    const readyCountAll = Number(dagStats.ready) || 0

    // Compute idle bots count (ready to dispatch immediately) aligned with OrcaBar
    const idleBotCount = bots.length > 0
      ? bots.filter((b) => (Number(b.activeWorkerCount) || 0) === 0 && (Number(b.runningChatCount) || 0) === 0).length
      : readyCountAll

    const kpiConc = state.view === 'board' && state.board ? boardTotalConc : headerConc.totalConcurrency
    const kpiWorkers = state.view === 'board' && state.board ? (boardWs ? boardWs.active : 0) : headerConc.runningWorkers
    const kpiChats = state.view === 'board' && state.board ? boardChatCount : headerConc.activeChats

    const headerStatusBadgeHtml =
      totalNeedsAll > 0
        ? `<button type="button" class="qbadge qbadge-hot header-needs-pill" data-action="global-focus-needs" title="快速定位全部待你拍板的任务（共 ${totalNeedsAll} 项）"><span class="sq sq-hot"></span><span>${totalNeedsAll} 待拍板</span></button>`
        : blockedCountAll > 0
          ? `<button type="button" class="qbadge qbadge-warn" data-action="filter-status" data-status="blocked" title="查看 ${blockedCountAll} 项上游阻塞"><span class="sq sq-warn"></span><span>${blockedCountAll} 阻塞</span></button>`
          : `<span class="qbadge qbadge-ok" title="当前无阻塞或待拍板项"><span class="sq sq-ok"></span><span>0 阻塞</span></span>`

    const hasActiveSecondaryFilter = Boolean(
      selectedBot !== 'all' ||
        selectedHost !== 'all' ||
        state.statusFilter !== 'all' ||
        (state.dagSearch && state.dagSearch.trim().length > 0)
    )

    const filterStatusChipsHtml = `
      <div class="filter-drawer-chips" role="toolbar" aria-label="任务状态筛选">
        <button type="button" aria-pressed="${state.statusFilter === 'all'}" class="f-chip ${state.statusFilter === 'all' ? 'on' : ''}" data-action="filter-status" data-status="all"><span>全部</span><span class="cap-count">${dagStats.totalOpen || 0}</span></button>
        <button type="button" aria-pressed="${state.statusFilter === 'working'}" class="f-chip ${state.statusFilter === 'working' ? 'on' : ''}" data-action="filter-status" data-status="working"><span>运行中</span><span class="cap-count">${dagStats.working || 0}</span></button>
        <button type="button" aria-pressed="${state.statusFilter === 'ready'}" class="f-chip ${state.statusFilter === 'ready' ? 'on' : ''}" data-action="filter-status" data-status="ready"><span>可并发</span><span class="cap-count">${readyCountAll}</span></button>
        <button type="button" aria-pressed="${state.statusFilter === 'blocked'}" class="f-chip ${state.statusFilter === 'blocked' ? 'on' : ''}" data-action="filter-status" data-status="blocked"><span>⏳ 等上游</span><span class="cap-count">${blockedCountAll}</span></button>
        <button type="button" aria-pressed="${state.statusFilter === 'waiting'}" class="f-chip ${state.statusFilter === 'waiting' ? 'on' : ''}" data-action="filter-status" data-status="waiting"><span>⏰ 外部等待</span><span class="cap-count">${waitingCountAll}</span></button>
        <button type="button" aria-pressed="${state.statusFilter === 'needs_you'}" class="f-chip ${state.statusFilter === 'needs_you' ? 'on' : ''}" data-action="filter-status" data-status="needs_you"><span>待拍板</span><span class="cap-count">${dagStats.needsYou || 0}</span></button>
        <button type="button" aria-pressed="${state.showDone}" class="f-chip ${state.showDone ? 'on' : ''}" data-action="toggle-done"><span>已结项</span><span class="cap-count">${dagStats.done || 0}</span></button>
      </div>
    `

    const activeScopeTagHtml = hasActiveSecondaryFilter
      ? `<button type="button" class="scope-clear-btn mono" data-action="clear-dag-filters" title="清除当前筛选条件">${esc(selectedBot !== 'all' ? `bot:${selectedBot}` : state.statusFilter !== 'all' ? state.statusFilter : '已筛选')} ×</button>`
      : ''

    const isSkillsTab = state.topTab === 'skills'
    const topSegHtml = `
      <div class="top-seg-switch" role="tablist" aria-label="主栏目切换">
        <button type="button" role="tab" aria-selected="${!isSkillsTab}" class="top-seg-btn ${!isSkillsTab ? 'is-on' : ''}" data-action="switch-top-tab" data-top-tab="projects">项目总览</button>
        <button type="button" role="tab" aria-selected="${isSkillsTab}" class="top-seg-btn ${isSkillsTab ? 'is-on' : ''}" data-action="switch-top-tab" data-top-tab="skills">技能总览</button>
      </div>
    `
    const footerUpdatedAt = isSkillsTab ? state.skills && state.skills.updatedAt : updatedAt
    const footerSyncText = isSkillsTab
      ? footerUpdatedAt
        ? `技能扫描于 ${formatAgo(footerUpdatedAt)}前`
        : '只读技能总览'
      : updatedAt
        ? `更新于 ${formatAgo(updatedAt)}前 · 15s 同步`
        : '实时连接 Orca Worker'

    root.innerHTML = `
      <div class="cmd-top-sticky">
        <header class="cmd-header">
          <div class="brand-group">
            <span class="brand-title">Bot 项目看板</span>
            ${!isSkillsTab ? headerStatusBadgeHtml : ''}
          </div>
          <div class="header-controls">
            ${topSegHtml}
            ${
              !isSkillsTab
                ? `<button
                    type="button"
                    class="icon-btn filter-toggle-btn ${state.filterDrawerOpen ? 'open' : ''} ${hasActiveSecondaryFilter ? 'has-filter' : ''}"
                    data-action="toggle-filter-drawer"
                    aria-expanded="${state.filterDrawerOpen}"
                    title="展开搜索、Bot 筛选与壁纸外观设置"
                  >筛选${hasActiveSecondaryFilter ? '<span class="filter-active-dot" aria-hidden="true"></span>' : ''}</button>
                  <button type="button" class="icon-btn refresh-btn ${isRefreshing ? 'spinning' : ''}" ${isRefreshing ? 'disabled' : ''} data-action="refresh-all" title="立即刷新">
                    <span class="spin-glyph">↻</span>
                  </button>`
                : ''
            }
          </div>
        </header>

        ${
          !isSkillsTab
            ? `<div class="filter-drawer ${state.filterDrawerOpen ? 'is-open' : ''}" role="region" aria-label="筛选与外观设置">
                <div class="filter-drawer-row">
                  <input
                    type="search"
                    class="f-input"
                    data-action="dag-search"
                    value="${esc(state.dagSearch || '')}"
                    placeholder="搜索项目、Item 编号或 Bot…"
                    aria-label="搜索任务"
                  />
                </div>
                <div class="filter-drawer-row filter-drawer-controls">
                  ${hostControlHtml}
                  ${
                    isDagBackedView
                      ? `<select class="bot-select" aria-label="选择 Bot" data-action="dag-select-bot">${botSelectOptions}</select>`
                      : ''
                  }
                  <button
                    type="button"
                    class="icon-btn appearance-trigger-btn ${state.appearanceOpen ? 'active' : ''}"
                    data-action="toggle-appearance"
                    aria-expanded="${state.appearanceOpen}"
                    aria-haspopup="dialog"
                    title="外观与壁纸设置"
                  >外观与壁纸</button>
                </div>
                ${filterStatusChipsHtml}
              </div>

              <div class="cmd-layer2">
                <div class="kpi-strip" role="region" aria-label="实时并发核心指标">
                  <button type="button" class="ks-cell" data-action="jump-running-topology" title="查看实时运行并发拓扑">
                    <div class="ks-l">运行并发</div>
                    <div class="ks-v mono ${kpiConc > 0 ? 'is-live' : ''}">${kpiConc}</div>
                    <div class="ks-s mono">${kpiWorkers}W + ${kpiChats} 对话</div>
                  </button>
                  <button type="button" class="ks-cell" data-action="${totalNeedsAll > 0 ? 'global-focus-needs' : 'filter-status'}" data-status="needs_you" title="查看待你拍板事项">
                    <div class="ks-l">待拍板</div>
                    <div class="ks-v mono ${totalNeedsAll > 0 ? 'is-hot' : ''}">${totalNeedsAll}</div>
                    <div class="ks-s">${totalNeedsAll > 0 ? '点击去拍板' : '无需介入'}</div>
                  </button>
                  <button type="button" class="ks-cell" data-action="filter-status" data-status="ready" title="查看可立刻并发的空闲 Bot 与就绪任务">
                    <div class="ks-l">可立刻并发</div>
                    <div class="ks-v mono">${idleBotCount}</div>
                    <div class="ks-s">${readyCountAll > 0 ? `空闲 Bot · ${readyCountAll} 就绪` : '空闲 Bot'}</div>
                  </button>
                </div>

                <div class="linear-tab-bar">
                  <div class="view-switch" role="tablist" aria-label="视图切换">
                    <button type="button" role="tab" aria-selected="${state.view === 'dag'}" class="view-btn ${state.view === 'dag' ? 'active' : ''}" data-action="switch-view" data-view="dag">拓扑工坊</button>
                    <button type="button" role="tab" aria-selected="${state.view === 'workers'}" class="view-btn view-btn-workers ${state.view === 'workers' ? 'active' : ''}" data-action="switch-view" data-view="workers">
                      <span>⚙ Worker</span>
                      <span class="tab-live-badge ${liveWorkerBadgeCount > 0 ? 'is-live' : ''} mono">${liveWorkerBadgeCount}</span>
                    </button>
                    <button type="button" role="tab" aria-selected="${state.view === 'planning'}" class="view-btn ${state.view === 'planning' ? 'active' : ''}" data-action="switch-view" data-view="planning">规划</button>
                    <button type="button" role="tab" aria-selected="${state.view === 'board'}" class="view-btn ${state.view === 'board' ? 'active' : ''}" data-action="switch-view" data-view="board">看板列表</button>
                  </div>
                  ${activeScopeTagHtml}
                </div>
              </div>`
            : ''
        }
      </div>
      ${!isSkillsTab ? renderAppearancePopover() : ''}
      <main class="main-body">
        ${
          isSkillsTab
            ? renderSkillsView()
            : state.view === 'dag'
              ? renderDagView()
              : state.view === 'workers'
                ? renderWorkersView()
                : state.view === 'planning'
                  ? renderPlanningView()
                  : renderBoardView()
        }
      </main>
      <footer class="cmd-footer">
        <span class="mono">Bot 项目看板 · ${PANEL_VERSION}</span>
        <span class="cmd-footer-sync mono">${footerSyncText}</span>
      </footer>
    `

    if (restoreFocusAction && typeof root.querySelector === 'function') {
      try {
        const nextInput = root.querySelector(`[data-action="${restoreFocusAction}"]`)
        if (nextInput && typeof nextInput.focus === 'function') {
          nextInput.focus()
          if (
            restoreSelStart !== null &&
            restoreSelEnd !== null &&
            typeof nextInput.setSelectionRange === 'function'
          ) {
            nextInput.setSelectionRange(restoreSelStart, restoreSelEnd)
          }
        }
      } catch {
        // ignore in minimal test DOMs
      }
    }
  }

  // ---------------------------------------------------------------------------
  // Event Handling (Single Delegated Listener — Zero Leaks)
  // ---------------------------------------------------------------------------
  async function handleClick(ev) {
    const rawTarget = ev.target
    if (
      state.appearanceOpen &&
      rawTarget &&
      rawTarget.closest &&
      !rawTarget.closest('[data-appearance-popover]') &&
      !rawTarget.closest('[data-action="toggle-appearance"]')
    ) {
      state.appearanceOpen = false
      const actionEl = rawTarget.closest('[data-action]')
      if (!actionEl) {
        render()
        return
      }
    }

    const target = rawTarget && rawTarget.closest ? rawTarget.closest('[data-action]') : null
    if (!target) return
    const action = target.getAttribute('data-action')

    if (action === 'switch-top-tab') {
      const nextTop = target.getAttribute('data-top-tab')
      if (nextTop === 'projects' || nextTop === 'skills') {
        if (state.topTab !== nextTop) {
          state.topTab = nextTop
          state.appearanceOpen = false
          saveTopTabToLocalStorage(nextTop)
          if (nextTop === 'skills') {
            if (!state.skills) loadSkillsFromLocalStorage()
            render()
            void refreshSkills(false)
          } else {
            render()
            if (!state.dag) void refreshDag(false)
          }
        }
      }
      return
    }

    if (action === 'skills-refresh') {
      state.skillsActionNotice = null
      state.skillsActionError = null
      void refreshSkills(true)
      return
    }

    if (action === 'skills-pick-card') {
      const cardId = target.getAttribute('data-card-id') || ''
      if (cardId) {
        if (state.skillsQuery && state.skillsQuery.trim()) {
          state.skillsQuery = ''
          state.skillsCardFilter = cardId
        } else {
          state.skillsCardFilter = state.skillsCardFilter === cardId ? 'all' : cardId
        }
        render()
      }
      return
    }

    if (action === 'skills-reset-card') {
      state.skillsCardFilter = 'all'
      render()
      return
    }

    if (action === 'skills-clear-search') {
      state.skillsQuery = ''
      render()
      return
    }

    if (action === 'skills-toggle-row') {
      if (rawTarget && rawTarget.closest && rawTarget.closest('[data-skills-detail="1"]')) {
        return
      }
      const sid = target.getAttribute('data-skill-id') || ''
      if (sid) {
        state.skillsExpandedId = state.skillsExpandedId === sid ? null : sid
        patchSkillsDynamicBodyInPlace()
      }
      return
    }

    if (action === 'skills-copy-path' || action === 'skills-copy-cmd') {
      if (ev && typeof ev.stopPropagation === 'function') ev.stopPropagation()
      const sid = target.getAttribute('data-skill-id') || ''
      const skill =
        state.skills && Array.isArray(state.skills.skills)
          ? state.skills.skills.find((x) => x && x.id === sid)
          : null
      if (!skill) return
      const textToCopy =
        action === 'skills-copy-cmd'
          ? skill.remoteCommand ||
            buildRemoteViewCommandClient(
              skill.canonicalPath,
              state.skills && state.skills.remote && state.skills.remote.connectedVia
            )
          : skill.canonicalPath
      const ok = await copyTextSafe(textToCopy)
      if (ok) {
        state.skillsCopiedKey = `${action === 'skills-copy-cmd' ? 'cmd' : 'path'}:${sid}`
        state.skillsActionError = null
        patchSkillsDynamicBodyInPlace()
        if (skillsCopyResetTimer) clearTimeout(skillsCopyResetTimer)
        skillsCopyResetTimer = setTimeout(() => {
          skillsCopyResetTimer = null
          state.skillsCopiedKey = null
          if (state.topTab === 'skills') patchSkillsDynamicBodyInPlace()
        }, 1200)
      } else {
        state.skillsActionError = '复制失败，请手动选中路径复制'
        render()
      }
      return
    }

    if (action === 'skills-open-file' || action === 'skills-open-dir') {
      if (ev && typeof ev.stopPropagation === 'function') ev.stopPropagation()
      const sid = target.getAttribute('data-skill-id') || ''
      const skill =
        state.skills && Array.isArray(state.skills.skills)
          ? state.skills.skills.find((x) => x && x.id === sid)
          : null
      if (!skill) return
      const mode = action === 'skills-open-dir' ? 'dir' : 'file'
      const targetPath = mode === 'dir' ? skill.dirPath : skill.canonicalPath
      state.skillsActionNotice = null
      state.skillsActionError = null
      try {
        const res = await requestWorker('skills.open', { path: targetPath, mode })
        if (res && res.ok) {
          state.skillsActionNotice = res.message || (mode === 'dir' ? '已打开技能目录' : '已打开 SKILL.md')
          state.skillsActionError = null
        } else {
          state.skillsActionError = (res && res.message) || '无法打开目标路径'
        }
      } catch (err) {
        state.skillsActionError = err && err.message ? err.message : String(err)
      }
      render()
      if (skillsNoticeTimer) clearTimeout(skillsNoticeTimer)
      skillsNoticeTimer = setTimeout(() => {
        skillsNoticeTimer = null
        state.skillsActionNotice = null
        state.skillsActionError = null
        if (state.topTab === 'skills') render()
      }, 3200)
      return
    }

    if (action === 'toggle-filter-drawer') {
      state.filterDrawerOpen = !state.filterDrawerOpen
      render()
      return
    }

    if (action === 'clear-dag-filters') {
      state.selectedBot = 'all'
      state.selectedHost = 'all'
      state.statusFilter = 'all'
      state.dagSearch = ''
      state.selectedNodeNum = null
      render()
      void refreshDag(true)
      return
    }

    if (action === 'toggle-appearance') {
      state.appearanceOpen = !state.appearanceOpen
      if (state.appearanceOpen) {
        state.appearanceError = null
        state.appearanceNotice = null
      }
      render()
      return
    }

    if (action === 'close-appearance') {
      state.appearanceOpen = false
      render()
      return
    }

    if (action === 'wallpaper-preset') {
      const preset = target.getAttribute('data-preset') || 'aurora'
      state.appearanceError = null
      state.appearanceNotice =
        preset === 'none' ? '已切换至纯净无壁纸模式' : '已切换壁纸并同步保存'
      updateAppearance({ preset })
      return
    }

    if (action === 'wallpaper-apply-url') {
      let urlVal = state.appearanceUrlDraft
      if (document && typeof document.querySelector === 'function') {
        const inp = document.querySelector('[data-action="wallpaper-url-draft"]')
        if (inp && typeof inp.value === 'string') urlVal = inp.value
      }
      await applyCustomWallpaperUrl(urlVal)
      return
    }

    if (action === 'wallpaper-clear-custom') {
      state.appearanceUrlDraft = ''
      state.appearanceError = null
      state.appearanceNotice = '已清除自定义壁纸，恢复默认二次元随主题壁纸'
      updateAppearance({ preset: DEFAULT_APPEARANCE.preset, customUrl: '' })
      return
    }

    if (action === 'wallpaper-reset') {
      state.appearanceUrlDraft = ''
      state.appearanceError = null
      state.appearanceNotice = '已恢复默认外观设置'
      updateAppearance({ ...DEFAULT_APPEARANCE })
      return
    }

    if (action === 'global-focus-needs') {
      const globalNeeds = getGlobalNeedsYouItems()
      if (state.view === 'board') {
        state.boardShowNeedsYou = true
        if (globalNeeds.length > 0 && !state.boardExpandedNeedsItemKey) {
          state.boardExpandedNeedsItemKey = `${globalNeeds[0].botName}:${globalNeeds[0].number}`
        }
        render()
        scrollElementIntoViewSafe('.board-needs-panel')
        return
      }
      const curNodes = (state.dag && Array.isArray(state.dag.nodes) && state.dag.nodes) || []
      const curNeeds = curNodes.filter((n) => n.dagStatus === 'needs_you')
      if (state.view === 'planning') {
        state.planningFilter = 'needs_you'
        state.planningFocusedGroupKey = null
        if (curNeeds.length > 0) {
          state.selectedNodeNum = curNeeds[0].number
          state.selectedNodeBot = curNeeds[0].botName || null
          render()
          scrollElementIntoViewSafe('.detail-drawer')
          return
        }
        if (globalNeeds.length > 0 && state.selectedBot !== 'all') {
          state.selectedBot = 'all'
          state.selectedNodeNum = globalNeeds[0].number
          state.selectedNodeBot = globalNeeds[0].botName || null
          render()
          void refreshDag(true)
          return
        }
        render()
        return
      }
      // DAG view
      state.statusFilter = 'needs_you'
      if (curNeeds.length > 0) {
        state.selectedNodeNum = curNeeds[0].number
        state.selectedNodeBot = curNeeds[0].botName || null
        render()
        scrollElementIntoViewSafe('.detail-drawer')
        return
      }
      if (globalNeeds.length > 0 && state.selectedBot !== 'all') {
        state.selectedBot = 'all'
        state.selectedNodeNum = globalNeeds[0].number
        state.selectedNodeBot = globalNeeds[0].botName || null
        render()
        void refreshDag(true)
        return
      }
      render()
      return
    }

    if (action === 'switch-view') {
      const next = target.getAttribute('data-view')
      if (next === 'dag' || next === 'workers' || next === 'planning' || next === 'board') {
        state.view = next
        render()
        if (next === 'board' && !state.board) void refreshBoard()
        if ((next === 'dag' || next === 'workers' || next === 'planning') && !state.dag) void refreshDag(false)
      }
      return
    }

    if (action === 'open-workers-view') {
      const nextFilter = target.getAttribute('data-filter') || 'all'
      const nextBot = target.getAttribute('data-bot') || ''
      state.view = 'workers'
      state.workerStatusFilter = ['all', 'running', 'waiting', 'completed', 'failed'].includes(nextFilter)
        ? nextFilter
        : 'all'
      state.workerBotFilter = nextBot || 'all'
      state.workerActionError = null
      render()
      if (!state.dag) void refreshDag(false)
      return
    }

    if (action === 'jump-running-topology') {
      state.view = 'dag'
      state.statusFilter = 'working'
      state.dagTopoMode = 'live'
      render()
      if (!state.dag) void refreshDag(false)
      return
    }

    if (action === 'dag-topo-mode') {
      const mode = target.getAttribute('data-mode')
      if (mode === 'deps' || mode === 'live' || mode === 'auto') {
        state.dagTopoMode = mode
        render()
      }
      return
    }

    if (action === 'live-topo-view') {
      const nextView = target.getAttribute('data-view')
      if (nextView === 'graph' || nextView === 'list') {
        state.liveTopoView = nextView
        saveLiveTopoViewToLocalStorage(nextView)
        render()
      }
      return
    }

    if (action === 'toggle-live-topo-dir') {
      const nextDir = state.liveTopoDir === 'TB' ? 'LR' : 'TB'
      state.liveTopoDir = nextDir
      saveLiveTopoDirToLocalStorage(nextDir)
      render()
      return
    }

    if (action === 'live-topo-bot') {
      const bName = target.getAttribute('data-bot') || ''
      if (bName) {
        state.selectedBot = state.selectedBot === bName ? 'all' : bName
        state.selectedNodeNum = null
        render()
        void refreshDag(true)
      }
      return
    }

    if (action === 'worker-status-filter') {
      const st = target.getAttribute('data-status') || 'all'
      state.workerStatusFilter =
        state.workerStatusFilter === st && st !== 'all' ? 'all' : st
      render()
      return
    }

    if (action === 'worker-filter-bot-chip') {
      const b = target.getAttribute('data-bot') || 'all'
      state.workerBotFilter = state.workerBotFilter === b && b !== 'all' ? 'all' : b
      render()
      return
    }

    if (action === 'worker-toggle-chats') {
      state.workerShowActiveChats = !state.workerShowActiveChats
      render()
      return
    }

    if (action === 'worker-reset-filters') {
      state.workerStatusFilter = 'all'
      state.workerBotFilter = 'all'
      state.workerSearch = ''
      render()
      return
    }

    if (action === 'dismiss-worker-notice') {
      state.workerActionNotice = null
      state.workerActionError = null
      render()
      return
    }

    if (action === 'open-worker') {
      if (ev && typeof ev.stopPropagation === 'function') ev.stopPropagation()
      const dispatchId = target.getAttribute('data-dispatch') || ''
      const botName = target.getAttribute('data-bot') || ''
      const env = target.getAttribute('data-env') || ''
      const terminalId = target.getAttribute('data-terminal') || ''
      const workspaceId = target.getAttribute('data-workspace') || ''
      const itemRaw = target.getAttribute('data-item') || ''
      const itemNumber = itemRaw ? Number(itemRaw) : null
      const chatId = target.getAttribute('data-chat') || ''
      if (!dispatchId && !terminalId && !workspaceId) return
      state.openingWorkerKey = dispatchId || terminalId
      state.workerActionNotice = null
      state.workerActionError = null
      state.dagActionNotice = null
      state.dagActionError = null
      render()
      try {
        const res = await requestWorker('worker.open', {
          dispatchId,
          botName: botName || null,
          environment: env || null,
          terminalId: terminalId || null,
          workspaceId: workspaceId || null,
          itemNumber: Number.isInteger(itemNumber) ? itemNumber : null,
          chatId: chatId || null
        })
        const msg = (res && res.message) || (res && res.ok ? '已定位 Worker' : '未能定位该 Worker')
        if (state.view === 'workers') {
          if (res && res.ok) state.workerActionNotice = msg
          else state.workerActionError = msg
        } else {
          if (res && res.ok) state.dagActionNotice = msg
          else state.dagActionError = msg
        }
      } catch (err) {
        const msg = (err && err.message) || String(err)
        if (state.view === 'workers') state.workerActionError = `定位 Worker 失败：${msg}`
        else state.dagActionError = `定位 Worker 失败：${msg}`
      } finally {
        state.openingWorkerKey = null
        render()
      }
      return
    }

    if (action === 'planning-sort') {
      const nextSort = target.getAttribute('data-sort')
      if (nextSort === 'priority' || nextSort === 'due' || nextSort === 'recent') {
        state.planningSort = nextSort
        render()
      }
      return
    }

    if (action === 'planning-group') {
      const nextGroup = target.getAttribute('data-group-by')
      if (nextGroup === 'project' || nextGroup === 'bot') {
        state.planningGroupBy = nextGroup
        render()
      }
      return
    }

    if (action === 'planning-filter') {
      const nextFilter = target.getAttribute('data-filter') || 'all'
      const toggled = state.planningFilter === nextFilter && nextFilter !== 'all' ? 'all' : nextFilter
      state.planningFilter = toggled
      if (toggled !== 'needs_you') {
        state.planningFocusedGroupKey = null
      } else if (state.dag && Array.isArray(state.dag.nodes)) {
        const firstNeeds = state.dag.nodes.find((n) => n.dagStatus === 'needs_you')
        if (firstNeeds) {
          state.selectedNodeNum = firstNeeds.number
          state.selectedNodeBot = firstNeeds.botName || null
        }
      }
      render()
      if (toggled === 'needs_you' && state.selectedNodeNum != null) {
        scrollElementIntoViewSafe('.detail-drawer')
      }
      return
    }

    if (action === 'planning-focus-group-needs') {
      const gKey = target.getAttribute('data-group') || ''
      if (!gKey) return
      const alreadyFocused =
        state.planningFocusedGroupKey === gKey && state.planningFilter === 'needs_you'
      if (alreadyFocused) {
        state.planningFocusedGroupKey = null
        state.planningFilter = 'all'
        render()
        return
      }
      state.planningFocusedGroupKey = gKey
      state.planningFilter = 'needs_you'
      if (state.dag) {
        const groups = buildClientPlanningGroups(state.dag, state.planningGroupBy)
        const targetGroup = groups.find((g) => g.summary && g.summary.key === gKey)
        const needsList = targetGroup
          ? targetGroup.nodes.filter((n) => n.dagStatus === 'needs_you')
          : []
        const sortedNeeds = sortPlanningNodesClient(needsList, state.planningSort)
        if (sortedNeeds.length > 0) {
          state.selectedNodeNum = sortedNeeds[0].number
          state.selectedNodeBot = sortedNeeds[0].botName || null
        }
      }
      render()
      scrollElementIntoViewSafe('.detail-drawer')
      return
    }

    if (action === 'planning-toggle-group-done') {
      const gKey = target.getAttribute('data-group') || ''
      if (gKey) {
        state.planningExpandedDoneGroups[gKey] = !state.planningExpandedDoneGroups[gKey]
        render()
        if (state.planningExpandedDoneGroups[gKey] && !(state.dag && state.dag.includesClosed)) {
          void refreshDag(false)
        }
      }
      return
    }

    if (action === 'planning-toggle-group-waiting') {
      const gKey = target.getAttribute('data-group') || ''
      if (gKey) {
        state.planningExpandedWaitingGroups[gKey] = !state.planningExpandedWaitingGroups[gKey]
        render()
      }
      return
    }

    if (action === 'planning-toggle-completed-groups') {
      state.planningShowCompletedGroups = !state.planningShowCompletedGroups
      render()
      if (state.planningShowCompletedGroups && !(state.dag && state.dag.includesClosed)) {
        void refreshDag(false)
      }
      return
    }

    if (action === 'refresh-all') {
      if (state.view === 'dag' || state.view === 'workers' || state.view === 'planning') void refreshDag(true)
      else void refreshBoard(true)
      return
    }

    if (action === 'refresh-board') {
      void refreshBoard(true)
      return
    }

    if (action === 'filter-status') {
      const st = target.getAttribute('data-status') || 'all'
      const nextStatus = state.statusFilter === st && st !== 'all' ? 'all' : st
      state.statusFilter = nextStatus
      state.dagActionNotice = null
      state.dagActionError = null
      if (nextStatus === 'waiting') {
        state.showWaitingVault = true
      }
      if (nextStatus === 'needs_you' && state.dag && Array.isArray(state.dag.nodes)) {
        const curSel = findSelectedNode(state.dag.nodes)
        if (!curSel || curSel.dagStatus !== 'needs_you') {
          const firstNeeds = state.dag.nodes.find((n) => n.dagStatus === 'needs_you')
          if (firstNeeds) {
            state.selectedNodeNum = firstNeeds.number
            state.selectedNodeBot = firstNeeds.botName || null
          }
        }
      }
      render()
      if (nextStatus === 'needs_you' && state.selectedNodeNum != null) {
        scrollElementIntoViewSafe('.detail-drawer')
      } else if (nextStatus === 'waiting') {
        scrollElementIntoViewSafe('.waiting-vault')
      }
      return
    }

    if (action === 'switch-dag-bot') {
      const nextBot = target.getAttribute('data-bot') || ''
      if (nextBot) {
        state.selectedBot = nextBot
        state.selectedNodeNum = null
        state.dagActionNotice = null
        state.dagActionError = null
        void refreshDag(true)
      }
      return
    }

    if (action === 'jump-to-dag-node') {
      const targetBot = target.getAttribute('data-bot') || ''
      const num = Number.parseInt(target.getAttribute('data-node') || '', 10)
      state.view = 'dag'
      state.dagActionNotice = null
      state.dagActionError = null
      if (Number.isInteger(num)) {
        state.selectedNodeNum = num
        state.selectedNodeBot = targetBot || null
      }
      if (state.statusFilter !== 'all' && state.statusFilter !== 'needs_you') {
        state.statusFilter = 'needs_you'
      }
      const alreadyInAllDag =
        state.selectedBot === 'all' &&
        state.dag &&
        Array.isArray(state.dag.nodes) &&
        state.dag.nodes.some((n) => n.number === num && (!targetBot || n.botName === targetBot))
      if (targetBot && targetBot !== state.selectedBot && !alreadyInAllDag) {
        state.selectedBot = targetBot
        state.statusFilter = 'needs_you'
        render()
        void refreshDag(true)
      } else {
        render()
        if (!state.dag) void refreshDag(false)
        scrollElementIntoViewSafe('.detail-drawer')
      }
      return
    }

    if (action === 'open-item-chat') {
      const botName = target.getAttribute('data-bot') || ''
      const environment = target.getAttribute('data-env') || null
      const chatId = target.getAttribute('data-chat') || ''
      const num = Number.parseInt(target.getAttribute('data-node') || '', 10)
      await openItemInOrca(botName, chatId, num, null, { environment })
      return
    }

    if (action === 'pick-decision') {
      const botName = target.getAttribute('data-bot') || ''
      const num = Number.parseInt(target.getAttribute('data-node') || '', 10)
      const qIdx = Number.parseInt(target.getAttribute('data-qidx') || '', 10)
      const opt = target.getAttribute('data-opt') || ''
      const isMulti = target.getAttribute('data-multi') === '1'
      if (!Number.isInteger(num) || !Number.isInteger(qIdx) || !opt) return
      const allPool = [
        ...((state.dag && state.dag.nodes) || []),
        ...getGlobalNeedsYouItems()
      ]
      const node =
        (botName && allPool.find((n) => n.number === num && n.botName === botName)) ||
        allPool.find((n) => n.number === num)
      const resolvedBot = (node && node.botName) || botName || ''
      const key = `${resolvedBot}:${num}:${qIdx}`
      const dec = node && Array.isArray(node.questionDecisions) ? node.questionDecisions[qIdx] : null
      const current = Array.isArray(state.decisionPicks[key])
        ? [...state.decisionPicks[key]]
        : dec
          ? getDecisionPicksForQuestion(node, qIdx, dec)
          : []
      if (isMulti) {
        const exists = current.indexOf(opt)
        if (exists >= 0) current.splice(exists, 1)
        else current.push(opt)
        state.decisionPicks[key] = current
      } else {
        state.decisionPicks[key] = [opt]
      }
      render()
      return
    }

    if (action === 'copy-decision-only') {
      const botName = target.getAttribute('data-bot') || ''
      const num = Number.parseInt(target.getAttribute('data-node') || '', 10)
      const allPool = [
        ...((state.dag && state.dag.nodes) || []),
        ...getGlobalNeedsYouItems()
      ]
      const node =
        (botName && allPool.find((n) => n.number === num && n.botName === botName)) ||
        allPool.find((n) => n.number === num)
      const replyText = node ? buildDecisionReplyText(node) : ''
      if (!replyText) {
        state.dagActionError = '请先点选至少一个拍板选项后再复制'
        state.boardError = state.dagActionError
      } else {
        const ok = await copyTextSafe(replyText)
        if (ok) {
          state.dagActionError = null
          state.boardError = null
          state.dagActionNotice = `已复制 Item #${num} 所选拍板答复，可直接粘贴至对话`
          state.boardNotice = state.dagActionNotice
        } else {
          state.dagActionError = '剪贴板写入受限，请直接前往 Bot 对话点选拍板'
          state.boardError = state.dagActionError
        }
      }
      render()
      return
    }

    if (action === 'copy-and-open-item') {
      const botName = target.getAttribute('data-bot') || ''
      const environment = target.getAttribute('data-env') || null
      const chatId = target.getAttribute('data-chat') || ''
      const num = Number.parseInt(target.getAttribute('data-node') || '', 10)
      const allPool = [
        ...((state.dag && state.dag.nodes) || []),
        ...getGlobalNeedsYouItems()
      ]
      const node =
        (botName && allPool.find((n) => n.number === num && n.botName === botName)) ||
        allPool.find((n) => n.number === num)
      const replyText = node ? buildDecisionReplyText(node) : ''
      await openItemInOrca(botName, chatId, num, replyText, { environment })
      return
    }

    if (action === 'dismiss-dag-notice') {
      state.dagActionNotice = null
      state.dagActionError = null
      render()
      return
    }

    if (action === 'dismiss-board-notice') {
      state.boardNotice = null
      state.boardError = null
      render()
      return
    }

    if (action === 'dag-toggle-active-chats') {
      state.dagShowActiveChats = !isDagActiveChatsOpen()
      render()
      return
    }

    if (action === 'board-toggle-active-chats') {
      state.boardShowActiveChats = !isBoardActiveChatsOpen()
      render()
      return
    }

    if (action === 'board-toggle-bot-chats') {
      const botName = target.getAttribute('data-bot') || ''
      if (botName) {
        state.boardExpandedBotChats[botName] = !state.boardExpandedBotChats[botName]
        render()
      }
      return
    }

    if (action === 'open-active-chat') {
      const botName = target.getAttribute('data-bot') || ''
      const environment = target.getAttribute('data-env') || null
      const workspaceId = target.getAttribute('data-workspace') || ''
      const sessionId = target.getAttribute('data-session') || target.getAttribute('data-chat') || ''
      const terminalId = target.getAttribute('data-terminal') || ''
      await openItemInOrca(botName, sessionId, null, null, { workspaceId, terminalId, environment })
      return
    }

    if (action === 'board-toggle-needs') {
      state.boardShowNeedsYou = !state.boardShowNeedsYou
      render()
      return
    }

    if (action === 'board-toggle-waiting') {
      state.boardShowWaiting = !state.boardShowWaiting
      render()
      return
    }

    if (action === 'board-toggle-deferred-waiting') {
      state.boardShowDeferredWaiting = !state.boardShowDeferredWaiting
      render()
      return
    }

    if (action === 'board-open-all-needs') {
      state.boardShowNeedsYou = true
      render()
      return
    }

    if (action === 'board-toggle-bot-needs') {
      const botName = target.getAttribute('data-bot') || ''
      if (botName) {
        state.boardExpandedBotNeeds[botName] = !state.boardExpandedBotNeeds[botName]
        render()
      }
      return
    }

    if (action === 'board-toggle-needs-detail') {
      const nkey = target.getAttribute('data-nkey') || ''
      if (nkey) {
        state.boardExpandedNeedsItemKey = state.boardExpandedNeedsItemKey === nkey ? null : nkey
        render()
      }
      return
    }

    if (action === 'toggle-done') {
      state.showDone = !state.showDone
      render()
      if (state.showDone && !(state.dag && state.dag.includesClosed)) {
        void refreshDag(false)
      }
      return
    }

    if (action === 'toggle-waiting-vault') {
      if (state.statusFilter === 'waiting') {
        state.statusFilter = 'all'
        state.showWaitingVault = false
      } else {
        state.showWaitingVault = !state.showWaitingVault
      }
      render()
      return
    }

    if (action === 'toggle-dir') {
      const currentEffective = state.layoutDirManual
        ? state.layoutDir
        : window.innerWidth && window.innerWidth < 540
          ? 'TB'
          : 'LR'
      state.layoutDirManual = true
      state.layoutDir = currentEffective === 'LR' ? 'TB' : 'LR'
      render()
      return
    }

    if (action === 'select-node') {
      const num = Number.parseInt(target.getAttribute('data-node') || '', 10)
      const botName = target.getAttribute('data-bot') || null
      if (Number.isInteger(num)) {
        const sameSelection =
          state.selectedNodeNum === num && (!botName || !state.selectedNodeBot || state.selectedNodeBot === botName)
        if (sameSelection) {
          state.selectedNodeNum = null
          state.selectedNodeBot = null
        } else {
          state.selectedNodeNum = num
          state.selectedNodeBot = botName
        }
        render()
      }
      return
    }

    if (action === 'close-drawer') {
      state.selectedNodeNum = null
      state.selectedNodeBot = null
      render()
      return
    }

    // Legacy board interactions
    if (action === 'board-tab') {
      const t = target.getAttribute('data-tab')
      if (t === 'current' || t === 'sessions' || t === 'all') {
        state.boardTab = t
        render()
      }
      return
    }

    if (action === 'board-toggle-idle') {
      state.boardShowIdle = !state.boardShowIdle
      render()
      return
    }

    if (action === 'open-workspace') {
      const workspaceId = target.getAttribute('data-workspace')
      if (workspaceId) {
        try {
          await requestWorker('board.open', { workspaceId })
        } catch (err) {
          state.boardError = err.message || String(err)
          render()
        }
      }
      return
    }

    if (action === 'open-external' || action === 'open-linear') {
      if (ev && typeof ev.stopPropagation === 'function') ev.stopPropagation()
      if (ev && typeof ev.preventDefault === 'function') ev.preventDefault()
      const url = target.getAttribute('data-url')
      if (url && window.orca && window.orca.shell && window.orca.shell.openExternal) {
        await window.orca.shell.openExternal(url).catch(() => {})
      }
      return
    }

    if (action === 'focus-session') {
      const workspaceId = target.getAttribute('data-workspace') || ''
      const paneKey = target.getAttribute('data-pane') || null
      try {
        await requestWorker('board.focusSession', { workspaceId, paneKey })
      } catch (err) {
        state.boardError = err.message || String(err)
        render()
      }
      return
    }

    if (action === 'takeover-worktree') {
      const worktreeId = target.getAttribute('data-worktree')
      const targetBotName = target.getAttribute('data-target-bot')
      if (!worktreeId || !targetBotName || state.busyAction) return
      state.busyAction = true
      state.boardError = null
      render()
      try {
        const res = await requestWorker('board.takeoverWorktree', { worktreeId, targetBotName })
        if (res && res.snapshot) state.board = res.snapshot
        state.boardNotice = res && res.message ? res.message : '接管完成'
        if (res && res.ok === false) state.boardError = res.message || '接管失败'
      } catch (err) {
        state.boardError = err.message || String(err)
      } finally {
        state.busyAction = false
        render()
      }
      return
    }

    if (action === 'inspect-session') {
      const skey = target.getAttribute('data-skey')
      state.inspectedSessionKey = state.inspectedSessionKey === skey ? null : skey
      render()
      return
    }

    if (action === 'close-session-inspector') {
      state.inspectedSessionKey = null
      render()
      return
    }

    if (action === 'takeover-external') {
      const skey = target.getAttribute('data-skey')
      if (!skey || !state.board || state.busyAction) return
      const s = (state.board.sessions || []).find(
        (x) => (x.externalSessionId || x.orcaSessionId || x.id) === skey
      )
      if (!s) return
      const curBot = resolveSelectedBoardBot(state.board)
      state.busyAction = true
      state.boardError = null
      render()
      try {
        const res = await requestWorker('board.takeoverExternalSession', {
          sessionId: s.externalSessionId || s.id,
          agentBucket: s.agentBucket,
          cwd: s.cwd,
          targetWorktreeId: s.matchedWorktreeId,
          targetBotName: curBot ? curBot.name : null,
          category: s.category
        })
        if (res && res.snapshot) state.board = res.snapshot
        state.boardNotice = res && res.message ? res.message : '已拉起接管终端'
        if (res && res.ok === false) state.boardError = res.message || '接管失败'
      } catch (err) {
        state.boardError = err.message || String(err)
      } finally {
        state.busyAction = false
        render()
      }
      return
    }

    if (action === 'set-session-cat') {
      const sessionKey = target.getAttribute('data-skey')
      const category = target.getAttribute('data-cat')
      if (!sessionKey || !category || state.busyAction) return
      state.busyAction = true
      render()
      try {
        const res = await requestWorker('board.setSessionCategory', { sessionKey, category })
        if (res && res.snapshot) state.board = res.snapshot
        state.boardNotice = res && res.message ? res.message : '分类已更新'
      } catch (err) {
        state.boardError = err.message || String(err)
      } finally {
        state.busyAction = false
        render()
      }
      return
    }

    if (action === 'export-sessions-json') {
      if (!state.board) return
      const payload = JSON.stringify(
        {
          exportedAt: new Date().toISOString(),
          total: (state.board.sessions || []).length,
          sessions: state.board.sessions || []
        },
        null,
        2
      )
      if (window.orca && window.orca.files && window.orca.files.saveAs) {
        const res = await window.orca.files.saveAs({
          suggestedName: 'bot-sessions-analysis.json',
          mimeType: 'application/json',
          data: payload
        })
        if (res && res.status === 'saved') {
          state.boardNotice = '已导出会话分析 JSON'
          render()
        }
      }
    }
  }

  function handleChangeOrInput(ev) {
    const target = ev.target
    if (!target || !target.getAttribute) return
    const action = target.getAttribute('data-action')
    if (action === 'dag-select-host') {
      state.selectedHost = target.value || 'all'
      state.selectedBot = 'all'
      state.selectedNodeNum = null
      void refreshDag(true)
      return
    }
    if (action === 'dag-select-bot') {
      state.selectedBot = target.value
      state.selectedNodeNum = null
      void refreshDag(true)
      return
    }
    if (action === 'board-select-bot') {
      state.boardManualBot = target.value
      render()
      return
    }
    if (action === 'skills-search') {
      state.skillsQuery = target.value || ''
      patchSkillsDynamicBodyInPlace()
      return
    }
    if (action === 'dag-search') {
      state.dagSearch = target.value || ''
      render()
      return
    }
    if (action === 'board-search') {
      state.boardSearch = target.value
      render()
      return
    }
    if (action === 'worker-search') {
      state.workerSearch = target.value
      render()
      return
    }
    if (action === 'session-search') {
      state.sessionQuery = target.value
      render()
      return
    }
    if (action === 'session-source') {
      state.sessionSource = target.value
      render()
      return
    }
    if (action === 'session-agent') {
      state.sessionAgent = target.value
      render()
      return
    }
    if (action === 'wallpaper-url-draft') {
      state.appearanceUrlDraft = target.value || ''
      return
    }
    if (action === 'wallpaper-file-input') {
      if (ev.type === 'change' && target.files && target.files[0]) {
        void handleWallpaperFileUpload(target.files[0])
      }
      return
    }
    if (action === 'wallpaper-opacity') {
      const nextVal = clampInt(target.value, 0, 90, DEFAULT_APPEARANCE.overlayOpacity)
      updateAppearance({ overlayOpacity: nextVal }, { render: false })
      if (document && typeof document.querySelector === 'function') {
        const readout = document.querySelector('[data-appearance-readout="opacity"]')
        if (readout) readout.textContent = `${nextVal}%`
      }
      return
    }
    if (action === 'wallpaper-blur') {
      const nextVal = clampInt(target.value, 0, 24, DEFAULT_APPEARANCE.blur)
      updateAppearance({ blur: nextVal }, { render: false })
      if (document && typeof document.querySelector === 'function') {
        const readout = document.querySelector('[data-appearance-readout="blur"]')
        if (readout) readout.textContent = `${nextVal}px`
      }
      return
    }
  }

  // ---------------------------------------------------------------------------
  // Lifecycle & Leak-Free Polling
  // ---------------------------------------------------------------------------
  function startPolling() {
    stopPolling()
    pollTimer = setInterval(() => {
      if (document.hidden) return
      if (state.view === 'dag' || state.view === 'workers' || state.view === 'planning') {
        // Watchdog pull: skip if worker push (`dag.updated`) arrived within PUSH_FRESH_WINDOW_MS (30s)
        if (lastDagPushAt > 0 && Date.now() - lastDagPushAt < PUSH_FRESH_WINDOW_MS) {
          return
        }
        void refreshDag(false)
      } else {
        void refreshBoard()
      }
    }, POLL_INTERVAL_MS)
    elapsedTimer = setInterval(() => {
      refreshLiveElapsedDomNodes()
    }, 1000)
  }

  function stopPolling() {
    if (pollTimer != null) {
      clearInterval(pollTimer)
      pollTimer = null
    }
    if (elapsedTimer != null) {
      clearInterval(elapsedTimer)
      elapsedTimer = null
    }
  }

  function handleKeyDown(ev) {
    if (ev.key === 'Escape' && state.appearanceOpen) {
      state.appearanceOpen = false
      render()
      return
    }
    if (ev.key !== 'Enter' && ev.key !== ' ') return
    if (ev.target && ev.target.closest && ev.target.closest('button, a, input, select, textarea')) {
      return
    }
    const target = ev.target && ev.target.closest ? ev.target.closest('[role="button"][data-action]') : null
    if (!target) return
    ev.preventDefault()
    void handleClick({ target, stopPropagation: () => {}, preventDefault: () => {} })
  }

  function init() {
    const root = document.getElementById('app')
    if (root) {
      root.addEventListener('click', handleClick)
      root.addEventListener('keydown', handleKeyDown)
      root.addEventListener('change', handleChangeOrInput)
      root.addEventListener('input', handleChangeOrInput)
      root.addEventListener('mouseover', handleLiveTopoPointerOver)
      root.addEventListener('mouseout', handleLiveTopoPointerOut)
      root.addEventListener('focusin', handleLiveTopoPointerOver)
      root.addEventListener('focusout', handleLiveTopoPointerOut)
    }

    if (window.orca && window.orca.plugin && typeof window.orca.plugin.on === 'function') {
      disposables.push(
        window.orca.plugin.on('board.updated', (snap) => {
          const nextKey = snapshotDataSignature(snap)
          state.board = snap
          if (state.view === 'board' && nextKey !== lastBoardPayloadKey) {
            lastBoardPayloadKey = nextKey
            render()
          } else if (state.view === 'board') {
            updateFooterTimestampOnly(snap && snap.updatedAt)
          }
        })
      )
      disposables.push(
        window.orca.plugin.on('dag.updated', (snap) => {
          if (!snap || typeof snap !== 'object') return
          const snapBot = snap.selectedBot || 'all'
          const snapHost = snap.selectedHost || 'all'
          if (state.selectedBot && snapBot !== state.selectedBot) return
          if (state.selectedHost && state.selectedHost !== 'all' && snapHost !== state.selectedHost) {
            return
          }
          lastDagPushAt = Date.now()
          const nextKey = snapshotDataSignature(snap)
          state.dag = snap
          state.dagLoading = false
          state.dagError = null
          saveDagToLocalStorage(snap)
          const isDagBacked = state.view === 'dag' || state.view === 'workers' || state.view === 'planning'
          if (isDagBacked && nextKey !== lastDagPayloadKey) {
            lastDagPayloadKey = nextKey
            render()
          } else if (isDagBacked) {
            updateFooterTimestampOnly(snap && snap.updatedAt)
          }
        })
      )
      disposables.push(
        window.orca.plugin.on('skills.updated', (snap) => {
          if (!snap || !Array.isArray(snap.skills)) return
          state.skills = snap
          state.skillsLoading = false
          state.skillsError = null
          saveSkillsToLocalStorage(snap)
          if (state.topTab === 'skills') {
            render()
          }
        })
      )
      disposables.push(
        window.orca.plugin.on('panel.focusScope', (payload) => {
          state.topTab = 'projects'
          saveTopTabToLocalStorage('projects')
          const nextBot =
            payload && typeof payload.botName === 'string' && payload.botName.trim()
              ? payload.botName.trim()
              : 'all'
          if (payload && (payload.view === 'dag' || payload.view === 'workers' || payload.view === 'planning' || payload.view === 'board')) {
            state.view = payload.view
          }
          const changed = state.selectedBot !== nextBot
          state.selectedBot = nextBot
          state.selectedNodeNum = null
          state.selectedNodeBot = null
          state.dagShowActiveChats = null
          state.boardShowActiveChats = null
          if (payload && payload.focusNeedsYou === true) {
            state.statusFilter = 'needs_you'
            const curNeeds =
              state.dag && Array.isArray(state.dag.nodes)
                ? state.dag.nodes.find((n) => n.dagStatus === 'needs_you')
                : null
            if (curNeeds) {
              state.selectedNodeNum = curNeeds.number
              state.selectedNodeBot = curNeeds.botName || null
            }
          }
          if (state.view === 'board') {
            state.boardTab = 'all'
            render()
            void refreshBoard(true)
          } else if (changed || !state.dag) {
            render()
            void refreshDag(true)
          } else {
            render()
            void refreshDag(false)
          }
        })
      )
    }

    loadAppearanceFromLocalStorage()
    loadLiveTopoPrefsFromLocalStorage()
    loadTopTabFromLocalStorage()
    void hydrateAppearanceFromOrcaSettings()

    if (
      window.orca &&
      window.orca.settings &&
      typeof window.orca.settings.onDidChange === 'function'
    ) {
      disposables.push(
        window.orca.settings.onDidChange((change) => {
          if (change && typeof change.key === 'string' && change.key.startsWith('wallpaper')) {
            void hydrateAppearanceFromOrcaSettings()
          }
        })
      )
    }

    if (window.orca && typeof window.orca.on === 'function') {
      disposables.push(
        window.orca.on('theme', () => {
          // CSS variables + html.light/dark already updated by Orca shell
          applyWallpaperToDom()
          if (state.appearanceOpen) render()
        })
      )
    }

    const onVisibility = () => {
      if (!document.hidden && (state.view === 'dag' || state.view === 'workers' || state.view === 'planning')) {
        void refreshDag(false)
      }
    }
    let resizeRaf = null
    const onResize = () => {
      if (state.layoutDirManual || state.view !== 'dag') return
      if (resizeRaf != null) cancelAnimationFrame(resizeRaf)
      resizeRaf = requestAnimationFrame(() => {
        resizeRaf = null
        render()
      })
    }
    document.addEventListener('visibilitychange', onVisibility)
    window.addEventListener('resize', onResize)

    window.addEventListener('beforeunload', () => {
      stopPolling()
      if (resizeRaf != null) cancelAnimationFrame(resizeRaf)
      if (appearancePersistTimer != null) clearTimeout(appearancePersistTimer)
      if (skillsCopyResetTimer != null) clearTimeout(skillsCopyResetTimer)
      if (skillsNoticeTimer != null) clearTimeout(skillsNoticeTimer)
      document.removeEventListener('visibilitychange', onVisibility)
      window.removeEventListener('resize', onResize)
      for (const d of disposables) {
        try {
          if (d && typeof d.dispose === 'function') d.dispose()
        } catch {
          // ignore
        }
      }
      disposables = []
    })

    // L3 localStorage instant warmup: render immediately on mount without boot-splash flicker
    const warmedFromLocalStorage = loadDagFromLocalStorage()
    const warmedSkills = state.topTab === 'skills' ? loadSkillsFromLocalStorage() : false
    if (warmedFromLocalStorage || warmedSkills) {
      render()
    }

    if (state.topTab === 'skills') {
      void refreshSkills(false)
    }
    // Default to DAG Command Deck immediately
    void refreshDag(false)
    startPolling()
  }

  if (typeof window !== 'undefined' && window) {
    window.__bpbLiveTopoApi = {
      computeLiveTopologyLayout,
      collectLiveTopologyLineage
    }
    window.__bpbSkillsApi = {
      buildSkillsOverviewCards,
      filterSkillsForSchemeB,
      buildRemoteViewCommandClient
    }
  }

  init()
})()
