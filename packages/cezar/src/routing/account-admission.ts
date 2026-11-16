/**
 * ROUTE-206 — account-level admission for the existing run queue: the concurrency cap and
 * the availability/cooldown verdict for ONE account key.
 *
 * It owns no state and invents no numbers: the account key is `runAccountKey`'s
 * (`<backend>:<accountId>`, in `workflows/run.ts`), the caps come from the routing policy
 * config (`routing.concurrency`, `policy.ts`), the occupancy is counted by the workspace
 * semaphore from the managers' live runs, and the cooldown instant is a quota observation's
 * own `resetAt` (ROUTE-207) — never a duration this module made up.
 *
 * Pure over its input: no I/O and an injected clock, so the queue and the tests cannot
 * disagree.
 */

/**
 * The cap that applies to one account key: the account-specific entry
 * (`claude:work`) wins over the backend-wide one (`claude`); neither means UNCAPPED —
 * the zero-config default keeps the pre-routing behavior.
 */
export function accountCapFor(
  caps: Readonly<Record<string, number>> | undefined,
  accountKey: string,
): number | undefined {
  if (!caps) return undefined;
  const exact = caps[accountKey];
  if (exact !== undefined) return exact;
  const backend = accountKey.split(':', 1)[0];
  return backend ? caps[backend] : undefined;
}

export type AccountAdmission =
  | { admitted: true }
  /** `retryAt` is set only when the refusal lifts on its own (a cooldown with a known end). */
  | { admitted: false; reason: 'account-cap' | 'cooldown'; retryAt?: number };

/**
 * May one more run start on this account NOW? A run is refused when the account is at its
 * configured cap (`occupied >= cap`) or still inside a quota cooldown (`cooldownUntil` lies
 * in the future). An uncapped account outside any cooldown is admitted — the absence of a
 * cap is never a refusal.
 */
export function admitAccount(input: {
  occupied: number;
  cap?: number;
  cooldownUntil?: number;
  now: number;
}): AccountAdmission {
  if (input.cooldownUntil !== undefined && input.cooldownUntil > input.now) {
    return { admitted: false, reason: 'cooldown', retryAt: input.cooldownUntil };
  }
  if (input.cap !== undefined && input.occupied >= input.cap) {
    return { admitted: false, reason: 'account-cap' };
  }
  return { admitted: true };
}

/**
 * The earliest instant a blocked routing decision lifts on its own: the soonest `resetAt`
 * among the candidates that are runnable BUT for a quota cooldown (available CLI, quota
 * exhausted/throttled, reset known and still ahead). `undefined` when the block is not a
 * pure cooldown — then the task is permanently blocked, not deferred.
 */
export function cooldownRetryAt(
  candidates: readonly { available: boolean; quotaState?: string; resetAt?: number }[],
  now: number,
): number | undefined {
  const available = candidates.filter((candidate) => candidate.available);
  if (available.length === 0) return undefined;
  const resets: number[] = [];
  for (const candidate of available) {
    const cooling =
      (candidate.quotaState === 'exhausted' || candidate.quotaState === 'throttled') &&
      candidate.resetAt !== undefined &&
      candidate.resetAt > now;
    if (!cooling) return undefined; // one candidate blocked for another reason — not a pure cooldown
    resets.push(candidate.resetAt as number);
  }
  return Math.min(...resets);
}
