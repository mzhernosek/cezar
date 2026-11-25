/**
 * ROUTE-206 — the live quota readings the queue's routing pass and the simulator (ROUTE-205)
 * share. Extracted from `server/routing-routes.ts` so both readers answer from the SAME
 * stored snapshots — the queue and the simulator cannot disagree.
 *
 * ROUTE-210 — outcome observations (cost/reliability/latency) from accepted-run
 * history travel the same path: one pure derivation, shared by the queue and the
 * simulator, so a dry-run cannot disagree with what dequeue would pick.
 *
 * ROUTE-211 — optional learned preferences (Laplace by risk class) share this path
 * too when the caller has opted in; absent samples contribute nothing.
 *
 * Read-only: the stored windows are read as they are, and an account with no stored window
 * contributes NOTHING (the router treats an absent observation as neutral — never as
 * "no quota"). Absent outcome samples likewise contribute nothing.
 */

import type { RoutingRiskClass } from '@open-mercato/cezar-contract';
import type { RunnerId } from '../core/agent-runner.ts';
import { observeQuotaFromWindows, type QuotaObservation } from './quota-observations.ts';
import {
  observeOutcomeMetrics,
  outcomeObservationsForBackend,
  type ObserveOutcomeMetricsResult,
  type OutcomeTaskRow,
} from './outcome-observations.ts';
import {
  learnedPreferenceForBackend,
  observeLearnedPreferences,
  type LearnedOutcomeRow,
  type ObserveLearnedPreferencesResult,
} from './learned-recommender.ts';
import type { RouterCandidateObservations } from './router.ts';
import { defaultAgentAccountStore, loadAgentAccounts } from '../workspace/agent-accounts.ts';
import { selectProfile } from '../workspace/agent-profiles.ts';
import { latestUsageWindowsFor } from '../workspace/usage-windows.ts';

/** The providers whose usage windows this machine records (`usage-windows.ts` binds these two). */
const USAGE_PROVIDERS = ['claude', 'codex'] as const;

/** The quota readings this machine already knows, per backend. */
export async function readStoredQuotaObservations(
  repoRoot: string,
  now: number,
): Promise<Partial<Record<RunnerId, QuotaObservation>>> {
  const out: Partial<Record<RunnerId, QuotaObservation>> = {};
  const store = await loadAgentAccounts().catch(() => defaultAgentAccountStore());
  for (const provider of USAGE_PROVIDERS) {
    const profile = selectProfile(store, { provider, repoRoot });
    const snapshot = latestUsageWindowsFor({
      provider,
      accountId: profile.id,
      profilePath: profile.path,
    });
    if (!snapshot) continue;
    out[provider] = observeQuotaFromWindows(snapshot, now);
  }
  return out;
}

/**
 * Derive outcome observations from allowlisted settled-run rows. Pure wrapper
 * around `observeOutcomeMetrics` so the queue and the simulator share one call.
 */
export function readOutcomeObservations(rows: readonly OutcomeTaskRow[]): {
  result: ObserveOutcomeMetricsResult;
  byBackend: Partial<Record<RunnerId, RouterCandidateObservations>>;
} {
  const result = observeOutcomeMetrics(rows);
  const byBackend: Partial<Record<RunnerId, RouterCandidateObservations>> = {};
  for (const backend of Object.keys(result.byBackend) as RunnerId[]) {
    const observations = outcomeObservationsForBackend(result, backend);
    if (observations) byBackend[backend] = observations;
  }
  return { result, byBackend };
}

/**
 * ROUTE-211 — learned preferences for one risk class. Pure wrapper so the queue
 * and the simulator share one call. Caller must already have opted in.
 */
export function readLearnedPreferences(
  rows: readonly LearnedOutcomeRow[],
  input: { riskClass: RoutingRiskClass; minSamples?: number },
): {
  result: ObserveLearnedPreferencesResult;
  byBackend: Partial<Record<RunnerId, number>>;
} {
  const result = observeLearnedPreferences(rows, input);
  const byBackend: Partial<Record<RunnerId, number>> = {};
  for (const backend of Object.keys(result.byBackend) as RunnerId[]) {
    const preference = learnedPreferenceForBackend(result, backend);
    if (preference !== undefined) byBackend[backend] = preference;
  }
  return { result, byBackend };
}

/**
 * Merge ROUTE-210 outcome factors with an optional ROUTE-211 learned preference.
 * Either side may be absent — never invent a rank.
 */
export function mergeCandidateObservations(
  outcome: RouterCandidateObservations | undefined,
  learned: number | undefined,
): RouterCandidateObservations | undefined {
  if (!outcome && learned === undefined) return undefined;
  return {
    ...(outcome ?? {}),
    ...(learned !== undefined ? { learned } : {}),
  };
}
