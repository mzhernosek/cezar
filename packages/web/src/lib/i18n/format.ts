import { LOCALE_TAGS, type Locale } from './locale'

/** Format a number with the catalog's BCP-47 tag (grouping, decimals). */
export function formatNumber(
  locale: Locale,
  value: number,
  options?: Intl.NumberFormatOptions,
): string {
  return new Intl.NumberFormat(LOCALE_TAGS[locale], options).format(value)
}

/** Format a date/time with the catalog's BCP-47 tag. */
export function formatDateTime(
  locale: Locale,
  value: Date | number | string,
  options?: Intl.DateTimeFormatOptions,
): string {
  const date = value instanceof Date ? value : new Date(value)
  return new Intl.DateTimeFormat(LOCALE_TAGS[locale], options).format(date)
}
