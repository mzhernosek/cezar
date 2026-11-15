/**
 * ROUTE-207 — quota observations for the router (ROUTE-204/206), over the mechanisms
 * that already own the facts. It classifies NO new error text and invents NO numbers:
 *
 *  - exhaustion vs throttle vs auth — `core/usage-limit.ts` (`isUsageExhaustion`,
 *    `isUsageLimitMessage`, `parseUsageLimit`) and `core/agent-failure-class.ts`
 *    (`classifyAgentFailure`), the same classifiers the fallback spec
 *    (2026-10-20-agent-usage-limit-fallback §Detection) and the run engine already gate on;
 *  - window resets — those classifiers' `resetAt`, plus the contract's
 *    `UsageWindowsSnapshot` (`workspace/usage-windows.ts`) where a provider reported one;
 *  - no evidence at all — an explicit `unknown`, with NO numbers attached
 *    (gap-analysis: "никогда точные числа без подтверждения" — `usedPercent` travels
 *    only when a provider reported it, and then only as `source: 'usage-windows'`).
 *
 * Every observation carries its source and reliability so the decision record can show
 * WHY it believed the answer — the marking the card asks for on unreliable sources.
 *
 * Pure over its input: no I/O, no clock of its own (`now` is injected, like
 * `parseUsageLimit`'s), so the router and the simulator cannot disagree.
 */

import { z } from 'zod';
import { classifyAgentFailure } from '../core/agent-failure-class.ts';
import { isUsageExhaustion, isUsageLimitMessage, parseUsageLimit } from '../core/usage-limit.ts';
import { isUsageWindowBlocking } from '../workspace/usage-windows.ts';
import type { UsageWindowsSnapshot, UsageWindow } from '@open-mercato/cezar-contract';
import {
  routingQuotaReliabilitySchema,
  routingQuotaSourceSchema,
  routingQuotaStateSchema,
} from '@open-mercato/cezar-contract';

/**
 * The closed vocabularies as zod schemas, so the decision journal (ROUTE-204) and the simulator
 * (ROUTE-205) re-use the ONE definition instead of re-declaring the unions. The definition lives
 * in the contract, because the HTTP surface reports the same vocabulary.
 */
export const quotaStateSchema = routingQuotaStateSchema;
export const quotaSourceSchema = routingQuotaSourceSchema;
export const quotaReliabilitySchema = routingQuotaReliabilitySchema;

/** What the router may admit/defer on. `auth` is the account's state, not a quota one. */
export type QuotaState = z.infer<typeof quotaStateSchema>;

/**
 * Where the observation came from, and how much to trust it:
 *  - `agent-failure-classifier` — the terminal error's own class, the same evidence
 *    fallback and auto-resume act on (reliable when the text was machine-readable);
 *  - `usage-windows` — a provider-reported window snapshot (`usage-windows.json`);
 *  - `none` — nothing observed; the answer is explicitly `unknown`.
 */
export type QuotaSource = z.infer<typeof quotaSourceSchema>;

/** How confirmed the reading is: a parsed marker beats prose, prose beats nothing. */
export type QuotaReliability = z.infer<typeof quotaReliabilitySchema>;

export interface QuotaObservation {
  state: QuotaState;
  source: QuotaSource;
  reliability: QuotaReliability;
  /**
   * Earliest safe reset instant (epoch ms), only when the evidence named one. A
   * throttled/exhausted state without a reset is legal — the fallback spec's holds
   * follow the same rule ("only when a reset time can be parsed").
   */
  resetAt?: number;
  /** Which evidence shape carried it — `parseUsageLimit`'s own `evidence`. */
  evidence?: string;
  /**
   * Provider-reported usage share, present ONLY when a snapshot carried a number
   * (source `usage-windows`). Never computed, never guessed.
   */
  usedPercent?: number;
  /** The window id behind a `usage-windows` reading, for the decision record. */
  windowId?: string;
}

/**
 * Observe an account's quota from ONE terminal agent error. Answers `null` only when
 * the text says nothing about quota/auth at all — the caller then falls through to the
 * windows snapshot or the explicit `unknown`.
 */
export function observeQuotaFromError(error: string | undefined, now = Date.now()): QuotaObservation | null {
  if (!error || error.trim() === '') return null;
  // auth first: a bad login is not a quota state, and the classifier owns that order.
  if (classifyAgentFailure(error) === 'auth') {
    return { state: 'auth', source: 'agent-failure-classifier', reliability: 'reported' };
  }
  if (isUsageExhaustion(error)) {
    const hit = parseUsageLimit(error, now);
    return {
      state: 'exhausted',
      source: 'agent-failure-classifier',
      reliability: hit?.evidence === 'claude-marker' ? 'confirmed' : 'reported',
      ...(hit ? { resetAt: hit.resetAt.getTime(), evidence: hit.evidence } : {}),
    };
  }
  if (isUsageLimitMessage(error)) {
    const hit = parseUsageLimit(error, now);
    return {
      state: 'throttled',
      source: 'agent-failure-classifier',
      reliability: hit?.evidence === 'claude-marker' ? 'confirmed' : 'reported',
      ...(hit ? { resetAt: hit.resetAt.getTime(), evidence: hit.evidence } : {}),
    };
  }
  return null;
}

/**
 * Observe from a provider-reported windows snapshot. The snapshot's own rules decide:
 * `isUsageWindowBlocking` for a live block, `futureUsageWindows` for what is still
 * coming. A reported `usedPercent` travels as-is, marked `reported`; a `null` share
 * never becomes a number here. A snapshot with nothing decisive is `unknown` —
 * WITHOUT numbers, exactly as the acceptance asks.
 */
export function observeQuotaFromWindows(snapshot: UsageWindowsSnapshot, now = Date.now()): QuotaObservation {
  const from = (window: UsageWindow, state: QuotaState): QuotaObservation => ({
    state,
    source: 'usage-windows',
    reliability: 'reported',
    ...(window.resetsAt !== null ? { resetAt: window.resetsAt } : {}),
    ...(window.usedPercent !== null ? { usedPercent: window.usedPercent } : {}),
    windowId: window.id,
  });
  const blocked = snapshot.windows.find((w) => isUsageWindowBlocking(w, now));
  if (blocked) return from(blocked, 'exhausted');
  return { state: 'unknown', source: 'usage-windows', reliability: 'unknown' };
}

/**
 * The one call ROUTE-206's admission needs: error evidence outranks the provider's own
 * reported windows (it is about THIS failure, not a steady-state report), and neither
 * speaking is an explicit `unknown` with no numbers — never a guess dressed as data.
 */
export function observeQuota(
  input: { error?: string; snapshot?: UsageWindowsSnapshot | null },
  now = Date.now(),
): QuotaObservation {
  const fromError = observeQuotaFromError(input.error, now);
  if (fromError) return fromError;
  if (input.snapshot) return observeQuotaFromWindows(input.snapshot, now);
  return { state: 'unknown', source: 'none', reliability: 'unknown' };
}

/** A throttled observation's reset has passed, or was never named — the window lifted. */
export function quotaWindowReset(observation: QuotaObservation, now = Date.now()): boolean {
  if (observation.state !== 'throttled' && observation.state !== 'exhausted') return false;
  return observation.resetAt !== undefined && observation.resetAt <= now;
}
