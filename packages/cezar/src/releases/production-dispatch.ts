/**
 * REL-503 — trusted production deploy via a separate privileged controller (FR-504).
 *
 * Agents never hold production deploy credentials (`buildChildEnv` strips them).
 * Only an owner with `access_deploy_credentials` may dispatch, and only for the
 * exact SHA a REL-502 approval covers. OPS-801 `release_deploy` ledger replay
 * keeps a duplicate call on one CI run. Workflow name is controller-supplied —
 * never taken from task prose.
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
import type { CiCheck, CiCheckState, DispatchBuildResult } from '../ci/types.ts';
import {
  buildControllerEnv,
  controllerHasDeployCredentials,
  canRole,
  roleDenial,
  type SecurityRole,
} from '../security/index.ts';
import {
  DEFAULT_DEPLOY_PROFILE,
  isDeployProfile,
  resolveDeployProfile,
  type DeployProfile,
} from './deploy-profiles.ts';
import {
  evaluateReleaseApprovalValidity,
  type ReleaseApprovalInvalidCode,
} from './release-approval.ts';
import type {
  ReleaseCandidate,
  ReleaseProductionDeploy,
} from './release-candidate.ts';
import { saveReleaseCandidate } from './store.ts';

export { DEFAULT_PRODUCTION_WORKFLOW } from './deploy-profiles.ts';

const SHA_RE = /^[0-9a-f]{7,64}$/i;

export type ProductionDispatchBlockCode =
  | 'role_denied'
  | 'missing_credentials'
  | 'approval_invalid'
  | 'sha_mismatch'
  | 'environment_mismatch'
  | 'capability_unavailable'
  | 'dispatch_rejected'
  | 'ledger_refused'
  | 'invalid_sha'
  | 'invalid_actor'
  | 'invalid_profile';

export type DispatchProductionResult =
  | {
      ok: true;
      outcome: 'dispatched' | 'replayed';
      candidate: ReleaseCandidate;
      deploy: ReleaseProductionDeploy;
      buildId: string;
      commitSha: string;
      operationId: string;
      diagnostic: StructuredDiagnostic;
      /** Controller env used for the dispatch (never agent child env). */
      controllerEnv: NodeJS.ProcessEnv;
    }
  | {
      ok: false;
      code: ProductionDispatchBlockCode;
      reason: string;
      phase: 'deploy_blocked';
      operationId?: string;
      approvalCode?: ReleaseApprovalInvalidCode;
      diagnostic?: StructuredDiagnostic;
    };

export interface DispatchProductionReleaseInput {
  candidate: ReleaseCandidate;
  provider: CiProvider;
  actorId: string;
  role: SecurityRole;
  /**
   * Immutable SHA the controller is deploying. Must match RC + approval.
   * Passing SHA B against an approval for A fails closed.
   */
  commitSha: string;
  /** Host / vault env — controller picks privileged names only. */
  hostEnv?: NodeJS.ProcessEnv;
  /** Optional extra controller-only credentials (tests / vault inject). */
  controllerExtraEnv?: NodeJS.ProcessEnv;
  dataDir?: string;
  /**
   * REL-505 deploy profile. Defaults to `rebuild_deploy`. Both profiles share
   * the same SHA / approval gates; only the CI workflow inputs differ.
   */
  profile?: DeployProfile;
  /** Override the profile's workflow file (controller config, never task text). */
  workflow?: string;
  /** Extra workflow_dispatch inputs merged onto the profile defaults. */
  workflowInputs?: Readonly<Record<string, string>>;
  ref?: string;
  operationId?: string;
  checks?: readonly CiCheck[] | null;
  tokenRevoked?: boolean;
  now?: () => number;
  newEventId?: () => string;
  /** Ledger / audit env (never written into agent processes). */
  env?: NodeJS.ProcessEnv;
}

/**
 * Stable ledger key — one production deploy intent per project + RC + SHA +
 * profile (REL-505). Omitting profile keeps the REL-503 key shape.
 */
export function releaseDeployOperationId(parts: {
  projectId?: string;
  releaseId: string;
  commitSha: string;
  profile?: DeployProfile;
}): string {
  const project = parts.projectId?.trim() || 'default';
  const sha = normalizeCiSha(parts.commitSha);
  const base = `release_deploy:${project}:${parts.releaseId}:${sha}`;
  return parts.profile ? `${base}:${parts.profile}` : base;
}

function isoFrom(ms: number): string {
  return new Date(ms).toISOString();
}

function resultFromReplay(
  candidate: ReleaseCandidate,
  deploy: ReleaseProductionDeploy,
  operationId: string,
  diagnostic: StructuredDiagnostic,
  controllerEnv: NodeJS.ProcessEnv,
): DispatchProductionResult {
  return {
    ok: true,
    outcome: 'replayed',
    candidate,
    deploy,
    buildId: deploy.buildId,
    commitSha: deploy.commitSha,
    operationId,
    diagnostic,
    controllerEnv,
  };
}

function deployFromDispatch(
  dispatch: Extract<DispatchBuildResult, { status: 'dispatched' | 'replay' }>,
  operationId: string,
  providerId: string,
  workflow: string,
  at: string,
  profile: DeployProfile,
): ReleaseProductionDeploy {
  return {
    buildId: dispatch.buildId,
    commitSha: normalizeCiSha(dispatch.commitSha),
    operationId,
    providerId,
    workflow,
    profile,
    at,
  };
}

/**
 * Dispatch trusted production CI for an approved RC. Fail-closed on role,
 * missing controller credentials, SHA/approval drift, and CI rejection.
 * Idempotent via OPS-801 `release_deploy`.
 */
export async function dispatchProductionRelease(
  input: DispatchProductionReleaseInput,
): Promise<DispatchProductionResult> {
  const actorId = input.actorId.trim();
  if (!actorId) {
    return {
      ok: false,
      code: 'invalid_actor',
      reason: 'actorId is required',
      phase: 'deploy_blocked',
    };
  }

  const profileRaw = input.profile ?? DEFAULT_DEPLOY_PROFILE;
  if (!isDeployProfile(profileRaw)) {
    return {
      ok: false,
      code: 'invalid_profile',
      reason: `unknown deploy profile "${String(profileRaw)}"`,
      phase: 'deploy_blocked',
    };
  }
  const profile = profileRaw;
  const profileConfig = resolveDeployProfile(profile, {
    ...(input.workflow ? { workflow: input.workflow } : {}),
    ...(input.workflowInputs ? { inputs: input.workflowInputs } : {}),
  });

  if (!canRole(input.role, 'access_deploy_credentials')) {
    return {
      ok: false,
      code: 'role_denied',
      reason: roleDenial(input.role, 'access_deploy_credentials'),
      phase: 'deploy_blocked',
    };
  }

  const commitSha = normalizeCiSha(input.commitSha);
  if (!SHA_RE.test(commitSha)) {
    return {
      ok: false,
      code: 'invalid_sha',
      reason: 'commit SHA is invalid',
      phase: 'deploy_blocked',
    };
  }

  if (!ciShasMatch(commitSha, input.candidate.commitSha)) {
    return {
      ok: false,
      code: 'sha_mismatch',
      reason: `dispatch SHA ${commitSha.slice(0, 12)}… does not match RC ${normalizeCiSha(input.candidate.commitSha).slice(0, 12)}…`,
      phase: 'deploy_blocked',
    };
  }

  if (input.candidate.environment !== 'production') {
    return {
      ok: false,
      code: 'environment_mismatch',
      reason: `RC environment "${input.candidate.environment}" is not production`,
      phase: 'deploy_blocked',
    };
  }

  const approval = evaluateReleaseApprovalValidity(input.candidate, {
    now: input.now,
    checks: input.checks,
    tokenRevoked: input.tokenRevoked,
  });
  if (!approval.valid) {
    return {
      ok: false,
      code: 'approval_invalid',
      reason: approval.reason,
      phase: 'deploy_blocked',
      approvalCode: approval.code,
    };
  }

  // Approval for SHA A must never authorize deploy of SHA B (even if RC drifted).
  if (!ciShasMatch(approval.approval.approvedSha, commitSha)) {
    return {
      ok: false,
      code: 'sha_mismatch',
      reason: `approval covers ${normalizeCiSha(approval.approval.approvedSha).slice(0, 12)}…, not ${commitSha.slice(0, 12)}…`,
      phase: 'deploy_blocked',
      approvalCode: 'sha_mismatch',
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
      phase: 'deploy_blocked',
    };
  }

  if (!input.provider.dispatchBuild) {
    return {
      ok: false,
      code: 'capability_unavailable',
      reason: `${input.provider.id} does not support dispatchBuild`,
      phase: 'deploy_blocked',
    };
  }

  const workflow = profileConfig.workflow;
  const operationId =
    input.operationId ??
    releaseDeployOperationId({
      projectId: input.candidate.projectId,
      releaseId: input.candidate.id,
      commitSha,
      profile,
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
      kind: 'release_deploy',
      actor: actorId,
      projectId: input.candidate.projectId,
      headSha: commitSha,
      detail: `production ${profile} RC ${input.candidate.id} @${commitSha.slice(0, 12)}`,
      ...clock,
    });

    if (begin.status === 'replay') {
      const stored = input.candidate.productionDeploy;
      const buildId =
        typeof begin.record.result?.buildId === 'string'
          ? begin.record.result.buildId
          : stored?.buildId;
      const resultSha =
        typeof begin.record.result?.commitSha === 'string'
          ? normalizeCiSha(begin.record.result.commitSha)
          : stored?.commitSha ?? commitSha;
      if (!buildId) {
        return {
          ok: false,
          code: 'ledger_refused',
          reason: 'ledger replay is missing buildId',
          phase: 'deploy_blocked',
          operationId,
          diagnostic: begin.diagnostic,
        };
      }
      const replayProfile =
        (typeof begin.record.result?.profile === 'string' &&
        isDeployProfile(begin.record.result.profile)
          ? begin.record.result.profile
          : undefined) ??
        stored?.profile ??
        profile;
      const deploy: ReleaseProductionDeploy = stored ?? {
        buildId,
        commitSha: resultSha,
        operationId,
        providerId:
          typeof begin.record.result?.providerId === 'string'
            ? begin.record.result.providerId
            : input.provider.id,
        workflow:
          typeof begin.record.result?.workflow === 'string'
            ? begin.record.result.workflow
            : workflow,
        profile: replayProfile,
        at:
          typeof begin.record.result?.at === 'string'
            ? begin.record.result.at
            : at,
      };
      const candidate: ReleaseCandidate = {
        ...input.candidate,
        status: 'deploying',
        productionDeploy: deploy,
      };
      return resultFromReplay(
        candidate,
        deploy,
        operationId,
        begin.diagnostic,
        controllerEnv,
      );
    }
  }

  const dispatch = await input.provider.dispatchBuild({
    commitSha,
    // Nested CI ledger key so provider-level replay stays under this deploy.
    operationId: `${operationId}:ci`,
    actor: actorId,
    projectId: input.candidate.projectId,
    workflow,
    ...(input.ref ? { ref: input.ref } : {}),
    inputs: {
      ...profileConfig.inputs,
      releaseId: input.candidate.id,
      deploy_profile: profile,
    },
  });

  if (dispatch.status === 'rejected') {
    if (dataDir) {
      failSideEffect(dataDir, {
        operationId,
        actor: actorId,
        headSha: commitSha,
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
      phase: 'deploy_blocked',
      operationId,
    };
  }

  const deploy = deployFromDispatch(
    dispatch,
    operationId,
    input.provider.id,
    workflow,
    at,
    profile,
  );

  const candidate: ReleaseCandidate = {
    ...input.candidate,
    status: 'deploying',
    productionDeploy: deploy,
    updatedAt: at,
  };

  if (dataDir) {
    saveReleaseCandidate(dataDir, candidate);
    completeSideEffect(dataDir, {
      operationId,
      actor: actorId,
      headSha: commitSha,
      result: {
        buildId: deploy.buildId,
        commitSha: deploy.commitSha,
        environment: 'production',
        providerId: deploy.providerId,
        workflow: deploy.workflow,
        profile,
        releaseId: candidate.id,
        at: deploy.at,
        dispatched: dispatch.status === 'dispatched',
      },
      detail: `production ${profile} build ${deploy.buildId}`,
      ...clock,
    });
    appendAuditEvent(
      dataDir,
      {
        schemaVersion: 1,
        eventId: nextEventId(),
        action: 'release_deploy',
        actor: actorId,
        at: nowMs,
        projectId: candidate.projectId,
        operationId,
        headSha: commitSha,
        detail: `RC ${candidate.id} ${profile} dispatched`,
        data: {
          releaseId: candidate.id,
          buildId: deploy.buildId,
          workflow: deploy.workflow,
          profile,
          providerId: deploy.providerId,
        },
      },
      { env: input.env },
    );
  }

  // Seed deployment row when the mock provider exposes putDeployment.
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
      commitSha,
      state: 'in_progress',
    });
  }

  return {
    ok: true,
    outcome: dispatch.status === 'replay' ? 'replayed' : 'dispatched',
    candidate,
    deploy,
    buildId: deploy.buildId,
    commitSha: deploy.commitSha,
    operationId,
    diagnostic: {
      code: 'ok',
      message: 'production deploy dispatched',
      operationId,
    },
    controllerEnv,
  };
}
