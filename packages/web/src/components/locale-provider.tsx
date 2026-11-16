import * as React from 'react'

import {
  applyDocumentLocale,
  browserLanguages,
  readStoredLocalePreference,
  resolveLocale,
  t as translate,
  writeStoredLocalePreference,
  type Locale,
  type LocalePreference,
  type MessageKey,
  type TranslateVars,
} from '@/lib/i18n'

type LocaleContextValue = {
  /** What the user chose: `en`, `ru`, or `system`. */
  preference: LocalePreference
  /** The catalog actually painting. */
  locale: Locale
  setLocalePreference: (preference: LocalePreference) => void
  t: (key: MessageKey | string, vars?: TranslateVars) => string
}

const LocaleContext = React.createContext<LocaleContextValue | null>(null)

/** Owns the locale preference: seeds from `localStorage`, follows the browser when `system`, and
 *  keeps `<html lang>` in sync so assistive tech matches the UI. */
export function LocaleProvider({
  children,
  /** Test override — skips storage and browser detection. */
  initialPreference,
}: {
  children: React.ReactNode
  initialPreference?: LocalePreference
}) {
  const [preference, setPreferenceState] = React.useState<LocalePreference>(
    () => initialPreference ?? readStoredLocalePreference(),
  )
  const [languages, setLanguages] = React.useState<string[]>(() => browserLanguages())

  React.useEffect(() => {
    // Re-read on mount: jsdom / a late navigator polyfill can land after the first render.
    setLanguages(browserLanguages())
  }, [])

  const locale = resolveLocale(preference, languages)

  React.useLayoutEffect(() => {
    applyDocumentLocale(document.documentElement, locale)
  }, [locale])

  const setLocalePreference = React.useCallback((next: LocalePreference) => {
    setPreferenceState(next)
    writeStoredLocalePreference(next)
  }, [])

  const t = React.useCallback(
    (key: MessageKey | string, vars?: TranslateVars) => translate(locale, key, vars),
    [locale],
  )

  const value = React.useMemo<LocaleContextValue>(
    () => ({ preference, locale, setLocalePreference, t }),
    [preference, locale, setLocalePreference, t],
  )

  return <LocaleContext.Provider value={value}>{children}</LocaleContext.Provider>
}

/** Bound translator for the active locale. Outside a provider (isolated tests) → English. */
export function useT(): (key: MessageKey | string, vars?: TranslateVars) => string {
  const context = React.useContext(LocaleContext)
  return context?.t ?? ((key, vars) => translate('en', key, vars))
}

export function useLocale(): LocaleContextValue {
  const context = React.useContext(LocaleContext)
  if (!context) {
    const locale: Locale = 'en'
    return {
      preference: 'en',
      locale,
      setLocalePreference: () => {},
      t: (key, vars) => translate(locale, key, vars),
    }
  }
  return context
}
