import { describe, expect, it } from 'vitest';
import { diagnostic, isDiagnosticCode } from './diagnostics.ts';

describe('diagnostic helpers', () => {
  it('accepts the closed code set and fills a default message', () => {
    expect(isDiagnosticCode('replayed_result')).toBe(true);
    expect(isDiagnosticCode('not-a-code')).toBe(false);
    expect(diagnostic('pending_reconcile', { operationId: 'op-1' })).toEqual({
      code: 'pending_reconcile',
      message: 'Side effect left pending; reconcile external state',
      operationId: 'op-1',
    });
  });
});
