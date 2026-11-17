/**
 * CI-401 — inbound CI webhook HMAC + replay dedupe (FR-501).
 *
 * GitHub Actions delivers `X-Hub-Signature-256: sha256=<hex>` over the raw
 * body. Delivery ids are deduped inside a bounded replay window so retries
 * never fan out a second dispatch / status write.
 */

import { createHmac, timingSafeEqual } from 'node:crypto';

const DEFAULT_REPLAY_WINDOW_MS = 5 * 60_000;
const DEFAULT_MAX_DELIVERIES = 2_048;

export interface CiWebhookVerifyInput {
  body: string | Buffer;
  signatureHeader: string | undefined;
  secret: string;
}

export type CiWebhookVerifyResult =
  | { ok: true; digest: string }
  | { ok: false; reason: string };

/** Parse `sha256=<hex>` (GitHub) or bare hex. */
export function parseHubSignature256(header: string | undefined): string | null {
  if (!header) return null;
  const trimmed = header.trim();
  const prefixed = /^sha256=([0-9a-f]{64})$/i.exec(trimmed);
  if (prefixed) return prefixed[1]!.toLowerCase();
  if (/^[0-9a-f]{64}$/i.test(trimmed)) return trimmed.toLowerCase();
  return null;
}

/** HMAC-SHA256 hex digest of the raw body (GitHub Actions / workflow_run style). */
export function signCiWebhookBody(body: string | Buffer, secret: string): string {
  const buf = typeof body === 'string' ? Buffer.from(body, 'utf8') : body;
  return createHmac('sha256', secret).update(buf).digest('hex');
}

export function verifyCiWebhookSignature(input: CiWebhookVerifyInput): CiWebhookVerifyResult {
  if (!input.secret) return { ok: false, reason: 'webhook secret is empty' };
  const received = parseHubSignature256(input.signatureHeader);
  if (!received) return { ok: false, reason: 'missing or malformed X-Hub-Signature-256' };
  const expected = signCiWebhookBody(input.body, input.secret);
  const a = Buffer.from(received, 'hex');
  const b = Buffer.from(expected, 'hex');
  if (a.length !== b.length || !timingSafeEqual(a, b)) {
    return { ok: false, reason: 'webhook signature mismatch' };
  }
  return { ok: true, digest: expected };
}

export interface CiWebhookDedupeOptions {
  /** How long a delivery id blocks a replay (default 5 minutes). */
  windowMs?: number;
  /** Soft cap on remembered delivery ids (default 2048). */
  maxEntries?: number;
  now?: () => number;
}

export type CiWebhookAdmitResult =
  | { status: 'accepted'; deliveryId: string }
  | { status: 'duplicate'; deliveryId: string }
  | { status: 'rejected'; reason: string };

/**
 * In-memory delivery-id window. Controllers / mocks share one instance per
 * process; a restart clears it (durable dedupe for side effects stays in OPS-801).
 */
export class CiWebhookReplayGuard {
  private readonly seen = new Map<string, number>();
  private readonly windowMs: number;
  private readonly maxEntries: number;
  private readonly now: () => number;

  constructor(opts: CiWebhookDedupeOptions = {}) {
    this.windowMs = opts.windowMs ?? DEFAULT_REPLAY_WINDOW_MS;
    this.maxEntries = opts.maxEntries ?? DEFAULT_MAX_DELIVERIES;
    this.now = opts.now ?? Date.now;
  }

  /** Drop expired entries; call before size checks. */
  private prune(now: number): void {
    for (const [id, at] of this.seen) {
      if (now - at > this.windowMs) this.seen.delete(id);
    }
  }

  admit(deliveryId: string): CiWebhookAdmitResult {
    const id = deliveryId.trim();
    if (!id) return { status: 'rejected', reason: 'delivery id is empty' };
    if (id.length > 200) return { status: 'rejected', reason: 'delivery id is too long' };

    const now = this.now();
    this.prune(now);

    const prior = this.seen.get(id);
    if (prior !== undefined && now - prior <= this.windowMs) {
      return { status: 'duplicate', deliveryId: id };
    }

    if (this.seen.size >= this.maxEntries) {
      // Evict oldest first so a flood cannot pin stale ids forever.
      const oldest = this.seen.keys().next().value;
      if (oldest !== undefined) this.seen.delete(oldest);
    }

    this.seen.set(id, now);
    return { status: 'accepted', deliveryId: id };
  }

  /** Test hook — forget every delivery. */
  clear(): void {
    this.seen.clear();
  }

  get size(): number {
    return this.seen.size;
  }
}
