import { z } from 'zod';
import { dashboardCoverageSchema } from './dashboard.ts';
import { dashboardCostVisibilitySchema } from './dashboard-costs.ts';

/**
 * OPS-803 — task / reviewer / cost analytics and scoped export.
 *
 * Metrics that lack a reliable source stay labelled (`completeness`), never
 * invented. Export bodies are allowlisted columns only — no prompts, secrets
 * or review prose.
 */

const count = z.number().int().nonnegative();
const iso = z.iso.datetime();
const amount = z.number().finite().nonnegative();

/** How complete a reported metric is across the cohort. */
export const analyticsCompletenessSchema = z.enum(['complete', 'partial', 'unknown']);
export type AnalyticsCompleteness = z.infer<typeof analyticsCompletenessSchema>;

/**
 * One numeric metric with explicit reporting coverage. `value` is null when
 * nothing reliable was reported — never a guessed zero.
 */
export const analyticsMetricSchema = z.object({
  value: amount.nullable(),
  reported: count,
  total: count,
  completeness: analyticsCompletenessSchema,
});
export type AnalyticsMetric = z.infer<typeof analyticsMetricSchema>;

export const analyticsBackendStatSchema = z.object({
  backend: z.string().min(1).max(64),
  model: z.string().min(1).max(128).optional(),
  tasks: count,
  done: count,
  failed: count,
  accepted: count,
  retries: count,
  timedTasks: count,
  medianCycleHours: z.number().finite().nonnegative().nullable(),
  costUsd: analyticsMetricSchema.optional(),
});
export type AnalyticsBackendStat = z.infer<typeof analyticsBackendStatSchema>;

export const analyticsProjectStatSchema = z.object({
  projectId: z.string().min(1).max(128),
  tasks: count,
  done: count,
  failed: count,
  accepted: count,
  reviews: count,
  costUsd: analyticsMetricSchema.optional(),
});
export type AnalyticsProjectStat = z.infer<typeof analyticsProjectStatSchema>;

export const analyticsFindingSeveritySchema = z.enum([
  'blocker',
  'high',
  'medium',
  'low',
  'info',
]);
export type AnalyticsFindingSeverity = z.infer<typeof analyticsFindingSeveritySchema>;

export const analyticsReviewerStatsSchema = z.object({
  reviews: count,
  independent: count,
  sameModel: count,
  openBlockers: count,
  findingsBySeverity: z.record(analyticsFindingSeveritySchema, count),
  /** Reviews that carried no usable completedAt — labelled, not invented. */
  untimedReviews: count,
  /**
   * GIT-308 quality counters (optional on old journal rows → default 0).
   * Counts only — never finding prose.
   */
  duplicatesCollapsed: count.default(0),
  matchedPrevious: count.default(0),
  newlyOpenedBlockers: count.default(0),
  resolvedFindings: count.default(0),
});
export type AnalyticsReviewerStats = z.infer<typeof analyticsReviewerStatsSchema>;

export const analyticsTaskStatsSchema = z.object({
  tasks: count,
  done: count,
  failed: count,
  accepted: count,
  retries: count,
  timedTasks: count,
  medianCycleHours: z.number().finite().nonnegative().nullable(),
  byBackend: z.array(analyticsBackendStatSchema),
});
export type AnalyticsTaskStats = z.infer<typeof analyticsTaskStatsSchema>;

export const analyticsCostStatsSchema = z.object({
  costUsd: analyticsMetricSchema.optional(),
  inputTokens: analyticsMetricSchema.optional(),
  outputTokens: analyticsMetricSchema.optional(),
});
export type AnalyticsCostStats = z.infer<typeof analyticsCostStatsSchema>;

/** Access scope that produced the report — denied ids are named, never silently dropped. */
export const analyticsAccessScopeSchema = z.object({
  allowedProjectIds: z.array(z.string().min(1).max(128)),
  /** Explicit filter the caller asked for; absent = every allowed project. */
  requestedProjectId: z.string().min(1).max(128).optional(),
  /** Projects named in the request but outside the caller's allowlist. */
  deniedProjectIds: z.array(z.string().min(1).max(128)).default([]),
});
export type AnalyticsAccessScope = z.infer<typeof analyticsAccessScopeSchema>;

export const analyticsReportQuerySchema = z.object({
  projectId: z.string().min(1).max(128).optional(),
  period: z.enum(['7d', '30d', 'all']).default('7d'),
  tzOffsetMinutes: z.coerce.number().int().min(-840).max(720).default(0),
});
export type AnalyticsReportQuery = z.infer<typeof analyticsReportQuerySchema>;

export const analyticsExportFormatSchema = z.enum(['json', 'csv']);
export type AnalyticsExportFormat = z.infer<typeof analyticsExportFormatSchema>;

export const analyticsExportQuerySchema = analyticsReportQuerySchema.extend({
  format: analyticsExportFormatSchema.default('json'),
});
export type AnalyticsExportQuery = z.infer<typeof analyticsExportQuerySchema>;

/**
 * ROUTE-210 — why an accepted-cost row was left out of the dollar sum.
 * `duplicate_event` covers both a replayed eventId and a duplicated run projection.
 */
export const acceptedCostSkipReasonSchema = z.enum([
  'not_accepted',
  'missing_cost',
  'archived',
  'out_of_window',
  'out_of_scope',
  'duplicate_event',
]);
export type AcceptedCostSkipReason = z.infer<typeof acceptedCostSkipReasonSchema>;

export const acceptedCostSkipSchema = z.object({
  reason: acceptedCostSkipReasonSchema,
  count: count,
});
export type AcceptedCostSkip = z.infer<typeof acceptedCostSkipSchema>;

/**
 * Where accepted dollars came from. Always `run-record` — summing NDJSON cost
 * events is forbidden so a replay cannot invent a second charge.
 */
export const acceptedCostSourceSchema = z.object({
  kind: z.literal('run-record'),
  fields: z.array(z.enum(['run.costUsd', 'steps[].costUsd'])).min(1),
  note: z.string().min(1).max(400),
});
export type AcceptedCostSource = z.infer<typeof acceptedCostSourceSchema>;

export const acceptedCostBackendStatSchema = z.object({
  backend: z.string().min(1).max(64),
  model: z.string().min(1).max(128).optional(),
  accepted: count,
  costUsd: analyticsMetricSchema.optional(),
});
export type AcceptedCostBackendStat = z.infer<typeof acceptedCostBackendStatSchema>;

/** Cost-of-accepted-task report (ROUTE-210): source + skips are always present. */
export const acceptedCostReportSchema = z.object({
  asOf: iso,
  windowStart: iso.nullable(),
  period: z.enum(['7d', '30d', 'all']),
  scope: analyticsAccessScopeSchema,
  visibility: dashboardCostVisibilitySchema,
  /** Accepted tasks in the window (with or without a measured cost). */
  accepted: count,
  costUsd: analyticsMetricSchema.optional(),
  byBackend: z.array(acceptedCostBackendStatSchema),
  source: acceptedCostSourceSchema,
  skips: z.array(acceptedCostSkipSchema),
});
export type AcceptedCostReport = z.infer<typeof acceptedCostReportSchema>;

export const analyticsReportSchema = z.object({
  asOf: iso,
  windowStart: iso.nullable(),
  period: z.enum(['7d', '30d', 'all']),
  scope: analyticsAccessScopeSchema,
  visibility: dashboardCostVisibilitySchema,
  coverage: dashboardCoverageSchema,
  tasks: analyticsTaskStatsSchema,
  reviewers: analyticsReviewerStatsSchema,
  costs: analyticsCostStatsSchema,
  projects: z.array(analyticsProjectStatSchema),
  /** ROUTE-210 — accepted-only cost with named source and skips. */
  acceptedCosts: acceptedCostReportSchema.optional(),
});
export type AnalyticsReport = z.infer<typeof analyticsReportSchema>;

export const analyticsExportResponseSchema = z.object({
  format: analyticsExportFormatSchema,
  body: z.string(),
  count: count,
  report: analyticsReportSchema,
});
export type AnalyticsExportResponse = z.infer<typeof analyticsExportResponseSchema>;
