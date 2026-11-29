import { useQueryClient } from '@tanstack/react-query'
import { RouteIcon } from 'lucide-react'
import * as React from 'react'

import { putRoutingPolicies } from '@/api/client'
import { queryKeys, useHealth, useProviderStatus, useRoutingModels, useRoutingPolicies } from '@/api/queries'
import { useT } from '@/components/locale-provider'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select'
import { Switch } from '@/components/ui/switch'
import { toast } from '@/components/ui/toaster'
import type {
  RoutingAutoStrategy,
  RoutingBudgets,
  RoutingPoliciesResponse,
  RoutingPolicyConfig,
  Runner,
} from '@open-mercato/cezar-api-client'
import { RoutingSimulator } from '../routing-simulator'
import { AGENT_DESCRIPTORS } from './agent-descriptors'
import { CardNote, FormRow, isCommitKey, SettingsCard, useSavedFlash } from './form-row'

/**
 * Settings → Routing: choose the routing agent and model, strategy, concurrency
 * caps and spend ceilings. The preview calls the routing model on demand.
 *
 * Project-scoped: the page edits the project's `routing` layer and can also set the global
 * defaults that projects inherit. Env (`CEZ_ROUTING`, `CEZ_ROUTING_LEARNED`) is read-only —
 * the hard switches live outside the cockpit by design.
 *
 * Save-on-change (FormRow grammar); failures toast danger and never flash "Saved".
 */

const STRATEGIES: RoutingAutoStrategy[] = ['economy', 'balanced', 'quality', 'custom']

type BudgetDraft = {
  taskSoft: string
  taskHard: string
  accountSoft: string
  accountHard: string
  projectSoft: string
  projectHard: string
}

const EMPTY_BUDGET_DRAFT: BudgetDraft = {
  taskSoft: '',
  taskHard: '',
  accountSoft: '',
  accountHard: '',
  projectSoft: '',
  projectHard: '',
}

function budgetDraftFrom(budgets: RoutingBudgets | undefined): BudgetDraft {
  return {
    taskSoft: budgets?.taskUsd?.soft?.toString() ?? '',
    taskHard: budgets?.taskUsd?.hard?.toString() ?? '',
    accountSoft: budgets?.accountUsd?.soft?.toString() ?? '',
    accountHard: budgets?.accountUsd?.hard?.toString() ?? '',
    projectSoft: budgets?.projectUsd?.soft?.toString() ?? '',
    projectHard: budgets?.projectUsd?.hard?.toString() ?? '',
  }
}

function parsePositiveUsd(raw: string, label: string): number | undefined {
  const trimmed = raw.trim()
  if (!trimmed) return undefined
  const value = Number(trimmed)
  if (!Number.isFinite(value) || value <= 0 || value > 100_000) {
    throw new Error(`${label} must be a number between 0 and 100000`)
  }
  return value
}

function parseBudgets(draft: BudgetDraft, paidOverage: boolean | undefined): RoutingBudgets | undefined {
  const taskSoft = parsePositiveUsd(draft.taskSoft, 'Task soft')
  const taskHard = parsePositiveUsd(draft.taskHard, 'Task hard')
  const accountSoft = parsePositiveUsd(draft.accountSoft, 'Account soft')
  const accountHard = parsePositiveUsd(draft.accountHard, 'Account hard')
  const projectSoft = parsePositiveUsd(draft.projectSoft, 'Project soft')
  const projectHard = parsePositiveUsd(draft.projectHard, 'Project hard')
  if (
    taskSoft !== undefined &&
    taskHard !== undefined &&
    taskSoft > taskHard
  ) {
    throw new Error('Task soft must be ≤ task hard')
  }
  if (
    accountSoft !== undefined &&
    accountHard !== undefined &&
    accountSoft > accountHard
  ) {
    throw new Error('Account soft must be ≤ account hard')
  }
  if (
    projectSoft !== undefined &&
    projectHard !== undefined &&
    projectSoft > projectHard
  ) {
    throw new Error('Project soft must be ≤ project hard')
  }
  const taskUsd =
    taskSoft !== undefined || taskHard !== undefined
      ? { ...(taskSoft !== undefined ? { soft: taskSoft } : {}), ...(taskHard !== undefined ? { hard: taskHard } : {}) }
      : undefined
  const accountUsd =
    accountSoft !== undefined || accountHard !== undefined
      ? {
          ...(accountSoft !== undefined ? { soft: accountSoft } : {}),
          ...(accountHard !== undefined ? { hard: accountHard } : {}),
        }
      : undefined
  const projectUsd =
    projectSoft !== undefined || projectHard !== undefined
      ? {
          ...(projectSoft !== undefined ? { soft: projectSoft } : {}),
          ...(projectHard !== undefined ? { hard: projectHard } : {}),
        }
      : undefined
  if (!taskUsd && !accountUsd && !projectUsd && paidOverage !== true) return undefined
  return {
    ...(taskUsd ? { taskUsd } : {}),
    ...(accountUsd ? { accountUsd } : {}),
    ...(projectUsd ? { projectUsd } : {}),
    // Persist an explicit true only — absent/false both mean overage stays off (ROUTE-209).
    ...(paidOverage === true ? { paidOverage: true } : {}),
  }
}

function budgetsEqual(a: RoutingBudgets | undefined, b: RoutingBudgets | undefined): boolean {
  return JSON.stringify(a ?? null) === JSON.stringify(b ?? null)
}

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
  const [budgetDraft, setBudgetDraft] = React.useState<BudgetDraft>(EMPTY_BUDGET_DRAFT)
  const [globalBudgetDraft, setGlobalBudgetDraft] = React.useState<BudgetDraft>(EMPTY_BUDGET_DRAFT)

  const data = policies.data
  React.useEffect(() => {
    if (!data) return
    setConcurrencyDraft(concurrencyText(data.project?.concurrency))
    setGlobalConcurrencyDraft(concurrencyText(data.global?.concurrency))
    setBudgetDraft(budgetDraftFrom(data.project?.budgets))
    setGlobalBudgetDraft(budgetDraftFrom(data.global?.budgets))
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

        <RouterAgentFields scope="project" config={data.project} save={saveProject} disabled={envOff} />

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

        <BudgetFields
          scope="project"
          draft={budgetDraft}
          setDraft={setBudgetDraft}
          saved={projectSaved}
          disabled={envOff}
          paidOverage={data.project?.budgets?.paidOverage === true}
          data={data}
          save={saveProject}
          t={t}
        />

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
        <RouterAgentFields scope="global" config={data.global} save={saveGlobal} disabled={envOff} />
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

        <BudgetFields
          scope="global"
          draft={globalBudgetDraft}
          setDraft={setGlobalBudgetDraft}
          saved={globalSaved}
          disabled={envOff}
          paidOverage={data.global?.budgets?.paidOverage === true}
          data={data}
          save={saveGlobal}
          t={t}
        />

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

function RouterAgentFields({ scope, config, save, disabled }: {
  scope: 'project' | 'global'
  config: RoutingPolicyConfig | undefined
  save: (next: RoutingPolicyConfig | null) => void
  disabled: boolean
}) {
  const t = useT()
  const health = useHealth()
  const providers = useProviderStatus()
  const runner = config?.router?.runner
  const models = useRoutingModels(runner ?? 'claude', runner !== undefined)
  const available = health.data
    ? AGENT_DESCRIPTORS.filter((agent) => health.data.checks.some((check) => check.name === agent.id && check.available) && providers.data?.providers.find((provider) => provider.provider === agent.id)?.enabled !== false).map((agent) => agent.id)
    : []
  // Keep a saved selection visible if its CLI disappears after it was configured.
  const runners = runner && !available.includes(runner) ? [...available, runner] : available
  const options = models.data?.models ?? []
  const model = config?.router?.model
  return (
    <>
      <FormRow htmlFor={`routing-${scope}-router`} label={t('routing.settings.router')} description={t('routing.settings.routerHint')}>
        <select
          id={`routing-${scope}-router`}
          data-slot={`routing-${scope}-router`}
          className="rounded-md border border-border bg-background px-2 py-1.5 text-label"
          value={runner ?? ''}
          disabled={disabled || health.isLoading}
          onChange={(event) => {
            const value = event.target.value as Runner | ''
            const next = { ...(config ?? {}) }
            if (value) next.router = { runner: value }
            else delete next.router
            save(next)
          }}
        >
          <option value="">{t('routing.settings.routerDefault')}</option>
          {runners.map((id) => <option key={id} value={id}>{AGENT_DESCRIPTORS.find((agent) => agent.id === id)?.label ?? id}</option>)}
        </select>
      </FormRow>
      {runner ? (
        <FormRow htmlFor={`routing-${scope}-router-model`} label={t('routing.settings.routerModel')} description={t('routing.settings.routerModelHint')}>
          <select
            id={`routing-${scope}-router-model`}
            data-slot={`routing-${scope}-router-model`}
            className="max-w-72 rounded-md border border-border bg-background px-2 py-1.5 text-label"
            value={model ?? ''}
            disabled={disabled || models.isFetching}
            onChange={(event) => save(layerPatch(config, { router: { runner, ...(event.target.value ? { model: event.target.value } : {}) } }))}
          >
            <option value="">{t('routing.settings.routerModelDefault')}</option>
            {model && !options.some((option) => option.id === model) ? <option value={model}>{model}</option> : null}
            {options.map((option) => <option key={option.id} value={option.id}>{option.label || option.id}</option>)}
          </select>
        </FormRow>
      ) : null}
    </>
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
    if (
      next.enabled === undefined &&
      next.strategy === undefined &&
      next.concurrency === undefined &&
      next.budgets === undefined
    ) {
      save(null)
      return
    }
    save(next)
  } catch (error) {
    toast(error instanceof Error ? error.message : String(error), { tone: 'danger' })
    revert(concurrencyText(scope === 'project' ? data.project?.concurrency : data.global?.concurrency))
  }
}

function commitBudgets(
  draft: BudgetDraft,
  paidOverage: boolean,
  data: RoutingPoliciesResponse,
  scope: 'project' | 'global',
  save: (next: RoutingPolicyConfig | null) => void,
  revert: (draft: BudgetDraft) => void,
) {
  try {
    const budgets = parseBudgets(draft, paidOverage ? true : undefined)
    const current = scope === 'project' ? data.project : data.global
    if (budgetsEqual(current?.budgets, budgets)) return
    if (!budgets && !current) {
      save(null)
      return
    }
    const next = layerPatch(current, { budgets })
    if (budgets === undefined) delete next.budgets
    else next.budgets = budgets
    if (
      next.enabled === undefined &&
      next.strategy === undefined &&
      next.concurrency === undefined &&
      next.budgets === undefined
    ) {
      save(null)
      return
    }
    save(next)
  } catch (error) {
    toast(error instanceof Error ? error.message : String(error), { tone: 'danger' })
    revert(budgetDraftFrom(scope === 'project' ? data.project?.budgets : data.global?.budgets))
  }
}

function BudgetFields(props: {
  scope: 'project' | 'global'
  draft: BudgetDraft
  setDraft: (draft: BudgetDraft) => void
  saved: boolean
  disabled: boolean
  paidOverage: boolean
  data: RoutingPoliciesResponse
  save: (next: RoutingPolicyConfig | null) => void
  t: (key: string, vars?: Record<string, string | number>) => string
}) {
  const { scope, draft, setDraft, saved, disabled, paidOverage, data, save, t } = props
  const prefix = `routing-${scope}`
  const fields: Array<{ key: keyof BudgetDraft; label: string }> = [
    { key: 'taskSoft', label: t('routing.settings.budgets.taskSoft') },
    { key: 'taskHard', label: t('routing.settings.budgets.taskHard') },
    { key: 'accountSoft', label: t('routing.settings.budgets.accountSoft') },
    { key: 'accountHard', label: t('routing.settings.budgets.accountHard') },
    { key: 'projectSoft', label: t('routing.settings.budgets.projectSoft') },
    { key: 'projectHard', label: t('routing.settings.budgets.projectHard') },
  ]
  return (
    <>
      <FormRow
        saved={saved}
        stacked
        label={t('routing.settings.budgets')}
        description={t('routing.settings.budgetsHint')}
      >
        <div
          data-slot={`${prefix}-budgets`}
          className="grid w-full grid-cols-2 gap-2 sm:grid-cols-3"
        >
          {fields.map(({ key, label }) => (
            <label key={key} className="flex flex-col gap-1 text-meta text-muted-foreground">
              <span>{label}</span>
              {/* USD ceilings are decimals — text + inputMode, not IntegerStepper / type=number. */}
              <input
                id={`${prefix}-${key}`}
                data-slot={`${prefix}-${key}`}
                type="text"
                inputMode="decimal"
                disabled={disabled}
                className="w-full rounded-md border border-border bg-background px-2 py-1.5 font-mono text-label text-foreground focus-visible:outline-none focus-visible:ring-[3px] focus-visible:ring-ring/50"
                value={draft[key]}
                aria-label={label}
                onChange={(event) => setDraft({ ...draft, [key]: event.target.value })}
                onBlur={() => commitBudgets(draft, paidOverage, data, scope, save, setDraft)}
                onKeyDown={(event) => {
                  if (isCommitKey(event, false)) {
                    event.preventDefault()
                    commitBudgets(draft, paidOverage, data, scope, save, setDraft)
                  }
                }}
              />
            </label>
          ))}
        </div>
      </FormRow>
      <FormRow
        htmlFor={`${prefix}-paid-overage`}
        saved={saved}
        label={t('routing.settings.paidOverage')}
        description={t('routing.settings.paidOverageHint')}
      >
        <Switch
          id={`${prefix}-paid-overage`}
          data-slot={`${prefix}-paid-overage`}
          checked={paidOverage}
          disabled={disabled}
          onCheckedChange={(next) => {
            commitBudgets(draft, next, data, scope, save, setDraft)
          }}
        />
      </FormRow>
    </>
  )
}
