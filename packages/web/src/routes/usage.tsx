import { useQuery } from '@tanstack/react-query'
import { agentAccountRouteId, type AgentProfile, type UsageWindow, type LocalAgentUsageTotals } from '@open-mercato/cezar-api-client'
import { getAgentAccountUsage } from '@/api/client'
import { useAgentProfiles, useHealth } from '@/api/queries'
import { PROVIDER_LABELS } from '@/lib/provider-auth-alert'
import { compactTokens } from '@/lib/format'
import { useNow } from '@/lib/use-now'

export function usageWindowLabel(window: UsageWindow): string {
  if (window.kind === 'five-hour' || window.durationMinutes === 300) return '5-hour limit'
  if (window.kind === 'weekly' || window.durationMinutes === 10_080) return 'Weekly limit'
  const period = window.durationMinutes === null ? '' : ` · ${window.durationMinutes} min`
  return `${window.kind === 'primary' ? 'Primary limit' : window.kind === 'secondary' ? 'Secondary limit' : window.limitId ?? 'Other limit'}${period}`
}

export function UsageRoute() {
  const profiles = useAgentProfiles()
  const health = useHealth()
  const installed = profiles.data?.profiles.filter((profile) =>
    health.data?.checks.some((check) => check.name === profile.provider && check.available),
  ) ?? []
  return (
    <div className="mx-auto w-full max-w-5xl space-y-6 p-6">
      <header>
        <h1 className="text-2xl font-semibold">Usage & limits</h1>
        <p className="mt-2 text-sm text-muted-foreground">Locally installed agents and their account allowances. Account limits come from each agent or provider. Local usage history is shown separately where available.</p>
      </header>
      {(profiles.isPending || health.isPending) && <p role="status">Checking installed agents…</p>}
      {(profiles.isError || health.isError) && <p role="alert">Could not load installed agents. </p>}
      {profiles.data && !profiles.data.editable && <p>Local agent usage is unavailable on this host.</p>}
      {profiles.data?.editable && health.data && installed.length === 0 && <p>No locally installed agents found.</p>}
      <div className="grid gap-4 md:grid-cols-2">
        {installed.map((profile) => <AccountUsage key={agentAccountRouteId(profile)} profile={profile} />)}
      </div>
    </div>
  )
}

function AccountUsage({ profile }: { profile: AgentProfile }) {
  const id = agentAccountRouteId(profile)
  const usage = useQuery({ queryKey: ['workspace', 'agent-account-usage', id], queryFn: ({ signal }) => getAgentAccountUsage(id, { signal }), refetchInterval: 3_000, retry: false })
  const now = useNow(30_000)
  const data = usage.data
  return (
    <section className="rounded-xl border bg-card p-5 space-y-4">
      <div>
        <h2 className="font-semibold">{data?.label ?? PROVIDER_LABELS[profile.provider]}</h2>
        <p className="text-sm text-muted-foreground">{profile.label}</p>
      </div>
      {usage.isPending && <p role="status" className="text-sm">Loading usage…</p>}
      {usage.isError && <p role="alert" className="text-sm">{usage.error instanceof Error ? usage.error.message : 'Usage could not be loaded.'}</p>}
      {data?.reason && <p className="text-sm text-muted-foreground">{data.reason}</p>}
      {data && !data.reason && data.windows.length === 0 && !data.providers?.length && <p className="text-sm text-muted-foreground">{profile.provider === 'claude' || profile.provider === 'codex' ? 'No usage readings yet. Run a task with this account to collect available limits.' : 'No account usage data available.'}</p>}
      {data && <UsageWindows windows={data.windows} now={now} />}
      {data?.providers?.filter((provider) => profile.provider !== 'opencode' || provider.id === 'opencode-go').map((provider) => (
        <section key={provider.id} aria-label={provider.label} className="space-y-3 border-t pt-4">
          <h3 className="font-medium text-sm">{provider.label}</h3>
          {provider.reason && <p className="text-xs text-muted-foreground">{provider.reason}</p>}
          <UsageWindows windows={provider.windows} now={now} />
          {provider.totals && <UsageTotals totals={provider.totals} />}
        </section>
      ))}
      {data?.observedAt != null && <p className="text-xs text-muted-foreground">Observed {new Date(data.observedAt).toLocaleString()}</p>}
    </section>
  )
}

function UsageWindows({ windows, now }: { windows: UsageWindow[]; now: number }) {
  return windows.map((window) => {
    const expired = window.resetsAt !== null && window.resetsAt <= now
    const stale = now - window.observedAt > 5 * 60_000
    const percent = window.usedPercent
    return <div key={window.id} className="space-y-2">
      <div className="flex justify-between gap-3 text-sm"><span>{usageWindowLabel(window)}{window.models.length > 0 ? ` · ${window.models.join(', ')}` : ''}</span><span className="font-mono tabular-nums">{expired ? 'Awaiting reading' : percent === null ? 'Unknown' : `${Math.round(percent)}% used`}</span></div>
      {!expired && percent !== null && <progress aria-label={`${usageWindowLabel(window)} usage`} className="h-2 w-full accent-primary" value={Math.min(100, percent)} max={100} />}
      <p className="text-xs text-muted-foreground">{window.resetsAt === null ? 'Reset time unavailable' : `${expired ? 'Reset' : 'Resets'} ${new Date(window.resetsAt).toLocaleString()}`}{stale ? ' · Last known reading' : ''}</p>
    </div>
  })
}

function UsageTotals({ totals }: { totals: LocalAgentUsageTotals }) {
  const fields: Array<[string, string | undefined]> = [
    ['Input tokens', totals.inputTokens === undefined ? undefined : compactTokens(totals.inputTokens)],
    ['Output tokens', totals.outputTokens === undefined ? undefined : compactTokens(totals.outputTokens)],
    ['Cache read', totals.cacheReadTokens === undefined ? undefined : compactTokens(totals.cacheReadTokens)],
    ['Cache write', totals.cacheWriteTokens === undefined ? undefined : compactTokens(totals.cacheWriteTokens)],
    ['Reasoning tokens', totals.reasoningTokens === undefined ? undefined : compactTokens(totals.reasoningTokens)],
    ['Reported cost', totals.costUsd === undefined ? undefined : new Intl.NumberFormat(undefined, { style: 'currency', currency: 'USD', maximumFractionDigits: 4 }).format(totals.costUsd)],
  ]
  return <div className="space-y-2">
    <p className="text-xs text-muted-foreground">Recorded local usage · {totals.recordedMessages.toLocaleString()} metered records</p>
    <dl className="grid grid-cols-2 gap-x-4 gap-y-2 text-sm">
      {fields.filter(([, value]) => value !== undefined).map(([label, value]) => <div key={label}><dt className="text-xs text-muted-foreground">{label}</dt><dd className="font-mono tabular-nums">{value}</dd></div>)}
    </dl>
    {totals.unmeteredMessages > 0 && <p className="text-xs text-muted-foreground">{totals.unmeteredMessages.toLocaleString()} records without full usage. Values are partial.</p>}
    <p className="text-xs text-muted-foreground">Local history only; this is not your account balance or remaining allowance.</p>
  </div>
}
