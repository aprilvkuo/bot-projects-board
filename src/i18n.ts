import { createRequire } from 'node:module'
import { MAX_STATUS_BAR_TEXT_CHARS, MAX_STATUS_BAR_TOOLTIP_CHARS, type StatusBarPayload } from './status-bar'

export type UiLanguage = 'zh-CN' | 'en'

export const DEFAULT_UI_LANGUAGE: UiLanguage = 'zh-CN'

export function normalizeUiLanguage(raw: unknown): UiLanguage {
  return raw === 'en' ? 'en' : DEFAULT_UI_LANGUAGE
}

interface TranslatorModule {
  compile(locale: unknown): unknown
  translate(table: unknown, text: string): string | null
}

let toEnglish: ((text: string) => string) | null = null

// The panel's English locale and translator are plain scripts shared with the worker, so the
// status bar and the panel always use the same table. Loaded lazily: zh-CN never touches them.
function englishTranslator(log?: (msg: string) => void): (text: string) => string {
  if (toEnglish) return toEnglish
  try {
    const load = createRequire(import.meta.url)
    const { compile, translate } = load('../panel/i18n/translate.js') as TranslatorModule
    const table = compile(load('../panel/i18n/en.js'))
    toEnglish = (text) => translate(table, text) ?? text
  } catch (err) {
    log?.(`English locale unavailable, status bar stays Chinese: ${err instanceof Error ? err.message : String(err)}`)
    toEnglish = (text) => text
  }
  return toEnglish
}

function clamp(text: string, maxLen: number): string {
  return text.length <= maxLen ? text : `${text.slice(0, Math.max(1, maxLen - 1)).trimEnd()}…`
}

export function localizeStatusBarPayload(
  payload: StatusBarPayload,
  language: UiLanguage,
  log?: (msg: string) => void
): StatusBarPayload {
  if (language !== 'en') return payload
  const tr = englishTranslator(log)
  return {
    ...payload,
    text: clamp(tr(payload.text), MAX_STATUS_BAR_TEXT_CHARS),
    tooltip: clamp(tr(payload.tooltip), MAX_STATUS_BAR_TOOLTIP_CHARS)
  }
}
