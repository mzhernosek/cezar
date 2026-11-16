import { describe, expect, it } from 'vitest'

import { formatDateTime, formatNumber } from './format'

describe('formatNumber', () => {
  it('uses locale grouping', () => {
    expect(formatNumber('en', 1234.5)).toMatch(/1[,.]234/)
    // Russian grouping uses a narrow/non-breaking space or a regular space between thousands.
    expect(formatNumber('ru', 1234.5).replace(/\s/g, ' ')).toMatch(/1 234/)
  })

  it('honours Intl options', () => {
    expect(formatNumber('en', 0.5, { style: 'percent' })).toBe('50%')
  })
})

describe('formatDateTime', () => {
  it('formats a fixed instant differently per locale', () => {
    const at = new Date(Date.UTC(2026, 0, 15, 12, 0, 0))
    const en = formatDateTime('en', at, {
      timeZone: 'UTC',
      year: 'numeric',
      month: 'long',
      day: 'numeric',
    })
    const ru = formatDateTime('ru', at, {
      timeZone: 'UTC',
      year: 'numeric',
      month: 'long',
      day: 'numeric',
    })
    expect(en).toMatch(/January/)
    expect(ru.toLowerCase()).toMatch(/январ/)
  })
})
