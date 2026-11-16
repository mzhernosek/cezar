import { DEFAULT_LOCALE, type Locale } from './locale'
import { en, type MessageKey } from './messages/en'
import { ru } from './messages/ru'

const CATALOGS: Record<Locale, Record<MessageKey, string>> = { en, ru }

export type TranslateVars = Record<string, string | number | undefined | null>

/**
 * Look up a string across catalogs. Missing entries in the active locale fall back to English;
 * a key that exists nowhere returns the key itself so a typo stays visible.
 */
export function lookupFrom(
  catalogs: Record<Locale, Partial<Record<string, string>>>,
  locale: Locale,
  key: string,
  fallbackLocale: Locale = DEFAULT_LOCALE,
): string {
  const primary = catalogs[locale]?.[key]
  if (typeof primary === 'string') return primary
  if (locale !== fallbackLocale) {
    const fallback = catalogs[fallbackLocale]?.[key]
    if (typeof fallback === 'string') return fallback
  }
  return key
}

export function lookupMessage(locale: Locale, key: MessageKey | string): string {
  return lookupFrom(CATALOGS, locale, key)
}

/** Replace `{name}` placeholders. An absent var leaves the braces so a missing binding is obvious. */
export function interpolate(template: string, vars?: TranslateVars): string {
  if (!vars) return template
  return template.replace(/\{(\w+)\}/g, (match, name: string) => {
    const value = vars[name]
    return value == null ? match : String(value)
  })
}

/** Translate a key for a locale. English is always the last fallback. */
export function t(locale: Locale, key: MessageKey | string, vars?: TranslateVars): string {
  return interpolate(lookupMessage(locale, key), vars)
}

/** Every key the English catalog ships — used by the parity test and by typed callers. */
export function messageKeys(): readonly MessageKey[] {
  return Object.keys(en) as MessageKey[]
}

export function catalogFor(locale: Locale): Record<MessageKey, string> {
  return CATALOGS[locale]
}
