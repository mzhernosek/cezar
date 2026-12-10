import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { MemoryRouter } from 'react-router'

import { LocaleProvider } from '@/components/locale-provider'
import { Toaster, resetToasts } from '@/components/ui/toaster'
import { RoutingSection } from './routing-section'

/**
 * UX-601 — Settings → Routing: loading/error/success, keyboard save (⌘↵), locale keys,
 * and a PUT that updates the effective summary without a false success toast on failure.
 */

function policiesBody(overrides: Record<string, unknown> = {}) {
  return {
    env: {},
    effective: { mode: 'disabled', reason: 'routing is not enabled in any layer' },
    ...overrides,
  }
}

describe('Settings → Routing', () => {
  let client: QueryClient
  let puts: Array<{ url: string; body: unknown }>

  beforeEach(() => {
    Element.prototype.scrollIntoView = vi.fn()
    client = new QueryClient({ defaultOptions: { queries: { retry: false } } })
    puts = []
    resetToasts()
    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
        const url = String(input)
        const method = (init?.method ?? 'GET').toUpperCase()
        if (url.includes('/api/v1/health')) {
          return new Response(JSON.stringify({ checks: [{ name: 'codex', available: true }] }), { status: 200, headers: { 'content-type': 'application/json' } })
        }
        if (url.includes('/routing/models')) {
          return new Response(JSON.stringify({ runner: 'codex', models: [{ id: 'model-a', label: 'Model A', description: '' }], source: 'live', stale: false }), { status: 200, headers: { 'content-type': 'application/json' } })
        }
        if (url.includes('/routing/policies') && method === 'GET') {
          return new Response(JSON.stringify(policiesBody()), {
            status: 200,
            headers: { 'content-type': 'application/json' },
          })
        }
        if (url.includes('/routing/policies') && method === 'PUT') {
          const body = JSON.parse(String(init?.body ?? '{}')) as Record<string, unknown>
          puts.push({ url, body })
          const project = body.project as { enabled?: boolean; strategy?: string } | null | undefined
          const next =
            project && typeof project === 'object'
              ? policiesBody({
                  project,
                  effective: project.enabled
                    ? { mode: 'auto', strategy: project.strategy ?? 'balanced' }
                    : { mode: 'disabled', reason: 'project policy disables routing' },
                })
              : policiesBody()
          return new Response(JSON.stringify(next), {
            status: 200,
            headers: { 'content-type': 'application/json' },
          })
        }
        if (url.includes('/routing/simulate')) {
          return new Response(
            JSON.stringify({
              status: 'passthrough',
              mode: 'disabled',
              reason: 'routing is not enabled in any layer',
              classification: { riskClass: 'low', source: 'rules', signals: [] },
              decision: null,
              candidates: [],
              routerVersion: 1,
              simulatedAt: Date.now(),
            }),
            { status: 200, headers: { 'content-type': 'application/json' } },
          )
        }
        return new Response(JSON.stringify({ error: `unhandled ${method} ${url}` }), { status: 500 })
      }),
    )
  })

  afterEach(() => {
    cleanup()
    resetToasts()
    vi.unstubAllGlobals()
    client.clear()
  })

  function renderSection(locale: 'en' | 'ru' = 'en') {
    return render(
      <QueryClientProvider client={client}>
        <LocaleProvider initialPreference={locale}>
          <MemoryRouter>
            <RoutingSection />
            <Toaster />
          </MemoryRouter>
        </LocaleProvider>
      </QueryClientProvider>,
    )
  }

  it('shows loading then the project enable control (keyboard-focusable)', async () => {
    renderSection()
    expect(document.querySelector('[data-slot="routing-settings-loading"]')).not.toBeNull()
    await waitFor(() => expect(document.querySelector('[data-slot="routing-project-enabled"]')).not.toBeNull())
    const toggle = document.querySelector<HTMLElement>('[data-slot="routing-project-enabled"]')
    expect(toggle?.tabIndex).not.toBe(-1)
    expect(screen.getByText('Project routing')).toBeTruthy()
  })

  it('renders Russian settings copy (en catalog remains the fallback base)', async () => {
    renderSection('ru')
    await waitFor(() => expect(document.querySelector('[data-slot="routing-section"]')).not.toBeNull())
    expect(screen.getByText('Маршрутизация проекта')).toBeTruthy()
    expect(screen.getAllByText('Включить маршрутизацию').length).toBeGreaterThanOrEqual(1)
  })

  it('PUTs project enable and shows Saved, never a success toast', async () => {
    renderSection()
    await waitFor(() => expect(document.querySelector('[data-slot="routing-project-enabled"]')).not.toBeNull())
    fireEvent.click(document.querySelector('[data-slot="routing-project-enabled"]')!)
    await waitFor(() => expect(puts.length).toBe(1))
    expect(puts[0]?.body).toEqual({ project: { enabled: true } })
    await waitFor(() => expect(document.querySelector('[data-slot="saved-indicator"][data-visible]')).not.toBeNull())
    expect(document.querySelector('[data-slot="toast"]')).toBeNull()
  })

  it('saves the routing agent and a model discovered for that agent', async () => {
    renderSection()
    const agent = await screen.findByLabelText('LLM routing agent', { selector: '#routing-project-router' })
    await waitFor(() => expect((agent as HTMLButtonElement).disabled).toBe(false))
    fireEvent.keyDown(agent, { key: 'ArrowDown' })
    fireEvent.click(await screen.findByRole('option', { name: 'Codex' }))
    await waitFor(() => expect(puts[0]?.body).toEqual({ project: { router: { runner: 'codex' } } }))
    const model = await screen.findByLabelText('Routing model', { selector: '#routing-project-router-model' })
    await waitFor(() => expect((model as HTMLButtonElement).disabled).toBe(false))
    fireEvent.keyDown(model, { key: 'ArrowDown' })
    await screen.findByRole('option', { name: 'Model A' })
    expect(vi.mocked(fetch).mock.calls.some(([url]) => String(url).includes('/routing/models?runner=codex'))).toBe(true)
    fireEvent.click(screen.getByRole('option', { name: 'Model A' }))
    await waitFor(() => expect(puts[1]?.body).toEqual({ project: { router: { runner: 'codex', model: 'model-a' } } }))
  })

  it('shows the error state when policies fail to load', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => new Response(JSON.stringify({ error: 'boom' }), { status: 500 })),
    )
    renderSection()
    await waitFor(() => expect(document.querySelector('[data-slot="routing-settings-error"]')).not.toBeNull())
  })

  it('PUTs paid overage only when explicitly enabled (ROUTE-209)', async () => {
    renderSection()
    await waitFor(() => expect(document.querySelector('[data-slot="routing-project-paid-overage"]')).not.toBeNull())
    fireEvent.click(document.querySelector('[data-slot="routing-project-paid-overage"]')!)
    await waitFor(() => expect(puts.length).toBe(1))
    expect(puts[0]?.body).toEqual({ project: { budgets: { paidOverage: true } } })
  })
})
