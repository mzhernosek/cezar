/**
 * OPS-803 — allowlisted AI-review summaries for analytics (GIT-303).
 *
 * Append-only NDJSON beside other `.ai/cezar` state. Stores counts and
 * independence flags only — never finding prose, evidence text or prompts.
 * Corrupt lines are skipped; I/O failures degrade to no record.
 */

import { appendFileSync, mkdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { z } from 'zod';
import type { AnalyticsFindingSeverity } from '@open-mercato/cezar-contract';
import { FINDING_SEVERITIES, type AiReviewRecord } from '../git/ai-review.ts';
import { redactJournalRecord } from '../security/journal-redaction.ts';
import type { AnalyticsReviewRow } from './analytics.ts';

export const REVIEW_ANALYTICS_FILE = 'review-analytics.ndjson';

const findingSeveritySchema = z.enum(['blocker', 'high', 'medium', 'low', 'info']);

/** On-disk / wire shape for one review summary line. */
export const reviewAnalyticsSummarySchema = z
  .object({
    schemaVersion: z.literal(1).default(1),
    projectId: z.string().min(1).max(128),
    taskId: z.string().min(1).max(128),
    headSha: z.string().min(7).max(64),
    independent: z.boolean(),
    sameModel: z.boolean(),
    completedAt: z.string().min(1).max(64).optional(),
    openBlockers: z.number().int().nonnegative(),
    findingsBySeverity: z.record(findingSeveritySchema, z.number().int().nonnegative()),
    /** GIT-308 — optional on pre-308 lines; default 0 when absent. */
    duplicatesCollapsed: z.number().int().nonnegative().optional(),
    matchedPrevious: z.number().int().nonnegative().optional(),
    newlyOpenedBlockers: z.number().int().nonnegative().optional(),
    resolvedFindings: z.number().int().nonnegative().optional(),
  })
  .passthrough();
export type ReviewAnalyticsSummary = z.infer<typeof reviewAnalyticsSummarySchema>;

export function reviewAnalyticsPath(dataDir: string): string {
  return join(dataDir, REVIEW_ANALYTICS_FILE);
}

function emptyFindings(): Record<AnalyticsFindingSeverity, number> {
  return { blocker: 0, high: 0, medium: 0, low: 0, info: 0 };
}

/** Project a grounded AiReviewRecord into an analytics summary (no prose). */
export function summarizeAiReviewForAnalytics(input: {
  projectId: string;
  taskId: string;
  review: AiReviewRecord;
}): ReviewAnalyticsSummary {
  const findingsBySeverity = emptyFindings();
  let openBlockers = 0;
  for (const finding of input.review.findings) {
    if ((FINDING_SEVERITIES as readonly string[]).includes(finding.severity)) {
      findingsBySeverity[finding.severity as AnalyticsFindingSeverity] += 1;
    }
    if (
      finding.status === 'open' &&
      (finding.severity === 'blocker' || finding.severity === 'high')
    ) {
      openBlockers += 1;
    }
  }
  const quality = input.review.quality;
  return {
    schemaVersion: 1,
    projectId: input.projectId,
    taskId: input.taskId,
    headSha: input.review.headSha,
    independent: input.review.independence.independent,
    sameModel: input.review.independence.sameModel,
    ...(input.review.completedAt ? { completedAt: input.review.completedAt } : {}),
    openBlockers,
    findingsBySeverity,
    ...(quality
      ? {
          duplicatesCollapsed: quality.duplicatesCollapsed,
          matchedPrevious: quality.matchedPrevious,
          newlyOpenedBlockers: quality.newlyOpenedBlockers,
          resolvedFindings: quality.resolvedThisPass,
        }
      : {}),
  };
}

/**
 * Append one review summary. Invalid shapes are dropped rather than written.
 * Never throws — analytics must not block the review path.
 */
export function appendReviewAnalyticsSummary(
  dataDir: string,
  summary: ReviewAnalyticsSummary,
): boolean {
  try {
    const parsed = reviewAnalyticsSummarySchema.safeParse(summary);
    if (!parsed.success) return false;
    const safe = redactJournalRecord(parsed.data);
    mkdirSync(dataDir, { recursive: true });
    appendFileSync(reviewAnalyticsPath(dataDir), `${JSON.stringify(safe)}\n`, 'utf8');
    return true;
  } catch {
    return false;
  }
}

export interface ReadReviewAnalyticsOptions {
  taskId?: string;
  limit?: number;
}

/** Read summaries for OPS-803 aggregation. Never throws. */
export function readReviewAnalyticsSummaries(
  dataDir: string,
  options: ReadReviewAnalyticsOptions = {},
): ReviewAnalyticsSummary[] {
  let raw: string;
  try {
    raw = readFileSync(reviewAnalyticsPath(dataDir), 'utf8');
  } catch {
    return [];
  }
  const records: ReviewAnalyticsSummary[] = [];
  for (const line of raw.split('\n')) {
    if (line.trim() === '') continue;
    try {
      const parsed = reviewAnalyticsSummarySchema.safeParse(JSON.parse(line));
      if (parsed.success) records.push(parsed.data);
    } catch {
      // Corrupt line skipped — neighbours stay readable.
    }
  }
  const filtered = options.taskId
    ? records.filter((record) => record.taskId === options.taskId)
    : records;
  if (options.limit === undefined) return filtered;
  return filtered.slice(Math.max(0, filtered.length - Math.max(0, options.limit)));
}

/** Map journal summaries onto the aggregator's review-row shape. */
export function reviewSummariesToAnalyticsRows(
  summaries: readonly ReviewAnalyticsSummary[],
): AnalyticsReviewRow[] {
  return summaries.map((summary) => ({
    projectId: summary.projectId,
    taskId: summary.taskId,
    headSha: summary.headSha,
    independent: summary.independent,
    sameModel: summary.sameModel,
    ...(summary.completedAt ? { completedAt: summary.completedAt } : {}),
    openBlockers: summary.openBlockers,
    findingsBySeverity: { ...summary.findingsBySeverity },
    duplicatesCollapsed: summary.duplicatesCollapsed ?? 0,
    matchedPrevious: summary.matchedPrevious ?? 0,
    newlyOpenedBlockers: summary.newlyOpenedBlockers ?? 0,
    resolvedFindings: summary.resolvedFindings ?? 0,
  }));
}
