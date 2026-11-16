import { useMutation } from '@tanstack/react-query'
import { RouteIcon, SparklesIcon, TriangleAlertIcon } from 'lucide-react'
import { useEffect, useState } from 'react'

import { simulateRouting } from '@/api/client'
import type {
  RoutingAutoStrategy,
  RoutingRiskClass,
  RoutingSimulateRequest,
  RoutingSimulation,
  Runner,
} from '@open-mercato/cezar-api-client'
import { useT } from '@/components/locale-provider'
import { Button } from '@/components/ui/button'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select'
import { cn } from '@/lib/utils'
import { ROUTING_AUTO_STRATEGIES, type TaskRoutingMode } from './new-task-routing'

/**
 * The routing simulator (ROUTE-205): "what would routing do with this task?" — asked before
 * the task runs, and answered without anything running.
 *
 * It is a PREVIEW, so it says so: the server starts no run, no agent and no git operation, and
 * the answer carries the router's own reasons (the same ones the decision journal keeps). A
 * disabled routing policy is not an error — it is the honest answer "today's backend choice
 * stands", and it is shown as such.
 *
 * Copy goes through OPS-802 keys (`routing.preview.*`); the router's own `reasons` stay as the
 * server wrote them so the preview and the decision journal cannot diverge.
 *
 * TASK-102 wires the composer's Auto/Manual choices in as controlled props so the preview asks
 * the same question the create body will. When those props are absent the card keeps its own
 * local strategy picker (ROUTE-205 standalone behavior).
 */

const LOCAL_STRATEGIES = ['economy', 'balanced', 'quality'] as const

/** The one line that says WHAT this is, so nobody reads the answer as a running task. */
function SimulationHeadline({ simulation }: { simulation: RoutingSimulation }) {
  const t = useT()
  if (simulation.status === 'blocked') {
    return (
      <p data-slot="routing-simulator-blocked" className="flex items-start gap-2 text-ui text-foreground">
        <TriangleAlertIcon aria-hidden="true" className="mt-0.5 size-4 shrink-0 text-danger" />
        <span>
          <strong className="font-semibold">{t('routing.preview.blocked.title')}</strong>{' '}
          {simulation.decision?.reasons[0] ?? t('routing.preview.blocked.fallback')}
        </span>
      </p>
    )
  }
  if (simulation.status === 'passthrough') {
    return (
      <p data-slot="routing-simulator-passthrough" className="text-ui text-foreground">
        <strong className="font-semibold">{t('routing.preview.passthrough.title')}</strong>{' '}
        {simulation.reason ?? t('routing.preview.passthrough.fallback')}
      </p>
    )
  }
  const choice = simulation.decision?.choice
  return (
    <p data-slot="routing-simulator-choice" className="text-ui text-foreground">
      {t('routing.preview.choice', {
        backend: choice?.backend ?? t('routing.preview.choice.agentFallback'),
        model: choice?.model ? ` (${choice.model})` : '',
        strategy: simulation.strategy ?? '',
        risk: simulation.classification.riskClass,
      })}
    </p>
  )
}

/**
 * The reasons, as the router wrote them. They are the SAME strings the decision journal keeps,
 * so the preview and the history cannot tell different stories.
 */
function SimulationReasons({ simulation }: { simulation: RoutingSimulation }) {
  const reasons = simulation.decision?.reasons ?? []
  if (reasons.length === 0) return null
  return (
    <ul data-slot="routing-simulator-reasons" className="m-0 list-none space-y-1 p-0 text-label text-muted-foreground">
      {reasons.map((reason) => (
        <li key={reason}>{reason}</li>
      ))}
    </ul>
  )
}

/** The field the answer was made over — including the backends that were ruled out, and why. */
function SimulationCandidates({ simulation }: { simulation: RoutingSimulation }) {
  const t = useT()
  const excluded = simulation.decision?.excluded ?? []
  if (simulation.candidates.length === 0) return null
  return (
    <details data-slot="routing-simulator-candidates" className="text-label text-muted-foreground">
      <summary className="cursor-pointer">
        {t('routing.preview.candidates.summary', {
          count: simulation.candidates.length,
          excluded:
            excluded.length > 0
              ? t('routing.preview.candidates.excluded', { count: excluded.length })
              : '',
        })}
      </summary>
      <ul className="m-0 mt-2 list-none space-y-1 p-0">
        {simulation.candidates.map((candidate) => (
          <li key={candidate.backend}>
            <span className="font-medium text-foreground">{candidate.backend}</span>
            {candidate.available ? (
              <span>
                {t('routing.preview.candidates.available', {
                  version: candidate.version ? ` (${candidate.version})` : '',
                })}
              </span>
            ) : (
              <span>
                {t('routing.preview.candidates.unavailable', {
                  hint: candidate.hint ?? t('routing.preview.candidates.hintFallback'),
                })}
              </span>
            )}
            {candidate.quota ? (
              <span>
                {t('routing.preview.candidates.quota', {
                  state: candidate.quota.state,
                  source: candidate.quota.source,
                })}
              </span>
            ) : null}
          </li>
        ))}
      </ul>
    </details>
  )
}

export interface RoutingSimulatorProps {
  task: string
  /** TASK-102 — composer's routing mode. Absent → local strategy picker (ROUTE-205). */
  routingMode?: TaskRoutingMode | null
  strategy?: RoutingAutoStrategy | null
  riskOverride?: RoutingRiskClass | null
  manualRunner?: Runner
  manualModel?: string
  /** Fired when a simulation answer carries an admission block / policy error (TASK-102). */
  onAdmissionMessage?: (message: string | null) => void
}

/**
 * The simulator card. `task` is the text being composed — the composer owns it, and this only
 * reads it, so the preview can never disagree with what would be submitted.
 */
export function RoutingSimulator({
  task,
  routingMode = null,
  strategy: controlledStrategy = null,
  riskOverride = null,
  manualRunner,
  manualModel,
  onAdmissionMessage,
}: RoutingSimulatorProps) {
  const t = useT()
  const controlled = routingMode !== null && routingMode !== undefined
  const [localStrategy, setLocalStrategy] = useState<(typeof LOCAL_STRATEGIES)[number]>('balanced')
  const mutation = useMutation({
    mutationFn: (input: RoutingSimulateRequest) => simulateRouting(input),
  })

  const trimmed = task.trim()
  const simulation = mutation.data
  const effectiveStrategy: RoutingAutoStrategy =
    controlled && routingMode === 'auto'
      ? (controlledStrategy ?? 'balanced')
      : localStrategy

  useEffect(() => {
    if (!onAdmissionMessage) return
    if (mutation.isError) {
      onAdmissionMessage(
        t('routing.preview.error', {
          detail:
            mutation.error instanceof Error
              ? mutation.error.message
              : t('routing.preview.errorFallback'),
        }),
      )
      return
    }
    if (!simulation) {
      onAdmissionMessage(null)
      return
    }
    if (simulation.status === 'blocked') {
      onAdmissionMessage(
        t('routing.admission.blocked', {
          detail: simulation.decision?.reasons[0] ?? t('routing.admission.blockedFallback'),
        }),
      )
      return
    }
    if (simulation.mode === 'error') {
      onAdmissionMessage(
        t('routing.admission.error', {
          detail: simulation.reason ?? t('routing.admission.errorFallback'),
        }),
      )
      return
    }
    onAdmissionMessage(null)
  }, [mutation.isError, mutation.error, simulation, onAdmissionMessage, t])

  const requestBody = (): RoutingSimulateRequest => {
    if (controlled && routingMode === 'manual') {
      return {
        task: trimmed,
        ...(riskOverride ? { riskOverride } : {}),
        ...(manualRunner ? { manualRunner } : {}),
        ...(manualModel ? { manualModel } : {}),
      }
    }
    return {
      task: trimmed,
      strategy: effectiveStrategy,
      ...(riskOverride ? { riskOverride } : {}),
    }
  }

  return (
    <section
      data-slot="routing-simulator"
      aria-label={t('routing.preview.ariaLabel')}
      className={cn('mt-4 rounded-lg border border-border bg-card px-4 py-3 text-ui')}
    >
      <div className="flex flex-wrap items-center justify-between gap-2">
        <p className="flex items-center gap-2 font-medium text-foreground">
          <RouteIcon aria-hidden="true" className="size-4 shrink-0 text-muted-foreground" />
          {t('routing.preview.title')}
        </p>
        <div className="flex items-center gap-2">
          {/* Local strategy picker only when the composer is not driving the choice. */}
          {!controlled && simulation ? (
            <Select value={localStrategy} onValueChange={(value) => setLocalStrategy(value as (typeof LOCAL_STRATEGIES)[number])}>
              <SelectTrigger aria-label={t('routing.preview.strategy')} className="h-8 w-32 text-label">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                {LOCAL_STRATEGIES.map((value) => (
                  <SelectItem key={value} value={value}>
                    {t(`task.strategy.${value}`)}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          ) : null}
          {controlled && routingMode === 'auto' ? (
            <span data-slot="routing-simulator-strategy" className="text-label text-muted-foreground">
              {t(`task.strategy.${effectiveStrategy}`)}
            </span>
          ) : null}
          <Button
            type="button"
            variant="outline"
            size="sm"
            disabled={trimmed.length === 0 || mutation.isPending}
            onClick={() => mutation.mutate(requestBody())}
          >
            <SparklesIcon aria-hidden="true" />
            {mutation.isPending ? t('routing.preview.simulating') : t('routing.preview.simulate')}
          </Button>
        </div>
      </div>

      <p className="mt-1 text-label text-muted-foreground">{t('routing.preview.hint')}</p>

      {mutation.isError ? (
        <p role="alert" className="mt-2 text-label text-danger">
          {t('routing.preview.error', {
            detail:
              mutation.error instanceof Error
                ? mutation.error.message
                : t('routing.preview.errorFallback'),
          })}
        </p>
      ) : null}

      {simulation ? (
        <div className="mt-3 space-y-2">
          <SimulationHeadline simulation={simulation} />
          <SimulationReasons simulation={simulation} />
          <SimulationCandidates simulation={simulation} />
        </div>
      ) : null}
    </section>
  )
}

/** Re-export so callers can list the same Auto strategies the create body accepts. */
export { ROUTING_AUTO_STRATEGIES }
