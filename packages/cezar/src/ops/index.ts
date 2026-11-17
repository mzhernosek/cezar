/**
 * OPS-801 — audit journal, structured diagnostics and side-effect recovery.
 *
 * Pure helpers GIT-301+ / REL-503 call around mutating operations. No HTTP
 * surface yet: M3 wires release ops; M4 finishes the operational check.
 */

export {
  AUDIT_ACTIONS,
  SIDE_EFFECT_KINDS,
  SIDE_EFFECT_STATUSES,
  DIAGNOSTIC_CODES,
  auditEventSchema,
  sideEffectRecordSchema,
  type AuditAction,
  type AuditEvent,
  type SideEffectKind,
  type SideEffectStatus,
  type SideEffectRecord,
  type DiagnosticCode,
  type StructuredDiagnostic,
} from './types.ts';

export { isDiagnosticCode, diagnostic } from './diagnostics.ts';

export {
  auditJournalPath,
  readAuditEvents,
  auditEventIds,
  appendAuditEvent,
  type AppendAuditEventOptions,
  type AppendAuditResult,
} from './audit-journal.ts';

export {
  sideEffectLedgerPath,
  readSideEffectRecords,
  latestSideEffects,
  lookupSideEffect,
  beginSideEffect,
  completeSideEffect,
  failSideEffect,
  type SideEffectContext,
  type BeginSideEffectOutcome,
  type CompleteSideEffectInput,
  type FailSideEffectInput,
} from './side-effect-ledger.ts';

export {
  exportAuditJournal,
  type AuditExportFormat,
  type ExportAuditOptions,
  type ExportAuditResult,
} from './export.ts';
