import { describe, expect, it } from 'vitest';
import { kimiUsageWindows } from './kimi-usage-probe.ts';

describe('Kimi quota metadata', () => {
  it('distinguishes five-hour, weekly and monthly windows and normalizes ratios', () => {
    const windows = kimiUsageWindows({ usages: {
      limit_5h: { used_ratio: '0.12', reset_time: '2026-12-06T21:00:00Z' },
      limit_7d: { used_ratio: 0.75 }, limit_month_code: { used_ratio: 1 },
    } }, 123);
    expect(windows).toMatchObject([
      { kind: 'five-hour', usedPercent: 12, durationMinutes: 300, observedAt: 123 },
      { kind: 'weekly', usedPercent: 75, durationMinutes: 10080, resetsAt: null },
      { limitId: 'Monthly coding', usedPercent: 100, status: 'blocked' },
    ]);
  });
  it('refuses malformed ratios instead of inventing a zero balance', () => {
    expect(() => kimiUsageWindows({ usages: { limit_5h: { used_ratio: 'unknown' } } })).toThrow();
  });
});
