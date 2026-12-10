import { readFile } from 'node:fs/promises';
import { homedir } from 'node:os';
import { isAbsolute, join, resolve } from 'node:path';
import { z } from 'zod';
import { localAgentUsageTotalsSchema, type AgentAccountUsageResponse, type ProviderAccountUsage, type UsageWindow } from '@open-mercato/cezar-contract';
import { defaultRunProviderCommand } from './provider-auth.ts';
import { resolveOpencodeExecutable } from './opencode-model-catalog.ts';
import { readUsageSqlite } from './usage-sqlite.ts';
import { usageProbeCache } from './usage-probe-cache.ts';
import { stripJsonComments } from '../agent-config/validate.ts';

const meter = z.object({ percent: z.number().finite().nonnegative(), status: z.string().optional(), resetsAt: z.string().optional() });
const goPayload = z.object({ usage: z.object({ rolling: meter.optional(), weekly: meter.optional(), monthly: meter.optional() }) });
const credentialRow = z.object({ provider: z.string(), value: z.string() });
const credential = z.object({ type: z.string(), key: z.string().optional(), access: z.string().optional() });
const statsRow = localAgentUsageTotalsSchema.extend({ id: z.string().min(1).max(256) });
const labels: Record<string, string> = { 'opencode-go': 'OpenCode Go', opencode: 'OpenCode', anthropic: 'Anthropic', openai: 'OpenAI', openrouter: 'OpenRouter', 'kimi-for-coding': 'Kimi Code' };

/** Official Go API: https://opencode.ai/docs/console/go/#usage */
export function opencodeGoWindows(raw: unknown, now = Date.now()): UsageWindow[] {
  return Object.entries(goPayload.parse(raw).usage).flatMap(([id, value]) => {
    if (!value) return [];
    const reset = Date.parse(value.resetsAt ?? '');
    return [{ id: `go:${id}`, kind: id === 'rolling' ? 'five-hour' as const : id === 'weekly' ? 'weekly' as const : 'other' as const,
      limitId: id === 'monthly' ? 'Monthly limit' : id,
      applicability: 'all' as const, models: [], resetsAt: Number.isFinite(reset) && reset > 0 ? reset : null,
      durationMinutes: id === 'rolling' ? 300 : id === 'weekly' ? 10_080 : null,
      usedPercent: value.percent, status: value.status === 'rate-limited' || value.percent >= 100 ? 'blocked' as const : 'allowed' as const,
      observedAt: now }];
  });
}

// Only aggregate billing fields. No message content, paths or tool arguments leave SQLite.
export function opencodeUsageSql(table: 'session_message' | 'message'): string {
  const provider = table === 'session_message' ? "$.model.providerID" : '$.providerID';
  const assistant = table === 'session_message' ? "type = 'assistant'" : "json_extract(data, '$.role') = 'assistant'";
  return `SELECT COALESCE(json_extract(data, '${provider}'), 'unknown') AS id,
    SUM(json_extract(data, '$.tokens.input')) AS inputTokens,
    SUM(json_extract(data, '$.tokens.output')) AS outputTokens,
    SUM(json_extract(data, '$.tokens.reasoning')) AS reasoningTokens,
    SUM(json_extract(data, '$.tokens.cache.read')) AS cacheReadTokens,
    SUM(json_extract(data, '$.tokens.cache.write')) AS cacheWriteTokens,
    SUM(json_extract(data, '$.cost')) AS costUsd,
    SUM(CASE WHEN json_extract(data, '$.tokens.input') IS NOT NULL OR json_extract(data, '$.tokens.output') IS NOT NULL THEN 1 ELSE 0 END) AS recordedMessages,
    SUM(CASE WHEN json_extract(data, '$.tokens.input') IS NULL AND json_extract(data, '$.tokens.output') IS NULL THEN 1 ELSE 0 END) AS unmeteredMessages
    FROM ${table} WHERE json_valid(data) AND ${assistant} GROUP BY 1 LIMIT 128`;
}

export function opencodeStats(raw: unknown[]): Map<string, ProviderAccountUsage> {
  const rows = new Map<string, ProviderAccountUsage>();
  for (const rawRow of raw) {
    if (!rawRow || typeof rawRow !== 'object') continue;
    const present = Object.fromEntries(Object.entries(rawRow).filter(([, value]) => value !== null));
    const parsed = statsRow.safeParse(present);
    if (!parsed.success) continue;
    const { id, ...totals } = parsed.data;
    rows.set(id, { id, label: labels[id] ?? id, windows: [], totals });
  }
  return rows;
}

export const probeOpencodeUsage = usageProbeCache(async (configDir: string): Promise<AgentAccountUsageResponse> => {
  if (process.env.CEZ_DRY_RUN === '1') return { observedAt: null, windows: [], providers: [] };
  const opencodeDataDir = join(process.env.XDG_DATA_HOME || join(homedir(), '.local', 'share'), 'opencode');
  const located = await defaultRunProviderCommand(resolveOpencodeExecutable(), ['debug', 'paths', 'db'], 5_000);
  const discovered = located.exitCode === 0 ? located.stdout.trim() : '';
  const configured = process.env.OPENCODE_DB;
  const database = discovered && isAbsolute(discovered) && !discovered.includes('\n')
    ? discovered : configured ? (isAbsolute(configured) ? configured : resolve(opencodeDataDir, configured)) : join(opencodeDataDir, 'opencode.db');
  const providers = new Map<string, ProviderAccountUsage>();
  const secrets = new Map<string, z.infer<typeof credential>>();
  let statsUnavailable = false;
  try {
    const tables = await readUsageSqlite(database, "SELECT name FROM sqlite_master WHERE type='table' AND name IN ('credential','session_message','message')");
    const names = new Set(tables.map((row) => z.object({ name: z.string() }).parse(row).name));
    const table = names.has('session_message') ? 'session_message' : names.has('message') ? 'message' : null;
    if (table) for (const [id, row] of opencodeStats(await readUsageSqlite(database, opencodeUsageSql(table)))) providers.set(id, row);
    if (names.has('credential')) {
      const rows = await readUsageSqlite(database, 'SELECT integration_id AS provider, value FROM credential WHERE active = 1 LIMIT 128');
      for (const raw of rows) {
        try {
          const row = credentialRow.parse(raw);
          const parsed = credential.safeParse(JSON.parse(row.value));
          if (parsed.success) secrets.set(row.provider, parsed.data);
        } catch { /* one corrupt credential must not hide other providers */ }
      }
    }
  } catch { statsUnavailable = true; }
  // Legacy OpenCode stores credentials in auth.json instead of SQLite.
  try {
    const auth = z.record(z.string(), credential).parse(JSON.parse(await readFile(join(opencodeDataDir, 'auth.json'), 'utf8')));
    for (const [id, value] of Object.entries(auth)) if (!secrets.has(id)) secrets.set(id, value);
  } catch { /* absent on v2 */ }
  try {
    const config = JSON.parse(stripJsonComments(await readFile(join(configDir, 'opencode.json'), 'utf8'))) as { provider?: Record<string, { name?: string }> };
    for (const [id, value] of Object.entries(config.provider ?? {})) {
      if (!providers.has(id)) providers.set(id, { id, label: value.name || labels[id] || id, windows: [] });
    }
  } catch { /* optional global config */ }
  for (const id of secrets.keys()) if (!providers.has(id)) providers.set(id, { id, label: labels[id] ?? id, windows: [] });
  const visibleProviders = [...providers.values()].filter((row) => row.id === 'opencode-go');
  await Promise.all(visibleProviders.map(async (row) => {
    const auth = secrets.get(row.id);
    const key = auth?.key;
    if (row.id === 'opencode-go' && key && !/[\r\n]/.test(key)) {
      try {
        const response = await fetch('https://opencode.ai/inference/go/v1/usage', {
          headers: { Authorization: `Bearer ${key}`, Accept: 'application/json' },
          signal: AbortSignal.timeout(5_000), redirect: 'error',
        });
        if (response.ok) row.windows = opencodeGoWindows(await response.json());
        else row.reason = `OpenCode Go quota request failed (HTTP ${response.status}).`;
      } catch { row.reason = 'OpenCode Go quota is temporarily unavailable.'; }
    } else {
      row.reason = 'Account quota is not exposed by this provider integration. Local reported usage is shown below.';
    }
  }));
  return { observedAt: Date.now(), windows: [], providers: visibleProviders,
    ...(statsUnavailable ? { reason: 'Local OpenCode statistics could not be read. SQLite support or sqlite3 is required.' } : {}),
  };
});
