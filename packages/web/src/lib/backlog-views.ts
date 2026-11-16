import type { RunRecord, TaskPhase } from '@open-mercato/cezar-api-client'

/**
 * The backlog views — Backlog, Ready, Running, Review, Dev, Release — over the run index
 * (TASK-103, spec FR-101: "добавить представления backlog/ready/assigned/review/in-dev/release").
 *
 * A VIEW over the existing runs, never a second task store: the run IS the task (TASK-101 put
 * the task fields on the run record), so a view is a derivation and the table's own filters are
 * its only controls. Nothing here writes, and nothing here changes a run's status.
 *
 * Two sources of truth, in this order:
 *
 *  1. the run's DELIVERY PHASE (`RunRecord.phase`, TASK-101) — where the task is in the
 *     backlog → review → dev → release pipeline. A task with a phase knows its stage even when
 *     the agent's own run is already `done` (the PR is open; the merge is pending).
 *  2. the run's STATUS — for an ORDINARY run (a quick task, an automation's task), which has no
 *     phase at all and must still land in the right view rather than in none.
 *
 * A phase-less run that finished (`done`, `cancelled`) is in NO view: it is history, not backlog
 * work, and a "Backlog" view full of last month's finished tasks would be a lie. Such a run is
 * still listed by the table whenever no view is picked — a view narrows, it never hides by
 * default.
 */

/** The pipeline stages a task can sit in. `backlog` is the catch-all for work that is not in a
 *  stage yet: drafts, blocked tasks, paused and failed ones — the things to pick up. */
export type BacklogView = 'backlog' | 'ready' | 'running' | 'review' | 'dev' | 'release'

/** Rendering order — the order the pipeline happens in, with the backlog first. */
export const BACKLOG_VIEWS: readonly BacklogView[] = ['backlog', 'ready', 'running', 'review', 'dev', 'release']

/** English fallback labels. Prefer `backlogViewMessageKey` + `t()` (OPS-802) at render sites. */
export const BACKLOG_VIEW_LABELS: Record<BacklogView, string> = {
  backlog: 'Backlog',
  ready: 'Ready',
  running: 'Running',
  review: 'Review',
  dev: 'Dev',
  release: 'Release',
}

/** i18n key for a backlog view label (`backlog.view.ready`, …). */
export function backlogViewMessageKey(view: BacklogView): `backlog.view.${BacklogView}` {
  return `backlog.view.${view}`
}

/**
 * Phase → view.
 *
 * `cancelled` has no view (the task left the pipeline), and `failed` falls back to the backlog
 * (the work is unfinished and has to be picked up again).
 */
const PHASE_VIEW: Record<TaskPhase, BacklogView | undefined> = {
  draft: 'backlog',
  ready: 'ready',
  classified: 'ready',
  queued: 'ready',
  running: 'running',
  verifying: 'running',
  quota_wait: 'running',
  review: 'review',
  review_changes_requested: 'review',
  pr_open: 'review',
  merge_ready: 'review',
  merge_blocked: 'review',
  merged_dev: 'dev',
  staging: 'release',
  accepted: 'release',
  released: 'release',
  blocked: 'backlog',
  needs_human: 'review',
  failed: 'backlog',
  cancelled: undefined,
}

/**
 * Phases that mean the task is STILL MOVING through the pipeline, whatever the agent's own run
 * says. A task whose PR is open has not finished, even though its run is `done` — so it must not
 * be filed under "finished" (TASK-103's Now-view rule).
 */
const IN_FLIGHT_PHASES: readonly TaskPhase[] = [
  'draft',
  'ready',
  'classified',
  'queued',
  'running',
  'verifying',
  'quota_wait',
  'review',
  'review_changes_requested',
  'pr_open',
  'merge_ready',
  'merge_blocked',
  'merged_dev',
  'staging',
  'accepted',
  'needs_human',
]

/**
 * Phases that wait for a PERSON — a code review, a merge decision, a human gate. They are the
 * delivery pipeline's version of the cockpit's "needs you" (the Now view reads them).
 */
const HUMAN_GATE_PHASES: readonly TaskPhase[] = [
  'review',
  'review_changes_requested',
  'pr_open',
  'merge_ready',
  'merge_blocked',
  'needs_human',
]

/** What the derivation reads — the three fields that decide a view. */
export type BacklogViewInput = Pick<RunRecord, 'status' | 'phase' | 'autoResumeAt'>

/**
 * The view of an ORDINARY run — one without a delivery phase. Its status says everything:
 * queued work is ready, a running task is running, a task at the review gate is in review.
 */
function viewOfOrdinaryRun(run: BacklogViewInput): BacklogView | undefined {
  switch (run.status) {
    case 'queued':
      return 'ready'
    case 'running':
      return 'running'
    case 'review':
      return 'review'
    case 'waiting':
      // Paused: it is neither running nor waiting for a slot, so it stays in the backlog until
      // it is resumed.
      return 'backlog'
    case 'failed':
      // A run waiting out a provider usage limit is `failed` on the record but has an
      // appointment to resume itself (spec 2026-08-03-auto-resume-after-usage-limit) — work in
      // flight, not backlog.
      return run.autoResumeAt ? 'running' : 'backlog'
    case 'done':
    case 'cancelled':
      // History, not work to pick up.
      return undefined
  }
}

/**
 * Where a run sits in the backlog pipeline.
 *
 * `undefined` means "no view": the run has left the pipeline (finished, cancelled) — it is
 * listed by the table, but no view claims it.
 *
 * An unknown phase (a newer server's phase, read by an older cockpit) falls back to the status
 * derivation instead of throwing the run out of every view.
 */
export function backlogViewOf(run: BacklogViewInput): BacklogView | undefined {
  const phase = run.phase
  if (phase !== undefined && phase in PHASE_VIEW) return PHASE_VIEW[phase]
  return viewOfOrdinaryRun(run)
}

/** Whether the task is still moving through the pipeline (a phase that is not terminal). */
export function isInDelivery(run: Pick<RunRecord, 'phase'>): boolean {
  return run.phase !== undefined && IN_FLIGHT_PHASES.includes(run.phase)
}

/** Whether the task is waiting on a person at one of the pipeline's gates. */
export function awaitsHuman(run: Pick<RunRecord, 'phase'>): boolean {
  return run.phase !== undefined && HUMAN_GATE_PHASES.includes(run.phase)
}

/** The label a delivery gate shows on the Now board — what it is waiting FOR, not just that it waits. */
export function deliveryGateLabel(run: Pick<RunRecord, 'phase'>): string | undefined {
  switch (run.phase) {
    case 'review':
      return 'Waiting for review'
    case 'review_changes_requested':
      return 'Changes requested, waiting for review'
    case 'pr_open':
      return 'Pull request open, waiting for review'
    case 'merge_ready':
      return 'Ready to merge, waiting for you'
    case 'merge_blocked':
      return 'Merge blocked, needs your decision'
    case 'needs_human':
      return 'Needs your decision'
    default:
      return undefined
  }
}

/**
 * A gate that needs a DECISION (not a code review): the merge is blocked, or the task waits on
 * a person. The Now board opens the task for those, while a review gate opens the changes view.
 */
export function awaitsDecision(run: Pick<RunRecord, 'phase'>): boolean {
  return run.phase === 'merge_blocked' || run.phase === 'needs_human'
}

/** The runs a set of views leaves. An empty set means "no opinion" — every run stays. */
export function filterByBacklogViews(runs: readonly RunRecord[], views: readonly string[]): RunRecord[] {
  if (views.length === 0) return [...runs]
  return runs.filter((run) => {
    const view = backlogViewOf(run)
    return view !== undefined && views.includes(view)
  })
}

/** How many runs each view would show. Views with no run are absent, not zero. */
export function backlogViewCounts(runs: readonly RunRecord[]): Map<BacklogView, number> {
  const counts = new Map<BacklogView, number>()
  for (const run of runs) {
    const view = backlogViewOf(run)
    if (view === undefined) continue
    counts.set(view, (counts.get(view) ?? 0) + 1)
  }
  return counts
}

/* The task metadata facets (TASK-101's versioned fields). Each is a SET on the task, and the
 * table's filters are sets too — the same grammar as every other facet. */

/** The task's labels. A task may carry several; the facet ORs them. */
export function taskLabels(run: Pick<RunRecord, 'taskMetadata'>): readonly string[] {
  return run.taskMetadata?.labels ?? []
}

/** The task's priority, as the task set it. */
export function taskPriority(run: Pick<RunRecord, 'taskMetadata'>): string | undefined {
  return run.taskMetadata?.priority
}

/** The task's risk override — the task's own say about how risky it is. */
export function taskRisk(run: Pick<RunRecord, 'taskMetadata'>): string | undefined {
  return run.taskMetadata?.riskOverride
}

/** Who asked for the task (`requestedBy`) — the cockpit's stand-in for an assignee. */
export function taskAssignee(run: Pick<RunRecord, 'taskMetadata'>): string | undefined {
  return run.taskMetadata?.requestedBy
}
