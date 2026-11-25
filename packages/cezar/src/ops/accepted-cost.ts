/**
 * ROUTE-210 — cost-of-accepted-task reports.
 *
 * Sums USD for tasks the product treats as accepted (`done` / `review`), with an
 * explicit source and named skips. Aggregation is always over deduped run rows
 * (`projectId`+`id`); replaying the same acceptance event (same `eventId`) is a
 * no-op so a webhook/SSE retry cannot double-count.
 *
 * Never invents dollars: missing / invalid cost stays a skip, and the metric's
 * `completeness` follows the accepted cohort (OPS-803's `analyticsMetric`).
 */

import type {
  AcceptedCostBackendStat,
  AcceptedCostReport,
  AcceptedCostSkip,
  AcceptedCostSkipReason,
  AnalyticsAccessScope,
  AnalyticsMetric,
  AnalyticsReportQuery,
  DashboardCostVisibility,
} from '@open-mercato/cezar-contract';
import { analyticsMetric, type AnalyticsTaskRow } from './analytics.ts';

const measure = (value: unknown): value is number =>
  typeof value === 'number' && Number.isFinite(value) && value >= 0;

function windowBounds(
  query: AnalyticsReportQuery,
  at: number,
): { start: number | null; end: number } {
  if (query.period === 'all') return { start: null, end: at };
  const offset = query.tzOffsetMinutes * 60_000;
  const start =
    Math.floor((at - offset) / 86_400_000) * 86_400_000 +
    offset -
    (query.period === '7d' ? 6 : 29) * 86_400_000;
  return { start, end: at };
}

function inWindow(iso: string | undefined, start: number | null, end: number): boolean {
  const t = Date.parse(iso ?? '');
  if (!Number.isFinite(t) || t > end) return false;
  return start === null || t >= start;
}

function bump(skips: Map<AcceptedCostSkipReason, number>, reason: AcceptedCostSkipReason): void {
  skips.set(reason, (skips.get(reason) ?? 0) + 1);
}

function skipList(skips: Map<AcceptedCostSkipReason, number>): AcceptedCostSkip[] {
  return [...skips.entries()]
    .filter(([, count]) => count > 0)
    .map(([reason, count]) => ({ reason, count }))
    .sort((a, b) => a.reason.localeCompare(b.reason));
}

/** Stable run key — the only identity the accepted-cost sum may count once. */
export function acceptedCostRunKey(projectId: string, runId: string): string {
  return `${projectId}\u0000${runId}`;
}

/**
 * Event id for an accepted-cost ledger entry. Replaying the same acceptance
 * (same project, run and finish instant) must not add the dollars twice.
 */
export function acceptedCostEventId(input: {
  projectId: string;
  runId: string;
  finishedAt?: string;
}): string {
  return `accepted-cost:${input.projectId}:${input.runId}:${input.finishedAt ?? ''}`;
}

/** One acceptance event that may feed the incremental ledger. */
export type AcceptedCostEvent = {
  eventId: string;
  projectId: string;
  runId: string;
  backend: string;
  model?: string;
  costUsd?: number;
  finishedAt?: string;
  accepted: boolean;
};

export type FoldAcceptedCostEventsResult = {
  /** Unique accepted runs that contributed a measured cost. */
  counted: ReadonlyMap<string, AcceptedCostEvent>;
  /** Events that were ignored, with why. */
  skips: AcceptedCostSkip[];
  /** eventIds already seen — a second fold with the same ids adds nothing. */
  seenEventIds: ReadonlySet<string>;
};

/**
 * Fold acceptance events into a counted set. Duplicate `eventId` → skip
 * `duplicate_event` and do not change the sum. Non-accepted / invalid cost
 * are named skips. Pure: no I/O.
 */
export function foldAcceptedCostEvents(
  events: readonly AcceptedCostEvent[],
  alreadySeen: ReadonlySet<string> = new Set(),
): FoldAcceptedCostEventsResult {
  const seen = new Set(alreadySeen);
  const counted = new Map<string, AcceptedCostEvent>();
  const skips = new Map<AcceptedCostSkipReason, number>();

  for (const event of events) {
    if (seen.has(event.eventId)) {
      bump(skips, 'duplicate_event');
      continue;
    }
    seen.add(event.eventId);
    if (!event.accepted) {
      bump(skips, 'not_accepted');
      continue;
    }
    if (!measure(event.costUsd)) {
      bump(skips, 'missing_cost');
      continue;
    }
    const key = acceptedCostRunKey(event.projectId, event.runId);
    if (counted.has(key)) {
      // Same run under a different eventId — still one accepted task.
      bump(skips, 'duplicate_event');
      continue;
    }
    counted.set(key, event);
  }

  return { counted, skips: skipList(skips), seenEventIds: seen };
}

export interface BuildAcceptedCostReportInput {
  tasks: readonly AnalyticsTaskRow[];
  query: AnalyticsReportQuery;
  visibility: DashboardCostVisibility;
  scope: AnalyticsAccessScope;
  projectIds: readonly string[];
  at?: number;
  /**
   * Optional pre-folded acceptance events. When present, dollars come from the
   * counted set (already deduped by eventId/run key) instead of re-summing raw
   * rows — used to prove replay safety. Absent = derive from `tasks` alone.
   */
  foldedEvents?: FoldAcceptedCostEventsResult;
}

const ACCEPTED_COST_SOURCE = {
  kind: 'run-record' as const,
  fields: ['run.costUsd', 'steps[].costUsd'] as const,
  note: 'Primary run.costUsd; else the sum of measured step costUsd. Never event-stream sums.',
};

function backendStats(
  acceptedWithCost: readonly AnalyticsTaskRow[],
  visibility: DashboardCostVisibility,
): AcceptedCostBackendStat[] {
  const groups = new Map<string, AnalyticsTaskRow[]>();
  for (const row of acceptedWithCost) {
    const key = `${row.backend}\u0000${row.model ?? ''}`;
    const list = groups.get(key);
    if (list) list.push(row);
    else groups.set(key, [row]);
  }
  return [...groups.values()]
    .map((group) => {
      const first = group[0]!;
      const values = group.map((r) => r.costUsd!).filter(measure);
      return {
        backend: first.backend,
        ...(first.model ? { model: first.model } : {}),
        accepted: group.length,
        ...(visibility.cost ? { costUsd: analyticsMetric(values, group.length) } : {}),
      };
    })
    .sort(
      (a, b) =>
        b.accepted - a.accepted ||
        a.backend.localeCompare(b.backend) ||
        (a.model ?? '').localeCompare(b.model ?? ''),
    );
}

/**
 * Build the cost-of-accepted report for a resolved analytics scope.
 * Rows outside `projectIds` never enter the sum.
 */
export function buildAcceptedCostReport(input: BuildAcceptedCostReportInput): AcceptedCostReport {
  const at = input.at ?? Date.now();
  const { start, end } = windowBounds(input.query, at);
  const allowed = new Set(input.projectIds);
  const skips = new Map<AcceptedCostSkipReason, number>();

  // Dedupe by run identity first — a duplicated projection must not double-count.
  const unique = new Map<string, AnalyticsTaskRow>();
  for (const row of input.tasks) {
    const key = acceptedCostRunKey(row.projectId, row.id);
    if (unique.has(key)) {
      bump(skips, 'duplicate_event');
      continue;
    }
    unique.set(key, row);
  }

  const accepted: AnalyticsTaskRow[] = [];
  for (const row of unique.values()) {
    if (!allowed.has(row.projectId)) {
      bump(skips, 'out_of_scope');
      continue;
    }
    if (row.archived) {
      bump(skips, 'archived');
      continue;
    }
    if (!inWindow(row.finishedAt ?? row.createdAt, start, end)) {
      bump(skips, 'out_of_window');
      continue;
    }
    if (!row.accepted) {
      bump(skips, 'not_accepted');
      continue;
    }
    accepted.push(row);
  }

  let acceptedWithCost: AnalyticsTaskRow[];
  let costMetric: AnalyticsMetric | undefined;

  if (input.foldedEvents) {
    // Event-ledger path: dollars only from already-deduped counted events.
    for (const skip of input.foldedEvents.skips) {
      skips.set(skip.reason, (skips.get(skip.reason) ?? 0) + skip.count);
    }
    const byKey = new Map(
      [...input.foldedEvents.counted.entries()].map(([key, event]) => [key, event]),
    );
    acceptedWithCost = accepted.filter((row) =>
      byKey.has(acceptedCostRunKey(row.projectId, row.id)),
    );
    const missing = accepted.filter(
      (row) => !byKey.has(acceptedCostRunKey(row.projectId, row.id)),
    );
    for (const _ of missing) bump(skips, 'missing_cost');
    if (input.visibility.cost) {
      const values = [...input.foldedEvents.counted.values()]
        .filter((e) => allowed.has(e.projectId))
        .map((e) => e.costUsd)
        .filter(measure);
      costMetric = analyticsMetric(values, accepted.length);
    }
  } else {
    acceptedWithCost = [];
    for (const row of accepted) {
      if (!measure(row.costUsd)) {
        bump(skips, 'missing_cost');
        continue;
      }
      acceptedWithCost.push(row);
    }
    if (input.visibility.cost) {
      costMetric = analyticsMetric(
        acceptedWithCost.map((r) => r.costUsd!),
        accepted.length,
      );
    }
  }

  return {
    asOf: new Date(at).toISOString(),
    windowStart: start === null ? null : new Date(start).toISOString(),
    period: input.query.period,
    scope: {
      allowedProjectIds: [...input.scope.allowedProjectIds],
      ...(input.scope.requestedProjectId
        ? { requestedProjectId: input.scope.requestedProjectId }
        : {}),
      deniedProjectIds: [...(input.scope.deniedProjectIds ?? [])],
    },
    visibility: { ...input.visibility },
    accepted: accepted.length,
    ...(costMetric ? { costUsd: costMetric } : {}),
    byBackend: backendStats(acceptedWithCost, input.visibility),
    source: {
      kind: ACCEPTED_COST_SOURCE.kind,
      fields: [...ACCEPTED_COST_SOURCE.fields],
      note: ACCEPTED_COST_SOURCE.note,
    },
    skips: skipList(skips),
  };
}
