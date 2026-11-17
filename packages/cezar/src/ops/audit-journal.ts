/**
 * OPS-801 — append-only audit journal under the project data dir.
 *
 * Shape matches the runs / routing decision logs: plain NDJSON, one event per
 * line, degrade-don't-fail. `eventId` is the dedupe key — a retry that
 * re-emits the same id is a no-op so webhook/SSE replay cannot double-count.
 *
 * SEC-702: every line is scrubbed with `redactJournalRecord` before it hits
 * disk. Export re-scrubs so a journal written under `CEZ_REDACT_SECRETS=0`
 * still leaves the machine without secrets when exported for support.
 */

import { appendFileSync, mkdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { redactJournalRecord } from '../security/journal-redaction.ts';
import { diagnostic } from './diagnostics.ts';
import { auditEventSchema, type AuditEvent } from './types.ts';

/** Literal first segment so `data-gitignore.test.ts` sees the path. */
export function auditJournalPath(dataDir: string): string {
  return join(dataDir, 'audit-journal.ndjson');
}

export interface AppendAuditEventOptions {
  /** Extra concrete secret values (test fixtures, run-scoped tokens). */
  secretValues?: readonly string[];
  env?: NodeJS.ProcessEnv;
}

export interface AppendAuditResult {
  /** True when a new line was written. */
  appended: boolean;
  /** Present when the same `eventId` was already on disk. */
  duplicate?: true;
  event?: AuditEvent;
  diagnostic: ReturnType<typeof diagnostic>;
}

function readRawLines(dataDir: string): string[] {
  try {
    return readFileSync(auditJournalPath(dataDir), 'utf8').split('\n');
  } catch {
    return [];
  }
}

/** Parse every readable line; corrupt / schema-invalid lines are skipped. */
export function readAuditEvents(dataDir: string): AuditEvent[] {
  const events: AuditEvent[] = [];
  for (const line of readRawLines(dataDir)) {
    if (line.trim() === '') continue;
    try {
      const parsed = auditEventSchema.safeParse(JSON.parse(line));
      if (parsed.success) events.push(parsed.data);
    } catch {
      // Corrupt line — keep neighbours.
    }
  }
  return events;
}

/** Known event ids in file order (first wins for dedupe). */
export function auditEventIds(dataDir: string): Set<string> {
  return new Set(readAuditEvents(dataDir).map((event) => event.eventId));
}

/**
 * Append one event. Duplicate `eventId` → no write, `{ duplicate: true }`.
 * Schema failure or I/O error → degrade, never throw.
 */
export function appendAuditEvent(
  dataDir: string,
  event: AuditEvent,
  options: AppendAuditEventOptions = {},
): AppendAuditResult {
  const parsed = auditEventSchema.safeParse(event);
  if (!parsed.success) {
    return {
      appended: false,
      diagnostic: diagnostic('invalid_record', { eventId: event.eventId }),
    };
  }

  try {
    if (auditEventIds(dataDir).has(parsed.data.eventId)) {
      return {
        appended: false,
        duplicate: true,
        event: parsed.data,
        diagnostic: diagnostic('duplicate_event', { eventId: parsed.data.eventId }),
      };
    }

    const safe = redactJournalRecord(parsed.data, {
      secretValues: options.secretValues,
      env: options.env,
    });
    mkdirSync(dataDir, { recursive: true });
    appendFileSync(auditJournalPath(dataDir), `${JSON.stringify(safe)}\n`, 'utf8');
    return {
      appended: true,
      event: safe,
      diagnostic: diagnostic('ok', { eventId: safe.eventId }),
    };
  } catch {
    return {
      appended: false,
      diagnostic: diagnostic('io_degraded', { eventId: parsed.data.eventId }),
    };
  }
}
