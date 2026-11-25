import { describe, expect, it } from 'vitest';
import {
  admitBudget,
  committedSpendUsd,
  mergeRoutingBudgets,
  paidOverageEnabled,
  resolveTaskHardBudgetUsd,
  sumCommittedSpendUsd,
} from './budget-policy.ts';
import { remainingBudgetUsd } from '../dispatch/engine.ts';
import type { RunRecord } from '../runs/store.ts';

/**
 * ROUTE-209 — soft/hard admission, paid-overage default off, and concurrent children
 * respecting a parent cap (via the existing reservation math).
 */

describe('admitBudget', () => {
  it('admits when no cap is configured — zero-config stays uncapped', () => {
    expect(admitBudget({ spent: 999 })).toEqual({ admitted: true });
  });

  it('flags soft without refusing', () => {
    expect(admitBudget({ spent: 5, cap: { soft: 5, hard: 10 } })).toEqual({
      admitted: true,
      softExceeded: true,
    });
    expect(admitBudget({ spent: 4.9, cap: { soft: 5 } })).toEqual({ admitted: true });
  });

  it('refuses a hard ceiling when paid overage is off (the default)', () => {
    expect(admitBudget({ spent: 10, cap: { hard: 10 } })).toEqual({
      admitted: false,
      reason: 'hard-cap',
    });
    expect(admitBudget({ spent: 9, additional: 2, cap: { hard: 10 }, paidOverage: false })).toEqual({
      admitted: false,
      reason: 'hard-cap',
    });
    expect(paidOverageEnabled(undefined)).toBe(false);
    expect(paidOverageEnabled({ paidOverage: false })).toBe(false);
  });

  it('requires an explicit paidOverage: true to continue past hard', () => {
    expect(admitBudget({ spent: 12, cap: { soft: 5, hard: 10 }, paidOverage: true })).toEqual({
      admitted: true,
      softExceeded: true,
    });
    expect(paidOverageEnabled({ paidOverage: true })).toBe(true);
  });
});

describe('committedSpendUsd / sumCommittedSpendUsd', () => {
  it('reserves an in-flight child\'s full ceiling so concurrent siblings cannot overspend', () => {
    const parent = {
      id: 'p',
      status: 'running',
      costUsd: 1,
      dispatch: { rootRunId: 'p', budgetUsd: 10 },
    } as RunRecord;
    const children: RunRecord[] = [
      {
        id: 'c1',
        status: 'running',
        costUsd: 0.2,
        dispatch: { rootRunId: 'p', parentRunId: 'p', budgetUsd: 4 },
      } as RunRecord,
      {
        id: 'c2',
        status: 'queued',
        dispatch: { rootRunId: 'p', parentRunId: 'p', budgetUsd: 4 },
      } as RunRecord,
    ];
    // Parent remaining after two concurrent reservations: 10 − 1 − 4 − 4 = 1.
    expect(remainingBudgetUsd(parent, children)).toBeCloseTo(1);
    // A third child asking for 2 must see only $1 left — the acceptance pin for concurrent caps.
    expect(remainingBudgetUsd(parent, children)! < 2).toBe(true);

    expect(committedSpendUsd(children[0]!)).toBe(4);
    expect(committedSpendUsd(children[1]!)).toBe(4);
    expect(sumCommittedSpendUsd(children)).toBe(8);
  });

  it('charges a settled child its actual cost and releases the unused reservation', () => {
    expect(
      committedSpendUsd({
        status: 'done',
        costUsd: 1.5,
        dispatch: { budgetUsd: 4 },
      }),
    ).toBe(1.5);
  });
});

describe('mergeRoutingBudgets / resolveTaskHardBudgetUsd', () => {
  it('lets the project replace a global cap wholesale and keeps paidOverage off by default', () => {
    expect(
      mergeRoutingBudgets(
        { taskUsd: { soft: 1, hard: 5 }, paidOverage: false },
        { taskUsd: { hard: 3 } },
      ),
    ).toEqual({ taskUsd: { hard: 3 }, paidOverage: false });
    expect(mergeRoutingBudgets(undefined, undefined)).toBeUndefined();
  });

  it('seeds the policy hard when the task named none, and clamps an explicit overshoot when overage is off', () => {
    expect(resolveTaskHardBudgetUsd({ budgets: { taskUsd: { hard: 7 } } })).toBe(7);
    expect(resolveTaskHardBudgetUsd({ explicitBudgetUsd: 12, budgets: { taskUsd: { hard: 7 } } })).toBe(7);
    expect(
      resolveTaskHardBudgetUsd({
        explicitBudgetUsd: 12,
        budgets: { taskUsd: { hard: 7 }, paidOverage: true },
      }),
    ).toBe(12);
  });
});
