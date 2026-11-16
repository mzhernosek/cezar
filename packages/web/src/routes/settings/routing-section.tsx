import { useQueryClient } from '@tanstack/react-query'
import { RouteIcon } from 'lucide-react'
import * as React from 'react'

import { putRoutingPolicies } from '@/api/client'
import { queryKeys, useRoutingPolicies } from '@/api/queries'
import { useT } from '@/components/locale-provider'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select'
import { Switch } from '@/components/ui/switch'
import { toast } from '@/components/ui/toaster'
import type { RoutingAutoStrategy, RoutingPoliciesResponse, RoutingPolicyConfig } from '@open-mercato/cezar-api-client'
import { RoutingSimulator } from '../routing-simulator'
import { CardNote, FormRow, isCommitKey, SettingsCard, useSavedFlash } from './form-row'

/**
 * Settings → Routing (UX-601): enable, default strategy, concurrency caps, embedded simulator.
 *
 * Project-scoped: the page edits the project's `routing` layer and can also set the global
 * defaults that projects inherit. Env (`CEZ_ROUTING`) is read-only — the hard switch lives
 * outside the cockpit by design.
 *
 * Save-on-change (FormRow grammar); failures toast danger and never flash "Saved".
 */

const STRATEGIES: RoutingAutoStrategy[] = ['economy', 'balanced', 'quality', 'custom']

function concurrencyText(map: Record<string, number> | undefined): string {
  if (!map) return ''
  return Object.entries(map)
    .map(([key, value]) => `${key}=${value}`)
    .join('\n')
}

function parseConcurrency(text: string): Record<string, number> | undefined {
  const trimmed = text.trim()
  if (!trimmed) return undefined
  const out: Record<string, number> = {}
  for (const line of trimmed.split('\n')) {
    const row = line.trim()
    if (!row) continue
    const match = /^([^:=\s]+)\s*[=:]\s*(\d+)\s*$/.exec(row)
    if (!match) throw new Error(`Invalid concurrency line: ${row}`)
    const value = Number(match[2])
    if (!Number.isInteger(value) || value < 1 || value > 1000) {
      throw new Error(`Concurrency for ${match[1]} must be an integer 1–1000`)
    }
    out[match[1]!] = value
  }
  return Object.keys(out).length > 0 ? out : undefined
}

function layerPatch(
  current: RoutingPolicyConfig | undefined,
  patch: Partial<RoutingPolicyConfig>,
): RoutingPolicyConfig {
  return {
    ...(current ?? {}),
    ...patch,
  }
}

export function RoutingSection() {
  const t = useT()
  const queryClient = useQueryClient()
  const policies = useRoutingPolicies()
  const [projectSaved, flashProject] = useSavedFlash()
  const [globalSaved, flashGlobal] = useSavedFlash()
  const [concurrencyDraft, setConcurrencyDraft] = React.useState('')
  const [globalConcurrencyDraft, setGlobalConcurrencyDraft] = React.useState('')

  const data = policies.data
  React.useEffect(() => {
    if (!data) return
    setConcurrencyDraft(concurrencyText(data.project?.concurrency))
    setGlobalConcurrencyDraft(concurrencyText(data.global?.concurrency))
  }, [data])

  const saveProject = React.useCallback(
    (next: RoutingPolicyConfig | null) => {
      putRoutingPolicies({ project: next })
        .then((merged) => {
          queryClient.setQueryData(queryKeys.routing.policies(), merged)
          flashProject()
        })
        .catch((error: unknown) => {
          toast(error instanceof Error ? error.message : String(error), { tone: 'danger' })
          void queryClient.invalidateQueries({ queryKey: queryKeys.routing.policies() })
        })
    },
    [flashProject, queryClient],
  )

  const saveGlobal = React.useCallback(
    (next: RoutingPolicyConfig | null) => {
      putRoutingPolicies({ global: next })
        .then((merged) => {
          queryClient.setQueryData(queryKeys.routing.policies(), merged)
          flashGlobal()
        })
        .catch((error: unknown) => {
          toast(error instanceof Error ? error.message : String(error), { tone: 'danger' })
          void queryClient.invalidateQueries({ queryKey: queryKeys.routing.policies() })
        })
    },
    [flashGlobal, queryClient],
  )

  if (policies.isLoading) {
    return (
      <p data-slot="routing-settings-loading" className="text-label text-muted-foreground" role="status">
        {t('common.loading')}
      </p>
    )
  }

  if (policies.isError || !data) {
    return (
      <p data-slot="routing-settings-error" className="text-label text-danger" role="alert">
        {t('common.error')}
      </p>
    )
  }

  const envOff = data.env.CEZ_ROUTING === '0'
  const envOn = data.env.CEZ_ROUTING === '1'
  const projectEnabled = data.project?.enabled === true
  const globalEnabled = data.global?.enabled === true
  const projectStrategy = (data.project?.strategy && data.project.strategy !== 'manual'
    ? data.project.strategy
    : 'balanced') as RoutingAutoStrategy
  const globalStrategy = (data.global?.strategy && data.global.strategy !== 'manual'
    ? data.global.strategy
    : 'balanced') as RoutingAutoStrategy

  return (
    <div data-slot="routing-section" className="flex w-full flex-col gap-5">
      <SettingsCard
        id="routing-project"
        title={t('routing.settings.project.title')}
        description={t('routing.settings.project.description')}
        slot="routing-project-card"
      >
        {envOff ? (
          <CardNote slot="routing-env-off" tone="danger">
            {t('routing.settings.env.off')}
          </CardNote>
        ) : null}
        {envOn ? <CardNote slot="routing-env-on">{t('routing.settings.env.on')}</CardNote> : null}

        <FormRow
          htmlFor="routing-project-enabled"
          saved={projectSaved}
          label={t('routing.settings.enabled')}
          description={t('routing.settings.project.enabledHint')}
        >
          <Switch
            id="routing-project-enabled"
            data-slot="routing-project-enabled"
            checked={projectEnabled}
            disabled={envOff}
            onCheckedChange={(next) => {
              if (!next && !data.project) {
                saveProject(null)
                return
              }
              saveProject(layerPatch(data.project, { enabled: next }))
            }}
          />
        </FormRow>

        <FormRow
          htmlFor="routing-project-strategy"
          saved={projectSaved}
          label={t('routing.settings.strategy')}
          description={t('routing.settings.strategyHint')}
        >
          <Select
            value={projectStrategy}
            disabled={envOff}
            onValueChange={(value) => {
              saveProject(layerPatch(data.project, { strategy: value as RoutingAutoStrategy, enabled: data.project?.enabled ?? true }))
            }}
          >
            <SelectTrigger id="routing-project-strategy" data-slot="routing-project-strategy" className="w-40">
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              {STRATEGIES.map((strategy) => (
                <SelectItem key={strategy} value={strategy}>
                  {t(`task.strategy.${strategy}`)}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
        </FormRow>

        <FormRow
          htmlFor="routing-project-concurrency"
          saved={projectSaved}
          stacked
          label={t('routing.settings.concurrency')}
          description={t('routing.settings.concurrencyHint')}
        >
          <textarea
            id="routing-project-concurrency"
            data-slot="routing-project-concurrency"
            className="min-h-20 w-full rounded-md border border-border bg-background px-2 py-1.5 font-mono text-label text-foreground focus-visible:outline-none focus-visible:ring-[3px] focus-visible:ring-ring/50"
            value={concurrencyDraft}
            disabled={envOff}
            aria-label={t('routing.settings.concurrency')}
            onChange={(event) => setConcurrencyDraft(event.target.value)}
            onBlur={() => commitConcurrency(concurrencyDraft, data, 'project', saveProject, setConcurrencyDraft)}
            onKeyDown={(event) => {
              if (isCommitKey(event, true)) {
                event.preventDefault()
                commitConcurrency(concurrencyDraft, data, 'project', saveProject, setConcurrencyDraft)
              }
            }}
          />
        </FormRow>

        <FormRow
          label={t('routing.settings.effective')}
          description={
            data.effective.mode === 'auto'
              ? t('routing.settings.effective.autoHint', { strategy: data.effective.strategy ?? 'balanced' })
              : (data.effective.reason ?? t('routing.settings.effective.offHint'))
          }
        >
          <span data-slot="routing-effective" className="text-label text-muted-foreground">
            {data.effective.mode === 'auto'
              ? t('routing.settings.effective.auto', { strategy: data.effective.strategy ?? 'balanced' })
              : t('routing.settings.effective.off')}
          </span>
        </FormRow>
      </SettingsCard>

      <SettingsCard
        id="routing-global"
        title={t('routing.settings.global.title')}
        description={t('routing.settings.global.description')}
        slot="routing-global-card"
      >
        <FormRow
          htmlFor="routing-global-enabled"
          saved={globalSaved}
          label={t('routing.settings.enabled')}
          description={t('routing.settings.global.enabledHint')}
        >
          <Switch
            id="routing-global-enabled"
            data-slot="routing-global-enabled"
            checked={globalEnabled}
            disabled={envOff}
            onCheckedChange={(next) => {
              if (!next && !data.global) {
                saveGlobal(null)
                return
              }
              saveGlobal(layerPatch(data.global, { enabled: next }))
            }}
          />
        </FormRow>

        <FormRow
          htmlFor="routing-global-strategy"
          saved={globalSaved}
          label={t('routing.settings.strategy')}
          description={t('routing.settings.strategyHint')}
        >
          <Select
            value={globalStrategy}
            disabled={envOff}
            onValueChange={(value) => {
              saveGlobal(layerPatch(data.global, { strategy: value as RoutingAutoStrategy, enabled: data.global?.enabled ?? true }))
            }}
          >
            <SelectTrigger id="routing-global-strategy" data-slot="routing-global-strategy" className="w-40">
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              {STRATEGIES.map((strategy) => (
                <SelectItem key={strategy} value={strategy}>
                  {t(`task.strategy.${strategy}`)}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
        </FormRow>

        <FormRow
          htmlFor="routing-global-concurrency"
          saved={globalSaved}
          stacked
          label={t('routing.settings.concurrency')}
          description={t('routing.settings.concurrencyHint')}
        >
          <textarea
            id="routing-global-concurrency"
            data-slot="routing-global-concurrency"
            className="min-h-20 w-full rounded-md border border-border bg-background px-2 py-1.5 font-mono text-label text-foreground focus-visible:outline-none focus-visible:ring-[3px] focus-visible:ring-ring/50"
            value={globalConcurrencyDraft}
            disabled={envOff}
            aria-label={t('routing.settings.concurrency')}
            onChange={(event) => setGlobalConcurrencyDraft(event.target.value)}
            onBlur={() => commitConcurrency(globalConcurrencyDraft, data, 'global', saveGlobal, setGlobalConcurrencyDraft)}
            onKeyDown={(event) => {
              if (isCommitKey(event, true)) {
                event.preventDefault()
                commitConcurrency(globalConcurrencyDraft, data, 'global', saveGlobal, setGlobalConcurrencyDraft)
              }
            }}
          />
        </FormRow>
      </SettingsCard>

      <div data-slot="routing-settings-simulator">
        <p className="mb-1 flex items-center gap-2 text-ui font-semibold text-foreground">
          <RouteIcon aria-hidden="true" className="size-4 text-muted-foreground" />
          {t('routing.settings.simulator.title')}
        </p>
        <RoutingSimulator task="Review the pull request and summarize the risk." />
      </div>

      <p data-slot="routing-notifications-hint" className="text-meta text-muted-foreground">
        {t('routing.settings.notificationsHint')}
      </p>
    </div>
  )
}

function commitConcurrency(
  draft: string,
  data: RoutingPoliciesResponse,
  scope: 'project' | 'global',
  save: (next: RoutingPolicyConfig | null) => void,
  revert: (text: string) => void,
) {
  try {
    const concurrency = parseConcurrency(draft)
    const current = scope === 'project' ? data.project : data.global
    const same = concurrencyText(current?.concurrency) === concurrencyText(concurrency)
    if (same) return
    if (!concurrency && !current) {
      save(null)
      return
    }
    const next = layerPatch(current, { concurrency })
    if (concurrency === undefined) delete next.concurrency
    else next.concurrency = concurrency
    if (next.enabled === undefined && next.strategy === undefined && next.concurrency === undefined) {
      save(null)
      return
    }
    save(next)
  } catch (error) {
    toast(error instanceof Error ? error.message : String(error), { tone: 'danger' })
    revert(concurrencyText(scope === 'project' ? data.project?.concurrency : data.global?.concurrency))
  }
}
