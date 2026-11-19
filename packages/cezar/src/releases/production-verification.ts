/**
 * REL-504 — production deployment verification, status and rollback record (FR-504).
 *
 * After REL-503 leaves an RC in `deploying`, the privileged controller polls
 * CI `getDeploymentStatus` / build state, records the deployed SHA, and settles
 * to `deployed` / `failed`. A timed-out poll recovers on the next call instead
 * of leaving the RC stuck. Controlled rollback is ledger-idempotent via
 * OPS-801 `release_rollback` and lands status `rolled_back`.
 */

import { randomUUID } from 'node:crypto';
import {
  appendAuditEvent,
  beginSideEffect,
  completeSideEffect,
  failSideEffect,
  type StructuredDiagnostic,
} from '../ops/index.ts';
import type { CiProvider } from '../ci/provider.ts';
import { ciShasMatch, normalizeCiSha } from '../ci/read-checks.ts';
import type { CiCheckState, DispatchBuildResult } from '../ci/types.ts';
import {
  buildControllerEnv,
  controllerHasDeployCredentials,
  canRole,
  roleDenial,
  type SecurityRole,
} from '../security/index.ts';
import type {
  ReleaseCandidate,
  ReleaseProductionVerification,
  ReleaseRollbackRecord,
  ReleaseVerificationState,
} from './release-candidate.ts';
import { saveReleaseCandidate } from './store.ts';

const SHA_RE = /^[0-9a-f]{7,64}$/i;

/** Default window before a verifying poll is treated as timed out. */
export const DEFAULT_PRODUCTION_VERIFY_TIMEOUT_MS = 15 * 60 * 1000;

/** Fixed rollback workflow — never taken from task prose. */
export const DEFAULT_PRODUCTION_ROLLBACK_WORKFLOW = 'production-rollback.yml';

export type ProductionVerifyBlockCode =
  | 'role_denied'
  | 'missing_deploy'
  | 'invalid_status'
  | 'sha_mismatch'
  | 'invalid_sha'
  | 'invalid_actor'
  | 'capability_unavailable'
  | 'deployment_unavailable';

export type ProductionVerifyOutcome =
  | 'verified'
  | 'failed'
  | 'pending'
  | 'timed_out'
  | 'recovered';

export type VerifyProductionResult =
  | {
      ok: true;
      outcome: ProductionVerifyOutcome;
      candidate: ReleaseCandidate;
      verification: ReleaseProductionVerification;
      /** Settled production SHA when verified (or last observed while pending). */
      deployedSha: string;
      diagnostic: StructuredDiagnostic;
    }
  | {
      ok: false;
      code: ProductionVerifyBlockCode;
      reason: string;
      phase: 'verify_blocked';
      candidate?: ReleaseCandidate;
    };

export interface VerifyProductionReleaseInput {
  candidate: ReleaseCandidate;
  provider: CiProvider;
  actorId: string;
  role: SecurityRole;
  /**
   * Expected production SHA (RC + dispatch). Wrong SHA fails closed even if
   * the deployment surface reports something else.
   */
  commitSha: string;
  dataDir?: string;
  timeoutMs?: number;
  now?: () => number;
  newEventId?: () => string;
  env?: NodeJS.ProcessEnv;
}

export type ProductionRollbackBlockCode =
  | 'role_denied'
  | 'missing_credentials'
  | 'missing_target_sha'
  | 'invalid_status'
  | 'invalid_sha'
  | 'invalid_actor'
  | 'capability_unavailable'
  | 'dispatch_rejected'
  | 'ledger_refused'
  | 'sha_mismatch';

export type RollbackProductionResult =
  | {
      ok: true;
      outcome: 'rolled_back' | 'replayed';
      candidate: ReleaseCandidate;
      rollback: ReleaseRollbackRecord;
      deployedSha: string;
      operationId: string;
      diagnostic: StructuredDiagnostic;
      controllerEnv: NodeJS.ProcessEnv;
    }
  | {
      ok: false;
      code: ProductionRollbackBlockCode;
      reason: string;
      phase: 'rollback_blocked';
      operationId?: string;
      diagnostic?: StructuredDiagnostic;
    };

export interface RollbackProductionReleaseInput {
  candidate: ReleaseCandidate;
  provider: CiProvider;
  actorId: string;
  role: SecurityRole;
  /**
   * SHA to leave in production. Defaults to `refs.previousReleaseSha`.
   * Must differ from the failed / verified release SHA.
   */
  targetSha?: string;
  reason?: string;
  /** Health-check-triggered automatic rollback (still owner-gated). */
  automatic?: boolean;
  hostEnv?: NodeJS.ProcessEnv;
  controllerExtraEnv?: NodeJS.ProcessEnv;
  dataDir?: string;
  workflow?: string;
  ref?: string;
  operationId?: string;
  now?: () => number;
  newEventId?: () => string;
  env?: NodeJS.ProcessEnv;
}

/** Stable ledger key — one rollback intent per project + RC + target SHA. */
export function releaseRollbackOperationId(parts: {
  projectId?: string;
  releaseId: string;
  targetSha: string;
}): string {
  const project = parts.projectId?.trim() || 'default';
  const sha = normalizeCiSha(parts.targetSha);
  return `release_rollback:${project}:${parts.releaseId}:${sha}`;
}

function isoFrom(ms: number): string {
  return new Date(ms).toISOString();
}

function isTerminalVerifyState(state: ReleaseVerificationState): boolean {
  return state === 'verified' || state === 'failed';
}

function terminalRcFromVerify(
  state: Extract<ReleaseVerificationState, 'verified' | 'failed'>,
): 'deployed' | 'failed' {
  return state === 'verified' ? 'deployed' : 'failed';
}

function deploymentIsPending(state: CiCheckState): boolean {
  return state === 'queued' || state === 'in_progress' || state === 'neutral';
}

function deploymentIsFailure(state: CiCheckState): boolean {
  return (
    state === 'failure' ||
    state === 'cancelled' ||
    state === 'unknown' ||
    state === 'skipped'
  );
}

/**
 * Poll production deployment status and settle the RC. Timeout recovers on a
 * later call: a timed-out verification stays re-checkable until success/fail.
 */
export async function verifyProductionRelease(
  input: VerifyProductionReleaseInput,
): Promise<VerifyProductionResult> {
  const actorId = input.actorId.trim();
  if (!actorId) {
    return {
      ok: false,
      code: 'invalid_actor',
      reason: 'actorId is required',
      phase: 'verify_blocked',
    };
  }

  if (!canRole(input.role, 'access_deploy_credentials')) {
    return {
      ok: false,
      code: 'role_denied',
      reason: roleDenial(input.role, 'access_deploy_credentials'),
      phase: 'verify_blocked',
    };
  }

  const commitSha = normalizeCiSha(input.commitSha);
  if (!SHA_RE.test(commitSha)) {
    return {
      ok: false,
      code: 'invalid_sha',
      reason: 'commit SHA is invalid',
      phase: 'verify_blocked',
    };
  }

  const deploy = input.candidate.productionDeploy;
  if (!deploy) {
    return {
      ok: false,
      code: 'missing_deploy',
      reason: 'RC has no productionDeploy — dispatch first (REL-503)',
      phase: 'verify_blocked',
    };
  }

  if (!ciShasMatch(commitSha, input.candidate.commitSha)) {
    return {
      ok: false,
      code: 'sha_mismatch',
      reason: `verify SHA ${commitSha.slice(0, 12)}… does not match RC ${normalizeCiSha(input.candidate.commitSha).slice(0, 12)}…`,
      phase: 'verify_blocked',
    };
  }

  if (!ciShasMatch(commitSha, deploy.commitSha)) {
    return {
      ok: false,
      code: 'sha_mismatch',
      reason: `verify SHA ${commitSha.slice(0, 12)}… does not match dispatched ${normalizeCiSha(deploy.commitSha).slice(0, 12)}…`,
      phase: 'verify_blocked',
    };
  }

  const status = input.candidate.status;
  if (
    status === 'deployed' ||
    status === 'failed' ||
    status === 'rolled_back' ||
    status === 'superseded'
  ) {
    const existing = input.candidate.productionVerification;
    if (existing && isTerminalVerifyState(existing.state)) {
      return {
        ok: true,
        outcome: existing.state === 'verified' ? 'verified' : 'failed',
        candidate: input.candidate,
        verification: existing,
        deployedSha: existing.deployedSha,
        diagnostic: {
          code: 'ok',
          message: `verification already settled as ${existing.state}`,
        },
      };
    }
    return {
      ok: false,
      code: 'invalid_status',
      reason: `RC status "${status}" is not verifying`,
      phase: 'verify_blocked',
    };
  }

  if (status !== 'deploying' && status !== 'verifying') {
    return {
      ok: false,
      code: 'invalid_status',
      reason: `RC status "${status}" cannot be verified (need deploying|verifying)`,
      phase: 'verify_blocked',
    };
  }

  if (!input.provider.getDeploymentStatus) {
    return {
      ok: false,
      code: 'capability_unavailable',
      reason: `${input.provider.id} does not support getDeploymentStatus`,
      phase: 'verify_blocked',
    };
  }

  const nowMs = input.now?.() ?? Date.now();
  const at = isoFrom(nowMs);
  const timeoutMs = input.timeoutMs ?? DEFAULT_PRODUCTION_VERIFY_TIMEOUT_MS;
  const prior = input.candidate.productionVerification;
  // Window starts at first verify poll, else at dispatch time — never "now",
  // or a late first poll would push the deadline forever.
  const startedAt = prior?.startedAt ?? deploy.at ?? at;
  const startedMs = Date.parse(startedAt);
  const deadlineMs =
    Number.isFinite(startedMs) && startedMs > 0
      ? startedMs + timeoutMs
      : nowMs + timeoutMs;
  const deadlineAt = prior?.deadlineAt ?? isoFrom(deadlineMs);
  const recoveredFromTimeout = prior?.state === 'timed_out';
  const attemptCount = (prior?.attemptCount ?? 0) + 1;

  const deployment = await input.provider.getDeploymentStatus({
    environment: 'production',
    commitSha,
  });

  if (!deployment.available) {
    // Soft-unavailable while still inside the window → keep verifying.
    if (nowMs <= Date.parse(deadlineAt)) {
      const verification: ReleaseProductionVerification = {
        deployedSha: commitSha,
        environment: 'production',
        state: 'verifying',
        startedAt,
        checkedAt: at,
        deadlineAt,
        attemptCount,
        buildId: deploy.buildId,
        reason: deployment.reason,
      };
      const candidate: ReleaseCandidate = {
        ...input.candidate,
        status: 'verifying',
        productionVerification: verification,
        updatedAt: at,
      };
      if (input.dataDir) saveReleaseCandidate(input.dataDir, candidate);
      return {
        ok: true,
        outcome: recoveredFromTimeout ? 'recovered' : 'pending',
        candidate,
        verification,
        deployedSha: commitSha,
        diagnostic: {
          code: 'ok',
          message: recoveredFromTimeout
            ? 'recovered from timeout; deployment still unavailable'
            : 'deployment status unavailable; still verifying',
        },
      };
    }
    // Past deadline with no readable deployment → timeout, stay re-checkable.
    const verification: ReleaseProductionVerification = {
      deployedSha: commitSha,
      environment: 'production',
      state: 'timed_out',
      startedAt,
      checkedAt: at,
      deadlineAt,
      attemptCount,
      buildId: deploy.buildId,
      reason: `verification timed out: ${deployment.reason}`,
    };
    const candidate: ReleaseCandidate = {
      ...input.candidate,
      status: 'verifying',
      productionVerification: verification,
      updatedAt: at,
    };
    if (input.dataDir) saveReleaseCandidate(input.dataDir, candidate);
    return {
      ok: true,
      outcome: 'timed_out',
      candidate,
      verification,
      deployedSha: commitSha,
      diagnostic: {
        code: 'pending_reconcile',
        message: 'verification timed out; retry to recover',
      },
    };
  }

  const reportedSha = normalizeCiSha(deployment.commitSha);
  if (!ciShasMatch(reportedSha, commitSha)) {
    const verification: ReleaseProductionVerification = {
      deployedSha: reportedSha,
      environment: 'production',
      state: 'failed',
      startedAt,
      checkedAt: at,
      deadlineAt,
      attemptCount,
      buildId: deploy.buildId,
      ...(deployment.url ? { environmentUrl: deployment.url } : {}),
      reason: `deployment reports ${reportedSha.slice(0, 12)}…, expected ${commitSha.slice(0, 12)}…`,
    };
    const candidate: ReleaseCandidate = {
      ...input.candidate,
      status: 'failed',
      productionVerification: verification,
      updatedAt: at,
    };
    if (input.dataDir) saveReleaseCandidate(input.dataDir, candidate);
    return {
      ok: true,
      outcome: 'failed',
      candidate,
      verification,
      deployedSha: reportedSha,
      diagnostic: { code: 'ok', message: 'deployed SHA mismatch' },
    };
  }

  if (deploymentIsPending(deployment.state)) {
    if (nowMs > Date.parse(deadlineAt)) {
      const verification: ReleaseProductionVerification = {
        deployedSha: reportedSha,
        environment: 'production',
        state: 'timed_out',
        startedAt,
        checkedAt: at,
        deadlineAt,
        attemptCount,
        buildId: deploy.buildId,
        ...(deployment.url ? { environmentUrl: deployment.url } : {}),
        reason: `verification timed out while deployment is ${deployment.state}`,
      };
      const candidate: ReleaseCandidate = {
        ...input.candidate,
        status: 'verifying',
        productionVerification: verification,
        updatedAt: at,
      };
      if (input.dataDir) saveReleaseCandidate(input.dataDir, candidate);
      return {
        ok: true,
        outcome: 'timed_out',
        candidate,
        verification,
        deployedSha: reportedSha,
        diagnostic: {
          code: 'pending_reconcile',
          message: 'verification timed out; retry to recover',
        },
      };
    }

    const verification: ReleaseProductionVerification = {
      deployedSha: reportedSha,
      environment: 'production',
      state: 'verifying',
      startedAt,
      checkedAt: at,
      deadlineAt,
      attemptCount,
      buildId: deploy.buildId,
      ...(deployment.url ? { environmentUrl: deployment.url } : {}),
      reason: `deployment is ${deployment.state}`,
    };
    const candidate: ReleaseCandidate = {
      ...input.candidate,
      status: 'verifying',
      productionVerification: verification,
      updatedAt: at,
    };
    if (input.dataDir) saveReleaseCandidate(input.dataDir, candidate);
    return {
      ok: true,
      outcome: recoveredFromTimeout ? 'recovered' : 'pending',
      candidate,
      verification,
      deployedSha: reportedSha,
      diagnostic: {
        code: 'ok',
        message: recoveredFromTimeout
          ? 'recovered from timeout; deployment still pending'
          : 'deployment still pending',
      },
    };
  }

  if (deploymentIsFailure(deployment.state)) {
    const verification: ReleaseProductionVerification = {
      deployedSha: reportedSha,
      environment: 'production',
      state: 'failed',
      startedAt,
      checkedAt: at,
      deadlineAt,
      attemptCount,
      buildId: deploy.buildId,
      ...(deployment.url ? { environmentUrl: deployment.url } : {}),
      reason: `deployment is ${deployment.state}`,
    };
    const candidate: ReleaseCandidate = {
      ...input.candidate,
      status: 'failed',
      productionVerification: verification,
      updatedAt: at,
    };
    if (input.dataDir) saveReleaseCandidate(input.dataDir, candidate);
    return {
      ok: true,
      outcome: recoveredFromTimeout ? 'recovered' : 'failed',
      candidate,
      verification,
      deployedSha: reportedSha,
      diagnostic: { code: 'ok', message: `deployment ${deployment.state}` },
    };
  }

  // success
  const verification: ReleaseProductionVerification = {
    deployedSha: reportedSha,
    environment: 'production',
    state: 'verified',
    startedAt,
    checkedAt: at,
    deadlineAt,
    attemptCount,
    buildId: deploy.buildId,
    ...(deployment.url ? { environmentUrl: deployment.url } : {}),
  };
  const candidate: ReleaseCandidate = {
    ...input.candidate,
    status: terminalRcFromVerify('verified'),
    productionVerification: verification,
    updatedAt: at,
  };
  if (input.dataDir) {
    saveReleaseCandidate(input.dataDir, candidate);
    appendAuditEvent(
      input.dataDir,
      {
        schemaVersion: 1,
        eventId: input.newEventId?.() ?? randomUUID(),
        action: 'release_deploy',
        actor: actorId,
        at: nowMs,
        projectId: candidate.projectId,
        operationId: deploy.operationId,
        headSha: reportedSha,
        detail: `RC ${candidate.id} production verified`,
        data: {
          releaseId: candidate.id,
          deployedSha: reportedSha,
          verificationState: 'verified',
          recoveredFromTimeout,
        },
      },
      { env: input.env },
    );
  }

  return {
    ok: true,
    outcome: recoveredFromTimeout ? 'recovered' : 'verified',
    candidate,
    verification,
    deployedSha: reportedSha,
    diagnostic: {
      code: 'ok',
      message: recoveredFromTimeout
        ? 'recovered from timeout; deployment verified'
        : 'production deployment verified',
    },
  };
}

function rollbackFromDispatch(
  dispatch: Extract<DispatchBuildResult, { status: 'dispatched' | 'replay' }>,
  parts: {
    fromSha: string;
    targetSha: string;
    actorId: string;
    operationId: string;
    at: string;
    reason?: string;
    automatic?: boolean;
  },
): ReleaseRollbackRecord {
  return {
    fromSha: normalizeCiSha(parts.fromSha),
    deployedSha: normalizeCiSha(parts.targetSha),
    at: parts.at,
    actorId: parts.actorId,
    operationId: parts.operationId,
    buildId: dispatch.buildId,
    ...(parts.reason ? { reason: parts.reason } : {}),
    ...(parts.automatic ? { automatic: true } : {}),
  };
}

/**
 * Controlled production rollback to a prior SHA. Privileged controller only;
 * OPS-801 `release_rollback` keeps duplicate calls on one CI run.
 */
export async function rollbackProductionRelease(
  input: RollbackProductionReleaseInput,
): Promise<RollbackProductionResult> {
  const actorId = input.actorId.trim();
  if (!actorId) {
    return {
      ok: false,
      code: 'invalid_actor',
      reason: 'actorId is required',
      phase: 'rollback_blocked',
    };
  }

  if (!canRole(input.role, 'access_deploy_credentials')) {
    return {
      ok: false,
      code: 'role_denied',
      reason: roleDenial(input.role, 'access_deploy_credentials'),
      phase: 'rollback_blocked',
    };
  }

  const status = input.candidate.status;
  if (
    status !== 'deploying' &&
    status !== 'verifying' &&
    status !== 'deployed' &&
    status !== 'failed'
  ) {
    if (status === 'rolled_back' && input.candidate.rollback) {
      const rb = input.candidate.rollback;
      return {
        ok: true,
        outcome: 'replayed',
        candidate: input.candidate,
        rollback: rb,
        deployedSha: rb.deployedSha,
        operationId: rb.operationId,
        diagnostic: {
          code: 'ok',
          message: 'rollback already recorded',
        },
        controllerEnv: buildControllerEnv(
          input.hostEnv ?? {},
          input.controllerExtraEnv ?? {},
        ),
      };
    }
    return {
      ok: false,
      code: 'invalid_status',
      reason: `RC status "${status}" cannot be rolled back`,
      phase: 'rollback_blocked',
    };
  }

  const fromSha = normalizeCiSha(
    input.candidate.productionVerification?.deployedSha ??
      input.candidate.productionDeploy?.commitSha ??
      input.candidate.commitSha,
  );
  const rawTarget =
    input.targetSha?.trim() ||
    input.candidate.refs.previousReleaseSha?.trim() ||
    '';
  if (!rawTarget) {
    return {
      ok: false,
      code: 'missing_target_sha',
      reason: 'rollback target SHA is required (pass targetSha or set refs.previousReleaseSha)',
      phase: 'rollback_blocked',
    };
  }
  const targetSha = normalizeCiSha(rawTarget);
  if (!SHA_RE.test(targetSha)) {
    return {
      ok: false,
      code: 'invalid_sha',
      reason: 'rollback target SHA is invalid',
      phase: 'rollback_blocked',
    };
  }
  if (ciShasMatch(targetSha, fromSha)) {
    return {
      ok: false,
      code: 'sha_mismatch',
      reason: 'rollback target SHA must differ from the current deployed SHA',
      phase: 'rollback_blocked',
    };
  }

  const controllerEnv = buildControllerEnv(
    input.hostEnv ?? {},
    input.controllerExtraEnv ?? {},
  );
  if (!controllerHasDeployCredentials(controllerEnv)) {
    return {
      ok: false,
      code: 'missing_credentials',
      reason: 'privileged controller has no production deploy credentials',
      phase: 'rollback_blocked',
    };
  }

  if (!input.provider.dispatchBuild) {
    return {
      ok: false,
      code: 'capability_unavailable',
      reason: `${input.provider.id} does not support dispatchBuild`,
      phase: 'rollback_blocked',
    };
  }

  const workflow =
    input.workflow?.trim() || DEFAULT_PRODUCTION_ROLLBACK_WORKFLOW;
  const operationId =
    input.operationId ??
    releaseRollbackOperationId({
      projectId: input.candidate.projectId,
      releaseId: input.candidate.id,
      targetSha,
    });

  const nowMs = input.now?.() ?? Date.now();
  const at = isoFrom(nowMs);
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
      kind: 'release_rollback',
      actor: actorId,
      projectId: input.candidate.projectId,
      headSha: targetSha,
      detail: `rollback RC ${input.candidate.id} ${fromSha.slice(0, 12)}→${targetSha.slice(0, 12)}`,
      ...clock,
    });

    if (begin.status === 'replay') {
      const stored = input.candidate.rollback;
      const deployedSha =
        typeof begin.record.result?.deployedSha === 'string'
          ? normalizeCiSha(begin.record.result.deployedSha)
          : stored?.deployedSha ?? targetSha;
      const rollback: ReleaseRollbackRecord = stored ?? {
        fromSha:
          typeof begin.record.result?.fromSha === 'string'
            ? normalizeCiSha(begin.record.result.fromSha)
            : fromSha,
        deployedSha,
        at:
          typeof begin.record.result?.at === 'string'
            ? begin.record.result.at
            : at,
        actorId,
        operationId,
        ...(typeof begin.record.result?.buildId === 'string'
          ? { buildId: begin.record.result.buildId }
          : {}),
        ...(input.reason ? { reason: input.reason } : {}),
        ...(input.automatic ? { automatic: true } : {}),
      };
      const verification: ReleaseProductionVerification = {
        deployedSha,
        environment: 'production',
        state: 'verified',
        startedAt: input.candidate.productionVerification?.startedAt ?? at,
        checkedAt: at,
        deadlineAt: input.candidate.productionVerification?.deadlineAt ?? at,
        attemptCount: input.candidate.productionVerification?.attemptCount ?? 1,
        ...(rollback.buildId ? { buildId: rollback.buildId } : {}),
        reason: 'rolled back',
      };
      const candidate: ReleaseCandidate = {
        ...input.candidate,
        status: 'rolled_back',
        productionVerification: verification,
        rollback,
      };
      return {
        ok: true,
        outcome: 'replayed',
        candidate,
        rollback,
        deployedSha,
        operationId,
        diagnostic: begin.diagnostic,
        controllerEnv,
      };
    }

    if (begin.status === 'resume_pending') {
      return {
        ok: false,
        code: 'ledger_refused',
        reason: 'rollback side effect is still pending — reconcile before retry',
        phase: 'rollback_blocked',
        operationId,
        diagnostic: begin.diagnostic,
      };
    }
  }

  const dispatch = await input.provider.dispatchBuild({
    commitSha: targetSha,
    operationId: `${operationId}:ci`,
    actor: actorId,
    projectId: input.candidate.projectId,
    workflow,
    ...(input.ref ? { ref: input.ref } : {}),
    inputs: {
      environment: 'production',
      releaseId: input.candidate.id,
      action: 'rollback',
      fromSha,
    },
  });

  if (dispatch.status === 'rejected') {
    if (dataDir) {
      failSideEffect(dataDir, {
        operationId,
        actor: actorId,
        headSha: targetSha,
        detail: dispatch.reason,
        ...clock,
      });
    }
    return {
      ok: false,
      code:
        dispatch.code === 'capability_unavailable'
          ? 'capability_unavailable'
          : 'dispatch_rejected',
      reason: dispatch.reason,
      phase: 'rollback_blocked',
      operationId,
    };
  }

  const rollback = rollbackFromDispatch(dispatch, {
    fromSha,
    targetSha,
    actorId,
    operationId,
    at,
    reason: input.reason,
    automatic: input.automatic,
  });

  const verification: ReleaseProductionVerification = {
    deployedSha: targetSha,
    environment: 'production',
    state: 'verified',
    startedAt: input.candidate.productionVerification?.startedAt ?? at,
    checkedAt: at,
    deadlineAt: input.candidate.productionVerification?.deadlineAt ?? at,
    attemptCount: (input.candidate.productionVerification?.attemptCount ?? 0) + 1,
    buildId: rollback.buildId,
    reason: input.reason ?? 'rolled back',
  };

  const candidate: ReleaseCandidate = {
    ...input.candidate,
    status: 'rolled_back',
    productionVerification: verification,
    rollback,
    updatedAt: at,
  };

  if (dataDir) {
    saveReleaseCandidate(dataDir, candidate);
    completeSideEffect(dataDir, {
      operationId,
      actor: actorId,
      headSha: targetSha,
      result: {
        fromSha,
        deployedSha: targetSha,
        buildId: rollback.buildId,
        releaseId: candidate.id,
        at,
        automatic: Boolean(input.automatic),
      },
      detail: `rollback build ${rollback.buildId}`,
      ...clock,
    });
    appendAuditEvent(
      dataDir,
      {
        schemaVersion: 1,
        eventId: nextEventId(),
        action: 'release_rollback',
        actor: actorId,
        at: nowMs,
        projectId: candidate.projectId,
        operationId,
        headSha: targetSha,
        detail: `RC ${candidate.id} rolled back to ${targetSha.slice(0, 12)}`,
        data: {
          releaseId: candidate.id,
          fromSha,
          deployedSha: targetSha,
          buildId: rollback.buildId,
          automatic: Boolean(input.automatic),
        },
      },
      { env: input.env },
    );
  }

  const putDeployment = (
    input.provider as {
      putDeployment?: (r: {
        environment: string;
        commitSha: string;
        state: CiCheckState;
      }) => void;
    }
  ).putDeployment;
  if (typeof putDeployment === 'function') {
    putDeployment.call(input.provider, {
      environment: 'production',
      commitSha: targetSha,
      state: 'success',
    });
  }

  return {
    ok: true,
    outcome: dispatch.status === 'replay' ? 'replayed' : 'rolled_back',
    candidate,
    rollback,
    deployedSha: targetSha,
    operationId,
    diagnostic: {
      code: 'ok',
      message: 'production rollback recorded',
      operationId,
    },
    controllerEnv,
  };
}
