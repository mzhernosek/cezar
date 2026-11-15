import { describe, expect, it } from 'vitest';
import type { UsageWindowsSnapshot } from '@open-mercato/cezar-contract';
import {
  observeQuota,
  observeQuotaFromError,
  observeQuotaFromWindows,
  quotaWindowReset,
} from './quota-observations.ts';

/**
 * ROUTE-207 — quota observations read only existing mechanisms' answers and mark
 * their sources. The fixtures use the same terminal-error texts the run engine's
 * own suites pin (`agent-failure-class.test.ts`, `usage-limit.test.ts`), so this
 * module can never drift from what fallback and auto-resume act on.
 */

/** Claude's machine-readable envelope — evidence `claude-marker`, reliability `confirmed`. */
const NOW = Date.parse('2026-11-15T12:00:00Z');

const snapshot = (windows: UsageWindowsSnapshot['windows']): UsageWindowsSnapshot => ({
  provider: 'claude',
  source: 'claude-stream',
  observedAt: NOW - 60_000,
  binding: { provider: 'claude', accountId: 'acc-1', profilePath: '/home/u/.claude' },
  windows,
});

describe('observeQuotaFromError', () => {
  it('distinguishes an exhaustion from a throttle', () => {
    const exhausted = observeQuotaFromError('API error: insufficient_quota — exceeded your current quota', NOW);
    expect(exhausted?.state).toBe('exhausted');
    expect(exhausted).toMatchObject({ source: 'agent-failure-classifier' });

    const throttled = observeQuotaFromError('rate limit exceeded, too many requests, try again in 42 minutes', NOW);
    expect(throttled?.state).toBe('throttled');
    expect(throttled).toMatchObject({ source: 'agent-failure-classifier' });
  });

  it('reads the reset instant off the Claude marker and marks it confirmed', () => {
    const epochSec = Math.floor(NOW / 1000) + 3_600;
    const obs = observeQuotaFromError(`Claude AI usage limit reached|${epochSec}`, NOW);
    expect(obs?.state).toBe('exhausted');
    expect(obs?.resetAt).toBe(epochSec * 1000);
    expect(obs?.evidence).toBe('claude-marker');
    expect(obs?.reliability).toBe('confirmed');
  });

  it('allows an exhaustion with NO parseable reset — no invented window', () => {
    const obs = observeQuotaFromError('out of credits: quota exceeded', NOW);
    expect(obs?.state).toBe('exhausted');
    expect(obs?.resetAt).toBeUndefined();
    expect(obs?.usedPercent).toBeUndefined();
  });

  it('classifies an auth error as auth, not a quota state', () => {
    const obs = observeQuotaFromError('Not logged in · Please run /login', NOW);
    expect(obs?.state).toBe('auth');
    expect(obs?.resetAt).toBeUndefined();
  });

  it('an unrelated error says nothing — the caller decides what unknown means', () => {
    expect(observeQuotaFromError('Error running tool: file not found', NOW)).toBeNull();
    expect(observeQuotaFromError(undefined, NOW)).toBeNull();
    expect(observeQuotaFromError('   ', NOW)).toBeNull();
  });
});

describe('observeQuotaFromWindows', () => {
  it('a live blocked window is exhausted, with the provider-reported share only', () => {
    const obs = observeQuotaFromWindows(
      snapshot([
        { id: 'five-hour', kind: 'five-hour', applicability: 'all', models: [], resetsAt: NOW + 3_600_000,
          durationMinutes: 300, usedPercent: 100, status: 'blocked', observedAt: NOW - 60_000 },
      ]),
      NOW,
    );
    expect(obs).toMatchObject({ state: 'exhausted', source: 'usage-windows', usedPercent: 100, windowId: 'five-hour' });
    expect(obs.resetAt).toBe(NOW + 3_600_000);
  });

  it('a window whose reset already passed is no longer blocking — unknown, no stale numbers', () => {
    const obs = observeQuotaFromWindows(
      snapshot([
        { id: 'w1', kind: 'weekly', applicability: 'all', models: [], resetsAt: NOW - 1_000,
          durationMinutes: 10_080, usedPercent: 100, status: 'blocked', observedAt: NOW - 60_000 },
      ]),
      NOW,
    );
    expect(obs).toEqual({ state: 'unknown', source: 'usage-windows', reliability: 'unknown' });
  });

  it('an unknown-status window is unknown WITHOUT numbers', () => {
    const obs = observeQuotaFromWindows(
      snapshot([
        { id: 'w1', kind: 'primary', applicability: 'unknown', models: [], resetsAt: null,
          durationMinutes: null, usedPercent: null, status: 'unknown', observedAt: NOW - 60_000 },
      ]),
      NOW,
    );
    expect(obs).toEqual({ state: 'unknown', source: 'usage-windows', reliability: 'unknown' });
  });
});

describe('observeQuota', () => {
  it('error evidence outranks the provider-reported windows', () => {
    const obs = observeQuota({
      error: 'Not logged in · Please run /login',
      snapshot: snapshot([
        { id: 'w1', kind: 'five-hour', applicability: 'all', models: [], resetsAt: NOW + 1_000,
          durationMinutes: 300, usedPercent: 100, status: 'blocked', observedAt: NOW - 60_000 },
      ]),
    }, NOW);
    expect(obs?.state).toBe('auth');
    expect(obs?.source).toBe('agent-failure-classifier');
  });

  it('no evidence at all is an explicit unknown with no numbers', () => {
    expect(observeQuota({}, NOW)).toEqual({ state: 'unknown', source: 'none', reliability: 'unknown' });
  });

  it('a null snapshot falls through to unknown, not to a crash', () => {
    expect(observeQuota({ snapshot: null }, NOW)).toEqual({ state: 'unknown', source: 'none', reliability: 'unknown' });
  });
});

describe('quotaWindowReset', () => {
  it('flips only throttled/exhausted observations whose reset has passed', () => {
    expect(quotaWindowReset({ state: 'throttled', source: 'agent-failure-classifier', reliability: 'reported', resetAt: NOW - 1 }, NOW)).toBe(true);
    expect(quotaWindowReset({ state: 'exhausted', source: 'usage-windows', reliability: 'reported', resetAt: NOW + 1 }, NOW)).toBe(false);
    // No reset named — nothing to reset, so never "reset" by the clock alone.
    expect(quotaWindowReset({ state: 'exhausted', source: 'agent-failure-classifier', reliability: 'reported' }, NOW)).toBe(false);
    expect(quotaWindowReset({ state: 'unknown', source: 'none', reliability: 'unknown', resetAt: NOW - 1 }, NOW)).toBe(false);
  });
});
