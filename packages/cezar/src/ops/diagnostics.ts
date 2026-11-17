/**
 * OPS-801 — structured diagnostics for audit / recovery paths.
 *
 * Controllers and tests build a closed-set code + short message rather than
 * free-form strings that would drift across GIT/REL call sites.
 */

import {
  DIAGNOSTIC_CODES,
  type DiagnosticCode,
  type StructuredDiagnostic,
} from './types.ts';

const DEFAULT_MESSAGES: Readonly<Record<DiagnosticCode, string>> = {
  ok: 'ok',
  duplicate_event: 'Duplicate event ignored',
  replayed_result: 'Replayed settled side-effect result',
  pending_reconcile: 'Side effect left pending; reconcile external state',
  side_effect_failed: 'Side effect failed',
  invalid_record: 'Record rejected by schema',
  export_empty: 'Nothing to export',
  io_degraded: 'Journal I/O degraded; operation continued without a record',
};

export function isDiagnosticCode(value: string): value is DiagnosticCode {
  return (DIAGNOSTIC_CODES as readonly string[]).includes(value);
}

/** Build a structured diagnostic. Unknown codes fall back to `invalid_record`. */
export function diagnostic(
  code: DiagnosticCode,
  overrides: Omit<StructuredDiagnostic, 'code' | 'message'> & { message?: string } = {},
): StructuredDiagnostic {
  return {
    code,
    message: overrides.message ?? DEFAULT_MESSAGES[code],
    ...(overrides.operationId ? { operationId: overrides.operationId } : {}),
    ...(overrides.eventId ? { eventId: overrides.eventId } : {}),
    ...(overrides.detail ? { detail: overrides.detail } : {}),
  };
}
