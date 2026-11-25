/**
 * OPS-801 — schemas for the audit journal and the side-effect ledger that
 * GIT-301+ / REL-503 call around mutating forge/release operations.
 *
 * Records carry actor / action / SHA / results and NEVER prompts or credentials
 * (SEC-702 redacts before append as defense in depth). Old lines that fail the
 * schema are skipped on read — the same degrade path as the runs event log.
 */

import { z } from 'zod';

/** Closed set of journal actions. Controllers pick from here; free text is a diagnostic detail. */
export const AUDIT_ACTIONS = [
  'side_effect.begin',
  'side_effect.succeeded',
  'side_effect.failed',
  'side_effect.replayed',
  'push_feature',
  'create_draft_pr',
  'update_pr',
  'merge_integration',
  'release_approve',
  'release_deploy',
  'release_rollback',
  'policy_change',
  'diagnostic',
] as const;
export type AuditAction = (typeof AUDIT_ACTIONS)[number];

/** Side-effect kinds the recovery ledger tracks across restart. */
export const SIDE_EFFECT_KINDS = [
  'push_feature',
  'create_draft_pr',
  'update_pr',
  'merge_integration',
  'conflict_resync',
  'ci_dispatch',
  'staging_deploy',
  'release_approve',
  'release_deploy',
  'release_rollback',
] as const;
export type SideEffectKind = (typeof SIDE_EFFECT_KINDS)[number];

export const SIDE_EFFECT_STATUSES = ['pending', 'succeeded', 'failed'] as const;
export type SideEffectStatus = (typeof SIDE_EFFECT_STATUSES)[number];

/** Structured diagnostic codes — closed set so export / UI never invent free-form failures. */
export const DIAGNOSTIC_CODES = [
  'ok',
  'duplicate_event',
  'replayed_result',
  'pending_reconcile',
  'side_effect_failed',
  'invalid_record',
  'export_empty',
  'io_degraded',
] as const;
export type DiagnosticCode = (typeof DIAGNOSTIC_CODES)[number];

const isoOrEpoch = z.union([z.string().min(1).max(64), z.number().int().nonnegative()]);

/** One append-only audit line. `eventId` is the dedupe key across retries and SSE replay. */
export const auditEventSchema = z
  .object({
    schemaVersion: z.literal(1).default(1),
    eventId: z.string().min(1).max(128),
    action: z.enum(AUDIT_ACTIONS),
    actor: z.string().min(1).max(128),
    at: isoOrEpoch,
    projectId: z.string().min(1).max(128).optional(),
    taskId: z.string().min(1).max(128).optional(),
    operationId: z.string().min(1).max(200).optional(),
    headSha: z.string().min(7).max(64).optional(),
    code: z.enum(DIAGNOSTIC_CODES).optional(),
    detail: z.string().max(2_000).optional(),
    /** Non-secret structured payload (PR number, remote ref, check names…). */
    data: z.record(z.string(), z.unknown()).optional(),
  })
  .passthrough();
export type AuditEvent = z.infer<typeof auditEventSchema>;

/** Durable intent / result for one idempotent side effect (push, PR, merge, deploy). */
export const sideEffectRecordSchema = z
  .object({
    schemaVersion: z.literal(1).default(1),
    operationId: z.string().min(1).max(200),
    eventId: z.string().min(1).max(128),
    kind: z.enum(SIDE_EFFECT_KINDS),
    status: z.enum(SIDE_EFFECT_STATUSES),
    actor: z.string().min(1).max(128),
    at: isoOrEpoch,
    projectId: z.string().min(1).max(128).optional(),
    taskId: z.string().min(1).max(128).optional(),
    headSha: z.string().min(7).max(64).optional(),
    code: z.enum(DIAGNOSTIC_CODES).optional(),
    detail: z.string().max(2_000).optional(),
    /** Settled outcome reconstructed after restart / lost response. */
    result: z.record(z.string(), z.unknown()).optional(),
  })
  .passthrough();
export type SideEffectRecord = z.infer<typeof sideEffectRecordSchema>;

export interface StructuredDiagnostic {
  code: DiagnosticCode;
  message: string;
  operationId?: string;
  eventId?: string;
  detail?: string;
}
