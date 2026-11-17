/**
 * OPS-801 — durable side-effect ledger for PR / merge / release writes.
 *
 * Controllers call `beginSideEffect` BEFORE the forge/git mutation and
 * `completeSideEffect` / `failSideEffect` AFTER. The ledger answers three
 * crash cases with the same `operationId`:
 *
 * 1. Restart after a settled write → `replay` the stored result (lost HTTP
 *    response / process death after the remote side effect landed).
 * 2. Restart while still `pending` → `resume_pending` so the caller reconciles
 *    remote state instead of creating a second PR / push.
 * 3. Fresh key → `proceed` after recording the intent.
 *
 * Append-only NDJSON (latest record per `operationId` wins). Each transition
 * also lands in the audit journal with a distinct `eventId`.
 */

import { appendFileSync, mkdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { randomUUID } from 'node:crypto';
import { redactJournalRecord } from '../security/journal-redaction.ts';
import { appendAuditEvent } from './audit-journal.ts';
import { diagnostic } from './diagnostics.ts';
import {
  sideEffectRecordSchema,
  type SideEffectKind,
  type SideEffectRecord,
  type StructuredDiagnostic,
} from './types.ts';

/** Literal first segment so `data-gitignore.test.ts` sees the path. */
export function sideEffectLedgerPath(dataDir: string): string {
  return join(dataDir, 'side-effects.ndjson');
}

export interface SideEffectContext {
  operationId: string;
  kind: SideEffectKind;
  actor: string;
  projectId?: string;
  taskId?: string;
  headSha?: string;
  detail?: string;
  /** Clock / id hooks for tests. */
  now?: () => number;
  newEventId?: () => string;
  secretValues?: readonly string[];
  env?: NodeJS.ProcessEnv;
}

export type BeginSideEffectOutcome =
  | { status: 'proceed'; record: SideEffectRecord; diagnostic: StructuredDiagnostic }
  | { status: 'replay'; record: SideEffectRecord; diagnostic: StructuredDiagnostic }
  | { status: 'resume_pending'; record: SideEffectRecord; diagnostic: StructuredDiagnostic };

function readRawLines(dataDir: string): string[] {
  try {
    return readFileSync(sideEffectLedgerPath(dataDir), 'utf8').split('\n');
  } catch {
    return [];
  }
}

/** Every readable ledger line in append order. */
export function readSideEffectRecords(dataDir: string): SideEffectRecord[] {
  const records: SideEffectRecord[] = [];
  for (const line of readRawLines(dataDir)) {
    if (line.trim() === '') continue;
    try {
      const parsed = sideEffectRecordSchema.safeParse(JSON.parse(line));
      if (parsed.success) records.push(parsed.data);
    } catch {
      // Corrupt line — keep neighbours.
    }
  }
  return records;
}

/** Latest record per `operationId` (last append wins). */
export function latestSideEffects(dataDir: string): Map<string, SideEffectRecord> {
  const latest = new Map<string, SideEffectRecord>();
  for (const record of readSideEffectRecords(dataDir)) {
    latest.set(record.operationId, record);
  }
  return latest;
}

export function lookupSideEffect(
  dataDir: string,
  operationId: string,
): SideEffectRecord | undefined {
  return latestSideEffects(dataDir).get(operationId);
}

function appendLedgerRecord(
  dataDir: string,
  record: SideEffectRecord,
  options: Pick<SideEffectContext, 'secretValues' | 'env'> = {},
): SideEffectRecord | undefined {
  const parsed = sideEffectRecordSchema.safeParse(record);
  if (!parsed.success) return undefined;
  try {
    const safe = redactJournalRecord(parsed.data, {
      secretValues: options.secretValues,
      env: options.env,
    });
    mkdirSync(dataDir, { recursive: true });
    appendFileSync(sideEffectLedgerPath(dataDir), `${JSON.stringify(safe)}\n`, 'utf8');
    return safe;
  } catch {
    return undefined;
  }
}

function stamp(ctx: {
  now?: () => number;
  newEventId?: () => string;
}): { at: number; eventId: string } {
  return {
    at: ctx.now?.() ?? Date.now(),
    eventId: ctx.newEventId?.() ?? randomUUID(),
  };
}

/**
 * Claim an idempotency key. Settled successes reconstruct the write result;
 * a stranded `pending` asks the caller to reconcile rather than mutate again.
 */
export function beginSideEffect(dataDir: string, ctx: SideEffectContext): BeginSideEffectOutcome {
  const existing = lookupSideEffect(dataDir, ctx.operationId);
  if (existing?.status === 'succeeded') {
    appendAuditEvent(
      dataDir,
      {
        schemaVersion: 1,
        eventId: ctx.newEventId?.() ?? randomUUID(),
        action: 'side_effect.replayed',
        actor: ctx.actor,
        at: ctx.now?.() ?? Date.now(),
        projectId: ctx.projectId,
        taskId: ctx.taskId,
        operationId: ctx.operationId,
        headSha: ctx.headSha ?? existing.headSha,
        code: 'replayed_result',
        detail: ctx.detail,
        data: existing.result,
      },
      { secretValues: ctx.secretValues, env: ctx.env },
    );
    return {
      status: 'replay',
      record: existing,
      diagnostic: diagnostic('replayed_result', { operationId: ctx.operationId }),
    };
  }
  if (existing?.status === 'pending') {
    return {
      status: 'resume_pending',
      record: existing,
      diagnostic: diagnostic('pending_reconcile', { operationId: ctx.operationId }),
    };
  }

  // A prior `failed` may retry with the same key — treat as a fresh attempt.
  const { at, eventId } = stamp(ctx);
  const pending: SideEffectRecord = {
    schemaVersion: 1,
    operationId: ctx.operationId,
    eventId,
    kind: ctx.kind,
    status: 'pending',
    actor: ctx.actor,
    at,
    projectId: ctx.projectId,
    taskId: ctx.taskId,
    headSha: ctx.headSha,
    code: 'ok',
    detail: ctx.detail,
  };
  const written = appendLedgerRecord(dataDir, pending, ctx) ?? pending;
  appendAuditEvent(
    dataDir,
    {
      schemaVersion: 1,
      eventId,
      action: 'side_effect.begin',
      actor: ctx.actor,
      at,
      projectId: ctx.projectId,
      taskId: ctx.taskId,
      operationId: ctx.operationId,
      headSha: ctx.headSha,
      code: 'ok',
      detail: ctx.detail,
      data: { kind: ctx.kind },
    },
    { secretValues: ctx.secretValues, env: ctx.env },
  );
  return {
    status: 'proceed',
    record: written,
    diagnostic: diagnostic('ok', { operationId: ctx.operationId, eventId }),
  };
}

export interface CompleteSideEffectInput {
  operationId: string;
  actor: string;
  result: Record<string, unknown>;
  headSha?: string;
  detail?: string;
  now?: () => number;
  newEventId?: () => string;
  secretValues?: readonly string[];
  env?: NodeJS.ProcessEnv;
}

/** Mark a side effect succeeded and store the result for later reconstruction. */
export function completeSideEffect(
  dataDir: string,
  input: CompleteSideEffectInput,
): SideEffectRecord | undefined {
  const prior = lookupSideEffect(dataDir, input.operationId);
  if (!prior) return undefined;
  if (prior.status === 'succeeded') return prior;

  const { at, eventId } = stamp(input);
  const record: SideEffectRecord = {
    ...prior,
    eventId,
    status: 'succeeded',
    actor: input.actor,
    at,
    headSha: input.headSha ?? prior.headSha,
    code: 'ok',
    detail: input.detail ?? prior.detail,
    result: input.result,
  };
  const written = appendLedgerRecord(dataDir, record, input) ?? record;
  appendAuditEvent(
    dataDir,
    {
      schemaVersion: 1,
      eventId,
      action: 'side_effect.succeeded',
      actor: input.actor,
      at,
      projectId: prior.projectId,
      taskId: prior.taskId,
      operationId: input.operationId,
      headSha: written.headSha,
      code: 'ok',
      detail: written.detail,
      data: written.result,
    },
    { secretValues: input.secretValues, env: input.env },
  );
  return written;
}

export interface FailSideEffectInput {
  operationId: string;
  actor: string;
  detail: string;
  headSha?: string;
  now?: () => number;
  newEventId?: () => string;
  secretValues?: readonly string[];
  env?: NodeJS.ProcessEnv;
}

/** Mark a side effect failed. The same `operationId` may begin again later. */
export function failSideEffect(
  dataDir: string,
  input: FailSideEffectInput,
): SideEffectRecord | undefined {
  const prior = lookupSideEffect(dataDir, input.operationId);
  if (!prior) return undefined;
  if (prior.status === 'succeeded') return prior;

  const { at, eventId } = stamp(input);
  const record: SideEffectRecord = {
    ...prior,
    eventId,
    status: 'failed',
    actor: input.actor,
    at,
    headSha: input.headSha ?? prior.headSha,
    code: 'side_effect_failed',
    detail: input.detail,
    result: undefined,
  };
  const written = appendLedgerRecord(dataDir, record, input) ?? record;
  appendAuditEvent(
    dataDir,
    {
      schemaVersion: 1,
      eventId,
      action: 'side_effect.failed',
      actor: input.actor,
      at,
      projectId: prior.projectId,
      taskId: prior.taskId,
      operationId: input.operationId,
      headSha: written.headSha,
      code: 'side_effect_failed',
      detail: input.detail,
    },
    { secretValues: input.secretValues, env: input.env },
  );
  return written;
}
