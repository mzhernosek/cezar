/**
 * GIT-304 — CI check aggregation per SHA (FR-402 / FR-404 CI half of the gate).
 *
 * Talks to the forge only through the CI-401 read seam (`getBuildStatus` /
 * `getCommitSha`). Skipped, missing required, wrong SHA and revoked token
 * always block readiness. A new head tip clears a stored aggregation record.
 */

import {
  ciShasMatch,
  evaluateCiChecksReadiness,
  normalizeCiSha,
  rollupCiCheckState,
  type CiCheck,
  type CiCheckState,
  type CiProvider,
  type CiReadiness,
} from '../ci/index.ts';

const SHA_RE = /^[0-9a-f]{7,64}$/i;

/** Heuristic for forge auth failures surfaced as `available: false`. */
const REVOKED_RE = /revoked|unusable|unauthorized|401|credential/i;

export type CiAggregationCode =
  | 'wrong_sha'
  | 'missing'
  | 'skipped'
  | 'failed'
  | 'pending'
  | 'token_revoked'
  | 'empty'
  | 'unavailable';

/** Durable snapshot of a successful or blocked aggregation for one head SHA. */
export interface CiCheckRecord {
  headSha: string;
  providerId: string;
  buildId?: string;
  checks: CiCheck[];
  rollup: CiCheckState;
  aggregatedAt: string;
  readiness: CiReadiness;
}

export type CiAggregationResult =
  | {
      ready: true;
      headSha: string;
      providerId: string;
      buildId: string;
      checks: CiCheck[];
      rollup: CiCheckState;
      record: CiCheckRecord;
    }
  | {
      ready: false;
      reason: string;
      code: CiAggregationCode;
      headSha?: string;
      providerId: string;
      buildId?: string;
      checks?: CiCheck[];
      rollup?: CiCheckState;
      /** True when a stored record targets a different SHA than the current tip. */
      stale?: boolean;
      record?: CiCheckRecord;
    };

export interface AggregateCiChecksInput {
  /** GitHub Actions (or other) provider — only read methods are used. */
  provider: CiProvider;
  /** Exact head SHA the gate is evaluating. */
  headSha: string;
  /** When set, every name must appear with a non-blocking state. */
  requiredNames?: readonly string[];
  /** When set, also verify `getCommitSha(buildId)` matches `headSha`. */
  buildId?: string;
  now?: () => number;
}

function looksRevoked(reason: string): boolean {
  return REVOKED_RE.test(reason);
}

/**
 * Merge checks that share a name: prefer failure/cancelled/skipped over
 * pending over success. Same-name rows from one SHA collapse to one verdict.
 */
export function mergeCiChecksByName(checks: readonly CiCheck[]): CiCheck[] {
  const rank = (state: CiCheckState): number => {
    switch (state) {
      case 'failure':
      case 'cancelled':
        return 0;
      case 'skipped':
        return 1;
      case 'unknown':
        return 2;
      case 'queued':
      case 'in_progress':
      case 'neutral':
        return 3;
      case 'success':
        return 4;
      default:
        return 2;
    }
  };

  const byName = new Map<string, CiCheck>();
  for (const check of checks) {
    const prev = byName.get(check.name);
    if (!prev || rank(check.state) < rank(prev.state)) {
      byName.set(check.name, check);
    }
  }
  return [...byName.values()];
}

function block(
  partial: Omit<Extract<CiAggregationResult, { ready: false }>, 'ready'>,
): CiAggregationResult {
  return { ready: false, ...partial };
}

/**
 * Fetch CI evidence for `headSha` through the provider read seam and aggregate
 * it into a single gate verdict. Never invents green from skipped/missing/
 * wrong-SHA/revoked-token evidence.
 */
export async function aggregateCiChecksForSha(
  input: AggregateCiChecksInput,
): Promise<CiAggregationResult> {
  const providerId = input.provider.id;
  const headSha = normalizeCiSha(input.headSha);
  if (!SHA_RE.test(headSha)) {
    return block({
      reason: 'head SHA is invalid',
      code: 'wrong_sha',
      providerId,
    });
  }

  if (input.buildId) {
    const shaResult = await input.provider.getCommitSha({ buildId: input.buildId });
    if (!shaResult.available) {
      return block({
        reason: shaResult.reason,
        code: looksRevoked(shaResult.reason) ? 'token_revoked' : 'unavailable',
        headSha,
        providerId,
        buildId: input.buildId,
      });
    }
    if (!ciShasMatch(shaResult.commitSha, headSha)) {
      return block({
        reason: `build ${input.buildId} is for ${normalizeCiSha(shaResult.commitSha)}, expected ${headSha}`,
        code: 'wrong_sha',
        headSha,
        providerId,
        buildId: input.buildId,
      });
    }
  }

  const status = await input.provider.getBuildStatus({
    commitSha: headSha,
    ...(input.buildId ? { buildId: input.buildId } : {}),
  });

  if (!status.available) {
    if (looksRevoked(status.reason)) {
      return block({
        reason: status.reason,
        code: 'token_revoked',
        headSha,
        providerId,
        buildId: input.buildId,
      });
    }
    // Fail-closed: no forge evidence for this SHA is never green.
    const emptyReadiness = evaluateCiChecksReadiness({
      expectedSha: headSha,
      checks: [],
      requiredNames: input.requiredNames,
    });
    const code: CiAggregationCode =
      !emptyReadiness.ready && emptyReadiness.code === 'empty'
        ? 'empty'
        : !emptyReadiness.ready && emptyReadiness.code === 'missing'
          ? 'missing'
          : 'unavailable';
    return block({
      reason: status.reason,
      code,
      headSha,
      providerId,
      buildId: input.buildId,
      checks: [],
    });
  }

  if (!ciShasMatch(status.commitSha, headSha)) {
    return block({
      reason: `provider returned checks for ${normalizeCiSha(status.commitSha)}, expected ${headSha}`,
      code: 'wrong_sha',
      headSha,
      providerId,
      buildId: status.buildId,
      checks: status.checks,
    });
  }

  const checks = mergeCiChecksByName(status.checks);
  const readiness = evaluateCiChecksReadiness({
    expectedSha: headSha,
    checks,
    requiredNames: input.requiredNames,
  });
  const rollup = rollupCiCheckState(checks);
  const aggregatedAt = new Date((input.now ?? Date.now)()).toISOString();
  const record: CiCheckRecord = {
    headSha,
    providerId,
    buildId: status.buildId,
    checks,
    rollup,
    aggregatedAt,
    readiness,
  };

  if (!readiness.ready) {
    return block({
      reason: readiness.reason,
      code: readiness.code,
      headSha,
      providerId,
      buildId: status.buildId,
      checks,
      rollup,
      record,
    });
  }

  return {
    ready: true,
    headSha,
    providerId,
    buildId: status.buildId,
    checks,
    rollup,
    record,
  };
}

/**
 * Re-evaluate a stored aggregation against the current tip without re-fetching.
 * A tip move marks the record stale and clears readiness (FR-403/404).
 */
export function evaluateStoredCiAggregation(opts: {
  currentHeadSha: string;
  record: CiCheckRecord | null | undefined;
  requiredNames?: readonly string[];
}): CiAggregationResult {
  const providerId = opts.record?.providerId ?? 'unknown';
  const current = normalizeCiSha(opts.currentHeadSha);
  if (!SHA_RE.test(current)) {
    return block({
      reason: 'current head SHA is invalid',
      code: 'wrong_sha',
      providerId,
    });
  }
  if (!opts.record) {
    return block({
      reason: 'no CI aggregation recorded for this SHA',
      code: 'empty',
      headSha: current,
      providerId,
    });
  }
  if (!ciShasMatch(opts.record.headSha, current)) {
    return block({
      reason: 'CI aggregation is stale — head SHA changed; readiness cleared',
      code: 'wrong_sha',
      headSha: current,
      providerId: opts.record.providerId,
      buildId: opts.record.buildId,
      checks: opts.record.checks,
      rollup: opts.record.rollup,
      stale: true,
      record: opts.record,
    });
  }

  const readiness = evaluateCiChecksReadiness({
    expectedSha: current,
    checks: opts.record.checks,
    requiredNames: opts.requiredNames,
  });
  if (!readiness.ready) {
    return block({
      reason: readiness.reason,
      code: readiness.code,
      headSha: current,
      providerId: opts.record.providerId,
      buildId: opts.record.buildId,
      checks: opts.record.checks,
      rollup: opts.record.rollup,
      record: { ...opts.record, readiness },
    });
  }
  return {
    ready: true,
    headSha: current,
    providerId: opts.record.providerId,
    buildId: opts.record.buildId ?? '',
    checks: opts.record.checks,
    rollup: opts.record.rollup,
    record: { ...opts.record, readiness },
  };
}

/**
 * Explicit invalidation: when the branch tip moves, drop the stored record so
 * the gate must re-aggregate for the new SHA.
 */
export function invalidateCiChecksOnShaChange(
  record: CiCheckRecord | null | undefined,
  newHeadSha: string,
): CiCheckRecord | null {
  if (!record) return null;
  if (ciShasMatch(record.headSha, newHeadSha)) return record;
  return null;
}
