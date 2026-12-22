/*
 * Opt-in English mode for Bot Projects Board.
 *
 * Chinese stays the single source of truth in app.js / the worker. When the "language" setting is
 * "en", this script translates what is shown instead: DOM text nodes plus title / placeholder /
 * aria-label / alt, using exact or pattern matches from i18n/en.js only, so user data passes
 * through untouched. With the default "zh-CN" it does nothing at all.
 *
 * Plain script (no build step): loaded by index.html before app.js, and require()d by the worker
 * (src/i18n.ts) to translate the status bar with the same table.
 */
;(function (root, factory) {
  const api = factory()
  if (typeof module === 'object' && module.exports) module.exports = api
  else if (root.document) api.boot(root)
})(typeof window !== 'undefined' ? window : globalThis, function () {
  'use strict'

  const HAN = /\p{Script=Han}/u
  const ATTRS = ['title', 'placeholder', 'aria-label', 'alt']
  const SKIP = new Set(['SCRIPT', 'STYLE', 'TEXTAREA'])
  // Composite strings (parts joined with ' · ', newlines, '; ') are translated part by part.
  const SEGMENT_SPLIT = /(\s*·\s*|\n|；|;\s)/
  const MAX_CAPTURE_DEPTH = 2
  const MEMO_MAX = 8000
  const LANGUAGE_CACHE_KEY = 'bot-projects-board.language.v1'
  // Holes never span lines: multi-line strings are translated line by line.
  const HOLE = /\{(\d+)(?::(\w+))?\}/g
  const HOLE_TYPES = {
    num: '(\\d+(?:\\.\\d+)?%?)',
    dur: '(\\d+[smhd](?: \\d+[smhd])?)',
    refs: '(#\\d+(?:\\s*,\\s*#\\d+)*(?:…|\\+)?)',
    time: '(\\d{1,2}:\\d{2})'
  }

  function escapeRe(s) {
    return s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
  }

  function compilePattern(key, en) {
    const order = []
    const literals = []
    let re = '^'
    let last = 0
    for (const m of key.matchAll(HOLE)) {
      if (m[2] && !HOLE_TYPES[m[2]]) throw new Error(`Unknown hole type {${m[1]}:${m[2]}} in "${key}"`)
      literals.push(key.slice(last, m.index))
      re += escapeRe(key.slice(last, m.index)) + (m[2] ? HOLE_TYPES[m[2]] : '([^\\n]*?)')
      order.push(Number(m[1]))
      last = m.index + m[0].length
    }
    literals.push(key.slice(last))
    return {
      re: new RegExp(re + escapeRe(key.slice(last)) + '$'),
      order,
      en,
      prefix: literals[0],
      suffix: literals[literals.length - 1],
      weight: literals.join('').length
    }
  }

  function compile(locale) {
    const patterns = Object.entries(locale.patterns || {}).map(([key, en]) => compilePattern(key, en))
    // Most specific pattern first, so `并发 {0} ({1}W+{2}对话)` wins over `{0}对话`.
    patterns.sort((a, b) => b.weight - a.weight)
    return { exact: new Map(Object.entries(locale.exact || {})), patterns, memo: new Map() }
  }

  function core(table, s, depth) {
    const hit = table.exact.get(s)
    if (hit !== undefined) return hit
    for (const p of table.patterns) {
      if (!s.startsWith(p.prefix) || !s.endsWith(p.suffix)) continue
      const m = p.re.exec(s)
      if (!m) continue
      return p.en.replace(/\{(\d+)\}/g, (_, n) => {
        const k = p.order.indexOf(Number(n))
        const v = k >= 0 ? m[k + 1] : ''
        if (depth >= MAX_CAPTURE_DEPTH || !HAN.test(v)) return v
        const t = core(table, v.trim(), depth + 1)
        return t === null ? v : v.replace(v.trim(), t)
      })
    }
    return null
  }

  // `💬 ${label}`-style templates: an emoji / symbol prefix in front of a known string.
  function lookup(table, s) {
    const hit = core(table, s, 0)
    if (hit !== null) return hit
    const m = /^([^\p{L}\p{N}]+)(\p{L}[\s\S]*)$/u.exec(s)
    if (!m) return null
    const rest = core(table, m[2], 0)
    return rest === null ? null : m[1] + rest
  }

  function segments(table, s) {
    const parts = s.split(SEGMENT_SPLIT)
    if (parts.length < 2) return null
    let changed = false
    const out = parts.map((part, i) => {
      const t = part.trim()
      if (i % 2 === 1 || !t || !HAN.test(t)) return part
      const r = lookup(table, t)
      if (r === null) return part
      changed = true
      return part.replace(t, r)
    })
    return changed ? out.join('') : null
  }

  // Returns the English string, or null when nothing in the locale matches.
  function translate(table, raw) {
    if (!raw || !HAN.test(raw)) return null
    const cached = table.memo.get(raw)
    if (cached !== undefined) return cached
    const lead = raw.match(/^\s*/)[0]
    const body = raw.slice(lead.length).trimEnd()
    const trail = raw.slice(lead.length + body.length)
    // Template indentation inside a text node is layout; a bare newline (tooltips) is content.
    const flat = body.replace(/[ \t]*\n[ \t]+|[ \t]{2,}/g, ' ')
    let out = lookup(table, body)
    if (out === null && flat !== body) out = lookup(table, flat)
    if (out === null) out = segments(table, flat)
    const res = out === null ? null : lead + out + trail
    if (table.memo.size > MEMO_MAX) table.memo.clear()
    table.memo.set(raw, res)
    return res
  }

  function install(doc, locale) {
    const table = compile(locale)
    const view = doc.defaultView

    function text(node) {
      const parent = node.parentNode
      if (parent && SKIP.has(parent.nodeName)) return
      const t = translate(table, node.data)
      if (t !== null && t !== node.data) node.data = t
    }

    function attrs(el) {
      if (!el.hasAttributes()) return
      for (const name of ATTRS) {
        const v = el.getAttribute(name)
        if (!v) continue
        const t = translate(table, v)
        if (t !== null && t !== v) el.setAttribute(name, t)
      }
    }

    function walk(rootNode) {
      if (rootNode.nodeType === 3) return text(rootNode)
      if (rootNode.nodeType === 1) {
        if (SKIP.has(rootNode.nodeName)) return
        attrs(rootNode)
      } else if (rootNode.nodeType !== 9 && rootNode.nodeType !== 11) return
      const walker = doc.createTreeWalker(rootNode, view.NodeFilter.SHOW_ELEMENT | view.NodeFilter.SHOW_TEXT)
      for (let n = walker.nextNode(); n; n = walker.nextNode()) {
        if (n.nodeType === 3) text(n)
        else attrs(n)
      }
    }

    const css = Object.entries(locale.cssContent || {})
      .map(([selector, label]) => `${selector}{content:${JSON.stringify(label)}}`)
      .join('\n')
    if (css) {
      const style = doc.createElement('style')
      style.textContent = css
      doc.head.appendChild(style)
    }

    const observer = new view.MutationObserver((records) => {
      for (const r of records) {
        if (r.type === 'childList') r.addedNodes.forEach(walk)
        else if (r.type === 'characterData') text(r.target)
        else attrs(r.target)
      }
      // Drop the records our own writes just produced: no feedback loop, no second pass.
      observer.takeRecords()
    })

    walk(doc)
    observer.observe(doc.documentElement, {
      childList: true,
      subtree: true,
      characterData: true,
      attributes: true,
      attributeFilter: ATTRS
    })
  }

  function readCachedLanguage(win) {
    try {
      return win.localStorage.getItem(LANGUAGE_CACHE_KEY)
    } catch {
      return null
    }
  }

  function writeCachedLanguage(win, language) {
    try {
      win.localStorage.setItem(LANGUAGE_CACHE_KEY, language)
    } catch {
      // storage unavailable: the setting is read again on the next load
    }
  }

  function boot(win) {
    const locale = win.__BOT_BOARD_LOCALE_EN__
    const settings = win.orca && win.orca.settings
    let active = false
    const activate = () => {
      if (active || !locale) return
      active = true
      install(win.document, locale)
    }
    // The cached choice applies before app.js renders its first frame; the setting confirms it.
    if (readCachedLanguage(win) === 'en') activate()
    if (!settings || typeof settings.get !== 'function') return
    const sync = () =>
      Promise.resolve(settings.get())
        .then((all) => {
          const language = all && all.language === 'en' ? 'en' : 'zh-CN'
          writeCachedLanguage(win, language)
          if (language === 'en') activate()
          else if (active) win.location.reload() // back to Chinese: reload drops the translated DOM
        })
        .catch(() => {})
    void sync()
    if (typeof settings.onDidChange === 'function') {
      settings.onDidChange((change) => {
        if (change && change.key === 'language') void sync()
      })
    }
  }

  return { compile, translate, install, boot }
})
