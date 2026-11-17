/**
 * CI-401 read seam for GIT-304 — SHA-bound check aggregation readiness.
 *
 * Pure over a snapshot: controllers / mock providers feed `CiCheck[]` from
 * `getBuildStatus`; this module never calls a forge. Skipped, missing, wrong
 * SHA and revoked token always block readiness (GIT-304 acceptance).
 */

import {
  type CiCheck,
  type CiCheckState,
  type CiReadiness,
  type CiReadinessInput,
} from './types.ts';

const SHA_RE = /^[0-9a-f]{7,64}$/i;

/** Normalize a commit SHA for equality checks (lowercase, trimmed). */
export function normalizeCiSha(sha: string): string {
  return sha.trim().toLowerCase();
}

/** True when both look like the same commit (prefix match, ≥7 hex chars). */
export function ciShasMatch(a: string, b: string): boolean {
  const left = normalizeCiSha(a);
  const right = normalizeCiSha(b);
  if (!SHA_RE.test(left) || !SHA_RE.test(right)) return false;
  const n = Math.min(left.length, right.length);
  if (n < 7) return false;
  return left.slice(0, n) === right.slice(0, n);
}

const BLOCKING_FAILURE: ReadonlySet<CiCheckState> = new Set([
  'failure',
  'cancelled',
  'unknown',
]);

const PENDING: ReadonlySet<CiCheckState> = new Set(['queued', 'in_progress']);

/**
 * Evaluate whether CI evidence is ready for the expected head SHA.
 * Fail-closed: empty, skipped, missing required, wrong SHA, revoked token.
 */
export function evaluateCiChecksReadiness(input: CiReadinessInput): CiReadiness {
  if (input.tokenRevoked) {
    return { ready: false, reason: 'CI credentials revoked or unusable', code: 'token_revoked' };
  }

  const expected = normalizeCiSha(input.expectedSha);
  if (!SHA_RE.test(expected)) {
    return { ready: false, reason: 'expected SHA is invalid', code: 'wrong_sha' };
  }

  const checks = [...input.checks];
  if (checks.length === 0) {
    return {
      ready: false,
      reason: 'no CI checks reported for this SHA',
      code: 'empty',
      headSha: expected,
      checks,
    };
  }

  for (const check of checks) {
    if (!ciShasMatch(check.commitSha, expected)) {
      return {
        ready: false,
        reason: `check "${check.name}" targets ${normalizeCiSha(check.commitSha)}, expected ${expected}`,
        code: 'wrong_sha',
        headSha: expected,
        checks,
      };
    }
  }

  if (checks.some((c) => c.state === 'skipped')) {
    return {
      ready: false,
      reason: 'one or more required CI checks were skipped',
      code: 'skipped',
      headSha: expected,
      checks,
    };
  }

  const required = input.requiredNames ?? [];
  if (required.length > 0) {
    const present = new Set(checks.map((c) => c.name));
    const missing = required.filter((name) => !present.has(name));
    if (missing.length > 0) {
      return {
        ready: false,
        reason: `missing required CI checks: ${missing.join(', ')}`,
        code: 'missing',
        headSha: expected,
        checks,
      };
    }
  }

  const relevant: CiCheck[] =
    required.length > 0 ? checks.filter((c) => required.includes(c.name)) : checks;

  for (const check of relevant) {
    if (BLOCKING_FAILURE.has(check.state)) {
      return {
        ready: false,
        reason: `CI check "${check.name}" is ${check.state}`,
        code: 'failed',
        headSha: expected,
        checks,
      };
    }
    if (PENDING.has(check.state) || check.state === 'neutral') {
      return {
        ready: false,
        reason: `CI check "${check.name}" is still ${check.state}`,
        code: 'pending',
        headSha: expected,
        checks,
      };
    }
  }

  return { ready: true, headSha: expected, checks };
}

/**
 * Collapse a check list into a single build-level state for `getBuildStatus`.
 * Empty → unknown; any failure/cancelled → failure; any pending → in_progress;
 * any skipped (with no failure) → skipped; else success.
 */
export function rollupCiCheckState(checks: readonly CiCheck[]): CiCheckState {
  if (checks.length === 0) return 'unknown';
  if (checks.some((c) => c.state === 'failure' || c.state === 'cancelled')) return 'failure';
  if (checks.some((c) => c.state === 'queued' || c.state === 'in_progress')) return 'in_progress';
  if (checks.some((c) => c.state === 'unknown')) return 'unknown';
  if (checks.some((c) => c.state === 'skipped')) return 'skipped';
  if (checks.every((c) => c.state === 'success' || c.state === 'neutral')) {
    return checks.some((c) => c.state === 'neutral') && !checks.some((c) => c.state === 'success')
      ? 'neutral'
      : 'success';
  }
  return 'unknown';
}
