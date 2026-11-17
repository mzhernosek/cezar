import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { REDACTED } from '../core/secret-redaction.ts';
import { FIXTURE_GITHUB_PAT } from '../security/fixtures/malicious-github-issues.ts';
import { readAuditEvents } from './audit-journal.ts';
import {
  beginSideEffect,
  completeSideEffect,
  failSideEffect,
  lookupSideEffect,
  readSideEffectRecords,
} from './side-effect-ledger.ts';

/**
 * OPS-801 — restart / lost-response recovery for mutating PR operations.
 *
 * Acceptance: a settled write reconstructs its result after "restart"; a
 * stranded pending asks for reconcile; duplicate begin after success replays.
 */

let dataDir: string;
let clock = 1_700_000_000_000;
let seq = 0;

afterEach(() => {
  if (dataDir) rmSync(dataDir, { recursive: true, force: true });
  clock = 1_700_000_000_000;
  seq = 0;
});

function ctx(operationId: string) {
  return {
    operationId,
    kind: 'create_draft_pr' as const,
    actor: 'owner',
    projectId: 'demo',
    taskId: 'task-1',
    headSha: 'abcdef1234567',
    now: () => ++clock,
    newEventId: () => `evt-${++seq}`,
    env: {} as NodeJS.ProcessEnv,
  };
}

describe('beginSideEffect / completeSideEffect recovery', () => {
  it('reconstructs the write result after restart (lost response)', () => {
    dataDir = mkdtempSync(join(tmpdir(), 'cez-side-effect-'));
    const first = beginSideEffect(dataDir, ctx('op-pr-1'));
    expect(first.status).toBe('proceed');

    // Remote side effect lands; process dies before the HTTP response returns.
    const settled = completeSideEffect(dataDir, {
      operationId: 'op-pr-1',
      actor: 'owner',
      result: { prNumber: 17, prUrl: 'https://example.test/pr/17' },
      now: () => ++clock,
      newEventId: () => `evt-${++seq}`,
      env: {},
    });
    expect(settled?.status).toBe('succeeded');
    expect(settled?.result).toEqual({
      prNumber: 17,
      prUrl: 'https://example.test/pr/17',
    });

    // New process: same operationId must NOT create another PR.
    const afterRestart = beginSideEffect(dataDir, ctx('op-pr-1'));
    expect(afterRestart.status).toBe('replay');
    if (afterRestart.status !== 'replay') throw new Error('expected replay');
    expect(afterRestart.record.result).toEqual({
      prNumber: 17,
      prUrl: 'https://example.test/pr/17',
    });
    expect(afterRestart.diagnostic.code).toBe('replayed_result');

    // Only one pending + one succeeded ledger row for the mutation; replay
    // adds audit only.
    const statuses = readSideEffectRecords(dataDir).map((row) => row.status);
    expect(statuses).toEqual(['pending', 'succeeded']);
    expect(readAuditEvents(dataDir).some((row) => row.action === 'side_effect.replayed')).toBe(
      true,
    );
  });

  it('asks for reconcile when restart finds a stranded pending write', () => {
    dataDir = mkdtempSync(join(tmpdir(), 'cez-side-effect-'));
    expect(beginSideEffect(dataDir, ctx('op-push-1')).status).toBe('proceed');

    // Crash mid-push: pending remains, no completeSideEffect.
    const resumed = beginSideEffect(dataDir, ctx('op-push-1'));
    expect(resumed.status).toBe('resume_pending');
    if (resumed.status !== 'resume_pending') throw new Error('expected resume_pending');
    expect(resumed.diagnostic.code).toBe('pending_reconcile');
    expect(resumed.record.status).toBe('pending');
    // Still a single pending row — begin must not append another intent.
    expect(readSideEffectRecords(dataDir)).toHaveLength(1);
  });

  it('allows retry after failure with the same operationId', () => {
    dataDir = mkdtempSync(join(tmpdir(), 'cez-side-effect-'));
    beginSideEffect(dataDir, ctx('op-merge-1'));
    failSideEffect(dataDir, {
      operationId: 'op-merge-1',
      actor: 'owner',
      detail: 'GitHub 502',
      now: () => ++clock,
      newEventId: () => `evt-${++seq}`,
      env: {},
    });
    expect(lookupSideEffect(dataDir, 'op-merge-1')?.status).toBe('failed');

    const retry = beginSideEffect(dataDir, ctx('op-merge-1'));
    expect(retry.status).toBe('proceed');
    completeSideEffect(dataDir, {
      operationId: 'op-merge-1',
      actor: 'owner',
      result: { merged: true },
      now: () => ++clock,
      newEventId: () => `evt-${++seq}`,
      env: {},
    });
    expect(lookupSideEffect(dataDir, 'op-merge-1')?.result).toEqual({ merged: true });
  });

  it('redacts secrets from ledger results and audit lines', () => {
    dataDir = mkdtempSync(join(tmpdir(), 'cez-side-effect-'));
    beginSideEffect(dataDir, {
      ...ctx('op-secret'),
      secretValues: [FIXTURE_GITHUB_PAT],
    });
    completeSideEffect(dataDir, {
      operationId: 'op-secret',
      actor: 'owner',
      result: { tokenEcho: FIXTURE_GITHUB_PAT, prNumber: 9 },
      now: () => ++clock,
      newEventId: () => `evt-${++seq}`,
      secretValues: [FIXTURE_GITHUB_PAT],
      env: {},
    });
    const wire = JSON.stringify({
      ledger: readSideEffectRecords(dataDir),
      audit: readAuditEvents(dataDir),
    });
    expect(wire).not.toContain(FIXTURE_GITHUB_PAT);
    expect(wire).toContain(REDACTED);
    expect(lookupSideEffect(dataDir, 'op-secret')?.result?.prNumber).toBe(9);
  });
});
