/**
 * ROUTE-206 — the live quota readings the queue's routing pass and the simulator (ROUTE-205)
 * share. Extracted from `server/routing-routes.ts` so both readers answer from the SAME
 * stored snapshots — the queue and the simulator cannot disagree.
 *
 * Read-only: the stored windows are read as they are, and an account with no stored window
 * contributes NOTHING (the router treats an absent observation as neutral — never as
 * "no quota").
 */

import type { RunnerId } from '../core/agent-runner.ts';
import { observeQuotaFromWindows, type QuotaObservation } from './quota-observations.ts';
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
