/**
 * OPS-803 — task / reviewer / cost analytics aggregation.
 * ROUTE-210 — attaches the accepted-cost report (source + skips) to the same
 * scoped cohort so a replay cannot invent a second charge.
 *
 * Pure over its inputs: callers feed allowlisted task and review rows from the
 * projects the requester may see. Unknown costs stay `null` with
 * `completeness: 'unknown'|'partial'` — never a fabricated dollar amount.
 * Review prose and prompts never enter these rows.
 */

import type {
  AnalyticsAccessScope,
  AnalyticsBackendStat,
  AnalyticsCompleteness,
  AnalyticsCostStats,
  AnalyticsFindingSeverity,
  AnalyticsMetric,
  AnalyticsProjectStat,
  AnalyticsReport,
  AnalyticsReportQuery,
  AnalyticsReviewerStats,
  AnalyticsTaskStats,
  DashboardCoverage,
  DashboardCostVisibility,
} from '@open-mercato/cezar-contract';
import { buildAcceptedCostReport } from './accepted-cost.ts';

const FINDING_SEVERITIES: readonly AnalyticsFindingSeverity[] = [
  'blocker',
  'high',
  'medium',
  'low',
  'info',
];

const measure = (value: unknown): value is number =>
  typeof value === 'number' && Number.isFinite(value) && value >= 0;

/** Allowlisted task projection — never prompts, step payloads or session ids. */
export type AnalyticsTaskRow = {
  projectId: string;
  id: string;
  status: string;
  createdAt: string;
  startedAt?: string;
  finishedAt?: string;
  archived?: boolean;
  backend: string;
  model?: string;
  costUsd?: number;
  inputTokens?: number;
  outputTokens?: number;
  /** Sum of step `retriesUsed`; 0 when none reported. */
  retries: number;
  /** Settled work the product treats as accepted (`done` / `review`). */
  accepted: boolean;
};

/** Allowlisted review summary — counts and identities only (GIT-303 / GIT-308). */
export type AnalyticsReviewRow = {
  projectId: string;
  taskId: string;
  headSha: string;
  independent: boolean;
  sameModel: boolean;
  completedAt?: string;
  openBlockers: number;
  findingsBySeverity: Partial<Record<AnalyticsFindingSeverity, number>>;
  /** GIT-308 quality counters — absent on pre-308 rows → treated as 0. */
  duplicatesCollapsed?: number;
  matchedPrevious?: number;
  newlyOpenedBlockers?: number;
  resolvedFindings?: number;
};

export type AnalyticsVisibility = DashboardCostVisibility;

export interface ResolveAnalyticsScopeInput {
  /** Projects the caller is allowed to read (registry ∩ capability). */
  allowedProjectIds: readonly string[];
  /** Optional single-project filter from the query. */
  requestedProjectId?: string;
}

export type ResolveAnalyticsScopeResult =
  | { ok: true; scope: AnalyticsAccessScope; projectIds: readonly string[] }
  | { ok: false; scope: AnalyticsAccessScope; reason: string };

/**
 * Enforce access scope before aggregation or export. A requested project
 * outside the allowlist is denied — never silently widened.
 */
export function resolveAnalyticsScope(
  input: ResolveAnalyticsScopeInput,
): ResolveAnalyticsScopeResult {
  const allowed = [...new Set(input.allowedProjectIds.filter(Boolean))].sort();
  const requested = input.requestedProjectId?.trim() || undefined;
  if (!requested) {
    return {
      ok: true,
      projectIds: allowed,
      scope: { allowedProjectIds: allowed, deniedProjectIds: [] },
    };
  }
  if (!allowed.includes(requested)) {
    return {
      ok: false,
      reason: `project ${requested} is outside the analytics access scope`,
      scope: {
        allowedProjectIds: allowed,
        requestedProjectId: requested,
        deniedProjectIds: [requested],
      },
    };
  }
  return {
    ok: true,
    projectIds: [requested],
    scope: {
      allowedProjectIds: allowed,
      requestedProjectId: requested,
      deniedProjectIds: [],
    },
  };
}

export function analyticsMetric(
  values: readonly number[],
  total: number,
): AnalyticsMetric {
  const reported = values.length;
  const sum = values.reduce((a, b) => a + b, 0);
  const completeness: AnalyticsCompleteness =
    total === 0 || reported === 0
      ? 'unknown'
      : reported === total
        ? 'complete'
        : 'partial';
  return {
    value: reported && Number.isFinite(sum) ? sum : null,
    reported,
    total,
    completeness,
  };
}

const median = (values: number[]): number | null => {
  if (!values.length) return null;
  const sorted = [...values].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  return sorted.length % 2 ? sorted[mid]! : (sorted[mid - 1]! + sorted[mid]!) / 2;
};

const cycleHours = (row: AnalyticsTaskRow): number | null => {
  const hours =
    (Date.parse(row.finishedAt ?? '') - Date.parse(row.startedAt ?? row.createdAt)) / 3_600_000;
  return Number.isFinite(hours) && hours >= 0 ? hours : null;
};

function emptyFindings(): Record<AnalyticsFindingSeverity, number> {
  return { blocker: 0, high: 0, medium: 0, low: 0, info: 0 };
}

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

function backendKey(row: AnalyticsTaskRow): string {
  return `${row.backend}\u0000${row.model ?? ''}`;
}

function buildTaskStats(rows: AnalyticsTaskRow[], visibility: AnalyticsVisibility): AnalyticsTaskStats {
  const groups = new Map<string, AnalyticsTaskRow[]>();
  for (const row of rows) {
    const key = backendKey(row);
    const list = groups.get(key);
    if (list) list.push(row);
    else groups.set(key, [row]);
  }
  const byBackend: AnalyticsBackendStat[] = [...groups.values()]
    .map((group) => {
      const hours = group.flatMap((r) => {
        const h = r.accepted ? cycleHours(r) : null;
        return h === null ? [] : [h];
      });
      const first = group[0]!;
      const costValues = group.flatMap((r) => (measure(r.costUsd) ? [r.costUsd!] : []));
      return {
        backend: first.backend,
        ...(first.model ? { model: first.model } : {}),
        tasks: group.length,
        done: group.filter((r) => r.status === 'done').length,
        failed: group.filter((r) => r.status === 'failed').length,
        accepted: group.filter((r) => r.accepted).length,
        retries: group.reduce((n, r) => n + r.retries, 0),
        timedTasks: hours.length,
        medianCycleHours: median(hours),
        ...(visibility.cost ? { costUsd: analyticsMetric(costValues, group.length) } : {}),
      };
    })
    .sort(
      (a, b) =>
        b.tasks - a.tasks ||
        a.backend.localeCompare(b.backend) ||
        (a.model ?? '').localeCompare(b.model ?? ''),
    );

  const hours = rows.flatMap((r) => {
    const h = r.accepted ? cycleHours(r) : null;
    return h === null ? [] : [h];
  });
  return {
    tasks: rows.length,
    done: rows.filter((r) => r.status === 'done').length,
    failed: rows.filter((r) => r.status === 'failed').length,
    accepted: rows.filter((r) => r.accepted).length,
    retries: rows.reduce((n, r) => n + r.retries, 0),
    timedTasks: hours.length,
    medianCycleHours: median(hours),
    byBackend,
  };
}

function buildReviewerStats(rows: AnalyticsReviewRow[]): AnalyticsReviewerStats {
  const findingsBySeverity = emptyFindings();
  let openBlockers = 0;
  let untimedReviews = 0;
  let duplicatesCollapsed = 0;
  let matchedPrevious = 0;
  let newlyOpenedBlockers = 0;
  let resolvedFindings = 0;
  for (const row of rows) {
    openBlockers += Math.max(0, row.openBlockers);
    duplicatesCollapsed += Math.max(0, row.duplicatesCollapsed ?? 0);
    matchedPrevious += Math.max(0, row.matchedPrevious ?? 0);
    newlyOpenedBlockers += Math.max(0, row.newlyOpenedBlockers ?? 0);
    resolvedFindings += Math.max(0, row.resolvedFindings ?? 0);
    if (!row.completedAt || !Number.isFinite(Date.parse(row.completedAt))) untimedReviews++;
    for (const severity of FINDING_SEVERITIES) {
      findingsBySeverity[severity] += Math.max(0, row.findingsBySeverity[severity] ?? 0);
    }
  }
  return {
    reviews: rows.length,
    independent: rows.filter((r) => r.independent).length,
    sameModel: rows.filter((r) => r.sameModel).length,
    openBlockers,
    findingsBySeverity,
    untimedReviews,
    duplicatesCollapsed,
    matchedPrevious,
    newlyOpenedBlockers,
    resolvedFindings,
  };
}

function buildCostStats(
  rows: AnalyticsTaskRow[],
  visibility: AnalyticsVisibility,
): AnalyticsCostStats {
  const costs: AnalyticsCostStats = {};
  if (visibility.cost) {
    costs.costUsd = analyticsMetric(
      rows.flatMap((r) => (measure(r.costUsd) ? [r.costUsd!] : [])),
      rows.length,
    );
  }
  if (visibility.tokens) {
    costs.inputTokens = analyticsMetric(
      rows.flatMap((r) => (measure(r.inputTokens) ? [r.inputTokens!] : [])),
      rows.length,
    );
    costs.outputTokens = analyticsMetric(
      rows.flatMap((r) => (measure(r.outputTokens) ? [r.outputTokens!] : [])),
      rows.length,
    );
  }
  return costs;
}

function buildProjectStats(
  tasks: AnalyticsTaskRow[],
  reviews: AnalyticsReviewRow[],
  visibility: AnalyticsVisibility,
): AnalyticsProjectStat[] {
  const ids = new Set<string>([
    ...tasks.map((r) => r.projectId),
    ...reviews.map((r) => r.projectId),
  ]);
  return [...ids]
    .sort()
    .map((projectId) => {
      const projectTasks = tasks.filter((r) => r.projectId === projectId);
      const projectReviews = reviews.filter((r) => r.projectId === projectId);
      const costValues = projectTasks.flatMap((r) => (measure(r.costUsd) ? [r.costUsd!] : []));
      return {
        projectId,
        tasks: projectTasks.length,
        done: projectTasks.filter((r) => r.status === 'done').length,
        failed: projectTasks.filter((r) => r.status === 'failed').length,
        accepted: projectTasks.filter((r) => r.accepted).length,
        reviews: projectReviews.length,
        ...(visibility.cost
          ? { costUsd: analyticsMetric(costValues, projectTasks.length) }
          : {}),
      };
    });
}

function filterCoverage(
  coverage: DashboardCoverage,
  projectIds: readonly string[],
): DashboardCoverage {
  const allowed = new Set(projectIds);
  return {
    projects: coverage.projects.filter((p) => allowed.has(p.projectId)),
  };
}

export interface BuildAnalyticsReportInput {
  tasks: readonly AnalyticsTaskRow[];
  reviews: readonly AnalyticsReviewRow[];
  coverage: DashboardCoverage;
  query: AnalyticsReportQuery;
  visibility: AnalyticsVisibility;
  scope: AnalyticsAccessScope;
  projectIds: readonly string[];
  at?: number;
}

/**
 * Aggregate task / reviewer / cost stats for the resolved access scope.
 * Rows outside `projectIds` are dropped before any sum.
 */
export function buildAnalyticsReport(input: BuildAnalyticsReportInput): AnalyticsReport {
  const at = input.at ?? Date.now();
  const { start, end } = windowBounds(input.query, at);
  const allowed = new Set(input.projectIds);

  const tasks = input.tasks.filter(
    (row) =>
      allowed.has(row.projectId) &&
      !row.archived &&
      inWindow(row.finishedAt ?? row.createdAt, start, end),
  );
  const reviews = input.reviews.filter(
    (row) =>
      allowed.has(row.projectId) && inWindow(row.completedAt ?? undefined, start, end),
  );

  const scope = {
    allowedProjectIds: [...input.scope.allowedProjectIds],
    ...(input.scope.requestedProjectId
      ? { requestedProjectId: input.scope.requestedProjectId }
      : {}),
    deniedProjectIds: [...(input.scope.deniedProjectIds ?? [])],
  };

  return {
    asOf: new Date(at).toISOString(),
    windowStart: start === null ? null : new Date(start).toISOString(),
    period: input.query.period,
    scope,
    visibility: { ...input.visibility },
    coverage: filterCoverage(input.coverage, input.projectIds),
    tasks: buildTaskStats(tasks, input.visibility),
    reviewers: buildReviewerStats(reviews),
    costs: buildCostStats(tasks, input.visibility),
    projects: buildProjectStats(tasks, reviews, input.visibility),
    // ROUTE-210: accepted-only dollars with named source/skips; reads the full
    // task projection (not the already-windowed `tasks`) so out_of_window skips
    // stay visible. Dedupes by run id inside the helper.
    acceptedCosts: buildAcceptedCostReport({
      tasks: input.tasks.filter((row) => allowed.has(row.projectId)),
      query: input.query,
      visibility: input.visibility,
      scope,
      projectIds: input.projectIds,
      at,
    }),
  };
}

/**
 * Project a run into an analytics task row. Cost/token fields follow the same
 * finite≥0 rule as `projectCostTask`; missing figures stay absent.
 */
export function projectAnalyticsTaskRow(
  projectId: string,
  run: {
    id: string;
    status: string;
    createdAt: string;
    startedAt?: string;
    finishedAt?: string;
    archived?: boolean;
    runner?: string;
    model?: string;
    modelIdentity?: string;
    costUsd?: unknown;
    inputTokens?: unknown;
    outputTokens?: unknown;
    steps?: Array<{
      backend?: string;
      costUsd?: unknown;
      retriesUsed?: number;
    }>;
  },
): AnalyticsTaskRow {
  let costUsd = run.costUsd;
  if (!measure(costUsd)) {
    const reported = (run.steps ?? []).map((s) => s.costUsd).filter(measure);
    costUsd = reported.length ? reported.reduce((sum, cost) => sum + cost, 0) : undefined;
  }
  const ran = [...new Set((run.steps ?? []).flatMap((s) => (s.backend ? [s.backend] : [])))];
  const backend = ran.length > 1 ? 'mixed' : (ran[0] ?? run.runner ?? 'unknown');
  const model =
    backend === 'mixed'
      ? undefined
      : (run.modelIdentity ?? (backend === run.runner ? run.model : undefined));
  const retries = (run.steps ?? []).reduce(
    (n, step) => n + (typeof step.retriesUsed === 'number' && step.retriesUsed > 0 ? step.retriesUsed : 0),
    0,
  );
  const accepted = run.status === 'done' || run.status === 'review';
  return {
    projectId,
    id: run.id,
    status: run.status,
    createdAt: run.createdAt,
    ...(run.startedAt !== undefined ? { startedAt: run.startedAt } : {}),
    ...(run.finishedAt !== undefined ? { finishedAt: run.finishedAt } : {}),
    archived: run.archived ?? false,
    backend,
    ...(model ? { model } : {}),
    ...(measure(costUsd) ? { costUsd } : {}),
    ...(measure(run.inputTokens) ? { inputTokens: run.inputTokens } : {}),
    ...(measure(run.outputTokens) ? { outputTokens: run.outputTokens } : {}),
    retries,
    accepted,
  };
}
