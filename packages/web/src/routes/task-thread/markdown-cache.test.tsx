import { cleanup, render } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'

const parseSpy = vi.hoisted(() => vi.fn())

vi.mock('streamdown', async (importOriginal) => {
  const actual = await importOriginal<typeof import('streamdown')>()
  return {
    ...actual,
    parseMarkdownIntoBlocks: ((markdown: string) => {
      parseSpy(markdown)
      return actual.parseMarkdownIntoBlocks(markdown)
    }) as typeof actual.parseMarkdownIntoBlocks,
  }
})

// After the mock so `cachedParseBlocks` closes over the instrumented export.
const { Markdown } = await import('./markdown')

afterEach(() => {
  cleanup()
  parseSpy.mockClear()
  vi.restoreAllMocks()
})

describe('Markdown block cache', () => {
  it('re-mounting settled text does not split it again, and renders the same DOM', () => {
    const text = '# Cached heading\n\nSome *settled* text.\n\n- one\n- two\n'

    const first = render(<Markdown>{text}</Markdown>)
    const html = first.container.innerHTML
    first.unmount()
    expect(parseSpy.mock.calls.filter((call) => call[0] === text)).toHaveLength(1)

    const second = render(<Markdown>{text}</Markdown>)
    expect(parseSpy.mock.calls.filter((call) => call[0] === text)).toHaveLength(1)
    expect(second.container.innerHTML).toBe(html)
  })
})
