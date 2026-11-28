/**
 * A linear port of remend's `links` handler (remend 1.4, `protocol` mode) — the step Streamdown
 * runs on the WHOLE reply on every streaming delta to close a half-typed `[text](url` or
 * `![alt](url`.
 *
 * remend's version re-scans the text from the start for every `[` (is it inside code?) and
 * again forward for its `]`, so its cost grows with links × length: on an 18k-char reply it was
 * most of a delta's parse time. Here both answers come from one pass each. Only the growing
 * reply uses this (see `Markdown`); the settled render keeps remend's own handler.
 */

const INCOMPLETE_LINK = '](streamdown:incomplete-link)'
const INCOMPLETE_IMAGE = '](streamdown:incomplete-image)'

/**
 * remend 1.4's `f`/`H`: non-prose = fence line or backtick span. Fences are line-start
 * ```/~~~ (CommonMark); spans match opening/closing run length. One forward pass — remend
 * builds the same mask once per string and queries it; the old per-`` toggle drifted on
 * multi-backtick runs and let open spans leak across fences.
 */
function codeStateTable(text: string): Uint8Array {
  const n = text.length
  const fence = new Uint8Array(n)
  let openFence: { char: string; length: number } | null = null
  for (let lineStart = 0; lineStart <= n; ) {
    const nl = text.indexOf('\n', lineStart)
    const lineEnd = nl === -1 ? n : nl
    let i = lineStart
    while (i < lineEnd && text[i] === ' ') i += 1
    if (openFence) {
      let len = 0
      while (i + len < lineEnd && text[i + len] === openFence.char) len += 1
      let close = len >= openFence.length
      if (close) {
        for (let j = i + len; j < lineEnd; j += 1) {
          if (text[j] !== ' ' && text[j] !== '\t') {
            close = false
            break
          }
        }
      }
      fence.fill(1, lineStart, lineEnd === n ? n : lineEnd + 1)
      if (close) openFence = null
    } else {
      const char = text[i]
      if (char === '`' || char === '~') {
        let len = 0
        while (i + len < lineEnd && text[i + len] === char) len += 1
        if (len >= 3 && !(char === '`' && text.slice(i + len, lineEnd).includes('`'))) {
          fence.fill(1, i, lineEnd === n ? n : lineEnd + 1)
          openFence = { char, length: len }
        }
      }
    }
    if (nl === -1) break
    lineStart = nl + 1
  }

  const span = new Uint8Array(n)
  let openSpan: { start: number; runLength: number } | null = null
  let s = 0
  while (s < n) {
    if (fence[s]) {
      if (openSpan) {
        span.fill(1, openSpan.start, s)
        openSpan = null
      }
      s += 1
      continue
    }
    // Escapes only suppress an OPENING run (remend's `wn`); a `\`` still closes a span.
    if (
      !openSpan &&
      text[s] === '\\' &&
      s + 1 < n &&
      text[s + 1] === '`' &&
      !fence[s + 1]
    ) {
      s += 2
      continue
    }
    if (text[s] === '\n' && openSpan) {
      let k = s + 1
      while (k < n && (text[k] === ' ' || text[k] === '\t' || text[k] === '\r')) k += 1
      if (k < n && text[k] === '\n') {
        openSpan = null
        s += 1
        continue
      }
    }
    if (text[s] !== '`') {
      s += 1
      continue
    }
    let run = 0
    while (s + run < n && text[s + run] === '`' && !fence[s + run]) run += 1
    if (openSpan) {
      if (run === openSpan.runLength) {
        span.fill(1, openSpan.start, s + run)
        openSpan = null
        s += run
        continue
      }
      s += run
      continue
    }
    openSpan = { start: s, runLength: run }
    s += run
  }
  if (openSpan) span.fill(1, openSpan.start, n)

  const table = new Uint8Array(n + 1)
  for (let i = 0; i < n; i += 1) table[i] = fence[i] || span[i] ? 1 : 0
  table[n] = openFence || openSpan ? 1 : 0
  return table
}

/** For every `[`, the index of the `]` that closes it (raw nesting, like remend), else -1. */
function closingBrackets(text: string): Int32Array {
  const close = new Int32Array(text.length).fill(-1)
  const open: number[] = []
  for (let i = 0; i < text.length; i += 1) {
    if (text[i] === '[') open.push(i)
    else if (text[i] === ']' && open.length > 0) close[open.pop()!] = i
  }
  return close
}

/** The `[` a `]` at `end` closes, scanning back (remend's `findMatchingOpenBracket`). */
function openingBracket(text: string, end: number): number {
  let depth = 1
  for (let i = end - 1; i >= 0; i -= 1) {
    if (text[i] === ']') depth += 1
    else if (text[i] === '[' && --depth === 0) return i
  }
  return -1
}

export function completeIncompleteLink(text: string): string {
  const inCode = codeStateTable(text)

  // `[text](partial-url` / `![alt](partial-url` — the URL is still arriving.
  const urlStart = text.lastIndexOf('](')
  if (urlStart !== -1 && !inCode[urlStart] && text.indexOf(')', urlStart + 2) === -1) {
    const open = openingBracket(text, urlStart)
    if (open !== -1 && !inCode[open]) {
      const image = open > 0 && text[open - 1] === '!'
      const before = text.substring(0, image ? open - 1 : open)
      const label = text.substring(open + 1, urlStart)
      return image
        ? `${before}![${label}]${INCOMPLETE_IMAGE.slice(1)}`
        : `${before}[${label}]${INCOMPLETE_LINK.slice(1)}`
    }
  }

  // `[text` / `![alt` — the closing bracket has not arrived; the last such `[` wins.
  const close = closingBrackets(text)
  for (let i = text.length - 1; i >= 0; i -= 1) {
    if (text[i] !== '[' || inCode[i] || close[i] !== -1) continue
    if (i > 0 && text[i - 1] === '!') {
      return `${text.substring(0, i - 1)}![${text.substring(i + 1)}]${INCOMPLETE_IMAGE.slice(1)}`
    }
    return `${text}${INCOMPLETE_LINK}`
  }
  return text
}
