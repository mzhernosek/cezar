/**
 * Locale preference for the cockpit (OPS-802). English is the public-project base; Russian
 * ships beside it. Preference lives in localStorage next to `cez-theme` so a reload keeps
 * the choice without a server round-trip.
 */

export const LOCALE_STORAGE_KEY = 'cez-locale'

/** Locales with a shipped catalog. */
export type Locale = 'en' | 'ru'

/** What the user can choose: an explicit locale, or follow the browser. */
export type LocalePreference = Locale | 'system'

/** English is the base language of the public GitHub project (spec §1). */
export const DEFAULT_LOCALE: Locale = 'en'

export const DEFAULT_LOCALE_PREFERENCE: LocalePreference = 'en'

export const SUPPORTED_LOCALES: readonly Locale[] = ['en', 'ru']

/** BCP-47 tags `Intl` understands for each catalog. */
export const LOCALE_TAGS: Record<Locale, string> = {
  en: 'en',
  ru: 'ru',
}

/** Coerce anything (missing key, garbage, a future value) into a LocalePreference. */
export function normalizeLocalePreference(raw: unknown): LocalePreference {
  return raw === 'en' || raw === 'ru' || raw === 'system' ? raw : DEFAULT_LOCALE_PREFERENCE
}

/** Map a BCP-47 tag (or a language subtag) onto a shipped catalog, or `undefined`. */
export function matchSupportedLocale(tag: string | undefined | null): Locale | undefined {
  if (!tag) return undefined
  const lower = tag.trim().toLowerCase()
  if (lower === 'en' || lower.startsWith('en-')) return 'en'
  if (lower === 'ru' || lower.startsWith('ru-')) return 'ru'
  return undefined
}

/**
 * Resolve a preference against the browser language list. `system` walks `navigator.languages`
 * (then `navigator.language`) and lands on the first shipped catalog; anything unknown → en.
 */
export function resolveLocale(
  preference: LocalePreference,
  languages: readonly string[] = [],
): Locale {
  if (preference === 'en' || preference === 'ru') return preference
  for (const tag of languages) {
    const matched = matchSupportedLocale(tag)
    if (matched) return matched
  }
  return DEFAULT_LOCALE
}

/** The stored preference, or the default when storage is empty/unreadable (private mode). */
export function readStoredLocalePreference(): LocalePreference {
  try {
    return normalizeLocalePreference(localStorage.getItem(LOCALE_STORAGE_KEY))
  } catch {
    return DEFAULT_LOCALE_PREFERENCE
  }
}

export function writeStoredLocalePreference(preference: LocalePreference): void {
  try {
    localStorage.setItem(LOCALE_STORAGE_KEY, preference)
  } catch {
    // Private mode / storage disabled — the preference still applies for this page.
  }
}

/** Browser language list, or `[]` wherever `navigator` is missing (old jsdom, SSR). */
export function browserLanguages(): string[] {
  if (typeof navigator === 'undefined') return []
  const list = navigator.languages
  if (Array.isArray(list) && list.length > 0) return [...list]
  return navigator.language ? [navigator.language] : []
}

/** Stamp `<html lang>` so assistive tech and the browser spellcheck follow the UI. */
export function applyDocumentLocale(root: HTMLElement, locale: Locale): void {
  root.lang = locale
}
