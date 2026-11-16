import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { cleanup, render, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import type { ApiRun, RoutingDecision } from '@open-mercato/cezar-api-client'
import { LocaleProvider } from '@/components/locale-provider'
import { RoutingDecisionPanel } from './routing-decision-panel'

/**
 * UX-601 — decision panel: loading / empty / error / success, timeline, and a second fetch
 * that proves history survives a reload-shaped re-read.
 */

const FACTORS = {
  cost: { value: 0.5, neutral: false },
  reliability: { value: 0.8, neutral: false },
  latency: { value: 0.7, neutral: false },
  quotaHeadroom: { value: 1, neutral: false },
}

function decision(partial: Partial<RoutingDecision> = {}): RoutingDecision {
  return {
    version: 1,
    taskId: 'run-1',
    decidedAt: 1_700_000_000_000,
    strategy: 'balanced',
    riskClass: 'low',
    classificationSource: 'rules',
    modelLocked: false,
    eligible: [{ backend: 'claude', score: 0.9, factors: FACTORS }],
    excluded: [],
    choice: { backend: 'claude', score: 0.9, factors: FACTORS },
    reasons: ['strategy=balanced', 'risk=low', 'picked claude'],
    ...partial,
  }
}

function run(partial: Partial<ApiRun> = {}): ApiRun {
  return {
    id: 'run-1',
    task: 'fix the bug',
    status: 'queued',
    createdAt: new Date().toISOString(),
    archived: false,
    ...partial,
  } as ApiRun
}

describe('RoutingDecisionPanel', () => {
  let client: QueryClient
  let decisionFetches: number

  beforeEach(() => {
    client = new QueryClient({ defaultOptions: { queries: { retry: false } } })
    decisionFetches = 0
  })

  afterEach(() => {
    cleanup()
    vi.unstubAllGlobals()
    client.clear()
  })

  function stubDecisions(body: { decisions: RoutingDecision[] } | 'error') {
    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: RequestInfo | URL) => {
        const url = String(input)
        if (url.includes('/routing/decisions/')) {
          decisionFetches += 1
          if (body === 'error') {
            return new Response(JSON.stringify({ error: 'nope' }), { status: 500 })
          }
          return new Response(JSON.stringify(body), {
            status: 200,
            headers: { 'content-type': 'application/json' },
          })
        }
        return new Response(JSON.stringify({ error: `unhandled ${url}` }), { status: 500 })
      }),
    )
  }

  function renderPanel(record: ApiRun) {
    return render(
      <QueryClientProvider client={client}>
        <LocaleProvider initialPreference="en">
          <RoutingDecisionPanel run={record} />
        </LocaleProvider>
      </QueryClientProvider>,
    )
  }

  it('shows loading then empty when the journal has nothing', async () => {
    stubDecisions({ decisions: [] })
    renderPanel(run())
    expect(document.querySelector('[data-slot="routing-decision-loading"]')).not.toBeNull()
    await waitFor(() => expect(document.querySelector('[data-slot="routing-decision-empty"]')).not.toBeNull())
    expect(document.querySelector('[data-slot="routing-timeline"]')).not.toBeNull()
  })

  it('renders the latest decision reasons and keeps them after a remount (reload)', async () => {
    stubDecisions({ decisions: [decision()] })
    const { unmount } = renderPanel(run({ status: 'running' }))
    await waitFor(() => expect(document.querySelector('[data-slot="routing-decision-reasons"]')).not.toBeNull())
    expect(document.querySelector('[data-slot="routing-decision-choice"]')?.textContent).toContain('claude')
    const reasons = [...document.querySelectorAll('[data-slot="routing-decision-reasons"] li')].map((node) => node.textContent)
    expect(reasons).toEqual(['strategy=balanced', 'risk=low', 'picked claude'])
    expect(decisionFetches).toBe(1)

    unmount()
    // Fresh client = reload: no cache, the journal is fetched again.
    client = new QueryClient({ defaultOptions: { queries: { retry: false } } })
    renderPanel(run({ status: 'running' }))
    await waitFor(() => expect(document.querySelector('[data-slot="routing-decision-reasons"]')).not.toBeNull())
    expect(decisionFetches).toBe(2)
    expect([...document.querySelectorAll('[data-slot="routing-decision-reasons"] li')].map((node) => node.textContent)).toEqual(
      reasons,
    )
  })

  it('shows the error state when the journal cannot be read', async () => {
    stubDecisions('error')
    renderPanel(run())
    await waitFor(() => expect(document.querySelector('[data-slot="routing-decision-error"]')).not.toBeNull())
  })

  it('marks timeline steps from the run status', async () => {
    stubDecisions({ decisions: [decision()] })
    renderPanel(run({ status: 'review', pullRequestUrl: 'https://example.com/pr/1' }))
    await waitFor(() => expect(document.querySelector('[data-slot="routing-decision-details"]')).not.toBeNull())
    const steps = [...document.querySelectorAll('[data-slot="routing-timeline-step"]')].map((node) => node.getAttribute('data-state'))
    expect(steps).toContain('current')
    expect(steps[steps.length - 1]).toBe('pending')
  })
})
