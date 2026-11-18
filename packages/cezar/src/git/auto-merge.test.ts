import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { lookupSideEffect } from '../ops/side-effect-ledger.ts';
import {
  buildAiReviewRecord,
  type AiReviewRecord,
  type ReviewAgentIdentity,
} from './ai-review.ts';
import type { CiCheckRecord } from './ci-checks.ts';
import {
  DEFAULT_AUTO_MERGE_ENABLED,
  attemptAutoMerge,
  evaluateAutoMergeGate,
  isAutoMergeEnabled,
  mergeIntegrationOperationId,
  resolveAutoMergePolicy,
  type AutoMergeApproval,
  type AutoMergeForge,
} from './auto-merge.ts';

/**
 * GIT-306 acceptance:
 * - mock gate OFF by default
 * - blocks new SHA, forbidden base, missing approval, cancelled run
 * - duplicate delivery returns the existing merge result
 */

const SHA_A = 'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa';
const SHA_B = 'bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb';
const MERGE_SHA = 'cccccccccccccccccccccccccccccccccccccccc';

const roots: string[] = [];

afterEach(() => {
  for (const root of roots.splice(0)) {
    rmSync(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 });
  }
});

function tempDataDir(): string {
  const dir = mkdtempSync(join(tmpdir(), 'cez-auto-merge-'));
  roots.push(dir);
  return dir;
}

const author: ReviewAgentIdentity = {
  runner: 'claude',
  model: 'claude-sonnet-4',
  accountId: 'acct-author',
};

function reviewAt(sha: string): AiReviewRecord {
  const built = buildAiReviewRecord({
    headSha: sha,
    findings: [],
    author,
    reviewer: { runner: 'codex', model: 'gpt-5', accountId: 'rev' },
    reviewEvidence: 'independent review transcript',
  });
  expect(built.ok).toBe(true);
  if (!built.ok) throw new Error(built.reason);
  return built.review;
}

function ciRecord(sha: string): CiCheckRecord {
  const checks = [{ name: 'ci', state: 'success' as const, commitSha: sha }];
  return {
    headSha: sha,
    providerId: 'github-actions',
    buildId: 'gha-1',
    checks,
    rollup: 'success',
    aggregatedAt: '2026-11-18T00:00:00.000Z',
    readiness: { ready: true, headSha: sha, checks },
  };
}

function approval(sha: string): AutoMergeApproval {
  return {
    headSha: sha,
    approverId: 'owner-1',
    approvedAt: '2026-11-18T00:00:00.000Z',
  };
}

function memoryForge(): AutoMergeForge & { merges: number; lastHead?: string } {
  const state = { merges: 0, lastHead: undefined as string | undefined };
  return {
    get merges() {
      return state.merges;
    },
    get lastHead() {
      return state.lastHead;
    },
    async mergePullRequest(opts) {
      state.merges += 1;
      state.lastHead = opts.headSha;
      return { ok: true, mergeSha: MERGE_SHA, merged: true };
    },
  };
}

function readyGate(
  over: Partial<Parameters<typeof evaluateAutoMergeGate>[0]> = {},
) {
  return evaluateAutoMergeGate({
    policy: { enabled: true },
    actor: 'owner',
    base: 'develop',
    headSha: SHA_A,
    verifiedHeadSha: SHA_A,
    approval: approval(SHA_A),
    runStatus: 'review',
    ciRecord: ciRecord(SHA_A),
    review: reviewAt(SHA_A),
    ...over,
  });
}

describe('resolveAutoMergePolicy / isAutoMergeEnabled', () => {
  it('is OFF by default (never auto-merge until opted in)', () => {
    expect(DEFAULT_AUTO_MERGE_ENABLED).toBe(false);
    expect(resolveAutoMergePolicy()).toEqual({ enabled: false });
    expect(resolveAutoMergePolicy(null)).toEqual({ enabled: false });
    expect(resolveAutoMergePolicy({})).toEqual({ enabled: false });
    expect(resolveAutoMergePolicy({ enabled: false })).toEqual({ enabled: false });
    expect(isAutoMergeEnabled()).toBe(false);
    expect(isAutoMergeEnabled({ enabled: true })).toBe(true);
  });
});

describe('evaluateAutoMergeGate (fail-closed)', () => {
  it('blocks when the policy is at the shipped default (OFF)', () => {
    const gate = readyGate({ policy: undefined });
    expect(gate).toMatchObject({
      ok: false,
      code: 'policy_disabled',
      phase: 'merge_blocked',
    });
  });

  it('blocks a new head SHA that moved past the verified tip', () => {
    const gate = readyGate({
      headSha: SHA_B,
      verifiedHeadSha: SHA_A,
      approval: approval(SHA_A),
      ciRecord: ciRecord(SHA_A),
      review: reviewAt(SHA_A),
    });
    expect(gate.ok).toBe(false);
    if (gate.ok) throw new Error('expected block');
    expect(gate.code).toBe('sha_mismatch');
    expect(gate.phase).toBe('merge_blocked');
    expect(gate.reason).toMatch(/moved|invalid/i);
  });

  it('blocks a forbidden base (main / production), even when enabled', () => {
    expect(readyGate({ base: 'main' })).toMatchObject({
      ok: false,
      code: 'base_denied',
      phase: 'merge_blocked',
    });
    expect(readyGate({ base: 'production' }).ok).toBe(false);
    expect(readyGate({ base: 'release/1.0' }).ok).toBe(false);
  });

  it('blocks when approval is missing or bound to another SHA', () => {
    expect(readyGate({ approval: null })).toMatchObject({
      ok: false,
      code: 'approval_missing',
    });
    expect(readyGate({ approval: approval(SHA_B) })).toMatchObject({
      ok: false,
      code: 'approval_missing',
    });
  });

  it('blocks a cancelled / stopped / deleted run', () => {
    expect(readyGate({ runStatus: 'cancelled' })).toMatchObject({
      ok: false,
      code: 'run_cancelled',
      phase: 'merge_blocked',
    });
    expect(readyGate({ runStatus: 'stopped' }).ok).toBe(false);
    expect(readyGate({ runStatus: 'deleted' }).ok).toBe(false);
  });

  it('admits develop when every gate input matches the verified SHA', () => {
    const gate = readyGate();
    expect(gate).toEqual({
      ok: true,
      base: 'develop',
      headSha: SHA_A,
      policy: { enabled: true },
    });
  });
});

describe('attemptAutoMerge (mock forge + ledger)', () => {
  it('refuses to call the forge while the policy is OFF', async () => {
    const forge = memoryForge();
    const result = await attemptAutoMerge({
      dataDir: tempDataDir(),
      actor: 'owner',
      taskId: 'GIT-306',
      prNumber: 42,
      headSha: SHA_A,
      verifiedHeadSha: SHA_A,
      base: 'develop',
      approval: approval(SHA_A),
      runStatus: 'review',
      ciRecord: ciRecord(SHA_A),
      review: reviewAt(SHA_A),
      // policy omitted → default OFF
      forge,
    });
    expect(result.ok).toBe(false);
    if (result.ok) throw new Error('expected block');
    expect(result.code).toBe('policy_disabled');
    expect(forge.merges).toBe(0);
  });

  it('merges once and returns the same result on duplicate delivery', async () => {
    const dataDir = tempDataDir();
    const forge = memoryForge();
    const input = {
      dataDir,
      actor: 'owner' as const,
      taskId: 'GIT-306',
      prNumber: 42,
      headSha: SHA_A,
      verifiedHeadSha: SHA_A,
      base: 'develop',
      approval: approval(SHA_A),
      runStatus: 'review',
      policy: { enabled: true },
      ciRecord: ciRecord(SHA_A),
      review: reviewAt(SHA_A),
      forge,
      now: () => 1_700_000_000_000,
      newEventId: (() => {
        let n = 0;
        return () => `evt-${++n}`;
      })(),
    };

    const first = await attemptAutoMerge(input);
    expect(first.ok).toBe(true);
    if (!first.ok) throw new Error(first.reason);
    expect(first.outcome).toBe('merged');
    expect(first.mergeSha).toBe(MERGE_SHA);
    expect(forge.merges).toBe(1);

    const opId = mergeIntegrationOperationId({
      taskId: 'GIT-306',
      prNumber: 42,
      headSha: SHA_A,
    });
    expect(first.operationId).toBe(opId);
    expect(lookupSideEffect(dataDir, opId)?.status).toBe('succeeded');

    const second = await attemptAutoMerge(input);
    expect(second.ok).toBe(true);
    if (!second.ok) throw new Error(second.reason);
    expect(second.outcome).toBe('replayed');
    expect(second.mergeSha).toBe(MERGE_SHA);
    expect(second.headSha).toBe(SHA_A);
    expect(second.base).toBe('develop');
    // Duplicate delivery must not merge again.
    expect(forge.merges).toBe(1);
  });

  it('does not merge when the tip advanced after green CI (new SHA)', async () => {
    const forge = memoryForge();
    const result = await attemptAutoMerge({
      dataDir: tempDataDir(),
      actor: 'owner',
      taskId: 'GIT-306',
      prNumber: 7,
      headSha: SHA_B,
      verifiedHeadSha: SHA_A,
      base: 'dev',
      approval: approval(SHA_A),
      runStatus: 'review',
      policy: { enabled: true },
      ciRecord: ciRecord(SHA_A),
      review: reviewAt(SHA_A),
      forge,
    });
    expect(result).toMatchObject({
      ok: false,
      code: 'sha_mismatch',
      phase: 'merge_blocked',
    });
    expect(forge.merges).toBe(0);
  });
});
