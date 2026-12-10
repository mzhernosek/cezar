import { readdir, readFile, stat } from 'node:fs/promises';
import { join } from 'node:path';
import { z } from 'zod';
import type { AgentAccountUsageResponse, LocalAgentUsageTotals } from '@open-mercato/cezar-contract';
import { defaultRunProviderCommand } from './provider-auth.ts';
import { resolveProgram } from './disclaim-spawn.ts';
import { resolveCursorAgentBin } from './cursor-bin.ts';
import { usageProbeCache } from './usage-probe-cache.ts';

const quota = z.object({ status: z.string(), period: z.enum(['weekly', 'monthly']).optional(),
  usedPercent: z.number().finite().nonnegative().optional(), resetsAtMs: z.number().int().positive().nullable().optional(), partialFailure: z.boolean().optional() });

/** Grok's `usage --json` AccountUsage DTO. Never return the raw CLI response. */
export function grokPlanUsage(raw: unknown, now = Date.now()): AgentAccountUsageResponse {
  const data = quota.parse(raw);
  if (data.status === 'planUsage' && data.usedPercent !== undefined) {
    return { label: 'Grok', observedAt: now, windows: [{
      id: 'grok:plan', kind: data.period === 'weekly' ? 'weekly' : 'other',
      limitId: data.period === 'monthly' ? 'Monthly limit' : 'Plan limit',
      applicability: 'all', models: [], resetsAt: data.resetsAtMs ?? null,
      durationMinutes: data.period === 'weekly' ? 10_080 : null, usedPercent: data.usedPercent,
      status: data.usedPercent >= 100 ? 'blocked' : 'allowed', observedAt: now,
    }], ...(data.partialFailure ? { reason: 'Grok reported a partial account usage reading.' } : {}) };
  }
  const reasons: Record<string, string> = {
    apiKey: 'Grok is using an API key. The CLI does not return a subscription quota for this login.',
    managedByTeam: 'Grok usage limits are managed by your team.',
    modelEndpoint: 'Usage is billed by the configured model endpoint.',
    selfMetered: 'Usage limits are managed by your deployment.',
    noBillingData: 'Grok has no billing data for this account.',
  };
  return { label: 'Grok', observedAt: now, windows: [], reason: reasons[data.status] ?? 'Grok did not report a plan quota.' };
}

const num = z.number().finite().nonnegative().optional();
const turn = z.object({ turnId: z.string().optional(), turnNumber: z.number().optional(), endedAt: z.string().optional(),
  inputTokens: num, outputTokens: num, cachedReadTokens: num, cacheCreationTokens: num, reasoningTokens: num,
  costUsdTicks: num, usageIsIncomplete: z.boolean().optional(), costIsPartial: z.boolean().optional() });
const session = z.object({ sessionId: z.string(), updatedAt: z.string(), turns: z.array(turn) });

/** Forks inherit recorded turns: sum each stable turn ID only once across local snapshots. */
export function grokLocalTotals(raw: unknown[]): LocalAgentUsageTotals | undefined {
  const turns = new Map<string, { at: number; value: z.infer<typeof turn> }>();
  for (const candidate of raw) {
    const parsed = session.safeParse(candidate);
    if (!parsed.success) continue;
    for (const entry of parsed.data.turns) {
      if (!entry.turnId) continue; // no stable id means inherited history cannot be deduplicated
      const previous = turns.get(entry.turnId);
      const at = Date.parse(parsed.data.updatedAt) || 0;
      if (!previous || at >= previous.at) turns.set(entry.turnId, { at, value: entry });
    }
  }
  if (!turns.size) return undefined;
  const totals: LocalAgentUsageTotals = { recordedMessages: 0, unmeteredMessages: 0 };
  for (const { value: entry } of turns.values()) {
    if (entry.inputTokens === undefined && entry.outputTokens === undefined) { totals.unmeteredMessages++; continue; }
    totals.recordedMessages++;
    if (entry.usageIsIncomplete) totals.unmeteredMessages++;
    for (const [source, target] of [
      ['inputTokens', 'inputTokens'], ['outputTokens', 'outputTokens'], ['cachedReadTokens', 'cacheReadTokens'],
      ['cacheCreationTokens', 'cacheWriteTokens'], ['reasoningTokens', 'reasoningTokens'],
    ] as const) {
      if (entry[source] !== undefined) totals[target] = (totals[target] ?? 0) + entry[source];
    }
    if (entry.costUsdTicks !== undefined && !entry.costIsPartial && !entry.usageIsIncomplete) {
      totals.costUsd = (totals.costUsd ?? 0) + entry.costUsdTicks / 1e10;
    }
  }
  return totals;
}

export const probeGrokUsage = usageProbeCache(async (home: string): Promise<AgentAccountUsageResponse> => {
  if (process.env.CEZ_DRY_RUN === '1') return { label: 'Grok', observedAt: null, windows: [] };
  const bin = resolveProgram('grok', process.env.PATH) ?? resolveCursorAgentBin();
  const response = await defaultRunProviderCommand(bin, ['usage', '--json'], 5_000, { GROK_HOME: home });
  let result: AgentAccountUsageResponse;
  try {
    if (response.exitCode !== 0) throw new Error('CLI unavailable');
    result = grokPlanUsage(JSON.parse(response.stdout));
  } catch {
    result = { label: 'Grok', observedAt: null, windows: [], reason: 'Grok usage could not be read. Check your login and update the Grok CLI if needed.' };
  }
  const snapshots: unknown[] = [];
  // Read only compact numeric usage snapshots, never transcripts or auth files.
  for (const folder of ['agent-host/sessions', 'sessions']) {
    const root = join(home, folder);
    const directories = await readdir(root, { withFileTypes: true }).catch(() => []);
    await Promise.all(directories.filter((entry) => entry.isDirectory()).slice(0, 512).map(async (entry) => {
      const path = join(root, entry.name, 'usage.json');
      try {
        if ((await stat(path)).size > 2 * 1024 * 1024) return;
        snapshots.push(JSON.parse(await readFile(path, 'utf8')));
      } catch { /* missing/partially written session usage is unavailable, not zero */ }
    }));
  }
  const totals = grokLocalTotals(snapshots);
  return { ...result, ...(totals ? { providers: [{ id: 'grok-local', label: 'Grok local history', windows: [], totals }] } : {}) };
});
