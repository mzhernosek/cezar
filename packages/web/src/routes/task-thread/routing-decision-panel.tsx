import { RouteIcon } from 'lucide-react'

import { useRoutingDecisions } from '@/api/queries'
import { useT } from '@/components/locale-provider'
import type { ApiRun, RoutingDecision } from '@open-mercato/cezar-api-client'
import { cn } from '@/lib/utils'

/**
 * UX-601 — decision explanation + compact task timeline on the task thread.
 *
 * History comes from `GET /routing/decisions/:taskId` (the journal), not from the thin
 * `run.routingDecision` admission outcome, so a reload still shows reasons and candidates.
 */

export function RoutingDecisionPanel({ run }: { run: ApiRun }) {
  const t = useT()
  const query = useRoutingDecisions(run.id)
  const decisions = query.data?.decisions ?? []
  const latest = decisions.length > 0 ? decisions[decisions.length - 1] : undefined

  return (
    <section
      data-slot="routing-decision-panel"
      aria-label={t('routing.decision.ariaLabel')}
      className="rounded-lg border border-border bg-card px-4 py-3 text-ui"
    >
      <div className="flex items-center gap-2 font-medium text-foreground">
        <RouteIcon aria-hidden="true" className="size-4 shrink-0 text-muted-foreground" />
        {t('routing.decision.title')}
      </div>

      <RoutingTimeline run={run} decision={latest} />

      {query.isLoading ? (
        <p data-slot="routing-decision-loading" className="mt-2 text-label text-muted-foreground" role="status">
          {t('common.loading')}
        </p>
      ) : null}

      {query.isError ? (
        <p data-slot="routing-decision-error" className="mt-2 text-label text-danger" role="alert">
          {t('routing.decision.error')}
        </p>
      ) : null}

      {!query.isLoading && !query.isError && decisions.length === 0 ? (
        <p data-slot="routing-decision-empty" className="mt-2 text-label text-muted-foreground">
          {t('routing.decision.empty')}
        </p>
      ) : null}

      {latest ? <DecisionDetails decision={latest} historyCount={decisions.length} /> : null}
    </section>
  )
}

function DecisionDetails({ decision, historyCount }: { decision: RoutingDecision; historyCount: number }) {
  const t = useT()
  const choice = decision.choice
  return (
    <div data-slot="routing-decision-details" className="mt-2 space-y-2">
      <p data-slot="routing-decision-choice" className="text-ui text-foreground">
        {choice
          ? t('routing.decision.choice', {
              backend: choice.backend,
              model: choice.model ? ` (${choice.model})` : '',
              strategy: decision.strategy,
              risk: decision.riskClass,
            })
          : t('routing.decision.blocked', {
              reason: decision.blockedReason ?? decision.reasons[0] ?? t('routing.decision.blockedFallback'),
            })}
      </p>
      {decision.reasons.length > 0 ? (
        <ul data-slot="routing-decision-reasons" className="m-0 list-none space-y-1 p-0 text-label text-muted-foreground">
          {decision.reasons.map((reason) => (
            <li key={reason}>{reason}</li>
          ))}
        </ul>
      ) : null}
      {historyCount > 1 ? (
        <p data-slot="routing-decision-history-count" className="text-meta text-muted-foreground">
          {t('routing.decision.historyCount', { count: historyCount })}
        </p>
      ) : null}
      <p className="text-meta text-muted-foreground">
        {t('routing.decision.version', { version: decision.version })}
      </p>
    </div>
  )
}

type TimelineStep = {
  id: string
  labelKey:
    | 'routing.timeline.created'
    | 'routing.timeline.classified'
    | 'routing.timeline.queued'
    | 'routing.timeline.running'
    | 'routing.timeline.review'
    | 'routing.timeline.done'
  state: 'done' | 'current' | 'pending'
}

function RoutingTimeline({ run, decision }: { run: ApiRun; decision: RoutingDecision | undefined }) {
  const t = useT()
  const steps = timelineSteps(run, decision)
  return (
    <ol
      data-slot="routing-timeline"
      className="mt-3 flex flex-wrap items-center gap-x-1 gap-y-1 text-meta"
      aria-label={t('routing.timeline.ariaLabel')}
    >
      {steps.map((step, index) => (
        <li key={step.id} data-slot="routing-timeline-step" data-state={step.state} className="flex items-center gap-1">
          {index > 0 ? <span aria-hidden="true" className="text-border">→</span> : null}
          <span
            className={cn(
              'rounded-sm px-1.5 py-0.5',
              step.state === 'done' && 'bg-muted text-foreground',
              step.state === 'current' && 'bg-primary/15 font-medium text-foreground',
              step.state === 'pending' && 'text-muted-foreground',
            )}
          >
            {t(step.labelKey)}
          </span>
        </li>
      ))}
    </ol>
  )
}

function timelineSteps(run: ApiRun, decision: RoutingDecision | undefined): TimelineStep[] {
  const status = run.status
  const monitoring = run.activity === 'monitoring'
  const classified =
    Boolean(decision) ||
    Boolean(run.taskMetadata?.riskOverride) ||
    Boolean(run.routingDecision) ||
    run.phase === 'classified'
  const pastQueued = status !== 'queued' || Boolean(run.startedAt)
  const running = ['running', 'waiting', 'review', 'done', 'failed', 'cancelled'].includes(status)
  const review =
    status === 'review' || Boolean(run.pullRequestUrl) || Boolean(run.referencedPullRequestUrl) || status === 'done'
  const done = status === 'done'

  const mark = (reached: boolean, current: boolean): TimelineStep['state'] => {
    if (current) return 'current'
    if (reached) return 'done'
    return 'pending'
  }

  return [
    { id: 'created', labelKey: 'routing.timeline.created', state: 'done' },
    {
      id: 'classified',
      labelKey: 'routing.timeline.classified',
      state: mark(classified, Boolean(decision) && status === 'queued' && !pastQueued),
    },
    {
      id: 'queued',
      labelKey: 'routing.timeline.queued',
      state: mark(status === 'queued' || pastQueued || running, status === 'queued'),
    },
    {
      id: 'running',
      labelKey: 'routing.timeline.running',
      state: mark(running, status === 'running' || status === 'waiting' || monitoring),
    },
    {
      id: 'review',
      labelKey: 'routing.timeline.review',
      state: mark(review, status === 'review'),
    },
    {
      id: 'done',
      labelKey: 'routing.timeline.done',
      state: mark(done, done),
    },
  ]
}
