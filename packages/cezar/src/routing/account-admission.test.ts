import { describe, expect, it } from 'vitest';
import { accountCapFor, admitAccount, cooldownRetryAt } from './account-admission.ts';

/**
 * ROUTE-206 — the account admission rules the queue enforces, pinned in isolation:
 * cap resolution (account-specific beats backend-wide, absent = uncapped), the admit
 * verdict (cooldown first, then cap), and the earliest-instant computation that splits a
 * transient cooldown from a permanent block.
 */

describe('accountCapFor', () => {
  it('prefers the account-specific entry over the backend-wide one', () => {
    const caps = { claude: 2, 'claude:work': 1 };
    expect(accountCapFor(caps, 'claude:work')).toBe(1);
    expect(accountCapFor(caps, 'claude:personal')).toBe(2);
    expect(accountCapFor(caps, 'codex:default')).toBeUndefined();
  });

  it('treats absent caps as uncapped — the zero-config default', () => {
    expect(accountCapFor(undefined, 'claude:default')).toBeUndefined();
    expect(accountCapFor({}, 'claude:default')).toBeUndefined();
  });
});

describe('admitAccount', () => {
  const now = 1_000_000;

  it('admits an uncapped account outside any cooldown', () => {
    expect(admitAccount({ occupied: 99, now })).toEqual({ admitted: true });
  });

  it('refuses at the cap and admits below it', () => {
    expect(admitAccount({ occupied: 2, cap: 2, now })).toEqual({ admitted: false, reason: 'account-cap' });
    expect(admitAccount({ occupied: 1, cap: 2, now })).toEqual({ admitted: true });
  });

  it('refuses inside a cooldown, names when it lifts, and admits once it has passed', () => {
    expect(admitAccount({ occupied: 0, cooldownUntil: now + 5000, now })).toEqual({
      admitted: false,
      reason: 'cooldown',
      retryAt: now + 5000,
    });
    expect(admitAccount({ occupied: 0, cooldownUntil: now, now })).toEqual({ admitted: true });
    expect(admitAccount({ occupied: 0, cooldownUntil: now - 1, now })).toEqual({ admitted: true });
  });

  it('checks the cooldown before the cap — the cooldown carries the retry instant', () => {
    expect(admitAccount({ occupied: 5, cap: 1, cooldownUntil: now + 5000, now })).toEqual({
      admitted: false,
      reason: 'cooldown',
      retryAt: now + 5000,
    });
  });
});

describe('cooldownRetryAt', () => {
  const now = 1_000_000;
  const cooling = { available: true, quotaState: 'exhausted', resetAt: now + 60_000 };

  it('is the soonest reset when every available candidate is quota-cooling', () => {
    expect(
      cooldownRetryAt(
        [cooling, { available: true, quotaState: 'throttled', resetAt: now + 30_000 }, { available: false }],
        now,
      ),
    ).toBe(now + 30_000);
  });

  it('is undefined when the block is not a pure cooldown (a permanent block fails instead)', () => {
    expect(cooldownRetryAt([cooling, { available: true }], now)).toBeUndefined();
    expect(cooldownRetryAt([cooling, { available: true, quotaState: 'auth' }], now)).toBeUndefined();
    expect(cooldownRetryAt([cooling, { available: true, quotaState: 'exhausted' }], now)).toBeUndefined();
    expect(cooldownRetryAt([{ available: false }], now)).toBeUndefined();
    expect(cooldownRetryAt([], now)).toBeUndefined();
  });

  it('ignores resets that already passed — an expired window is not a cooldown', () => {
    expect(cooldownRetryAt([{ available: true, quotaState: 'exhausted', resetAt: now - 1 }], now)).toBeUndefined();
  });
});
