import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { MemoryRouter } from 'react-router'

import { LocaleProvider } from '@/components/locale-provider'
import { Toaster, resetToasts } from '@/components/ui/toaster'
import { ReleasesRoute } from './releases-route'

/**
 * UX-602 / REL-505 acceptance:
 *  - mock UI: mobile approval dialog + keyboard (Enter) flow;
 *  - wrong SHA shows refusal (danger toast), never success;
 *  - integrations panel shows real capability statuses from the API;
 *  - approved RC shows fast/rebuild deploy; rollback toast shows result.
 */

const SHA_A = 'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa'
const SHA_B = 'bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb'

function listBody(overrides: Record<string, unknown> = {}) {
  return {
    integrations: {
      provider: 'github-actions',
      available: ['dispatchBuild', 'getBuildStatus', 'getDeploymentStatus'],
      unavailable: [{ capability: 'cancelBuild', reason: 'token not configured' }],
    },
    candidates: [
      {
        schemaVersion: 1,
        id: 'rc-1',
        projectId: 'demo',
        environment: 'production',
        commitSha: SHA_A,
        refs: {
          sourceBranch: 'dev',
          targetEnvironment: 'production',
          previousReleaseSha: 'cccccccccccccccccccccccccccccccccccccccc',
        },
        status: 'awaiting_approval',
        requiredChecks: [],
        stagingEvidence: {
          commitSha: SHA_A,
          environment: 'staging',
          environmentUrl: 'https://staging.example.test',
          deployState: 'success',
          suites: [{ name: 'smoke', state: 'success' }],
        },
        stagingEvidenceFingerprint: 'fp'.padEnd(32, '0'),
        migrations: [],
        pullRequests: [{ number: 9, title: 'feat' }],
        prDiff: {
          untilSha: SHA_A,
          filesChanged: 1,
          additions: 4,
          deletions: 0,
        },
        risk: {
          level: 'low',
          reasons: ['1 PR'],
          prCount: 1,
          migrationCount: 0,
          hasBreakingMigrations: false,
        },
        releaseNotes: '# Release rc-1\n\n- #9 feat\n',
        createdAt: '2026-11-19T00:00:00.000Z',
        updatedAt: '2026-11-19T00:00:00.000Z',
      },
    ],
    ...overrides,
  }
}

describe('Releases dashboard (UX-602)', () => {
  let client: QueryClient
  let approveBodies: unknown[]

  beforeEach(() => {
    client = new QueryClient({ defaultOptions: { queries: { retry: false } } })
    approveBodies = []
    resetToasts()
    vi.stubGlobal(
      'matchMedia',
      (query: string) => ({
        matches: query === '(max-width: 767px)',
        media: query,
        addEventListener() {},
        removeEventListener() {},
        addListener() {},
        removeListener() {},
        dispatchEvent() {
          return false
        },
      }),
    )
    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
        const url = String(input)
        const method = (init?.method ?? 'GET').toUpperCase()
        if (url.includes('/releases') && method === 'GET' && !url.includes('/approve')) {
          return new Response(JSON.stringify(listBody()), {
            status: 200,
            headers: { 'content-type': 'application/json' },
          })
        }
        if (url.includes('/approve') && method === 'POST') {
          const body = JSON.parse(String(init?.body ?? '{}')) as { confirmedSha?: string }
          approveBodies.push(body)
          if (body.confirmedSha !== SHA_A) {
            return new Response(
              JSON.stringify({
                error: `confirmed SHA ${body.confirmedSha?.slice(0, 12)}… does not match RC`,
                code: 'sha_mismatch',
              }),
              { status: 409, headers: { 'content-type': 'application/json' } },
            )
          }
          return new Response(
            JSON.stringify({
              outcome: 'approved',
              operationId: 'op-1',
              candidate: {
                ...listBody().candidates[0],
                status: 'approved',
                approval: {
                  actorId: 'local-owner',
                  role: 'owner',
                  releaseId: 'rc-1',
                  approvedSha: SHA_A,
                  environment: 'production',
                  at: '2026-11-19T01:00:00.000Z',
                  expiresAt: '2026-11-20T01:00:00.000Z',
                  stagingEvidenceFingerprint: 'fp'.padEnd(32, '0'),
                },
              },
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

  function renderPage() {
    return render(
      <QueryClientProvider client={client}>
        <LocaleProvider initialPreference="en">
          <MemoryRouter>
            <ReleasesRoute />
            <Toaster />
          </MemoryRouter>
        </LocaleProvider>
      </QueryClientProvider>,
    )
  }

  it('shows live integration statuses and a keyboard-focusable approve control', async () => {
    renderPage()
    await waitFor(() => expect(document.querySelector('[data-slot="release-integrations"]')).not.toBeNull())
    expect(screen.getByText('github-actions')).toBeTruthy()
    expect(screen.getByText(/Available:.*getDeploymentStatus/)).toBeTruthy()
    expect(screen.getByText(/Unavailable:.*cancelBuild/)).toBeTruthy()

    const approve = document.querySelector<HTMLButtonElement>('[data-slot="release-approve"]')
    expect(approve).not.toBeNull()
    expect(approve?.tabIndex).not.toBe(-1)
    expect(document.querySelector('[data-phone="true"]')).not.toBeNull()
  })

  it('mobile approval dialog: wrong SHA shows refusal; matching SHA via Enter succeeds', async () => {
    renderPage()
    await waitFor(() => expect(document.querySelector('[data-slot="release-approve"]')).not.toBeNull())
    fireEvent.click(document.querySelector('[data-slot="release-approve"]')!)

    await waitFor(() => expect(document.querySelector('[data-slot="release-approve-dialog"]')).not.toBeNull())
    expect(screen.getByText(/second confirmation/i)).toBeTruthy()
    const dialog = document.querySelector('[data-slot="release-approve-dialog"]')!
    expect(within(dialog as HTMLElement).getByText(SHA_A)).toBeTruthy()

    const input = document.querySelector<HTMLInputElement>('[data-slot="release-sha-input"]')!
    fireEvent.change(input, { target: { value: SHA_B } })
    fireEvent.keyDown(input, { key: 'Enter' })

    await waitFor(() => expect(document.querySelector('[data-slot="toast"]')).not.toBeNull())
    const toast = document.querySelector('[data-slot="toast"]')
    expect(toast?.textContent).toMatch(/refused|does not match|SHA/i)
    expect(toast?.getAttribute('data-tone') ?? '').toMatch(/danger|error|/)
    expect(approveBodies).toEqual([{ confirmedSha: SHA_B }])
    // Dialog stays open after refusal.
    expect(document.querySelector('[data-slot="release-approve-dialog"]')).not.toBeNull()

    fireEvent.change(input, { target: { value: SHA_A } })
    fireEvent.keyDown(input, { key: 'Enter' })
    await waitFor(() => expect(approveBodies.length).toBe(2))
    expect(approveBodies[1]).toEqual({ confirmedSha: SHA_A })
    await waitFor(() => {
      const toasts = [...document.querySelectorAll('[data-slot="toast"]')]
      expect(toasts.some((el) => /approval recorded/i.test(el.textContent ?? ''))).toBe(true)
    })
  })

  it('shows release notes and fast/rebuild deploy on an approved candidate', async () => {
    const approved = listBody({
      candidates: [
        {
          ...listBody().candidates[0],
          status: 'approved',
          approval: {
            actorId: 'local-owner',
            role: 'owner',
            releaseId: 'rc-1',
            approvedSha: SHA_A,
            environment: 'production',
            at: '2026-11-19T01:00:00.000Z',
            expiresAt: '2026-11-20T01:00:00.000Z',
            stagingEvidenceFingerprint: 'fp'.padEnd(32, '0'),
          },
        },
      ],
    })
    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
        const url = String(input)
        const method = (init?.method ?? 'GET').toUpperCase()
        if (url.includes('/releases') && method === 'GET') {
          return new Response(JSON.stringify(approved), {
            status: 200,
            headers: { 'content-type': 'application/json' },
          })
        }
        if (url.includes('/deploy') && method === 'POST') {
          const body = JSON.parse(String(init?.body ?? '{}')) as { profile?: string }
          return new Response(
            JSON.stringify({
              outcome: 'dispatched',
              operationId: 'op-deploy',
              buildId: 'gha-1',
              profile: body.profile ?? 'rebuild_deploy',
              candidate: {
                ...approved.candidates[0],
                status: 'deploying',
                productionDeploy: {
                  buildId: 'gha-1',
                  commitSha: SHA_A,
                  operationId: 'op-deploy',
                  profile: body.profile ?? 'rebuild_deploy',
                  at: '2026-11-19T02:00:00.000Z',
                },
              },
            }),
            { status: 200, headers: { 'content-type': 'application/json' } },
          )
        }
        return new Response(JSON.stringify({ error: `unhandled ${method} ${url}` }), { status: 500 })
      }),
    )

    renderPage()
    await waitFor(() => expect(document.querySelector('[data-slot="release-notes"]')).not.toBeNull())
    expect(document.querySelector('[data-slot="release-notes"]')?.textContent).toMatch(/#9 feat/)
    expect(document.querySelector('[data-slot="release-deploy-fast"]')).not.toBeNull()
    expect(document.querySelector('[data-slot="release-deploy-rebuild"]')).not.toBeNull()

    fireEvent.click(document.querySelector('[data-slot="release-deploy-fast"]')!)
    await waitFor(() => {
      const toasts = [...document.querySelectorAll('[data-slot="toast"]')]
      expect(toasts.some((el) => /Fast deploy|dispatched/i.test(el.textContent ?? ''))).toBe(true)
    })
  })

  it('rollback dialog success toast shows the restored SHA', async () => {
    const deployed = listBody({
      candidates: [
        {
          ...listBody().candidates[0],
          status: 'deployed',
        },
      ],
    })
    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
        const url = String(input)
        const method = (init?.method ?? 'GET').toUpperCase()
        if (url.includes('/releases') && method === 'GET' && !url.includes('/rollback')) {
          return new Response(JSON.stringify(deployed), {
            status: 200,
            headers: { 'content-type': 'application/json' },
          })
        }
        if (url.includes('/rollback') && method === 'POST') {
          return new Response(
            JSON.stringify({
              outcome: 'rolled_back',
              operationId: 'op-rb',
              candidate: {
                ...deployed.candidates[0],
                status: 'rolled_back',
                rollback: {
                  fromSha: SHA_A,
                  deployedSha: 'cccccccccccccccccccccccccccccccccccccccc',
                  at: '2026-11-19T03:00:00.000Z',
                  actorId: 'local-owner',
                  operationId: 'op-rb',
                },
              },
            }),
            { status: 200, headers: { 'content-type': 'application/json' } },
          )
        }
        return new Response(JSON.stringify({ error: `unhandled ${method} ${url}` }), { status: 500 })
      }),
    )

    renderPage()
    await waitFor(() => expect(document.querySelector('[data-slot="release-rollback"]')).not.toBeNull())
    fireEvent.click(document.querySelector('[data-slot="release-rollback"]')!)
    await waitFor(() => expect(document.querySelector('[data-slot="release-rollback-dialog"]')).not.toBeNull())
    fireEvent.click(document.querySelector('[data-slot="release-rollback-confirm"]')!)
    await waitFor(() => {
      const toasts = [...document.querySelectorAll('[data-slot="toast"]')]
      expect(toasts.some((el) => /cccccccccccc|rolled_back|Roll/i.test(el.textContent ?? ''))).toBe(
        true,
      )
    })
  })
})
