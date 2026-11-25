/**
 * ROUTE-206 — the live quota readings the queue's routing pass and the simulator (ROUTE-205)
 * share. Extracted from `server/routing-routes.ts` so both readers answer from the SAME
 * stored snapshots — the queue and the simulator cannot disagree.
 *
 * ROUTE-210 — outcome observations (cost/reliability/latency) from accepted-run
 * history travel the same path: one pure derivation, shared by the queue and the
 * simulator, so a dry-run cannot disagree with what dequeue would pick.
 *
 * Read-only: the stored windows are read as they are, and an account with no stored window
 * contributes NOTHING (the router treats an absent observation as neutral — never as
 * "no quota"). Absent outcome samples likewise contribute nothing.
 */

import type { RunnerId } from '../core/agent-runner.ts';
import { observeQuotaFromWindows, type QuotaObservation } from './quota-observations.ts';
import {
  observeOutcomeMetrics,
  outcomeObservationsForBackend,
  type ObserveOutcomeMetricsResult,
  type OutcomeTaskRow,
} from './outcome-observations.ts';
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
