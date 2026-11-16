import { describe, expect, it } from 'vitest'

import { en } from './messages/en'
import { ru } from './messages/ru'
import { interpolate, lookupFrom, lookupMessage, messageKeys, t } from './translate'

describe('catalog parity (en ↔ ru)', () => {
  it('ships the same keys in both catalogs', () => {
    expect(Object.keys(ru).sort()).toEqual(Object.keys(en).sort())
  })

  it('has a non-empty string for every key in both catalogs', () => {
    for (const key of messageKeys()) {
      expect(en[key].length, `en.${key}`).toBeGreaterThan(0)
      expect(ru[key].length, `ru.${key}`).toBeGreaterThan(0)
    }
  })
})

describe('lookupMessage / t', () => {
  it('returns the locale string when present', () => {
    expect(t('en', 'routing.preview.simulate')).toBe('Simulate')
    expect(t('ru', 'routing.preview.simulate')).toBe('Симулировать')
  })

  it('falls back to English when the active catalog has a hole', () => {
    const catalogs = {
      en: { 'routing.preview.simulate': 'Simulate' },
      ru: {},
    }
    expect(lookupFrom(catalogs, 'ru', 'routing.preview.simulate')).toBe('Simulate')
  })

  it('returns the key itself when no catalog has it', () => {
    expect(lookupMessage('ru', 'routing.preview.does-not-exist')).toBe(
      'routing.preview.does-not-exist',
    )
  })

  it('interpolates named placeholders', () => {
    expect(
      t('en', 'routing.preview.choice', {
        backend: 'claude',
        model: ' (opus)',
        strategy: 'balanced',
        risk: 'low',
      }),
    ).toBe('Routing would pick claude (opus) under the balanced strategy, at risk low.')

    expect(t('ru', 'routing.preview.error', { detail: 'таймаут' })).toBe(
      'Не удалось получить предпросмотр маршрутизации: таймаут',
    )
  })

  it('leaves unresolved placeholders visible', () => {
    expect(interpolate('Hello {name}', {})).toBe('Hello {name}')
    expect(interpolate('Hello {name}', { name: null })).toBe('Hello {name}')
  })
})
