/**
 * GIT-305 — bounded auto-fix / re-review loop (FR-403).
 *
 * Pure over its inputs: controllers feed CI + AI-review readiness and the
 * locked feature branch; this module counts attempts, refuses a branch change,
 * schedules re-review for a new head SHA, and escalates to `needs_human` when
 * the cap is hit. Attempt history is JSON-serializable so a restart restores
 * the same counters (no eternal loops).
 *
 * A tip move clears prior SHA approvals via the GIT-303 / GIT-304 invalidators.
 */

import {
  invalidateAiReviewOnShaChange,
  reviewShasMatch,
  type AiReviewFinding,
  type AiReviewRecord,
} from './ai-review.ts';
import {
  invalidateCiChecksOnShaChange,
  type CiCheckRecord,
} from './ci-checks.ts';

/** FR-403 default — two fix cycles, then human. */
export const DEFAULT_AUTO_FIX_MAX_ATTEMPTS = 2;

const SHA_RE = /^[0-9a-f]{7,64}$/i;

export type AutoFixTrigger = 'ci' | 'review' | 'both';

export type AutoFixLoopStatus =
  | 'idle'
  | 'fixing'
  | 'awaiting_re_review'
  | 'needs_human'
  | 'resolved';

/** One fix cycle on the locked feature branch. */
export interface AutoFixAttempt {
  /** 1-based index within this loop. */
  index: number;
  /** Must equal the loop's locked branch. */
  branch: string;
  /** Tip that carried the fixable findings. */
  triggerHeadSha: string;
  trigger: AutoFixTrigger;
  findingSummary: string;
  startedAt: string;
  /** Tip after the fix push — the SHA that must be re-reviewed. */
  resultHeadSha?: string;
  completedAt?: string;
}

/**
 * Durable loop record. Controllers may park this on the run / task metadata;
 * `parseAutoFixLoopState` restores it after restart.
 */
export interface AutoFixLoopState {
  schemaVersion: 1;
  taskId: string;
  /** Locked feature branch — every attempt must reuse this exact name. */
  branch: string;
  headSha: string;
  maxAttempts: number;
  attempts: AutoFixAttempt[];
  status: AutoFixLoopStatus;
  /** Exact tip that must receive a fresh CI + AI review. */
  pendingReReviewSha?: string;
  /** Human-facing report when status is `needs_human`. */
  report?: string;
  /** Domain phase mirror for the cockpit (TASK-101). */
  phase?: 'review' | 'review_changes_requested' | 'needs_human' | 'verifying';
}

export type AutoFixDecision =
  | { action: 'noop'; reason: string; state: AutoFixLoopState }
  | {
      action: 'dispatch_fix';
      attempt: number;
      branch: string;
      headSha: string;
      reason: string;
      state: AutoFixLoopState;
    }
  | {
      action: 'dispatch_re_review';
      headSha: string;
      branch: string;
      reason: string;
      state: AutoFixLoopState;
    }
  | {
      action: 'needs_human';
      phase: 'needs_human';
      report: string;
      attempts: number;
      state: AutoFixLoopState;
    }
  | { action: 'resolved'; headSha: string; state: AutoFixLoopState };

function normalizeSha(sha: string): string {
  return sha.trim().toLowerCase();
}

function normalizeBranch(branch: string): string {
  return branch.trim();
}

function isValidSha(sha: string): boolean {
  return SHA_RE.test(normalizeSha(sha));
}

function cloneState(state: AutoFixLoopState): AutoFixLoopState {
  return {
    ...state,
    attempts: state.attempts.map((a) => ({ ...a })),
  };
}

/**
 * Start a loop bound to one feature branch. `maxAttempts` defaults to 2
 * (FR-403); values below 1 are refused.
 */
export function createAutoFixLoop(input: {
  taskId: string;
  branch: string;
  headSha: string;
  maxAttempts?: number;
}): { ok: true; state: AutoFixLoopState } | { ok: false; reason: string } {
  const taskId = input.taskId.trim();
  const branch = normalizeBranch(input.branch);
  const headSha = normalizeSha(input.headSha);
  if (!taskId) return { ok: false, reason: 'taskId is required' };
  if (!branch) return { ok: false, reason: 'feature branch is required' };
  if (!isValidSha(headSha)) return { ok: false, reason: 'headSha must be a 7–64 hex commit id' };

  const maxAttempts = input.maxAttempts ?? DEFAULT_AUTO_FIX_MAX_ATTEMPTS;
  if (!Number.isInteger(maxAttempts) || maxAttempts < 1 || maxAttempts > 20) {
    return { ok: false, reason: 'maxAttempts must be an integer between 1 and 20' };
  }

  return {
    ok: true,
    state: {
      schemaVersion: 1,
      taskId,
      branch,
      headSha,
      maxAttempts,
      attempts: [],
      status: 'idle',
      phase: 'review',
    },
  };
}

/** JSON snapshot for run-store / restart recovery. */
export function serializeAutoFixLoopState(state: AutoFixLoopState): string {
  return JSON.stringify(state);
}

/**
 * Restore a loop after restart. Unknown / corrupt payloads fail closed so a
 * bad restore cannot invent extra attempts or a different branch.
 */
export function parseAutoFixLoopState(
  raw: unknown,
): { ok: true; state: AutoFixLoopState } | { ok: false; reason: string } {
  let value: unknown = raw;
  if (typeof raw === 'string') {
    try {
      value = JSON.parse(raw);
    } catch {
      return { ok: false, reason: 'auto-fix loop state is not valid JSON' };
    }
  }
  if (value == null || typeof value !== 'object' || Array.isArray(value)) {
    return { ok: false, reason: 'auto-fix loop state must be an object' };
  }
  const obj = value as Record<string, unknown>;
  if (obj.schemaVersion !== 1) {
    return { ok: false, reason: 'unsupported auto-fix loop schemaVersion' };
  }
  if (typeof obj.taskId !== 'string' || !obj.taskId.trim()) {
    return { ok: false, reason: 'taskId missing' };
  }
  if (typeof obj.branch !== 'string' || !obj.branch.trim()) {
    return { ok: false, reason: 'branch missing' };
  }
  if (typeof obj.headSha !== 'string' || !isValidSha(obj.headSha)) {
    return { ok: false, reason: 'headSha invalid' };
  }
  if (typeof obj.maxAttempts !== 'number' || !Number.isInteger(obj.maxAttempts) || obj.maxAttempts < 1) {
    return { ok: false, reason: 'maxAttempts invalid' };
  }
  const statuses: AutoFixLoopStatus[] = [
    'idle',
    'fixing',
    'awaiting_re_review',
    'needs_human',
    'resolved',
  ];
  if (typeof obj.status !== 'string' || !statuses.includes(obj.status as AutoFixLoopStatus)) {
    return { ok: false, reason: 'status invalid' };
  }
  if (!Array.isArray(obj.attempts)) {
    return { ok: false, reason: 'attempts must be an array' };
  }

  const attempts: AutoFixAttempt[] = [];
  for (let i = 0; i < obj.attempts.length; i++) {
    const a = obj.attempts[i];
    if (a == null || typeof a !== 'object' || Array.isArray(a)) {
      return { ok: false, reason: `attempt[${i}] invalid` };
    }
    const row = a as Record<string, unknown>;
    if (typeof row.index !== 'number' || !Number.isInteger(row.index) || row.index < 1) {
      return { ok: false, reason: `attempt[${i}].index invalid` };
    }
    if (typeof row.branch !== 'string' || normalizeBranch(row.branch) !== normalizeBranch(obj.branch)) {
      return { ok: false, reason: `attempt[${i}] branch does not match locked feature branch` };
    }
    if (typeof row.triggerHeadSha !== 'string' || !isValidSha(row.triggerHeadSha)) {
      return { ok: false, reason: `attempt[${i}].triggerHeadSha invalid` };
    }
    if (row.trigger !== 'ci' && row.trigger !== 'review' && row.trigger !== 'both') {
      return { ok: false, reason: `attempt[${i}].trigger invalid` };
    }
    if (typeof row.findingSummary !== 'string' || !row.findingSummary.trim()) {
      return { ok: false, reason: `attempt[${i}].findingSummary required` };
    }
    if (typeof row.startedAt !== 'string' || !row.startedAt.trim()) {
      return { ok: false, reason: `attempt[${i}].startedAt required` };
    }
    const attempt: AutoFixAttempt = {
      index: row.index,
      branch: normalizeBranch(row.branch),
      triggerHeadSha: normalizeSha(row.triggerHeadSha),
      trigger: row.trigger,
      findingSummary: row.findingSummary.trim(),
      startedAt: row.startedAt,
    };
    if (row.resultHeadSha !== undefined) {
      if (typeof row.resultHeadSha !== 'string' || !isValidSha(row.resultHeadSha)) {
        return { ok: false, reason: `attempt[${i}].resultHeadSha invalid` };
      }
      attempt.resultHeadSha = normalizeSha(row.resultHeadSha);
    }
    if (row.completedAt !== undefined) {
      if (typeof row.completedAt !== 'string') {
        return { ok: false, reason: `attempt[${i}].completedAt invalid` };
      }
      attempt.completedAt = row.completedAt;
    }
    attempts.push(attempt);
  }

  const state: AutoFixLoopState = {
    schemaVersion: 1,
    taskId: obj.taskId.trim(),
    branch: normalizeBranch(obj.branch),
    headSha: normalizeSha(obj.headSha),
    maxAttempts: obj.maxAttempts,
    attempts,
    status: obj.status as AutoFixLoopStatus,
  };
  if (typeof obj.pendingReReviewSha === 'string' && isValidSha(obj.pendingReReviewSha)) {
    state.pendingReReviewSha = normalizeSha(obj.pendingReReviewSha);
  }
  if (typeof obj.report === 'string' && obj.report.trim()) {
    state.report = obj.report.trim();
  }
  if (
    obj.phase === 'review' ||
    obj.phase === 'review_changes_requested' ||
    obj.phase === 'needs_human' ||
    obj.phase === 'verifying'
  ) {
    state.phase = obj.phase;
  }
  return { ok: true, state };
}

/** True when the caller still targets the loop's locked feature branch. */
export function assertSameFeatureBranch(
  state: AutoFixLoopState,
  branch: string,
): { ok: true } | { ok: false; reason: string } {
  if (normalizeBranch(branch) !== state.branch) {
    return {
      ok: false,
      reason: `auto-fix must stay on feature branch ${state.branch}; refused ${normalizeBranch(branch) || '(empty)'}`,
    };
  }
  return { ok: true };
}

export function attemptsRemaining(state: AutoFixLoopState): number {
  return Math.max(0, state.maxAttempts - state.attempts.length);
}

function escalateNeedsHuman(
  state: AutoFixLoopState,
  report: string,
): AutoFixDecision {
  const next = cloneState(state);
  next.status = 'needs_human';
  next.phase = 'needs_human';
  next.report = report;
  delete next.pendingReReviewSha;
  return {
    action: 'needs_human',
    phase: 'needs_human',
    report,
    attempts: next.attempts.length,
    state: next,
  };
}

/**
 * Decide the next loop action from gate inputs. Does not mutate unless the
 * decision is terminal (`needs_human` / `resolved`).
 */
export function evaluateAutoFixDecision(input: {
  state: AutoFixLoopState;
  branch: string;
  currentHeadSha: string;
  /** CI aggregation ready for currentHeadSha. */
  ciReady: boolean;
  /** AI review ready for currentHeadSha (no open blocker/high). */
  reviewReady: boolean;
  /** Fixable CI failure and/or open blocker/high findings. */
  hasFixableIssues: boolean;
  findingSummary?: string;
}): AutoFixDecision {
  const same = assertSameFeatureBranch(input.state, input.branch);
  if (!same.ok) {
    return { action: 'noop', reason: same.reason, state: input.state };
  }

  const current = normalizeSha(input.currentHeadSha);
  if (!isValidSha(current)) {
    return { action: 'noop', reason: 'currentHeadSha is not a valid commit id', state: input.state };
  }

  if (input.state.status === 'needs_human') {
    return {
      action: 'needs_human',
      phase: 'needs_human',
      report: input.state.report ?? 'auto-fix attempt limit reached',
      attempts: input.state.attempts.length,
      state: input.state,
    };
  }

  if (input.state.status === 'resolved') {
    return { action: 'resolved', headSha: input.state.headSha, state: input.state };
  }

  if (input.state.status === 'fixing') {
    return {
      action: 'noop',
      reason: 'fix attempt already in flight on the feature branch',
      state: input.state,
    };
  }

  if (input.state.status === 'awaiting_re_review') {
    // Settled outcomes (pass / fail+fix / needs_human) go through applyReReviewResult.
    // Until then — or when the tip does not yet match the pending SHA — keep
    // dispatching re-review for the recorded tip.
    const pending = input.state.pendingReReviewSha ?? current;
    if (
      reviewShasMatch(pending, current) &&
      input.ciReady &&
      input.reviewReady &&
      !input.hasFixableIssues
    ) {
      return applyReReviewResult({
        state: input.state,
        branch: input.branch,
        headSha: current,
        ciReady: input.ciReady,
        reviewReady: input.reviewReady,
        hasFixableIssues: input.hasFixableIssues,
        findingSummary: input.findingSummary,
      });
    }
    if (reviewShasMatch(pending, current) && input.hasFixableIssues) {
      return applyReReviewResult({
        state: input.state,
        branch: input.branch,
        headSha: current,
        ciReady: input.ciReady,
        reviewReady: input.reviewReady,
        hasFixableIssues: input.hasFixableIssues,
        findingSummary: input.findingSummary,
      });
    }
    return {
      action: 'dispatch_re_review',
      headSha: pending,
      branch: input.state.branch,
      reason: 'new head SHA requires fresh CI and AI review',
      state: input.state,
    };
  }

  // idle
  if (input.ciReady && input.reviewReady && !input.hasFixableIssues) {
    const next = cloneState(input.state);
    next.status = 'resolved';
    next.headSha = current;
    next.phase = 'review';
    return { action: 'resolved', headSha: current, state: next };
  }

  if (!input.hasFixableIssues) {
    return { action: 'noop', reason: 'no fixable CI/review issues', state: input.state };
  }

  if (attemptsRemaining(input.state) <= 0) {
    return escalateNeedsHuman(
      input.state,
      input.findingSummary?.trim() ||
        `auto-fix limit (${input.state.maxAttempts}) reached; needs human`,
    );
  }

  return {
    action: 'dispatch_fix',
    attempt: input.state.attempts.length + 1,
    branch: input.state.branch,
    headSha: current,
    reason: 'fixable CI/review findings on the feature branch',
    state: input.state,
  };
}

/**
 * Start a fix attempt on the locked feature branch. Refuses a different
 * branch name and refuses when the attempt cap is already exhausted.
 */
export function beginAutoFixAttempt(input: {
  state: AutoFixLoopState;
  branch: string;
  headSha: string;
  trigger: AutoFixTrigger;
  findingSummary: string;
  now?: () => number;
}): { ok: true; state: AutoFixLoopState; attempt: AutoFixAttempt } | { ok: false; reason: string } {
  const same = assertSameFeatureBranch(input.state, input.branch);
  if (!same.ok) return same;

  if (input.state.status === 'needs_human') {
    return { ok: false, reason: 'loop already escalated to needs_human' };
  }
  if (input.state.status === 'fixing') {
    return { ok: false, reason: 'a fix attempt is already in flight' };
  }
  if (input.state.status === 'resolved') {
    return { ok: false, reason: 'loop already resolved' };
  }
  if (attemptsRemaining(input.state) <= 0) {
    return { ok: false, reason: `auto-fix attempt limit (${input.state.maxAttempts}) reached` };
  }

  const headSha = normalizeSha(input.headSha);
  if (!isValidSha(headSha)) return { ok: false, reason: 'headSha must be a 7–64 hex commit id' };

  const summary = input.findingSummary.trim();
  if (!summary) return { ok: false, reason: 'findingSummary is required' };

  const now = input.now ?? Date.now;
  const attempt: AutoFixAttempt = {
    index: input.state.attempts.length + 1,
    branch: input.state.branch,
    triggerHeadSha: headSha,
    trigger: input.trigger,
    findingSummary: summary,
    startedAt: new Date(now()).toISOString(),
  };

  const next = cloneState(input.state);
  next.attempts = [...next.attempts, attempt];
  next.status = 'fixing';
  next.phase = 'review_changes_requested';
  next.headSha = headSha;
  delete next.pendingReReviewSha;
  delete next.report;

  return { ok: true, state: next, attempt };
}

/**
 * Record the fix push tip and schedule re-review for that SHA. Clears prior
 * AI-review / CI records for the old tip (FR-403: new SHA voids old approvals).
 */
export function completeAutoFixPush(input: {
  state: AutoFixLoopState;
  branch: string;
  /** Tip after commit + safe push on the same feature branch. */
  newHeadSha: string;
  previousAiReview?: AiReviewRecord | null;
  previousCiRecord?: CiCheckRecord | null;
  now?: () => number;
}):
  | {
      ok: true;
      state: AutoFixLoopState;
      reReviewSha: string;
      /** Always null when the tip moved — callers must drop stored readiness. */
      aiReview: AiReviewRecord | null;
      /**
       * Prior findings retained for GIT-308 resolution even though readiness
       * was cleared. Feed into `buildResolvedAiReviewRecord` on the next pass.
       */
      previousFindingsForResolution: AiReviewFinding[];
      ciRecord: CiCheckRecord | null;
    }
  | { ok: false; reason: string } {
  const same = assertSameFeatureBranch(input.state, input.branch);
  if (!same.ok) return same;

  if (input.state.status !== 'fixing') {
    return { ok: false, reason: 'completeAutoFixPush requires status fixing' };
  }
  const last = input.state.attempts[input.state.attempts.length - 1];
  if (!last) return { ok: false, reason: 'no in-flight attempt to complete' };

  const newHeadSha = normalizeSha(input.newHeadSha);
  if (!isValidSha(newHeadSha)) {
    return { ok: false, reason: 'newHeadSha must be a 7–64 hex commit id' };
  }
  if (reviewShasMatch(newHeadSha, last.triggerHeadSha)) {
    return { ok: false, reason: 'fix push must produce a new head SHA for re-review' };
  }

  const now = input.now ?? Date.now;
  const next = cloneState(input.state);
  const updated: AutoFixAttempt = {
    ...last,
    resultHeadSha: newHeadSha,
    completedAt: new Date(now()).toISOString(),
  };
  next.attempts = [...next.attempts.slice(0, -1), updated];
  next.status = 'awaiting_re_review';
  next.phase = 'verifying';
  next.headSha = newHeadSha;
  next.pendingReReviewSha = newHeadSha;

  return {
    ok: true,
    state: next,
    reReviewSha: newHeadSha,
    // Readiness is cleared for the new tip; callers keep prior findings for
    // GIT-308 `buildResolvedAiReviewRecord` so re-analysis can dedupe.
    aiReview: invalidateAiReviewOnShaChange(input.previousAiReview, newHeadSha),
    previousFindingsForResolution: input.previousAiReview?.findings
      ? [...input.previousAiReview.findings]
      : [],
    ciRecord: invalidateCiChecksOnShaChange(input.previousCiRecord, newHeadSha),
  };
}

/**
 * Apply a settled re-review / CI verdict for the pending SHA. Escalates to
 * `needs_human` when the attempt cap is exhausted and issues remain.
 */
export function applyReReviewResult(input: {
  state: AutoFixLoopState;
  branch: string;
  headSha: string;
  ciReady: boolean;
  reviewReady: boolean;
  hasFixableIssues: boolean;
  findingSummary?: string;
}): AutoFixDecision {
  const same = assertSameFeatureBranch(input.state, input.branch);
  if (!same.ok) {
    return { action: 'noop', reason: same.reason, state: input.state };
  }
  if (input.state.status !== 'awaiting_re_review') {
    return evaluateAutoFixDecision({
      state: input.state,
      branch: input.branch,
      currentHeadSha: input.headSha,
      ciReady: input.ciReady,
      reviewReady: input.reviewReady,
      hasFixableIssues: input.hasFixableIssues,
      findingSummary: input.findingSummary,
    });
  }

  const current = normalizeSha(input.headSha);
  const pending = input.state.pendingReReviewSha;
  if (!pending || !reviewShasMatch(pending, current)) {
    return {
      action: 'dispatch_re_review',
      headSha: pending ?? current,
      branch: input.state.branch,
      reason: 're-review SHA does not match current tip',
      state: input.state,
    };
  }

  if (input.ciReady && input.reviewReady && !input.hasFixableIssues) {
    const next = cloneState(input.state);
    next.status = 'resolved';
    next.headSha = current;
    next.phase = 'review';
    delete next.pendingReReviewSha;
    delete next.report;
    return { action: 'resolved', headSha: current, state: next };
  }

  if (!input.hasFixableIssues) {
    return {
      action: 'dispatch_re_review',
      headSha: current,
      branch: input.state.branch,
      reason: 'gates not ready yet for re-review SHA',
      state: input.state,
    };
  }

  // Settled failure after a completed attempt.
  if (attemptsRemaining(input.state) <= 0) {
    return escalateNeedsHuman(
      input.state,
      input.findingSummary?.trim() ||
        `auto-fix limit (${input.state.maxAttempts}) reached after re-review of ${current}; needs human`,
    );
  }

  return {
    action: 'dispatch_fix',
    attempt: input.state.attempts.length + 1,
    branch: input.state.branch,
    headSha: current,
    reason: 're-review still reports fixable issues; another attempt remains',
    state: input.state,
  };
}
