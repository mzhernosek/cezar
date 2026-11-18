/**
 * GIT-306 — safe optional auto-merge to the integration branch (FR-404).
 *
 * Default OFF: cezar's "never auto-merge" path stays intact until a project
 * explicitly enables the policy. When enabled, the gate is fail-closed —
 * forbidden bases, a tip that moved past the verified SHA, missing approval,
 * and a cancelled/stopped run all return `merge_blocked` with a reason.
 *
 * Successful merges go through the OPS-801 `merge_integration` ledger so a
 * duplicate webhook / delivery replays the stored merge SHA instead of merging
 * twice. Controllers inject a forge; tests use an in-memory mock.
 */

import {
  beginSideEffect,
  completeSideEffect,
  failSideEffect,
  type StructuredDiagnostic,
} from '../ops/index.ts';
import { canRole, type SecurityRole } from '../security/roles.ts';
import {
  evaluateMergeTarget,
  normalizeBranchRef,
  type ProtectedRefPolicy,
} from '../security/protected-refs.ts';
import {
  evaluateAiReviewReadiness,
  type AiReviewRecord,
} from './ai-review.ts';
import {
  evaluateStoredCiAggregation,
  type CiCheckRecord,
} from './ci-checks.ts';

const SHA_RE = /^[0-9a-f]{7,64}$/i;

/** Shipped default — never auto-merge until the project opts in. */
export const DEFAULT_AUTO_MERGE_ENABLED = false;

export interface AutoMergePolicy {
  /** When false (the default), the gate always blocks. */
  enabled: boolean;
}

/** Run lifecycle values the merge gate cares about (invariant 7). */
export type AutoMergeRunStatus =
  | 'queued'
  | 'running'
  | 'review'
  | 'done'
  | 'failed'
  | 'cancelled'
  | 'stopped'
  | 'deleted';

/** Human approval bound to an exact head SHA — a tip move invalidates it. */
export interface AutoMergeApproval {
  headSha: string;
  approverId: string;
  approvedAt: string;
}

export type AutoMergeBlockCode =
  | 'policy_disabled'
  | 'role_denied'
  | 'base_denied'
  | 'sha_mismatch'
  | 'approval_missing'
  | 'run_cancelled'
  | 'ci_not_ready'
  | 'review_not_ready'
  | 'merge_failed'
  | 'ledger_refused';

export type AutoMergeGateResult =
  | {
      ok: true;
      base: string;
      headSha: string;
      policy: AutoMergePolicy;
    }
  | {
      ok: false;
      code: AutoMergeBlockCode;
      reason: string;
      /** Spec status when the merge must not proceed. */
      phase: 'merge_blocked';
    };

function normalizeSha(sha: string): string {
  return sha.trim().toLowerCase();
}

function shasMatch(a: string, b: string): boolean {
  const left = normalizeSha(a);
  const right = normalizeSha(b);
  if (!SHA_RE.test(left) || !SHA_RE.test(right)) return false;
  const n = Math.min(left.length, right.length);
  return left.slice(0, n) === right.slice(0, n);
}

function isCancelledRun(status: AutoMergeRunStatus | string | undefined): boolean {
  if (!status) return false;
  const s = status.trim().toLowerCase();
  return s === 'cancelled' || s === 'canceled' || s === 'stopped' || s === 'deleted';
}

function block(code: AutoMergeBlockCode, reason: string): AutoMergeGateResult {
  return { ok: false, code, reason, phase: 'merge_blocked' };
}

/** Resolve policy with the safe default (OFF). */
export function resolveAutoMergePolicy(
  policy?: Partial<AutoMergePolicy> | null,
): AutoMergePolicy {
  return {
    enabled: policy?.enabled === true,
  };
}

/** True only when the project explicitly opted in. */
export function isAutoMergeEnabled(policy?: Partial<AutoMergePolicy> | null): boolean {
  return resolveAutoMergePolicy(policy).enabled;
}

/** Stable ledger key — one merge intent per project+task+PR+verified SHA. */
export function mergeIntegrationOperationId(parts: {
  projectId?: string;
  taskId: string;
  prNumber: number;
  headSha: string;
}): string {
  const project = parts.projectId?.trim() || 'default';
  const sha = normalizeSha(parts.headSha);
  return `merge_integration:${project}:${parts.taskId}:pr${parts.prNumber}:${sha}`;
}

/**
 * Fail-closed readiness for opt-in auto-merge. Callers that only need the
 * gate (UI / dry-run) use this; `attemptAutoMerge` re-runs it before the forge.
 */
export function evaluateAutoMergeGate(input: {
  policy?: Partial<AutoMergePolicy> | null;
  actor: SecurityRole;
  /** PR / merge target branch (must be an integration allowlist name). */
  base: string;
  /** Current feature-branch tip. */
  headSha: string;
  /** SHA that CI + review already verified — a newer tip blocks. */
  verifiedHeadSha?: string | null;
  approval?: AutoMergeApproval | null;
  runStatus?: AutoMergeRunStatus | string | null;
  ciRecord?: CiCheckRecord | null;
  review?: AiReviewRecord | null;
  /** When set, same-model AI reviews cannot open the gate. */
  requireIndependentReview?: boolean;
  protectedRefPolicy?: ProtectedRefPolicy;
}): AutoMergeGateResult {
  const policy = resolveAutoMergePolicy(input.policy);
  if (!policy.enabled) {
    return block(
      'policy_disabled',
      'auto-merge is disabled by default; enable the project policy to opt in',
    );
  }

  if (!canRole(input.actor, 'merge_integration')) {
    return block(
      'role_denied',
      `role ${input.actor} is not allowed to merge_integration`,
    );
  }

  const baseDecision = evaluateMergeTarget(input.base, input.protectedRefPolicy);
  if (!baseDecision.ok) {
    return block('base_denied', baseDecision.reason);
  }
  const base = normalizeBranchRef(input.base);
  if (!base) {
    return block('base_denied', 'merge base is empty after normalize');
  }

  const headSha = normalizeSha(input.headSha);
  if (!SHA_RE.test(headSha)) {
    return block('sha_mismatch', 'head SHA is invalid');
  }

  if (isCancelledRun(input.runStatus ?? undefined)) {
    return block(
      'run_cancelled',
      `run status ${String(input.runStatus)} cannot continue auto-merge`,
    );
  }

  const verified = input.verifiedHeadSha?.trim()
    ? normalizeSha(input.verifiedHeadSha)
    : '';
  if (!verified || !SHA_RE.test(verified)) {
    return block(
      'sha_mismatch',
      'verified head SHA is missing — merge requires an exact checked tip',
    );
  }
  if (!shasMatch(headSha, verified)) {
    return block(
      'sha_mismatch',
      `head SHA moved (${headSha.slice(0, 12)}…); prior checks/approvals for ${verified.slice(0, 12)}… are invalid`,
    );
  }

  if (!input.approval) {
    return block('approval_missing', 'auto-merge requires an approval for the head SHA');
  }
  if (!shasMatch(input.approval.headSha, headSha)) {
    return block(
      'approval_missing',
      'approval is bound to a different SHA — tip move cleared it',
    );
  }
  if (!input.approval.approverId.trim()) {
    return block('approval_missing', 'approval is missing approverId');
  }

  const ci = evaluateStoredCiAggregation({
    currentHeadSha: headSha,
    record: input.ciRecord,
  });
  if (!ci.ready) {
    return block('ci_not_ready', ci.reason);
  }

  const review = evaluateAiReviewReadiness({
    currentHeadSha: headSha,
    review: input.review,
    requireIndependent: input.requireIndependentReview,
  });
  if (!review.ready) {
    return block('review_not_ready', review.reason);
  }

  return { ok: true, base, headSha, policy };
}

/** Injected forge — production wires `gh api`; tests use a memory mock. */
export interface AutoMergeForge {
  mergePullRequest(opts: {
    prNumber: number;
    headSha: string;
    base: string;
    repo?: string;
  }): Promise<
    | { ok: true; mergeSha: string; merged: true }
    | { ok: false; error: string }
  >;
}

export interface AttemptAutoMergeInput {
  dataDir: string;
  actor: SecurityRole;
  taskId: string;
  prNumber: number;
  /** Feature-branch tip to merge. */
  headSha: string;
  /** Integration base (`dev` / `develop` / configured). */
  base: string;
  /** SHA CI + review verified — must equal `headSha`. */
  verifiedHeadSha: string;
  approval: AutoMergeApproval;
  runStatus?: AutoMergeRunStatus | string | null;
  policy?: Partial<AutoMergePolicy> | null;
  ciRecord?: CiCheckRecord | null;
  review?: AiReviewRecord | null;
  requireIndependentReview?: boolean;
  protectedRefPolicy?: ProtectedRefPolicy;
  projectId?: string;
  repo?: string;
  forge: AutoMergeForge;
  operationId?: string;
  now?: () => number;
  newEventId?: () => string;
  env?: NodeJS.ProcessEnv;
}

export type AttemptAutoMergeResult =
  | {
      ok: true;
      outcome: 'merged' | 'replayed';
      mergeSha: string;
      headSha: string;
      base: string;
      operationId: string;
      diagnostic: StructuredDiagnostic;
    }
  | {
      ok: false;
      code: AutoMergeBlockCode;
      reason: string;
      phase: 'merge_blocked';
      operationId?: string;
      diagnostic?: StructuredDiagnostic;
    };

function resultFromLedger(
  record: { result?: Record<string, unknown>; headSha?: string },
  base: string,
  headSha: string,
  operationId: string,
  diagnostic: StructuredDiagnostic,
): AttemptAutoMergeResult {
  const mergeSha =
    typeof record.result?.mergeSha === 'string' ? record.result.mergeSha : '';
  if (!mergeSha || !SHA_RE.test(normalizeSha(mergeSha))) {
    return {
      ok: false,
      code: 'ledger_refused',
      reason: 'ledger replay is missing a merge SHA',
      phase: 'merge_blocked',
      operationId,
      diagnostic,
    };
  }
  return {
    ok: true,
    outcome: 'replayed',
    mergeSha: normalizeSha(mergeSha),
    headSha:
      typeof record.result?.headSha === 'string'
        ? normalizeSha(record.result.headSha)
        : headSha,
    base: typeof record.result?.base === 'string' ? record.result.base : base,
    operationId,
    diagnostic,
  };
}

/**
 * Attempt an opt-in auto-merge. Re-evaluates the fail-closed gate, then claims
 * the OPS-801 idempotency key. A duplicate delivery with the same key returns
 * the stored merge SHA without calling the forge again.
 */
export async function attemptAutoMerge(
  input: AttemptAutoMergeInput,
): Promise<AttemptAutoMergeResult> {
  const gate = evaluateAutoMergeGate({
    policy: input.policy,
    actor: input.actor,
    base: input.base,
    headSha: input.headSha,
    verifiedHeadSha: input.verifiedHeadSha,
    approval: input.approval,
    runStatus: input.runStatus,
    ciRecord: input.ciRecord,
    review: input.review,
    requireIndependentReview: input.requireIndependentReview,
    protectedRefPolicy: input.protectedRefPolicy,
  });
  if (!gate.ok) {
    return {
      ok: false,
      code: gate.code,
      reason: gate.reason,
      phase: 'merge_blocked',
    };
  }

  const operationId =
    input.operationId ??
    mergeIntegrationOperationId({
      projectId: input.projectId,
      taskId: input.taskId,
      prNumber: input.prNumber,
      headSha: gate.headSha,
    });

  const clock = {
    now: input.now,
    newEventId: input.newEventId,
    env: input.env ?? {},
  };

  const begin = beginSideEffect(input.dataDir, {
    operationId,
    kind: 'merge_integration',
    actor: input.actor,
    projectId: input.projectId,
    taskId: input.taskId,
    headSha: gate.headSha,
    detail: `merge ${gate.base}←pr#${input.prNumber}@${gate.headSha.slice(0, 12)}`,
    ...clock,
  });

  if (begin.status === 'replay') {
    return resultFromLedger(begin.record, gate.base, gate.headSha, operationId, begin.diagnostic);
  }

  // resume_pending / proceed — ask the forge. A stranded pending after a
  // successful remote merge still completes the ledger with the forge answer;
  // a failed forge leaves the key retryable.
  const merged = await input.forge.mergePullRequest({
    prNumber: input.prNumber,
    headSha: gate.headSha,
    base: gate.base,
    repo: input.repo,
  });

  if (!merged.ok) {
    failSideEffect(input.dataDir, {
      operationId,
      actor: input.actor,
      headSha: gate.headSha,
      detail: merged.error,
      ...clock,
    });
    return {
      ok: false,
      code: 'merge_failed',
      reason: merged.error,
      phase: 'merge_blocked',
      operationId,
      diagnostic: begin.diagnostic,
    };
  }

  const mergeSha = normalizeSha(merged.mergeSha);
  completeSideEffect(input.dataDir, {
    operationId,
    actor: input.actor,
    headSha: gate.headSha,
    result: {
      mergeSha,
      headSha: gate.headSha,
      base: gate.base,
      prNumber: input.prNumber,
      merged: true,
    },
    detail: `merged ${mergeSha.slice(0, 12)}`,
    ...clock,
  });

  return {
    ok: true,
    outcome: 'merged',
    mergeSha,
    headSha: gate.headSha,
    base: gate.base,
    operationId,
    diagnostic: begin.diagnostic,
  };
}
