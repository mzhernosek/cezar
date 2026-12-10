import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { parse } from 'smol-toml';
import { z } from 'zod';
import type { AgentAccountUsageResponse, UsageWindow } from '@open-mercato/cezar-contract';

const entry = z.object({ used_ratio: z.union([z.number(), z.string()]).transform(Number).pipe(z.number().finite().nonnegative()), reset_time: z.string().optional() });
const payload = z.object({ usages: z.object({ limit_5h: entry.optional(), limit_7d: entry.optional(), limit_month_total: entry.optional(), limit_month_code: entry.optional() }) });
const obj = (v: unknown): Record<string, unknown> => v !== null && typeof v === 'object' && !Array.isArray(v) ? v as Record<string, unknown> : {};

export function kimiUsageWindows(raw: unknown, now = Date.now()): UsageWindow[] {
  const data = payload.parse(raw);
  return Object.entries(data.usages).flatMap(([id, value]) => {
    if (!value) return [];
    const duration = id === 'limit_5h' ? 300 : id === 'limit_7d' ? 10_080 : null;
    const reset = Date.parse(value.reset_time ?? '');
    const percent = value.used_ratio * 100;
    return [{ id, kind: duration === 300 ? 'five-hour' as const : duration === 10_080 ? 'weekly' as const : 'other' as const,
      limitId: id === 'limit_month_total' ? 'Monthly total' : id === 'limit_month_code' ? 'Monthly coding' : id,
      applicability: 'all' as const, models: [], durationMinutes: duration,
      resetsAt: Number.isFinite(reset) && reset > 0 ? reset : null,
      usedPercent: percent, status: percent >= 100 ? 'blocked' as const : 'allowed' as const, observedAt: now }];
  });
}

const cache = new Map<string, { until: number; value: Promise<AgentAccountUsageResponse> }>();
/** Read the selected Kimi deployment only. Never refresh or rewrite the CLI's OAuth tokens. */
export function probeKimiUsage(home: string): Promise<AgentAccountUsageResponse> {
  if (process.env.CEZ_DRY_RUN === '1') return Promise.resolve({ observedAt: null, windows: [] });
  const hit = cache.get(home);
  if (hit && hit.until > Date.now()) return hit.value;
  const value = readUsage(home).catch(() => ({ observedAt: null, windows: [], reason: 'Kimi usage is unavailable. Check your Kimi login and connection.' }));
  if (cache.size >= 64) cache.delete(cache.keys().next().value!);
  cache.set(home, { until: Date.now() + 15_000, value });
  return value;
}

async function readUsage(home: string): Promise<AgentAccountUsageResponse> {
  const config = parse(await readFile(join(home, 'config.toml'), 'utf8'));
  const model = obj(obj(config.models)[String(config.default_model)]);
  const provider = obj(obj(config.providers)[String(model.provider)]);
  // Credentials must never be sent to a configured third-party/custom endpoint.
  const base = provider.base_url;
  if (base !== 'https://api.kimi.com/coding/v1' && base !== 'https://api.kimi.ai/coding/v1') {
    return { observedAt: null, windows: [], reason: 'The selected Kimi provider is not a Kimi Code subscription.' };
  }
  let token = typeof provider.api_key === 'string' ? provider.api_key : '';
  const oauth = obj(provider.oauth);
  if (typeof oauth.key === 'string') {
    const name = oauth.key.replace(/^oauth\//, '');
    if (!/^[a-zA-Z0-9_-]+$/.test(name) || oauth.storage !== 'file') throw new Error('Unsupported credential reference');
    const credential = z.object({ access_token: z.string().min(1) }).parse(JSON.parse(await readFile(join(home, 'credentials', `${name}.json`), 'utf8')));
    token = credential.access_token;
  }
  if (!token || /[\r\n]/.test(token)) throw new Error('Missing credential');
  const response = await fetch(`${base}/usages`, { headers: { Authorization: `Bearer ${token}`, Accept: 'application/json' }, signal: AbortSignal.timeout(5_000), redirect: 'error' });
  if (!response.ok) return { observedAt: null, windows: [], reason: response.status === 401 ? 'Kimi login expired. Sign in again in Kimi Code.' : `Kimi usage request failed (HTTP ${response.status}).` };
  const now = Date.now();
  return { observedAt: now, windows: kimiUsageWindows(await response.json(), now) };
}
