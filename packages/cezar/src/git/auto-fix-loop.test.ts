import { describe, expect, it } from 'vitest';
import {
  buildAiReviewRecord,
  type AiReviewRecord,
  type ReviewAgentIdentity,
} from './ai-review.ts';
import type { CiCheckRecord } from './ci-checks.ts';
import {
  DEFAULT_AUTO_FIX_MAX_ATTEMPTS,
  applyReReviewResult,
  assertSameFeatureBranch,
  beginAutoFixAttempt,
  completeAutoFixPush,
  createAutoFixLoop,
  evaluateAutoFixDecision,
  parseAutoFixLoopState,
  serializeAutoFixLoopState,
  type AutoFixLoopState,
} from './auto-fix-loop.ts';

/**
 * GIT-305 acceptance:
 * 1. fix attempts stay on the same feature branch,
 * 2. a fix push dispatches re-review for the new SHA,
 * 3. needs_human after the attempt limit,
 * 4. attempts survive a serialize/restore (restart).
 */

const BRANCH = 'ai/git-305-bounded-loop';
const OTHER_BRANCH = 'ai/somebody-else-branch';
const SHA_A = 'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa';
const SHA_B = 'bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb';
const SHA_C = 'cccccccccccccccccccccccccccccccccccccccc';

const author: ReviewAgentIdentity = {
  runner: 'claude',
  model: 'claude-sonnet-4',
  accountId: 'acct-author',
};

function freshLoop(over: Partial<{ maxAttempts: number; headSha: string }> = {}): AutoFixLoopState {
  const created = createAutoFixLoop({
    taskId: 'GIT-305',
    branch: BRANCH,
    headSha: over.headSha ?? SHA_A,
    maxAttempts: over.maxAttempts,
  });
  expect(created.ok).toBe(true);
  if (!created.ok) throw new Error(created.reason);
  return created.state;
}

function reviewAt(sha: string): AiReviewRecord {
  const built = buildAiReviewRecord({
    headSha: sha,
    findings: [
      {
        severity: 'high',
        path: 'README.md',
        finding: 'broken gate',
        evidence: 'CI red + open high finding',
        confidence: 0.9,
        status: 'open',
      },
    ],
    author,
    reviewer: { runner: 'codex', model: 'gpt-5', accountId: 'rev' },
    reviewEvidence: 'review transcript',
    knownPaths: ['README.md'],
  });
  expect(built.ok).toBe(true);
  if (!built.ok) throw new Error(built.reason);
  return built.review;
}

function ciRecord(sha: string): CiCheckRecord {
  const checks = [{ name: 'ci', state: 'failure' as const, commitSha: sha }];
  return {
    headSha: sha,
    providerId: 'github-actions',
    buildId: 'gha-1',
    checks,
    rollup: 'failure',
    aggregatedAt: '2026-11-18T00:00:00.000Z',
    readiness: { ready: false, reason: 'ci failed', code: 'failed', headSha: sha, checks },
  };
}

describe('createAutoFixLoop', () => {
  it('defaults maxAttempts to 2 (FR-403)', () => {
    expect(DEFAULT_AUTO_FIX_MAX_ATTEMPTS).toBe(2);
    const state = freshLoop();
    expect(state.maxAttempts).toBe(2);
    expect(state.branch).toBe(BRANCH);
    expect(state.status).toBe('idle');
    expect(state.attempts).toEqual([]);
  });
});

describe('same feature branch', () => {
  it('refuses a fix attempt on a different branch', () => {
    const state = freshLoop();
    expect(assertSameFeatureBranch(state, BRANCH)).toEqual({ ok: true });
    expect(assertSameFeatureBranch(state, OTHER_BRANCH).ok).toBe(false);

    const begun = beginAutoFixAttempt({
      state,
      branch: OTHER_BRANCH,
      headSha: SHA_A,
      trigger: 'review',
      findingSummary: 'open high finding',
    });
    expect(begun.ok).toBe(false);
    if (!begun.ok) {
      expect(begun.reason).toContain(BRANCH);
    }
  });

  it('keeps every recorded attempt on the locked branch through fix + re-review', () => {
    let state = freshLoop();
    const begun = beginAutoFixAttempt({
      state,
      branch: BRANCH,
      headSha: SHA_A,
      trigger: 'both',
      findingSummary: 'CI + review blockers',
      now: () => 1_700_000_000_000,
    });
    expect(begun.ok).toBe(true);
    if (!begun.ok) throw new Error(begun.reason);
    expect(begun.attempt.branch).toBe(BRANCH);
    state = begun.state;

    const pushed = completeAutoFixPush({
      state,
      branch: BRANCH,
      newHeadSha: SHA_B,
      previousAiReview: reviewAt(SHA_A),
      previousCiRecord: ciRecord(SHA_A),
      now: () => 1_700_000_000_100,
    });
    expect(pushed.ok).toBe(true);
    if (!pushed.ok) throw new Error(pushed.reason);
    expect(pushed.state.branch).toBe(BRANCH);
    expect(pushed.state.attempts.every((a) => a.branch === BRANCH)).toBe(true);
    expect(pushed.reReviewSha).toBe(SHA_B);

    // Wrong branch at push time is also refused.
    expect(
      completeAutoFixPush({
        state: begun.state,
        branch: OTHER_BRANCH,
        newHeadSha: SHA_B,
      }).ok,
    ).toBe(false);
  });
});

describe('re-review of new SHA', () => {
  it('schedules re-review for the post-fix tip and clears prior SHA readiness', () => {
    let state = freshLoop();
    const begun = beginAutoFixAttempt({
      state,
      branch: BRANCH,
      headSha: SHA_A,
      trigger: 'ci',
      findingSummary: 'unit suite red',
      now: () => 1_700_000_000_000,
    });
    expect(begun.ok).toBe(true);
    if (!begun.ok) throw new Error(begun.reason);
    state = begun.state;

    const priorReview = reviewAt(SHA_A);
    const priorCi = ciRecord(SHA_A);
    const pushed = completeAutoFixPush({
      state,
      branch: BRANCH,
      newHeadSha: SHA_B,
      previousAiReview: priorReview,
      previousCiRecord: priorCi,
      now: () => 1_700_000_000_200,
    });
    expect(pushed.ok).toBe(true);
    if (!pushed.ok) throw new Error(pushed.reason);

    expect(pushed.state.status).toBe('awaiting_re_review');
    expect(pushed.state.pendingReReviewSha).toBe(SHA_B);
    expect(pushed.state.headSha).toBe(SHA_B);
    expect(pushed.aiReview).toBeNull();
    // GIT-308 — readiness cleared, but prior findings stay for resolution.
    expect(pushed.previousFindingsForResolution).toEqual(priorReview.findings);
    expect(pushed.ciRecord).toBeNull();

    const decision = evaluateAutoFixDecision({
      state: pushed.state,
      branch: BRANCH,
      currentHeadSha: SHA_B,
      ciReady: false,
      reviewReady: false,
      hasFixableIssues: false,
    });
    expect(decision.action).toBe('dispatch_re_review');
    if (decision.action === 'dispatch_re_review') {
      expect(decision.headSha).toBe(SHA_B);
      expect(decision.branch).toBe(BRANCH);
    }

    // Same tip as the trigger is refused — re-review needs a new SHA.
    expect(
      completeAutoFixPush({
        state: begun.state,
        branch: BRANCH,
        newHeadSha: SHA_A,
      }).ok,
    ).toBe(false);
  });
});

describe('needs_human after attempt limit', () => {
  it('escalates to needs_human when re-review still fails after maxAttempts', () => {
    let state = freshLoop({ maxAttempts: 2 });

    // Attempt 1
    let begun = beginAutoFixAttempt({
      state,
      branch: BRANCH,
      headSha: SHA_A,
      trigger: 'review',
      findingSummary: 'blocker on README',
      now: () => 1_700_000_000_000,
    });
    expect(begun.ok).toBe(true);
    if (!begun.ok) throw new Error(begun.reason);
    let pushed = completeAutoFixPush({
      state: begun.state,
      branch: BRANCH,
      newHeadSha: SHA_B,
      now: () => 1_700_000_000_100,
    });
    expect(pushed.ok).toBe(true);
    if (!pushed.ok) throw new Error(pushed.reason);

    let afterReview = applyReReviewResult({
      state: pushed.state,
      branch: BRANCH,
      headSha: SHA_B,
      ciReady: true,
      reviewReady: false,
      hasFixableIssues: true,
      findingSummary: 'still open high finding after attempt 1',
    });
    expect(afterReview.action).toBe('dispatch_fix');
    state = afterReview.state;

    // Attempt 2 (last)
    begun = beginAutoFixAttempt({
      state,
      branch: BRANCH,
      headSha: SHA_B,
      trigger: 'review',
      findingSummary: 'still open high finding after attempt 1',
      now: () => 1_700_000_000_200,
    });
    expect(begun.ok).toBe(true);
    if (!begun.ok) throw new Error(begun.reason);
    pushed = completeAutoFixPush({
      state: begun.state,
      branch: BRANCH,
      newHeadSha: SHA_C,
      now: () => 1_700_000_000_300,
    });
    expect(pushed.ok).toBe(true);
    if (!pushed.ok) throw new Error(pushed.reason);
    expect(pushed.state.attempts).toHaveLength(2);

    const escalated = applyReReviewResult({
      state: pushed.state,
      branch: BRANCH,
      headSha: SHA_C,
      ciReady: true,
      reviewReady: false,
      hasFixableIssues: true,
      findingSummary: 'still broken after 2 fixes',
    });
    expect(escalated.action).toBe('needs_human');
    if (escalated.action === 'needs_human') {
      expect(escalated.phase).toBe('needs_human');
      expect(escalated.attempts).toBe(2);
      expect(escalated.report).toContain('still broken');
      expect(escalated.state.status).toBe('needs_human');
      expect(escalated.state.phase).toBe('needs_human');
    }

    // Cap is hard — no third begin.
    expect(
      beginAutoFixAttempt({
        state: escalated.state,
        branch: BRANCH,
        headSha: SHA_C,
        trigger: 'review',
        findingSummary: 'another try',
      }).ok,
    ).toBe(false);
  });

  it('resolves when re-review gates pass before the limit', () => {
    const begun = beginAutoFixAttempt({
      state: freshLoop(),
      branch: BRANCH,
      headSha: SHA_A,
      trigger: 'ci',
      findingSummary: 'lint failed',
      now: () => 1_700_000_000_000,
    });
    expect(begun.ok).toBe(true);
    if (!begun.ok) throw new Error(begun.reason);
    const pushed = completeAutoFixPush({
      state: begun.state,
      branch: BRANCH,
      newHeadSha: SHA_B,
      now: () => 1_700_000_000_100,
    });
    expect(pushed.ok).toBe(true);
    if (!pushed.ok) throw new Error(pushed.reason);

    const done = applyReReviewResult({
      state: pushed.state,
      branch: BRANCH,
      headSha: SHA_B,
      ciReady: true,
      reviewReady: true,
      hasFixableIssues: false,
    });
    expect(done.action).toBe('resolved');
    if (done.action === 'resolved') {
      expect(done.headSha).toBe(SHA_B);
      expect(done.state.status).toBe('resolved');
    }
  });
});

describe('attempts persist across restart', () => {
  it('round-trips attempt history and continues toward needs_human', () => {
    let state = freshLoop({ maxAttempts: 2 });
    const begun = beginAutoFixAttempt({
      state,
      branch: BRANCH,
      headSha: SHA_A,
      trigger: 'both',
      findingSummary: 'ci+review',
      now: () => 1_700_000_000_000,
    });
    expect(begun.ok).toBe(true);
    if (!begun.ok) throw new Error(begun.reason);
    const pushed = completeAutoFixPush({
      state: begun.state,
      branch: BRANCH,
      newHeadSha: SHA_B,
      now: () => 1_700_000_000_100,
    });
    expect(pushed.ok).toBe(true);
    if (!pushed.ok) throw new Error(pushed.reason);

    // Simulate process restart: durable JSON → restore.
    const raw = serializeAutoFixLoopState(pushed.state);
    const restored = parseAutoFixLoopState(raw);
    expect(restored.ok).toBe(true);
    if (!restored.ok) throw new Error(restored.reason);
    expect(restored.state.attempts).toHaveLength(1);
    expect(restored.state.attempts[0]?.resultHeadSha).toBe(SHA_B);
    expect(restored.state.status).toBe('awaiting_re_review');
    expect(restored.state.pendingReReviewSha).toBe(SHA_B);
    expect(restored.state.branch).toBe(BRANCH);

    // After restart, re-review still fails → second attempt still available.
    const again = applyReReviewResult({
      state: restored.state,
      branch: BRANCH,
      headSha: SHA_B,
      ciReady: false,
      reviewReady: false,
      hasFixableIssues: true,
      findingSummary: 'still red after restart',
    });
    expect(again.action).toBe('dispatch_fix');
    if (again.action === 'dispatch_fix') {
      expect(again.attempt).toBe(2);
      expect(again.branch).toBe(BRANCH);
    }

    // Corrupt / foreign-branch payload fails closed.
    expect(parseAutoFixLoopState('{').ok).toBe(false);
    expect(
      parseAutoFixLoopState({
        ...pushed.state,
        attempts: [{ ...pushed.state.attempts[0]!, branch: OTHER_BRANCH }],
      }).ok,
    ).toBe(false);
  });
});
