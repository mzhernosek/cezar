import { render, screen } from '@testing-library/react'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { describe, expect, it, vi } from 'vitest'
import { UsageRoute, usageWindowLabel } from './usage'
import type { UsageWindow } from '@open-mercato/cezar-api-client'

vi.mock('@/api/queries', () => ({
  useHealth: () => ({ data: { checks: [{ name: 'codex', available: true }, { name: 'claude', available: false }, { name: 'opencode', available: true }, { name: 'cursor', available: true }] } }),
  useAgentProfiles: () => ({ data: { editable: true, profiles: [
    { id: 'default', provider: 'codex', label: 'Default', isDefault: true },
    { id: 'default', provider: 'claude', label: 'Hidden', isDefault: true },
    { id: 'default', provider: 'opencode', label: 'Local', isDefault: true },
    { id: 'default', provider: 'cursor', label: 'Default', isDefault: true },
  ] } }),
}))
vi.mock('@/routes/settings/accounts-section', () => ({ PROVIDER_LABEL: { codex: 'Codex', claude: 'Claude Code', opencode: 'OpenCode' } }))
vi.mock('@/api/client', () => ({ getAgentAccountUsage: vi.fn(async (id: string) => ({
  observedAt: Date.now() - 600_000,
  ...(id === 'default:opencode' ? { providers: [
    { id: 'opencode-go', label: 'OpenCode Go', windows: [{ id: 'weekly', kind: 'weekly', models: [], resetsAt: Date.now() + 3600_000, usedPercent: 55, observedAt: Date.now() }], totals: { inputTokens: 1234, outputTokens: 40, recordedMessages: 2, unmeteredMessages: 1 } },
    { id: 'custom', label: 'Custom provider', windows: [], reason: 'Quota unavailable for this provider.' },
  ] } : {}),
  ...(id === 'default:cursor' ? { label: 'Grok', reason: 'Grok is using an API key.' } : {}),
  windows: id === 'default:codex' ? [{ id: 'primary', kind: 'five-hour', models: [], resetsAt: Date.now() + 3600_000, usedPercent: 42, observedAt: Date.now() - 600_000 }] : [],
})) }))

describe('UsageRoute', () => {
  it('shows installed agents, account limits and honest unavailable states', async () => {
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } })
    render(<QueryClientProvider client={client}><UsageRoute /></QueryClientProvider>)
    expect(await screen.findByText('42% used')).toBeTruthy()
    expect(screen.queryByRole('button', { name: 'Refresh' })).toBeNull()
    const query = client.getQueryCache().find({ queryKey: ['workspace', 'agent-account-usage', 'default:codex'] })
    expect((query?.options as { refetchInterval?: number }).refetchInterval).toBe(3_000)
    expect(screen.getByRole('progressbar', { name: '5-hour limit usage' }).getAttribute('value')).toBe('42')
    expect(screen.getByText(/Last known reading/)).toBeTruthy()
    expect(await screen.findByRole('region', { name: 'OpenCode Go' })).toBeTruthy()
    expect(screen.getByText('55% used')).toBeTruthy()
    expect(screen.queryByRole('region', { name: 'Custom provider' })).toBeNull()
    expect(screen.getByText(/Values are partial/)).toBeTruthy()
    expect(screen.getByRole('heading', { name: 'Grok' })).toBeTruthy()
    expect(screen.getByText('Grok is using an API key.')).toBeTruthy()
    expect(screen.queryByRole('heading', { name: 'Cursor' })).toBeNull()
    expect(screen.queryByText('Claude Code')).toBeNull()
  })
})

it('labels Codex windows by their reported duration, not their shared bucket id', () => {
  const window = { kind: 'primary', limitId: 'codex', durationMinutes: 300 } as UsageWindow
  expect(usageWindowLabel(window)).toBe('5-hour limit')
  expect(usageWindowLabel({ ...window, kind: 'secondary', durationMinutes: 10080 })).toBe('Weekly limit')
  expect(usageWindowLabel({ ...window, durationMinutes: null })).toBe('Primary limit')
})
