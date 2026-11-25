/**
 * ROUTE-210 — deterministic outcome metrics for routing recommendations.
 *
 * Turns historical accepted/failed run rows into the router's optional
 * `cost` / `reliability` / `latency` observations (0..1, higher is better).
 * Absent a usable measurement the factor stays unset so `routeTask` scores
 * NEUTRAL — never an invented rank (same ethos as ROUTE-207).
 *
 * Cohort metrics only — the opt-in risk-class Laplace recommender lives in
 * `learned-recommender.ts` (ROUTE-211). Arithmetic here is fixed, versioned by
 * `OUTCOME_METRICS_VERSION`, and explainable via `skips` / `samples`. Pure over
 * its input; the clock is only needed if a caller wants a window, and that
 * window is applied by the caller before the rows arrive.
 */

import type { RunnerId } from '../core/agent-runner.ts';
import { isRunnerId } from '../core/agent-runner.ts';
import type { RouterCandidateObservations } from './router.ts';

/** Bumped when the normalisation / sample floor changes. */
export const OUTCOME_METRICS_VERSION = 1;

/** Minimum settled runs before reliability is treated as measured. */
export const OUTCOME_RELIABILITY_MIN_SAMPLES = 2;

/** Minimum backends with a cost (or latency) sample before relative ranking applies. */
export const OUTCOME_RANK_MIN_BACKENDS = 2;

const measure = (value: unknown): value is number =>
  typeof value === 'number' && Number.isFinite(value) && value >= 0;

export type OutcomeTaskRow = {
  id: string;
  projectId?: string;
  backend: string;
  status: string;
  accepted: boolean;
  costUsd?: number;
  startedAt?: string;
  finishedAt?: string;
  createdAt?: string;
  archived?: boolean;
};

export type OutcomeSkipReason =
  | 'archived'
  | 'unknown_backend'
  | 'missing_cost'
  | 'missing_timing'
  | 'insufficient_samples'
  | 'insufficient_backends'
  | 'duplicate_run';

export type OutcomeSkip = { reason: OutcomeSkipReason; count: number };

export type OutcomeObservation = {
  /** 0..1 factors the router already understands; absent = neutral. */
  observations: RouterCandidateObservations;
  source: 'accepted-runs' | 'none';
  samples: {
    accepted: number;
    failed: number;
    withCost: number;
    timed: number;
  };
  skips: OutcomeSkip[];
};

export type ObserveOutcomeMetricsResult = {
  version: typeof OUTCOME_METRICS_VERSION;
  /** Per-backend observations ready to attach to `RouterCandidate`. */
  byBackend: Partial<Record<RunnerId, OutcomeObservation>>;
  /** Cohort-level skips (duplicates, unknown backends, …). */
  skips: OutcomeSkip[];
};

function bump(skips: Map<OutcomeSkipReason, number>, reason: OutcomeSkipReason): void {
  skips.set(reason, (skips.get(reason) ?? 0) + 1);
}

function skipList(skips: Map<OutcomeSkipReason, number>): OutcomeSkip[] {
  return [...skips.entries()]
    .filter(([, count]) => count > 0)
    .map(([reason, count]) => ({ reason, count }))
    .sort((a, b) => a.reason.localeCompare(b.reason));
}

function cycleHours(row: OutcomeTaskRow): number | null {
  const start = Date.parse(row.startedAt ?? row.createdAt ?? '');
  const end = Date.parse(row.finishedAt ?? '');
  if (!Number.isFinite(start) || !Number.isFinite(end) || end < start) return null;
  return (end - start) / 3_600_000;
}

function median(values: number[]): number | null {
  if (!values.length) return null;
  const sorted = [...values].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  return sorted.length % 2 ? sorted[mid]! : (sorted[mid - 1]! + sorted[mid]!) / 2;
}

/**
 * Map raw amounts to 0..1 where LOWER raw is BETTER (cost, latency).
 * Needs ≥2 backends with a finite median; a singleton cohort stays unranked
 * (caller leaves the factor unset → router neutral).
 */
function invertNormalize(rawByBackend: Map<RunnerId, number>): Map<RunnerId, number> | null {
  if (rawByBackend.size < OUTCOME_RANK_MIN_BACKENDS) return null;
  const values = [...rawByBackend.values()];
  const min = Math.min(...values);
  const max = Math.max(...values);
  const out = new Map<RunnerId, number>();
  if (max === min) {
    for (const backend of rawByBackend.keys()) out.set(backend, 0.5);
    return out;
  }
  for (const [backend, raw] of rawByBackend) {
    out.set(backend, Math.round((1 - (raw - min) / (max - min)) * 1e6) / 1e6);
  }
  return out;
}

type BackendBucket = {
  accepted: number;
  failed: number;
  costs: number[];
  hours: number[];
  skips: Map<OutcomeSkipReason, number>;
};

/**
 * Derive per-backend router observations from settled task rows.
 * Duplicate `projectId`+`id` (or bare `id` when project is absent) are skipped
 * so a replayed projection cannot bias the recommendation twice.
 */
export function observeOutcomeMetrics(
  rows: readonly OutcomeTaskRow[],
): ObserveOutcomeMetricsResult {
  const cohortSkips = new Map<OutcomeSkipReason, number>();
  const seen = new Set<string>();
  const buckets = new Map<RunnerId, BackendBucket>();

  const bucketOf = (backend: RunnerId): BackendBucket => {
    let bucket = buckets.get(backend);
    if (!bucket) {
      bucket = {
        accepted: 0,
        failed: 0,
        costs: [],
        hours: [],
        skips: new Map(),
      };
      buckets.set(backend, bucket);
    }
    return bucket;
  };

  for (const row of rows) {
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
    if (!isRunnerId(row.backend)) {
      bump(cohortSkips, 'unknown_backend');
      continue;
    }
    const bucket = bucketOf(row.backend);
    if (row.accepted) {
      bucket.accepted++;
      if (measure(row.costUsd)) bucket.costs.push(row.costUsd);
      else bump(bucket.skips, 'missing_cost');
      const hours = cycleHours(row);
      if (hours !== null) bucket.hours.push(hours);
      else bump(bucket.skips, 'missing_timing');
    } else if (row.status === 'failed') {
      bucket.failed++;
    }
  }

  const costRaw = new Map<RunnerId, number>();
  const latencyRaw = new Map<RunnerId, number>();
  for (const [backend, bucket] of buckets) {
    const costMed = median(bucket.costs);
    if (costMed !== null) costRaw.set(backend, costMed);
    const hourMed = median(bucket.hours);
    if (hourMed !== null) latencyRaw.set(backend, hourMed);
  }

  const costScores = invertNormalize(costRaw);
  const latencyScores = invertNormalize(latencyRaw);
  // One cohort skip covers both cost and latency when peer backends are missing.
  if ((!costScores && costRaw.size > 0) || (!latencyScores && latencyRaw.size > 0)) {
    bump(cohortSkips, 'insufficient_backends');
  }

  const byBackend: Partial<Record<RunnerId, OutcomeObservation>> = {};
  for (const [backend, bucket] of buckets) {
    const observations: RouterCandidateObservations = {};
    const localSkips = new Map(bucket.skips);

    const costUnranked = !costScores?.has(backend) && bucket.costs.length > 0;
    const latencyUnranked = !latencyScores?.has(backend) && bucket.hours.length > 0;
    if (costScores?.has(backend)) {
      observations.cost = costScores.get(backend);
    }
    if (latencyScores?.has(backend)) {
      observations.latency = latencyScores.get(backend);
    }
    if (costUnranked || latencyUnranked) bump(localSkips, 'insufficient_backends');

    const settled = bucket.accepted + bucket.failed;
    if (settled >= OUTCOME_RELIABILITY_MIN_SAMPLES) {
      observations.reliability =
        Math.round((bucket.accepted / settled) * 1e6) / 1e6;
    } else if (settled > 0) {
      bump(localSkips, 'insufficient_samples');
    }

    const hasFactor =
      observations.cost !== undefined ||
      observations.reliability !== undefined ||
      observations.latency !== undefined;

    byBackend[backend] = {
      observations,
      source: hasFactor ? 'accepted-runs' : 'none',
      samples: {
        accepted: bucket.accepted,
        failed: bucket.failed,
        withCost: bucket.costs.length,
        timed: bucket.hours.length,
      },
      skips: skipList(localSkips),
    };
  }

  return {
    version: OUTCOME_METRICS_VERSION,
    byBackend,
    skips: skipList(cohortSkips),
  };
}

/** Attach outcome observations onto a candidate map keyed by backend. */
export function outcomeObservationsForBackend(
  result: ObserveOutcomeMetricsResult,
  backend: RunnerId,
): RouterCandidateObservations | undefined {
  const entry = result.byBackend[backend];
  if (!entry || entry.source === 'none') return undefined;
  const { cost, reliability, latency } = entry.observations;
  if (cost === undefined && reliability === undefined && latency === undefined) {
    return undefined;
  }
  return {
    ...(cost !== undefined ? { cost } : {}),
    ...(reliability !== undefined ? { reliability } : {}),
    ...(latency !== undefined ? { latency } : {}),
  };
}
