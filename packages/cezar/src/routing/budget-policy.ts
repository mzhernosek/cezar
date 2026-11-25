/**
 * ROUTE-209 — per-task / per-account / per-project soft/hard USD budgets, and the paid-overage
 * switch (default OFF).
 *
 * Pure over its input: spend figures and caps come from the caller (run records' `costUsd` /
 * reserved `dispatch.budgetUsd`, and `routing.budgets` from the policy config). No I/O and no
 * invented remaining-quota numbers — soft/hard only act on reported spend the store already has.
 *
 * Concurrent children under one parent still carve through `remainingBudgetUsd` in
 * `dispatch/engine.ts`; this module admits account/project ceilings and the overage policy the
 * queue and Settings share.
 */

import type { RoutingBudgetCap, RoutingBudgets } from '@open-mercato/cezar-contract';
import { isTerminalStatus } from '../dispatch/engine.ts';

export type BudgetAdmission =
  | { admitted: true; softExceeded?: boolean }
  /** Hard refuse — only liftable by raising the cap or setting `paidOverage: true`. */
  | { admitted: false; reason: 'hard-cap'; softExceeded?: boolean };

/**
 * May spend continue at `spent + additional` under this cap?
 *
 * - No hard → always admitted (soft may still flag).
 * - Hard reached and `paidOverage` is not true → refuse.
 * - Hard reached and `paidOverage: true` → admit as soft-exceeded (explicit paid path).
 * - Soft reached (under hard or alone) → admit with `softExceeded: true`.
 */
export function admitBudget(input: {
  spent: number;
  additional?: number;
  cap?: RoutingBudgetCap;
  paidOverage?: boolean;
}): BudgetAdmission {
  const projected = input.spent + (input.additional ?? 0);
  const soft = input.cap?.soft;
  const hard = input.cap?.hard;
  const softExceeded = soft !== undefined && projected >= soft;

  if (hard !== undefined && projected >= hard) {
    if (input.paidOverage === true) {
      return { admitted: true, softExceeded: true };
    }
    return { admitted: false, reason: 'hard-cap', ...(softExceeded ? { softExceeded: true } : {}) };
  }
  return softExceeded ? { admitted: true, softExceeded: true } : { admitted: true };
}

/**
 * What one run has already committed against a spend ceiling: settled runs charge actual
 * `costUsd` (falling back to their reserved budget when cost is missing/zero — same rule as
 * `remainingBudgetUsd`), and in-flight runs reserve their full `dispatch.budgetUsd` (or the
 * cost so far when they have no ceiling of their own).
 */
export function committedSpendUsd(run: {
  status: string;
  costUsd?: number;
  dispatch?: { budgetUsd?: number };
}): number {
  const reserved = run.dispatch?.budgetUsd ?? 0;
  const settledCost = run.costUsd !== undefined && run.costUsd > 0 ? run.costUsd : undefined;
  if (isTerminalStatus(run.status)) return settledCost ?? reserved;
  return reserved > 0 ? reserved : (run.costUsd ?? 0);
}

/** Minimal run shape spend admission needs — callers may pass fuller records. */
export type SpendRun = {
  id?: string;
  status: string;
  costUsd?: number;
  runner?: string;
  agentProfile?: string;
  dispatch?: { budgetUsd?: number };
};

/** Sum of committed spend across runs that match `include`. */
export function sumCommittedSpendUsd<T extends SpendRun>(
  runs: readonly T[],
  include: (run: T) => boolean = () => true,
): number {
  return runs.reduce((sum, run) => (include(run) ? sum + committedSpendUsd(run) : sum), 0);
}

/**
 * Effective budgets after project-over-global merge. Nested caps replace as a whole (a project's
 * soft alone does not inherit the global hard). Absent on both layers → undefined (uncapped).
 */
export function mergeRoutingBudgets(
  global: RoutingBudgets | undefined,
  project: RoutingBudgets | undefined,
): RoutingBudgets | undefined {
  if (!global && !project) return undefined;
  const paidOverage = project?.paidOverage ?? global?.paidOverage;
  const taskUsd = project?.taskUsd ?? global?.taskUsd;
  const accountUsd = project?.accountUsd ?? global?.accountUsd;
  const projectUsd = project?.projectUsd ?? global?.projectUsd;
  if (!taskUsd && !accountUsd && !projectUsd && paidOverage === undefined) return undefined;
  return {
    ...(taskUsd ? { taskUsd } : {}),
    ...(accountUsd ? { accountUsd } : {}),
    ...(projectUsd ? { projectUsd } : {}),
    ...(paidOverage !== undefined ? { paidOverage } : {}),
  };
}

/** Paid overage is OFF unless the merged policy sets an explicit `true`. */
export function paidOverageEnabled(budgets: RoutingBudgets | undefined): boolean {
  return budgets?.paidOverage === true;
}

/**
 * Resolve the task hard ceiling to seed onto a new run: an explicit task budget wins; otherwise
 * the policy hard applies; when both exist and overage is off, the lower wins (policy is a ceiling).
 */
export function resolveTaskHardBudgetUsd(input: {
  explicitBudgetUsd?: number;
  budgets?: RoutingBudgets;
}): number | undefined {
  const hard = input.budgets?.taskUsd?.hard;
  const explicit = input.explicitBudgetUsd;
  if (explicit === undefined) return hard;
  if (hard === undefined) return explicit;
  if (paidOverageEnabled(input.budgets)) return explicit;
  return Math.min(explicit, hard);
}
