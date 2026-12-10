import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { execFileSync } from 'node:child_process';
import { describe, expect, it } from 'vitest';
import { agentAccountUsageResponseSchema } from '@open-mercato/cezar-contract';
import { grokLocalTotals, grokPlanUsage } from './grok-usage-probe.ts';
import { opencodeGoWindows, opencodeStats, opencodeUsageSql } from './opencode-usage-probe.ts';
import { readUsageSqlite } from './usage-sqlite.ts';
import { usageProbeCache } from './usage-probe-cache.ts';

describe('Grok account usage', () => {
  it('reads native weekly/monthly plan windows and partial readings', () => {
    const result = grokPlanUsage({ status: 'planUsage', period: 'weekly', usedPercent: 36, resetsAtMs: 1797000000000, partialFailure: true }, 123);
    expect(agentAccountUsageResponseSchema.parse(result).windows).toMatchObject([{ kind: 'weekly', durationMinutes: 10080, usedPercent: 36, observedAt: 123 }]);
    expect(result.reason).toMatch(/partial/);
    expect(grokPlanUsage({ status: 'planUsage', period: 'monthly', usedPercent: 100 }).windows[0]).toMatchObject({ limitId: 'Monthly limit', status: 'blocked' });
  });
  it('distinguishes API keys, team limits and unavailable billing from zero usage', () => {
    expect(grokPlanUsage({ status: 'apiKey' })).toMatchObject({ label: 'Grok', windows: [], reason: expect.stringContaining('API key') });
    expect(grokPlanUsage({ status: 'managedByTeam' }).reason).toMatch(/team/);
    expect(grokPlanUsage({ status: 'noBillingData' }).windows).toEqual([]);
    expect(() => grokPlanUsage({ status: 'planUsage', usedPercent: -1 })).toThrow();
  });
  it('deduplicates turns inherited by forks and keeps unknown cost absent', () => {
    const turn = { turnId: 'turn-1', inputTokens: 10, outputTokens: 5, endedAt: '2026-12-06T09:00:00Z' };
    const original = { sessionId: 'original', updatedAt: '2026-12-06T09:00:00Z', turns: [turn] };
    const fork = { ...original, sessionId: 'fork', turns: [turn, { turnId: 'turn-2', inputTokens: 4, outputTokens: 2, costUsdTicks: 1e10 }] };
    const totals = grokLocalTotals([original, fork]);
    expect(totals).toMatchObject({ inputTokens: 14, outputTokens: 7, recordedMessages: 2, costUsd: 1 });
    expect(grokLocalTotals([original])).not.toHaveProperty('costUsd');
    const corrected = { ...original, updatedAt: '2026-12-06T10:00:00Z', turns: [{ ...turn, inputTokens: 12 }] };
    expect(grokLocalTotals([corrected, original])?.inputTokens).toBe(12);
  });
});

describe('OpenCode provider usage', () => {
  it('normalizes official Go five-hour, weekly and monthly meters without sharing the key', () => {
    const windows = opencodeGoWindows({ usage: {
      rolling: { percent: 3, resetsAt: '2026-12-06T21:00:00Z', status: 'ok' },
      weekly: { percent: 100, status: 'rate-limited' }, monthly: { percent: 40 },
    } }, 123);
    expect(windows).toMatchObject([
      { kind: 'five-hour', usedPercent: 3, resetsAt: 1796590800000 },
      { kind: 'weekly', usedPercent: 100, status: 'blocked', resetsAt: null },
      { limitId: 'Monthly limit', usedPercent: 40 },
    ]);
  });
  it('does not turn absent token and cost data into zero balances', () => {
    const rows = opencodeStats([{ id: 'custom', inputTokens: null, costUsd: null, recordedMessages: 0, unmeteredMessages: 2 }]);
    expect(rows.get('custom')?.totals).toEqual({ recordedMessages: 0, unmeteredMessages: 2 });
  });
  it('aggregates message usage by its actual provider on a read-only database', async ({ skip }) => {
    const root = mkdtempSync(join(tmpdir(), 'cezar-usage-sql-'));
    try {
      const moduleName = 'node:sqlite';
      const { DatabaseSync } = await import(moduleName).catch(() => ({ DatabaseSync: undefined }));
      const dbPath = join(root, 'usage.db');
      const rows = [
        { model: { providerID: 'first' }, tokens: { input: 10, output: 5, cache: { read: 20 } }, cost: 0.1 },
        { model: { providerID: 'second' }, tokens: { input: 2, output: 3 }, cost: 0 },
        { model: { providerID: 'first' } },
      ];
      const sql = `CREATE TABLE session_message(type TEXT, data TEXT);${rows.map((row) => `INSERT INTO session_message VALUES ('assistant', '${JSON.stringify(row)}');`).join('')}`;
      if (DatabaseSync) {
        const db = new DatabaseSync(dbPath);
        db.exec(sql);
        db.close();
      } else {
        try { execFileSync('sqlite3', ['--version']); } catch { skip(); return; }
        execFileSync('sqlite3', [dbPath, sql]);
      }
      const data = opencodeStats(await readUsageSqlite(dbPath, opencodeUsageSql('session_message')));
      expect(data.get('first')?.totals).toMatchObject({ inputTokens: 10, outputTokens: 5, cacheReadTokens: 20, recordedMessages: 1, unmeteredMessages: 1 });
      expect(data.get('second')?.totals).toMatchObject({ inputTokens: 2, outputTokens: 3, costUsd: 0, recordedMessages: 1 });
      expect(data.get('second')?.totals).not.toHaveProperty('cacheReadTokens');
    } finally { rmSync(root, { force: true, recursive: true }); }
  });
});

it('coalesces reads across cockpit tabs and returns independent snapshots', async () => {
  let calls = 0;
  const read = usageProbeCache(async () => { calls++; return { windows: [1] }; });
  const [a, b] = await Promise.all([read('same'), read('same')]);
  a.windows.push(2);
  expect(b.windows).toEqual([1]);
  expect(calls).toBe(1);
});
