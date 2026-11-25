/**
 * ROUTE-211 — optional learned recommender on collected outcomes.
 *
 * Deterministic Laplace success rates keyed by (riskClass, backend). No ML library,
 * no separate model file: the same rows + version + minSamples always yield the same
 * preference scores. Opt-in is the caller's job (`routing.recommender.enabled` /
 * `CEZ_ROUTING_LEARNED`); this module is pure over its input.
 *
 * Deny/allow stay in `routeTask` (filter before score) — a high learned score never
 * lifts a denylist exclusion. Absent / sparse samples leave the factor unset so the
 * router stays neutral (same ethos as ROUTE-207 / ROUTE-210).
 */

import type { RoutingRiskClass } from '@open-mercato/cezar-contract';
import { isRunnerId, type RunnerId } from '../core/agent-runner.ts';
import { classifyTaskByRules } from './task-classifier.ts';
import { projectAnalyticsTaskRow } from '../ops/analytics.ts';

/** Bumped when Laplace / sample-floor semantics change. */
export const LEARNED_RECOMMENDER_VERSION = 1;

/** Default settled runs required before a (risk, backend) preference is measured. */
export const LEARNED_MIN_SAMPLES_DEFAULT = 3;

export type LearnedOutcomeRow = {
  id: string;
  projectId?: string;
  backend: string;
  status: string;
  accepted: boolean;
  /** Risk class at observation time — override or rule-based classify. */
  riskClass: RoutingRiskClass;
  archived?: boolean;
  finishedAt?: string;
  createdAt?: string;
};

export type LearnedSkipReason =
  | 'archived'
  | 'unknown_backend'
  | 'duplicate_run'
  | 'insufficient_samples'
  | 'risk_mismatch';

export type LearnedSkip = { reason: LearnedSkipReason; count: number };

export type LearnedBackendPreference = {
  /** 0..1 Laplace success rate; absent when below the sample floor. */
  preference?: number;
  samples: { accepted: number; failed: number; settled: number };
  skips: LearnedSkip[];
};

export type ObserveLearnedPreferencesResult = {
  version: typeof LEARNED_RECOMMENDER_VERSION;
  riskClass: RoutingRiskClass;
  minSamples: number;
  byBackend: Partial<Record<RunnerId, LearnedBackendPreference>>;
  skips: LearnedSkip[];
};

function bump(skips: Map<LearnedSkipReason, number>, reason: LearnedSkipReason): void {
  skips.set(reason, (skips.get(reason) ?? 0) + 1);
}

function skipList(skips: Map<LearnedSkipReason, number>): LearnedSkip[] {
  return [...skips.entries()]
    .filter(([, count]) => count > 0)
    .map(([reason, count]) => ({ reason, count }))
    .sort((a, b) => a.reason.localeCompare(b.reason));
}

function round6(n: number): number {
  return Math.round(n * 1e6) / 1e6;
}

/** Laplace-smoothed success rate: (accepted + 1) / (accepted + failed + 2). */
export function laplacePreference(accepted: number, failed: number): number {
  return round6((accepted + 1) / (accepted + failed + 2));
}

type Bucket = { accepted: number; failed: number };

/**
 * Derive per-backend preference scores for one risk class from settled outcome rows.
 * Duplicate `projectId`+`id` are skipped so a replayed projection cannot bias twice.
 * Rows for other risk classes are counted under `risk_mismatch` and ignored.
 */
export function observeLearnedPreferences(
  rows: readonly LearnedOutcomeRow[],
  input: { riskClass: RoutingRiskClass; minSamples?: number },
): ObserveLearnedPreferencesResult {
  const minSamples = input.minSamples ?? LEARNED_MIN_SAMPLES_DEFAULT;
  const cohortSkips = new Map<LearnedSkipReason, number>();
  const seen = new Set<string>();
  const buckets = new Map<RunnerId, Bucket>();

  // Stable walk order — counts are order-invariant, but skips stay reproducible.
  const ordered = [...rows].sort((a, b) => {
    const aAt = a.finishedAt ?? a.createdAt ?? '';
    const bAt = b.finishedAt ?? b.createdAt ?? '';
    return aAt < bAt ? -1 : aAt > bAt ? 1 : a.id < b.id ? -1 : a.id > b.id ? 1 : 0;
  });

  for (const row of ordered) {
    const key = `${row.projectId ?? ''}\u0000${row.id}`;
    if (seen.has(key)) {
      bump(cohortSkips, 'duplicate_run');
      continue;
    }
    seen.add(key);

    if (row.archived) {
      bump(cohortSkips, 'archived');
      continue;
    }
    if (row.riskClass !== input.riskClass) {
      bump(cohortSkips, 'risk_mismatch');
      continue;
    }
    if (!isRunnerId(row.backend)) {
      bump(cohortSkips, 'unknown_backend');
      continue;
    }

    let bucket = buckets.get(row.backend);
    if (!bucket) {
      bucket = { accepted: 0, failed: 0 };
      buckets.set(row.backend, bucket);
    }
    if (row.accepted) bucket.accepted++;
    else if (row.status === 'failed') bucket.failed++;
  }

  const byBackend: Partial<Record<RunnerId, LearnedBackendPreference>> = {};
  for (const [backend, bucket] of [...buckets.entries()].sort(([a], [b]) =>
    a < b ? -1 : a > b ? 1 : 0,
  )) {
    const settled = bucket.accepted + bucket.failed;
    const localSkips = new Map<LearnedSkipReason, number>();
    if (settled < minSamples) {
      if (settled > 0) bump(localSkips, 'insufficient_samples');
      byBackend[backend] = {
        samples: { accepted: bucket.accepted, failed: bucket.failed, settled },
        skips: skipList(localSkips),
      };
      continue;
    }
    byBackend[backend] = {
      preference: laplacePreference(bucket.accepted, bucket.failed),
      samples: { accepted: bucket.accepted, failed: bucket.failed, settled },
      skips: [],
    };
  }

  return {
    version: LEARNED_RECOMMENDER_VERSION,
    riskClass: input.riskClass,
    minSamples,
    byBackend,
    skips: skipList(cohortSkips),
  };
}

/** Preference for one backend, or undefined when unmeasured. */
export function learnedPreferenceForBackend(
  result: ObserveLearnedPreferencesResult,
  backend: RunnerId,
): number | undefined {
  const entry = result.byBackend[backend];
  return typeof entry?.preference === 'number' ? entry.preference : undefined;
}

/**
 * Project a run into a learned-outcome row. Risk class is the task's explicit
 * override when set, otherwise the same rule-based classifier the live path uses
 * — never an invented class.
 */
export function projectLearnedOutcomeRow(
  projectId: string,
  run: {
    id: string;
    task: string;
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
    taskMetadata?: { riskOverride?: RoutingRiskClass; labels?: string[] };
    steps?: Array<{
      backend?: string;
      costUsd?: unknown;
      retriesUsed?: number;
    }>;
  },
): LearnedOutcomeRow {
  const analytics = projectAnalyticsTaskRow(projectId, run);
  const riskClass =
    run.taskMetadata?.riskOverride ??
    classifyTaskByRules({
      task: run.task,
      metadata: {
        ...(run.taskMetadata?.riskOverride
          ? { riskOverride: run.taskMetadata.riskOverride }
          : {}),
        ...(run.taskMetadata?.labels ? { labels: run.taskMetadata.labels } : {}),
      },
    }).riskClass;
  return {
    id: analytics.id,
    projectId: analytics.projectId,
    backend: analytics.backend,
    status: analytics.status,
    accepted: analytics.accepted,
    riskClass,
    ...(analytics.archived ? { archived: true } : {}),
    ...(analytics.finishedAt ? { finishedAt: analytics.finishedAt } : {}),
    ...(analytics.createdAt ? { createdAt: analytics.createdAt } : {}),
  };
}
