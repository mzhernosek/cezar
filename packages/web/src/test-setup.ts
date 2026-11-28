/// <reference types="vitest/jsdom" />

import { configure } from '@testing-library/react'

import { setDefaultTokenizeTimeLimitForTests } from './lib/highlighter'

// Vitest's per-test timeout and Testing Library's waitFor timeout are separate. Under a
// saturated `npm test` / `test:all` worker pool, React Query + jsdom can take longer than
// Testing Library's 1s default even when fetch stubs answer instantly — bumping only
// vitest `testTimeout` still leaves waitFor failing first (github Related tasks #1048).
configure({ asyncUtilTimeout: 10_000 })

// Shiki's per-line wall-clock budget (app default 500ms) trips under the same saturated pool:
// a cold TS grammar stops mid-line and markdown settled snapshots flake on token boundaries.
// Tests that exercise the valve pass an explicit `tokenizeTimeLimit`; everything else pins
// full tokenization (see `setDefaultTokenizeTimeLimitForTests` / highlighter.test.ts).
setDefaultTokenizeTimeLimitForTests(0)

// Radix popper content (tooltips, popovers) measures its anchor with ResizeObserver, which jsdom
// lacks. A no-op stub lets a focused IconTooltip trigger open without throwing.
if (!('ResizeObserver' in globalThis)) {
  class ResizeObserverStub {
    observe() {}
    unobserve() {}
    disconnect() {}
  }
  Object.defineProperty(globalThis, 'ResizeObserver', { configurable: true, writable: true, value: ResizeObserverStub })
}

// Node 25 exposes its own Web Storage globals. Browser tests must use the JSDOM
// origin's storage, including its normal clear/key/quota behavior, on every Node version.
const storageWindow = jsdom.window
for (const key of ['localStorage', 'sessionStorage'] as const) {
  Object.defineProperty(globalThis, key, {
    configurable: true,
    writable: true,
    value: storageWindow[key],
  })
}
