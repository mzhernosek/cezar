/**
 * REL-502 — manual production approval bound to identity, SHA and expiry (FR-503).
 *
 * Only `owner` may `approve_production` (SEC-701). The recorded approval carries
 * actor, role, release id, confirmed SHA, target environment and an absolute
 * expiry. Validity fails closed on wrong role (at approve time), expiry, revoked
 * / cancelled required checks, SHA drift, environment mismatch, or staging
 * evidence fingerprint change (REL-501). OPS-801 journals every successful grant.
 */

import { randomUUID } from 'node:crypto';
import {
  appendAuditEvent,
  beginSideEffect,
  completeSideEffect,
  type StructuredDiagnostic,
} from '../ops/index.ts';
import { evaluateCiChecksReadiness, ciShasMatch, normalizeCiSha } from '../ci/read-checks.ts';
import type { CiCheck } from '../ci/types.ts';
import {
  canRole,
  roleDenial,
  type SecurityRole,
} from '../security/roles.ts';
import {
  fingerprintStagingEvidence,
  type ReleaseApproval,
  type ReleaseCandidate,
} from './release-candidate.ts';
import { saveReleaseCandidate } from './store.ts';

const SHA_RE = /^[0-9a-f]{7,64}$/i;

/** Zero-config TTL — long enough for a human deploy window, short enough to rot. */
export const DEFAULT_RELEASE_APPROVAL_TTL_MS = 24 * 60 * 60 * 1000;

export type ReleaseApproveBlockCode =
  | 'role_denied'
  | 'sha_mismatch'
  | 'environment_mismatch'
  | 'checks_revoked'
  | 'checks_not_ready'
  | 'staging_evidence_changed'
  | 'invalid_actor'
  | 'ledger_refused';

export type ReleaseApprovalInvalidCode =
  | 'missing'
  | 'expired'
  | 'sha_mismatch'
  | 'environment_mismatch'
  | 'checks_revoked'
  | 'checks_not_ready'
  | 'staging_evidence_changed'
  | 'identity_incomplete';

export type ApproveReleaseResult =
  | {
      ok: true;
      candidate: ReleaseCandidate;
      approval: ReleaseApproval;
      outcome: 'approved' | 'replayed';
      operationId: string;
      diagnostic: StructuredDiagnostic;
    }
  | {
      ok: false;
      code: ReleaseApproveBlockCode;
      reason: string;
      phase: 'approval_blocked';
      operationId?: string;
      diagnostic?: StructuredDiagnostic;
    };

export type ReleaseApprovalValidity =
  | { valid: true; approval: ReleaseApproval }
  | {
      valid: false;
      reason: string;
      code: ReleaseApprovalInvalidCode;
    };

function isoFrom(ms: number): string {
  return new Date(ms).toISOString();
}

function looksRevokedChecks(
  checks: readonly CiCheck[],
  readinessCode: string | undefined,
): boolean {
  if (readinessCode === 'token_revoked') return true;
  return checks.some((c) => c.state === 'cancelled');
}

/** Stable ledger key — one approve intent per project + RC + confirmed SHA. */
export function releaseApproveOperationId(parts: {
  projectId?: string;
  releaseId: string;
  commitSha: string;
}): string {
  const project = parts.projectId?.trim() || 'default';
  const sha = normalizeCiSha(parts.commitSha);
  return `release_approve:${project}:${parts.releaseId}:${sha}`;
}

/**
 * Re-check required CI evidence. Cancelled checks and a revoked forge token
 * map to `checks_revoked` (FR-503: отмена проверок аннулирует approval).
 */
export function evaluateApprovalChecks(input: {
  expectedSha: string;
  requiredChecks: readonly string[];
  checks?: readonly CiCheck[] | null;
  tokenRevoked?: boolean;
}):
  | { ok: true }
  | { ok: false; code: 'checks_revoked' | 'checks_not_ready'; reason: string } {
  if (input.tokenRevoked) {
    return {
      ok: false,
      code: 'checks_revoked',
      reason: 'CI credentials revoked or unusable — approval checks cannot be trusted',
    };
  }

  const required = [...input.requiredChecks];
  // No required names → still demand a green snapshot when the caller supplies checks.
  const checks = input.checks ? [...input.checks] : null;
  if (required.length === 0 && checks == null) {
    return { ok: true };
  }
  if (checks == null) {
    return {
      ok: false,
      code: 'checks_not_ready',
      reason: 'required CI checks were not supplied for approval',
    };
  }

  const readiness = evaluateCiChecksReadiness({
    expectedSha: input.expectedSha,
    checks,
    requiredNames: required.length > 0 ? required : undefined,
    tokenRevoked: input.tokenRevoked,
  });
  if (readiness.ready) return { ok: true };

  if (looksRevokedChecks(checks, readiness.code)) {
    return {
      ok: false,
      code: 'checks_revoked',
      reason: readiness.reason,
    };
  }
  return {
    ok: false,
    code: 'checks_not_ready',
    reason: readiness.reason,
  };
}

/**
 * True only while the approval still matches the RC SHA, environment, staging
 * fingerprint, has not expired, and (when re-checked) required CI is not revoked.
 */
export function evaluateReleaseApprovalValidity(
  candidate: ReleaseCandidate,
  options: {
    now?: () => number;
    checks?: readonly CiCheck[] | null;
    tokenRevoked?: boolean;
  } = {},
): ReleaseApprovalValidity {
  const approval = candidate.approval;
  if (!approval) {
    return { valid: false, reason: 'no approval recorded', code: 'missing' };
  }

  if (!approval.actorId?.trim() || !approval.role) {
    return {
      valid: false,
      reason: 'approval is missing actor identity',
      code: 'identity_incomplete',
    };
  }

  if (!approval.expiresAt) {
    return {
      valid: false,
      reason: 'approval has no expiry — treat as invalid',
      code: 'expired',
    };
  }
  const expiresMs = Date.parse(approval.expiresAt);
  const nowMs = options.now?.() ?? Date.now();
  if (!Number.isFinite(expiresMs) || expiresMs <= nowMs) {
    return {
      valid: false,
      reason: `approval expired at ${approval.expiresAt}`,
      code: 'expired',
    };
  }

  if (!ciShasMatch(approval.approvedSha, candidate.commitSha)) {
    return {
      valid: false,
      reason: `approval SHA ${normalizeCiSha(approval.approvedSha).slice(0, 12)}… does not match RC`,
      code: 'sha_mismatch',
    };
  }

  const env = approval.environment ?? candidate.environment;
  if (env !== candidate.environment) {
    return {
      valid: false,
      reason: `approval environment "${env}" does not match RC "${candidate.environment}"`,
      code: 'environment_mismatch',
    };
  }
  if (approval.environment && approval.environment !== 'production') {
    return {
      valid: false,
      reason: `approval environment "${approval.environment}" is not production`,
      code: 'environment_mismatch',
    };
  }

  const current = candidate.stagingEvidenceFingerprint;
  if (approval.stagingEvidenceFingerprint !== current) {
    return {
      valid: false,
      reason: 'staging evidence changed since approval — new approval required',
      code: 'staging_evidence_changed',
    };
  }
  const live = fingerprintStagingEvidence(candidate.stagingEvidence);
  if (approval.stagingEvidenceFingerprint !== live) {
    return {
      valid: false,
      reason: 'staging evidence changed since approval — new approval required',
      code: 'staging_evidence_changed',
    };
  }

  if (options.checks != null || options.tokenRevoked || candidate.requiredChecks.length > 0) {
    // Re-validate only when the caller supplies a live snapshot or the RC lists required names.
    if (options.checks != null || options.tokenRevoked) {
      const checks = evaluateApprovalChecks({
        expectedSha: candidate.commitSha,
        requiredChecks: candidate.requiredChecks,
        checks: options.checks,
        tokenRevoked: options.tokenRevoked,
      });
      if (!checks.ok) {
        return { valid: false, reason: checks.reason, code: checks.code };
      }
    }
  }

  return { valid: true, approval };
}

export interface ApproveReleaseCandidateInput {
  candidate: ReleaseCandidate;
  actorId: string;
  role: SecurityRole;
  /** Immutable SHA the human confirmed in the UI / CLI. */
  confirmedSha: string;
  /** Target deploy environment the human confirmed (must be production). */
  environment: string;
  /** Live CI checks for `requiredChecks` (and revoked-token signal). */
  checks?: readonly CiCheck[] | null;
  tokenRevoked?: boolean;
  /** Override default TTL (ms from `at`). */
  ttlMs?: number;
  /** Persist into `.ai/cezar/releases.json` when set. */
  dataDir?: string;
  now?: () => number;
  newEventId?: () => string;
  env?: NodeJS.ProcessEnv;
  operationId?: string;
}

/**
 * Grant a production approval for one RC. Fail-closed on role, SHA, environment
 * and revoked/cancelled checks. Idempotent via OPS-801 `release_approve` key.
 */
export function approveReleaseCandidate(
  input: ApproveReleaseCandidateInput,
): ApproveReleaseResult {
  const actorId = input.actorId.trim();
  if (!actorId) {
    return {
      ok: false,
      code: 'invalid_actor',
      reason: 'actorId is required',
      phase: 'approval_blocked',
    };
  }

  if (!canRole(input.role, 'approve_production')) {
    return {
      ok: false,
      code: 'role_denied',
      reason: roleDenial(input.role, 'approve_production'),
      phase: 'approval_blocked',
    };
  }

  const confirmedSha = normalizeCiSha(input.confirmedSha);
  if (!SHA_RE.test(confirmedSha) || !ciShasMatch(confirmedSha, input.candidate.commitSha)) {
    return {
      ok: false,
      code: 'sha_mismatch',
      reason: `confirmed SHA ${confirmedSha.slice(0, 12) || '(empty)'}… does not match RC ${normalizeCiSha(input.candidate.commitSha).slice(0, 12)}…`,
      phase: 'approval_blocked',
    };
  }

  const environment = input.environment.trim().toLowerCase();
  if (environment !== 'production' || environment !== input.candidate.environment) {
    return {
      ok: false,
      code: 'environment_mismatch',
      reason: `environment "${input.environment}" is not the RC production target`,
      phase: 'approval_blocked',
    };
  }

  const checks = evaluateApprovalChecks({
    expectedSha: input.candidate.commitSha,
    requiredChecks: input.candidate.requiredChecks,
    checks: input.checks,
    tokenRevoked: input.tokenRevoked,
  });
  if (!checks.ok) {
    return {
      ok: false,
      code: checks.code,
      reason: checks.reason,
      phase: 'approval_blocked',
    };
  }

  // Staging fingerprint must still match the evidence that opened the RC.
  const liveFp = fingerprintStagingEvidence(input.candidate.stagingEvidence);
  if (liveFp !== input.candidate.stagingEvidenceFingerprint) {
    return {
      ok: false,
      code: 'staging_evidence_changed',
      reason: 'staging evidence changed since the RC was opened — refresh before approving',
      phase: 'approval_blocked',
    };
  }

  const nowMs = input.now?.() ?? Date.now();
  const ttl =
    typeof input.ttlMs === 'number' && Number.isFinite(input.ttlMs) && input.ttlMs > 0
      ? Math.floor(input.ttlMs)
      : DEFAULT_RELEASE_APPROVAL_TTL_MS;
  const at = isoFrom(nowMs);
  const expiresAt = isoFrom(nowMs + ttl);

  const approval: ReleaseApproval = {
    actorId,
    role: input.role,
    releaseId: input.candidate.id,
    approvedSha: normalizeCiSha(input.candidate.commitSha),
    environment: 'production',
    at,
    expiresAt,
    stagingEvidenceFingerprint: input.candidate.stagingEvidenceFingerprint,
  };

  const operationId =
    input.operationId ??
    releaseApproveOperationId({
      projectId: input.candidate.projectId,
      releaseId: input.candidate.id,
      commitSha: approval.approvedSha,
    });

  const nextEventId = (): string => input.newEventId?.() ?? randomUUID();
  const clock = {
    now: input.now,
    newEventId: nextEventId,
    env: input.env ?? {},
  };

  const dataDir = input.dataDir;
  if (dataDir) {
    const begin = beginSideEffect(dataDir, {
      operationId,
      kind: 'release_approve',
      actor: actorId,
      projectId: input.candidate.projectId,
      headSha: approval.approvedSha,
      detail: `approve RC ${input.candidate.id} @${approval.approvedSha.slice(0, 12)}`,
      ...clock,
    });

    if (begin.status === 'replay') {
      const stored = input.candidate.approval;
      if (stored && evaluateReleaseApprovalValidity({ ...input.candidate, approval: stored }, { now: input.now }).valid) {
        return {
          ok: true,
          candidate: input.candidate,
          approval: stored,
          outcome: 'replayed',
          operationId,
          diagnostic: begin.diagnostic,
        };
      }
      // Ledger says succeeded but in-memory RC lost the approval — re-attach from this grant.
    }
  }

  const candidate: ReleaseCandidate = {
    ...input.candidate,
    status: 'approved',
    approval,
    updatedAt: at,
  };

  if (dataDir) {
    saveReleaseCandidate(dataDir, candidate);
    completeSideEffect(dataDir, {
      operationId,
      actor: actorId,
      headSha: approval.approvedSha,
      result: {
        releaseId: candidate.id,
        approvedSha: approval.approvedSha,
        environment: approval.environment,
        expiresAt: approval.expiresAt,
        role: approval.role,
      },
      detail: `approved until ${approval.expiresAt}`,
      ...clock,
    });
    appendAuditEvent(
      dataDir,
      {
        schemaVersion: 1,
        eventId: nextEventId(),
        action: 'release_approve',
        actor: actorId,
        at: nowMs,
        projectId: candidate.projectId,
        operationId,
        headSha: approval.approvedSha,
        detail: `RC ${candidate.id} approved for production`,
        data: {
          releaseId: candidate.id,
          role: approval.role,
          expiresAt: approval.expiresAt,
          environment: approval.environment,
        },
      },
      { env: input.env },
    );
  }

  return {
    ok: true,
    candidate,
    approval,
    outcome: 'approved',
    operationId,
    diagnostic: {
      code: 'ok',
      message: 'release approved',
      operationId,
    },
  };
}

/**
 * Low-level attach used by REL-501 tests / callers that already passed the gate.
 * Prefer `approveReleaseCandidate` for any privileged path.
 */
export function attachReleaseApproval(
  candidate: ReleaseCandidate,
  input: {
    actorId: string;
    role?: SecurityRole;
    confirmedSha?: string;
    environment?: string;
    checks?: readonly CiCheck[] | null;
    tokenRevoked?: boolean;
    ttlMs?: number;
    at?: string;
    now?: () => number;
  },
): ReleaseCandidate {
  const nowMs = input.now?.() ?? (input.at ? Date.parse(input.at) : Date.now());
  const result = approveReleaseCandidate({
    candidate,
    actorId: input.actorId,
    role: input.role ?? 'owner',
    confirmedSha: input.confirmedSha ?? candidate.commitSha,
    environment: input.environment ?? candidate.environment,
    checks: input.checks,
    tokenRevoked: input.tokenRevoked,
    ttlMs: input.ttlMs,
    now: () => (Number.isFinite(nowMs) ? nowMs : Date.now()),
  });
  return result.ok ? result.candidate : candidate;
}
