/**
 * OPS-801 — configurable export of the audit journal without secrets.
 *
 * Always re-runs SEC-702 redaction at export time so a journal that was
 * written under `CEZ_REDACT_SECRETS=0` (or before a secret entered the env)
 * still leaves the machine clean when handed to support / OPS-803 analytics.
 */

import { redactJournalRecord } from '../security/journal-redaction.ts';
import { readAuditEvents } from './audit-journal.ts';
import { diagnostic } from './diagnostics.ts';
import type { AuditEvent, StructuredDiagnostic } from './types.ts';

export type AuditExportFormat = 'json' | 'csv';

export interface ExportAuditOptions {
  format?: AuditExportFormat;
  /** Extra concrete secrets (fixtures, run-scoped tokens). */
  secretValues?: readonly string[];
  env?: NodeJS.ProcessEnv;
  /** Cap rows (most recent). Absent = all. */
  limit?: number;
}

export interface ExportAuditResult {
  format: AuditExportFormat;
  body: string;
  count: number;
  diagnostic: StructuredDiagnostic;
}

const CSV_COLUMNS = [
  'eventId',
  'action',
  'actor',
  'at',
  'projectId',
  'taskId',
  'operationId',
  'headSha',
  'code',
  'detail',
] as const;

function csvEscape(value: unknown): string {
  if (value === undefined || value === null) return '';
  const text = String(value);
  if (/[",\n\r]/.test(text)) return `"${text.replace(/"/g, '""')}"`;
  return text;
}

function toCsv(events: AuditEvent[]): string {
  const header = CSV_COLUMNS.join(',');
  const rows = events.map((event) =>
    CSV_COLUMNS.map((column) => csvEscape(event[column])).join(','),
  );
  return `${[header, ...rows].join('\n')}\n`;
}

function selectEvents(dataDir: string, limit?: number): AuditEvent[] {
  const events = readAuditEvents(dataDir);
  if (limit === undefined) return events;
  return events.slice(Math.max(0, events.length - Math.max(0, limit)));
}

/**
 * Export journal rows as JSON (array) or CSV. Empty journal → empty body with
 * `export_empty` diagnostic; never throws.
 */
export function exportAuditJournal(
  dataDir: string,
  options: ExportAuditOptions = {},
): ExportAuditResult {
  const format = options.format ?? 'json';
  const raw = selectEvents(dataDir, options.limit);
  const scrubbed = raw.map((event) =>
    redactJournalRecord(event, {
      secretValues: options.secretValues,
      env: options.env ?? {},
      // Export always scrubs — never honour the disk-write opt-out here.
      disabled: false,
    }),
  );

  if (scrubbed.length === 0) {
    return {
      format,
      body: format === 'csv' ? `${CSV_COLUMNS.join(',')}\n` : '[]\n',
      count: 0,
      diagnostic: diagnostic('export_empty'),
    };
  }

  const body =
    format === 'csv' ? toCsv(scrubbed) : `${JSON.stringify(scrubbed, null, 2)}\n`;
  return {
    format,
    body,
    count: scrubbed.length,
    diagnostic: diagnostic('ok'),
  };
}
