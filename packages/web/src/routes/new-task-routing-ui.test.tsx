import { QueryClientProvider } from '@tanstack/react-query'
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { MemoryRouter, Route, Routes, useLocation } from 'react-router'
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'

import { createQueryClient } from '@/api/query-client'
import type {
  ConfigResponse,
  HealthResponse,
  ProviderStatusResponse,
  RepoResponse,
  RoutingSimulation,
  Skill,
  WorkspaceConfigResponse,
  WorkflowsResponse,
} from '@open-mercato/cezar-api-client'
import { LocaleProvider } from '@/components/locale-provider'
import { resetToasts, Toaster } from '@/components/ui/toaster'

import { readDraft, resetDraft, writeDraft } from './new-task-draft'
import { NewTaskRoute } from './new-task'

/**
 * TASK-102 — mock desktop/mobile create Auto and Manual tasks through the published contract,
 * and surface an admission error in the composer.
 */

beforeAll(() => {
  Element.prototype.scrollIntoView = vi.fn()
})

beforeEach(() => {
  resetDraft()
  vi.stubGlobal(
    'ResizeObserver',
    class {
      observe() {}
      unobserve() {}
      disconnect() {}
    },
  )
})

afterEach(() => {
  cleanup()
  resetToasts()
  vi.unstubAllGlobals()
  // Restore any viewport override so desktop/mobile cases cannot leak.
  Reflect.deleteProperty(window, 'innerWidth')
  window.dispatchEvent(new Event('resize'))
})

const HEALTH: HealthResponse = {
  version: '0.1.3',
  runtimeId: '00000000-0000-4000-8000-000000000001',
  projects: [],
  bootProject: 'default',
  repoRoot: '/repo',
  repo: { root: '/repo', branch: 'main' },
  defaultRunner: 'claude',
  checks: [
    { name: 'claude', available: true, version: '2.0.44' },
    { name: 'git', available: true, version: '2.43.0' },
  ],
  forge: null,
  capabilities: {
    localHandoff: true,
    terminal: false,
    designMode: false,
    tokenMetrics: true,
    tokenUsageMetrics: true,
    costMetrics: true,
    followups: true,
    singleProject: false,
    automations: false,
    webhooks: false,
    dispatch: false,
  },
}

const PROVIDERS: ProviderStatusResponse = {
  providers: [
    { provider: 'claude', status: 'connected', enabled: true },
    { provider: 'codex', status: 'disconnected', enabled: true },
    { provider: 'opencode', status: 'not-installed', enabled: true },
    { provider: 'cursor', status: 'not-installed', enabled: true },
  ],
}

const SKILLS: Skill[] = [
  { name: 'om-fix', description: 'Fix an issue', body: '', path: '/p/om-fix.md', source: 'ai' },
]

const WORKFLOWS: WorkflowsResponse = {
  workflows: [{ name: 'quick-task', description: 'Single step', source: 'built-in', steps: [] }],
  issues: [],
}

const REPO: RepoResponse = {
  info: { root: '/repo', branch: 'main' },
  status: [],
  log: [],
  branches: ['main', 'develop'],
  checkedOutElsewhere: {},
  baseBranch: null,
}

const CONFIG: ConfigResponse = {
  baseBranch: null,
  defaultRunner: 'claude',
  systemPrompt: null,
  branchNaming: null,
  defaultModels: {},
  modelsLocked: false,
  maxParallel: 2,
  memoryLimitMb: null,
  worktreeRetention: 10,
  liveTitleUpdates: null,
  reviewGate: null,
  profile: null,
  taskWorkspace: null,
  landing: null,
  landingBlocked: null,
  requiredChecks: [],
  defaultSkill: null,
  askSkill: null,
  teamSkills: true,
}

const WORKSPACE_CONFIG: WorkspaceConfigResponse = {
  branding: { name: 'cezar', logoUrl: null },
  agentDefaults: {},
  browseRoot: '~/',
  projectsDir: '~/cezar/projects',
  skillsAutoUpdate: null,
  effectiveSkillsAutoUpdate: true,
  orgSkillsRepos: [],
  systemPrompt: null,
  composerDefaults: {
    autonomous: null,
    worktree: null,
    inheritedAutonomous: 'source-dependent',
    inheritedWorktree: true,
  },
  resources: {
    maxParallel: 2,
    maxMonitoringSessions: 2,
    idleTimeoutMinutes: 15,
    monitoringWakeIntervalMinutes: null,
    autoResumeOnUsageLimit: true,
    memoryLimitMb: null,
    worktreeRetentionDefault: 10,
  },
}

const selectedSimulation: RoutingSimulation = {
  status: 'selected',
  mode: 'auto',
  strategy: 'balanced',
  classification: { riskClass: 'low', source: 'rules', signals: [] },
  decision: {
    version: 1,
    taskId: 'routing-simulation',
    decidedAt: 1,
    strategy: 'balanced',
    riskClass: 'low',
    classificationSource: 'rules',
    modelLocked: false,
    eligible: [],
    excluded: [],
    choice: {
      backend: 'claude',
      score: 1,
      factors: {
        cost: { value: 0.5, neutral: true },
        reliability: { value: 0.5, neutral: true },
        latency: { value: 0.5, neutral: true },
        quotaHeadroom: { value: 0.5, neutral: true },
      },
    },
    reasons: ['available: claude'],
  },
  candidates: [{ backend: 'claude', available: true }],
  routerVersion: 1,
  simulatedAt: 1,
}

const blockedSimulation: RoutingSimulation = {
  ...selectedSimulation,
  status: 'blocked',
  decision: {
    ...selectedSimulation.decision!,
    choice: null,
    blockedReason: 'NO_ELIGIBLE_AGENT',
    reasons: ['blocked: NO_ELIGIBLE_AGENT — no candidates were provided'],
  },
}

type Recorded = { method: string; url: string; body?: unknown }
let requests: Recorded[]

function serve(overrides: {
  simulate?: RoutingSimulation | (() => Promise<Response>)
  createRun?: unknown
} = {}) {
  requests = []
  const json = (payload: unknown, status = 200) =>
    new Response(JSON.stringify(payload), { status, headers: { 'content-type': 'application/json' } })
  vi.stubGlobal(
    'fetch',
    vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input)
      const method = init?.method ?? 'GET'
      const body = init?.body ? (JSON.parse(String(init.body)) as unknown) : undefined
      requests.push({ method, url, body })
      if (url === '/api/v1/health') return json(HEALTH)
      if (url === '/api/v1/providers/status') return json(PROVIDERS)
      if (url.startsWith('/api/v1/models?')) {
        return json({ runner: 'claude', models: [{ id: 'sonnet', label: 'sonnet', description: '' }], source: 'live', stale: false })
      }
      if (url === '/api/v1/skills') return json(SKILLS)
      if (url === '/api/v1/workflows' && method === 'GET') return json(WORKFLOWS)
      if (url === '/api/v1/repo') return json(REPO)
      if (url === '/api/v1/ui-state') return json({})
      if (url === '/api/v1/config' && method === 'GET') return json(CONFIG)
      if (url === '/api/v1/workspace/config') return json(WORKSPACE_CONFIG)
      if (url.endsWith('/routing/simulate') && method === 'POST') {
        if (typeof overrides.simulate === 'function') return overrides.simulate()
        return json(overrides.simulate ?? selectedSimulation)
      }
      if (url === '/api/v1/runs' && method === 'POST') return json(overrides.createRun ?? { id: 'run-routing' }, 201)
      return json({ error: `unmocked ${method} ${url}` }, 404)
    }),
  )
}

function LocationProbe() {
  const location = useLocation()
  return <output data-testid="location">{location.pathname}</output>
}

function renderNewTask() {
  const client = createQueryClient()
  return render(
    <QueryClientProvider client={client}>
      <LocaleProvider initialPreference="en">
        <MemoryRouter initialEntries={['/new']}>
          <Routes>
            <Route path="/new" element={<NewTaskRoute />} />
            <Route path="/tasks/:id" element={<div data-testid="thread" />} />
          </Routes>
          <LocationProbe />
          <Toaster />
        </MemoryRouter>
      </LocaleProvider>
    </QueryClientProvider>,
  )
}

const textarea = () => screen.getByLabelText('Describe a task for the agent') as HTMLTextAreaElement
const postedRun = () => requests.find((r) => r.method === 'POST' && r.url === '/api/v1/runs')?.body as Record<string, unknown> | undefined

async function ready() {
  await waitFor(() => expect(textarea().disabled).toBe(false))
}

async function openOptions() {
  fireEvent.click(screen.getByRole('button', { name: 'Options' }))
  await waitFor(() => expect(document.querySelector('[data-slot="composer-options"]')).not.toBeNull())
}

function setViewport(width: number) {
  Object.defineProperty(window, 'innerWidth', { configurable: true, writable: true, value: width })
  window.dispatchEvent(new Event('resize'))
}

describe('TASK-102 create Auto/Manual through the published contract', () => {
  it.each([
    { label: 'desktop', width: 1280 },
    { label: 'mobile', width: 390 },
  ] as const)('$label creates an Auto task with strategy, risk, acceptance and baseBranch', async ({ width }) => {
    setViewport(width)
    serve()
    renderNewTask()
    await ready()

    writeDraft({
      ...readDraft(),
      text: 'Add routing create fields',
      routingMode: 'auto',
      routingStrategy: 'quality',
      riskOverride: 'medium',
      acceptanceCriteria: ['desktop and mobile create work'],
      taskBaseBranch: 'develop',
    })
    // Remount so the draft seed is read (writeDraft alone does not re-render the live form).
    cleanup()
    serve()
    renderNewTask()
    await ready()

    fireEvent.click(screen.getByRole('button', { name: 'Start task' }))
    await waitFor(() => expect(postedRun()).toBeTruthy())

    expect(postedRun()).toMatchObject({
      task: 'Add routing create fields',
      workflow: 'quick-task',
      baseBranch: 'develop',
      taskMetadata: {
        schemaVersion: 1,
        strategy: 'quality',
        riskOverride: 'medium',
        acceptanceCriteria: ['desktop and mobile create work'],
      },
    })
    expect((postedRun() as { taskMetadata: Record<string, unknown> }).taskMetadata).not.toHaveProperty('manualRunner')
    expect(requests.some((r) => r.url.endsWith('/routing/simulate'))).toBe(false)
    await waitFor(() => expect(screen.getByTestId('location').textContent).toBe('/tasks/run-routing'))
  })

  it.each([
    { label: 'desktop', width: 1280 },
    { label: 'mobile', width: 390 },
  ] as const)('$label creates a Manual task with manualRunner/manualModel', async ({ width }) => {
    setViewport(width)
    serve()
    renderNewTask()
    await ready()

    writeDraft({
      ...readDraft(),
      text: 'Keep the manual path',
      routingMode: 'manual',
      acceptanceCriteria: ['manual path unchanged'],
      runner: 'claude',
      model: 'sonnet',
    })
    cleanup()
    serve()
    renderNewTask()
    await ready()

    fireEvent.click(screen.getByRole('button', { name: 'Start task' }))
    await waitFor(() => expect(postedRun()).toBeTruthy())

    expect(postedRun()).toMatchObject({
      task: 'Keep the manual path',
      workflow: 'quick-task',
      model: 'sonnet',
      taskMetadata: {
        schemaVersion: 1,
        strategy: 'manual',
        acceptanceCriteria: ['manual path unchanged'],
        manualRunner: 'claude',
        manualModel: 'sonnet',
      },
    })
    // Manual create must not preflight the simulator.
    expect(requests.some((r) => r.url.endsWith('/routing/simulate'))).toBe(false)
  })

  it('shows an admission error when an explicit routing preview is blocked', async () => {
    setViewport(1280)
    serve({ simulate: blockedSimulation })
    writeDraft({
      ...readDraft(),
      text: 'This should not start',
      routingMode: 'auto',
      routingStrategy: 'balanced',
    })
    renderNewTask()
    await ready()

    fireEvent.click(screen.getByRole('button', { name: /simulate/i }))

    await waitFor(() => {
      const alert = screen.getByRole('alert')
      expect(alert.getAttribute('data-slot')).toBe('routing-admission-error')
      expect(alert.textContent).toMatch(/cannot admit|NO_ELIGIBLE_AGENT/i)
    })
    expect(postedRun()).toBeUndefined()
    // Draft restored — nothing typed is lost to a blocked admission.
    expect(textarea().value).toBe('This should not start')
  })

  it('the agent list offers Auto; a manual model pick takes the task back out of routing', async () => {
    setViewport(1280)
    serve()
    renderNewTask()
    await ready()
    fireEvent.change(textarea(), { target: { value: 'Let routing decide' } })

    const runnerPill = document.querySelector('[data-slot="runner-pill"]') as HTMLElement
    fireEvent.pointerDown(runnerPill)
    fireEvent.click(await screen.findByRole('menuitemradio', { name: /Auto/ }))
    await waitFor(() => expect(readDraft().routingMode).toBe('auto'))
    expect(document.querySelector('[data-slot="model-pill"]')?.textContent).toBe('Auto')

    // A concrete model is an explicit manual choice: routing must not override it.
    fireEvent.pointerDown(document.querySelector('[data-slot="model-pill"]') as HTMLElement)
    fireEvent.click(await screen.findByRole('menuitemradio', { name: /sonnet/ }))
    await waitFor(() => expect(readDraft()).toMatchObject({ routingMode: 'manual', model: 'sonnet' }))
  })

  it('the Options Routing pill can switch Auto/Manual on a live form', async () => {
    setViewport(390)
    serve()
    renderNewTask()
    await ready()
    fireEvent.change(textarea(), { target: { value: 'Toggle routing mode' } })

    await openOptions()
    const panel = document.querySelector('[data-slot="composer-options"]') as HTMLElement
    const modePill = () => panel.querySelector('[data-slot="routing-mode-pill"]') as HTMLElement
    expect(modePill()).not.toBeNull()
    fireEvent.pointerDown(modePill())
    fireEvent.click(await screen.findByRole('menuitemradio', { name: /Auto/ }))
    await waitFor(() => expect(readDraft().routingMode).toBe('auto'))
    expect(panel.querySelector('[data-slot="routing-strategy-pill"]')).not.toBeNull()

    fireEvent.pointerDown(modePill())
    fireEvent.click(await screen.findByRole('menuitemradio', { name: /Manual/ }))
    await waitFor(() => expect(readDraft().routingMode).toBe('manual'))
  })
})
