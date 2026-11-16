import { afterEach, describe, expect, it, vi } from 'vitest'

import {
  DEFAULT_LOCALE,
  DEFAULT_LOCALE_PREFERENCE,
  LOCALE_STORAGE_KEY,
  applyDocumentLocale,
  browserLanguages,
  matchSupportedLocale,
  normalizeLocalePreference,
  readStoredLocalePreference,
  resolveLocale,
  writeStoredLocalePreference,
} from './locale'

afterEach(() => {
  localStorage.clear()
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
})

describe('normalizeLocalePreference', () => {
  it.each(['en', 'ru', 'system'] as const)('passes %s through', (value) => {
    expect(normalizeLocalePreference(value)).toBe(value)
  })

  it.each([undefined, null, '', 'fr', 'EN', 42, {}])('falls back to en for %o', (garbage) => {
    expect(normalizeLocalePreference(garbage)).toBe(DEFAULT_LOCALE_PREFERENCE)
  })
})

describe('matchSupportedLocale', () => {
  it.each([
    ['en', 'en'],
    ['en-US', 'en'],
    ['EN-gb', 'en'],
    ['ru', 'ru'],
    ['ru-RU', 'ru'],
    ['fr', undefined],
    ['', undefined],
    [undefined, undefined],
  ] as const)('%o → %s', (tag, expected) => {
    expect(matchSupportedLocale(tag)).toBe(expected)
  })
})

describe('resolveLocale', () => {
  it('honours an explicit preference over the browser list', () => {
    expect(resolveLocale('ru', ['en-US'])).toBe('ru')
    expect(resolveLocale('en', ['ru-RU'])).toBe('en')
  })

  it('picks the first supported browser language under system', () => {
    expect(resolveLocale('system', ['fr-FR', 'ru-RU', 'en'])).toBe('ru')
    expect(resolveLocale('system', ['de', 'en-GB'])).toBe('en')
  })

  it('falls back to English when nothing matches', () => {
    expect(resolveLocale('system', ['fr', 'de'])).toBe(DEFAULT_LOCALE)
    expect(resolveLocale('system', [])).toBe(DEFAULT_LOCALE)
  })
})

describe('storage', () => {
  it('round-trips a preference through localStorage', () => {
    writeStoredLocalePreference('ru')
    expect(localStorage.getItem(LOCALE_STORAGE_KEY)).toBe('ru')
    expect(readStoredLocalePreference()).toBe('ru')
  })

  it('returns the default when storage is empty or unreadable', () => {
    expect(readStoredLocalePreference()).toBe(DEFAULT_LOCALE_PREFERENCE)
    vi.spyOn(Storage.prototype, 'getItem').mockImplementation(() => {
      throw new Error('blocked')
    })
    expect(readStoredLocalePreference()).toBe(DEFAULT_LOCALE_PREFERENCE)
  })

  it('swallows a write failure (private mode)', () => {
    vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => {
      throw new Error('blocked')
    })
    expect(() => writeStoredLocalePreference('ru')).not.toThrow()
  })
})

describe('browserLanguages', () => {
  it('prefers navigator.languages, then navigator.language', () => {
    vi.stubGlobal('navigator', { languages: ['ru-RU', 'en'], language: 'en-US' })
    expect(browserLanguages()).toEqual(['ru-RU', 'en'])

    vi.stubGlobal('navigator', { languages: [], language: 'ru' })
    expect(browserLanguages()).toEqual(['ru'])
  })
})

describe('applyDocumentLocale', () => {
  it('sets html lang to the resolved catalog', () => {
    const root = document.createElement('html')
    applyDocumentLocale(root, 'ru')
    expect(root.lang).toBe('ru')
  })
})
