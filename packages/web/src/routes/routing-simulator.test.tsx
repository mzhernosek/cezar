import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'

import type { RoutingSimulation } from '@open-mercato/cezar-api-client'
import { LocaleProvider } from '@/components/locale-provider'
import { RoutingSimulator } from '@/routes/routing-simulator'

/**
 * The routing preview (ROUTE-205) as the user meets it: a button that asks the server what
 * routing WOULD do, and an answer that says which backend, why, and — always — that nothing
 * started.
 *
 * The API is stubbed: the server-side suite (`src/server/routing-simulate-api.test.ts`) owns
 * the contract, and this file owns the SURFACE — that the preview sends the composed text, that
 * it shows the router's own reasons, and that a disabled routing policy reads as an answer
 * rather than an error.
 */

const simulateRouting = vi.hoisted(() => vi.fn())
vi.mock('@/api/client', async (original) => ({
  ...(await original<typeof import('@/api/client')>()),
  simulateRouting,
}))

const selected: RoutingSimulation = {
  status: 'selected',
  mode: 'auto',
  strategy: 'balanced',
  classification: {
    riskClass: 'low',
    source: 'rules',
    signals: [{ rule: 'read-only-or-docs', risk: 'low', matched: 'documentation' }],
  },
  decision: {
    version: 1,
    taskId: 'routing-simulation',
    decidedAt: 1_700_000_000_000,
    strategy: 'balanced',
    riskClass: 'low',
    classificationSource: 'rules',
    modelLocked: false,
    eligible: [
      {
        backend: 'claude',
        score: 0.5,
        factors: {
          cost: { value: 0.5, neutral: true },
          reliability: { value: 0.5, neutral: true },
          latency: { value: 0.5, neutral: true },
          quotaHeadroom: { value: 0.5, neutral: true },
        },
      },
    ],
    excluded: [{ backend: 'codex', reason: 'CLI not detected' }],
    choice: {
      backend: 'claude',
      score: 0.5,
      factors: {
        cost: { value: 0.5, neutral: true },
        reliability: { value: 0.5, neutral: true },
        latency: { value: 0.5, neutral: true },
        quotaHeadroom: { value: 0.5, neutral: true },
      },
    },
    reasons: [
      'available: claude CLI detected (1.2.3) (detectEnvironment)',
      'ranked #1 of 1 eligible candidate(s)',
    ],
  },
  candidates: [
    { backend: 'claude', available: true, version: '1.2.3' },
    { backend: 'codex', available: false, hint: 'optional: install the Codex CLI' },
  ],
  routerVersion: 1,
  simulatedAt: 1_700_000_000_000,
}

const passthrough: RoutingSimulation = {
  ...selected,
  status: 'passthrough',
  mode: 'disabled',
  reason: 'routing is not enabled in any layer',
  strategy: undefined,
  decision: null,
}

function renderSimulator(task: string) {
  const client = new QueryClient({ defaultOptions: { mutations: { retry: false } } })
  return render(
    <QueryClientProvider client={client}>
      <LocaleProvider initialPreference="en">
        <RoutingSimulator task={task} />
      </LocaleProvider>
    </QueryClientProvider>,
  )
}

describe('the routing preview (ROUTE-205)', () => {
  afterEach(() => {
    cleanup()
    simulateRouting.mockReset()
  })

  it('explains that the preview uses model tokens without starting the task', () => {
    renderSimulator('write documentation for the endpoint')
    expect(screen.getByText(/uses model tokens/i)).toBeTruthy()
  })

  it('sends the composed text and shows the router\'s answer and reasons', async () => {
    simulateRouting.mockResolvedValue(selected)
    renderSimulator('write documentation for the endpoint')

    fireEvent.click(screen.getByRole('button', { name: /simulate/i }))

    await waitFor(() => expect(simulateRouting).toHaveBeenCalledTimes(1))
    expect(simulateRouting).toHaveBeenCalledWith({
      task: 'write documentation for the endpoint',
      strategy: 'balanced',
    })

    await waitFor(() => expect(screen.getByText(/Routing would pick claude/i)).toBeTruthy())
    expect(screen.getByText(/ranked #1 of 1 eligible candidate/i)).toBeTruthy()
  })

  it('reads a disabled routing policy as an answer, not a failure', async () => {
    simulateRouting.mockResolvedValue(passthrough)
    renderSimulator('write documentation for the endpoint')

    fireEvent.click(screen.getByRole('button', { name: /simulate/i }))

    await waitFor(() => expect(screen.getByText(/Routing is off here/i)).toBeTruthy())
    expect(screen.getByText(/not enabled in any layer/i)).toBeTruthy()
  })

  it('surfaces a failed preview instead of showing nothing', async () => {
    simulateRouting.mockRejectedValue(new Error('the server did not answer'))
    renderSimulator('write documentation for the endpoint')

    fireEvent.click(screen.getByRole('button', { name: /simulate/i }))

    await waitFor(() => expect(screen.getByRole('alert').textContent).toContain('the server did not answer'))
  })

  it('cannot be asked about nothing', () => {
    renderSimulator('   ')
    expect(screen.getByRole('button', { name: /simulate/i })).toHaveProperty('disabled', true)
  })

  it('reports a blocked admission through onAdmissionMessage (TASK-102)', async () => {
    const blocked: RoutingSimulation = {
      ...selected,
      status: 'blocked',
      decision: {
        ...selected.decision!,
        choice: null,
        blockedReason: 'NO_ELIGIBLE_AGENT',
        reasons: ['blocked: NO_ELIGIBLE_AGENT — empty field'],
      },
    }
    simulateRouting.mockResolvedValue(blocked)
    const onAdmissionMessage = vi.fn()
    const client = new QueryClient({ defaultOptions: { mutations: { retry: false } } })
    render(
      <QueryClientProvider client={client}>
        <LocaleProvider initialPreference="en">
          <RoutingSimulator
            task="blocked task"
            routingMode="auto"
            strategy="balanced"
            onAdmissionMessage={onAdmissionMessage}
          />
        </LocaleProvider>
      </QueryClientProvider>,
    )

    fireEvent.click(screen.getByRole('button', { name: /simulate/i }))
    await waitFor(() => expect(simulateRouting).toHaveBeenCalledWith({
      task: 'blocked task',
      strategy: 'balanced',
    }))
    await waitFor(() => expect(screen.getByText(/No agent can take this task/i)).toBeTruthy())
    await waitFor(() =>
      expect(onAdmissionMessage).toHaveBeenCalledWith(
        expect.stringMatching(/cannot admit|NO_ELIGIBLE_AGENT/i),
      ),
    )
  })
})
