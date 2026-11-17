import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { REDACTED } from '../core/secret-redaction.ts';
import {
  FIXTURE_GITHUB_PAT,
  FIXTURE_OPENAI_KEY,
} from '../security/fixtures/malicious-github-issues.ts';
import {
  appendAuditEvent,
  auditJournalPath,
  readAuditEvents,
} from './audit-journal.ts';
import { exportAuditJournal } from './export.ts';
import type { AuditEvent } from './types.ts';

/** OPS-801 — audit journal: append, dedupe, export without secrets. */

let dataDir: string;

afterEach(() => {
  if (dataDir) rmSync(dataDir, { recursive: true, force: true });
});

function event(overrides: Partial<AuditEvent> & Pick<AuditEvent, 'eventId'>): AuditEvent {
  return {
    schemaVersion: 1,
    action: 'diagnostic',
    actor: 'owner',
    at: 1_700_000_000_000,
    ...overrides,
  };
}

describe('appendAuditEvent / readAuditEvents', () => {
  it('round-trips a structured event', () => {
    dataDir = mkdtempSync(join(tmpdir(), 'cez-audit-'));
    const result = appendAuditEvent(
      dataDir,
      event({
        eventId: 'evt-1',
        action: 'create_draft_pr',
        taskId: 'task-9',
        headSha: 'abc1234deadbeef',
        data: { prNumber: 42 },
      }),
      { env: {} },
    );
    expect(result.appended).toBe(true);
    expect(result.diagnostic.code).toBe('ok');
    expect(readAuditEvents(dataDir)).toEqual([
      expect.objectContaining({
        eventId: 'evt-1',
        action: 'create_draft_pr',
        data: { prNumber: 42 },
      }),
    ]);
  });

  it('ignores a duplicate eventId on retry', () => {
    dataDir = mkdtempSync(join(tmpdir(), 'cez-audit-'));
    const first = appendAuditEvent(dataDir, event({ eventId: 'same', detail: 'first' }), {
      env: {},
    });
    const second = appendAuditEvent(dataDir, event({ eventId: 'same', detail: 'retry' }), {
      env: {},
    });
    expect(first.appended).toBe(true);
    expect(second.appended).toBe(false);
    expect(second.duplicate).toBe(true);
    expect(second.diagnostic.code).toBe('duplicate_event');
    expect(readAuditEvents(dataDir)).toHaveLength(1);
    expect(readAuditEvents(dataDir)[0]?.detail).toBe('first');
  });

  it('skips corrupt lines and keeps readable neighbours', () => {
    dataDir = mkdtempSync(join(tmpdir(), 'cez-audit-'));
    writeFileSync(
      auditJournalPath(dataDir),
      [
        'not-json',
        JSON.stringify(event({ eventId: 'good-1' })),
        '{bad',
        JSON.stringify(event({ eventId: 'good-2' })),
        '',
      ].join('\n'),
      'utf8',
    );
    expect(readAuditEvents(dataDir).map((row) => row.eventId)).toEqual(['good-1', 'good-2']);
  });

  it('refuses a schema-invalid event without writing', () => {
    dataDir = mkdtempSync(join(tmpdir(), 'cez-audit-'));
    const result = appendAuditEvent(
      dataDir,
      { ...event({ eventId: 'x' }), action: 'not-a-real-action' } as unknown as AuditEvent,
      { env: {} },
    );
    expect(result.appended).toBe(false);
    expect(result.diagnostic.code).toBe('invalid_record');
    expect(readAuditEvents(dataDir)).toEqual([]);
  });

  it('scrubs secrets before the line hits disk', () => {
    dataDir = mkdtempSync(join(tmpdir(), 'cez-audit-'));
    appendAuditEvent(
      dataDir,
      event({
        eventId: 'secret-line',
        detail: `token ${FIXTURE_GITHUB_PAT}`,
        data: { note: FIXTURE_OPENAI_KEY },
      }),
      { secretValues: [FIXTURE_GITHUB_PAT, FIXTURE_OPENAI_KEY], env: {} },
    );
    const wire = JSON.stringify(readAuditEvents(dataDir));
    expect(wire).not.toContain(FIXTURE_GITHUB_PAT);
    expect(wire).not.toContain(FIXTURE_OPENAI_KEY);
    expect(wire).toContain(REDACTED);
  });
});

describe('exportAuditJournal', () => {
  it('exports JSON and CSV without secrets even when disk write opted out', () => {
    dataDir = mkdtempSync(join(tmpdir(), 'cez-audit-export-'));
    // Simulate a journal written with redaction disabled (operator opt-out).
    appendAuditEvent(
      dataDir,
      event({
        eventId: 'e1',
        action: 'merge_integration',
        detail: `merged with ${FIXTURE_GITHUB_PAT}`,
        data: { key: FIXTURE_OPENAI_KEY },
      }),
      { env: { CEZ_REDACT_SECRETS: '0' } },
    );
    // Confirm the raw file still has the fixtures (opt-out path).
    expect(JSON.stringify(readAuditEvents(dataDir))).toContain(FIXTURE_GITHUB_PAT);

    const json = exportAuditJournal(dataDir, {
      format: 'json',
      secretValues: [FIXTURE_GITHUB_PAT, FIXTURE_OPENAI_KEY],
      env: {},
    });
    expect(json.count).toBe(1);
    expect(json.diagnostic.code).toBe('ok');
    expect(json.body).not.toContain(FIXTURE_GITHUB_PAT);
    expect(json.body).not.toContain(FIXTURE_OPENAI_KEY);
    expect(json.body).toContain(REDACTED);

    const csv = exportAuditJournal(dataDir, {
      format: 'csv',
      secretValues: [FIXTURE_GITHUB_PAT, FIXTURE_OPENAI_KEY],
      env: {},
    });
    expect(csv.body.startsWith('eventId,action,actor,')).toBe(true);
    expect(csv.body).toContain('merge_integration');
    expect(csv.body).not.toContain(FIXTURE_GITHUB_PAT);
    expect(csv.body).not.toContain(FIXTURE_OPENAI_KEY);
  });

  it('empty journal exports a header / empty array with export_empty', () => {
    dataDir = mkdtempSync(join(tmpdir(), 'cez-audit-empty-'));
    const json = exportAuditJournal(dataDir, { format: 'json', env: {} });
    expect(json.count).toBe(0);
    expect(json.diagnostic.code).toBe('export_empty');
    expect(json.body.trim()).toBe('[]');
    const csv = exportAuditJournal(dataDir, { format: 'csv', env: {} });
    expect(csv.body).toContain('eventId');
  });
});
