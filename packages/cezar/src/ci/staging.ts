/**
 * CI-402 — staging deployment tracking and smoke/E2E evidence (FR-502).
 *
 * Evidence is bound to an exact commit SHA. Incomplete, failed or foreign-SHA
 * staging blocks Release Candidate readiness. Staging deploys go through the
 * OPS-801 `staging_deploy` ledger and the CI-401 webhook replay guard so a
 * retried delivery never starts a second workflow_dispatch.
 */

import {
  beginSideEffect,
  completeSideEffect,
  failSideEffect,
  type StructuredDiagnostic,
} from '../ops/index.ts';
import type { CiProvider } from './provider.ts';
import { ciShasMatch, normalizeCiSha } from './read-checks.ts';
import type { CiCheckState, DispatchBuildResult } from './types.ts';
import {
  CiWebhookReplayGuard,
  verifyCiWebhookSignature,
  type CiWebhookAdmitResult,
} from './webhook.ts';

const SHA_RE = /^[0-9a-f]{7,64}$/i;

/** Default suite names the RC gate requires when none are configured. */
export const DEFAULT_STAGING_REQUIRED_SUITES = ['smoke', 'e2e'] as const;

/** Suite / migration row lifecycle for staging evidence. */
export const STAGING_SUITE_STATES = [
  'success',
  'failure',
  'pending',
  'skipped',
  'missing',
] as const;
export type StagingSuiteState = (typeof STAGING_SUITE_STATES)[number];

export interface StagingSuiteEvidence {
  name: string;
  state: StagingSuiteState;
  /** When set, must match the deployment SHA. */
  commitSha?: string;
  detailsUrl?: string;
  completedAt?: string;
}

export interface StagingMigrationEvidence {
  name: string;
  state: StagingSuiteState;
}

/**
 * Durable snapshot of one staging environment for a single commit SHA.
 * REL-501 reads this as `stagingEvidence` before opening an RC.
 */
export interface StagingEvidence {
  commitSha: string;
  environment: string;
  environmentUrl?: string;
  deployState: CiCheckState;
  deployedAt?: string;
  migrations?: readonly StagingMigrationEvidence[];
  suites: readonly StagingSuiteEvidence[];
  buildId?: string;
  providerId?: string;
  operationId?: string;
}

export type StagingReadinessCode =
  | 'empty'
  | 'incomplete'
  | 'pending'
  | 'failed'
  | 'wrong_sha'
  | 'missing';

export type StagingReadiness =
  | { ready: true; headSha: string; evidence: StagingEvidence }
  | {
      ready: false;
      code: StagingReadinessCode;
      reason: string;
      /** Spec phase when staging must not open an RC. */
      phase: 'staging_blocked';
      headSha?: string;
      evidence?: StagingEvidence;
    };

export interface EvaluateStagingReadinessInput {
  /** Immutable SHA the Release Candidate would target. */
  expectedSha: string;
  evidence?: StagingEvidence | null;
  /** Suite names that must succeed (default smoke + e2e). */
  requiredSuites?: readonly string[];
}

function block(
  code: StagingReadinessCode,
  reason: string,
  extra: { headSha?: string; evidence?: StagingEvidence } = {},
): StagingReadiness {
  return { ready: false, code, reason, phase: 'staging_blocked', ...extra };
}

/**
 * Fail-closed RC gate over staging evidence. Incomplete, failed, pending or
 * foreign-SHA records always block.
 */
export function evaluateStagingReadiness(
  input: EvaluateStagingReadinessInput,
): StagingReadiness {
  const expected = normalizeCiSha(input.expectedSha);
  if (!SHA_RE.test(expected)) {
    return block('wrong_sha', 'expected SHA is invalid');
  }

  const evidence = input.evidence ?? null;
  if (!evidence) {
    return block('empty', 'no staging evidence recorded for this SHA', {
      headSha: expected,
    });
  }

  const evidenceSha = normalizeCiSha(evidence.commitSha);
  if (!SHA_RE.test(evidenceSha) || !ciShasMatch(evidenceSha, expected)) {
    return block(
      'wrong_sha',
      `staging evidence targets ${evidenceSha || '(empty)'}, expected ${expected}`,
      { headSha: expected, evidence },
    );
  }

  if (
    evidence.deployState === 'failure' ||
    evidence.deployState === 'cancelled' ||
    evidence.deployState === 'unknown'
  ) {
    return block(
      'failed',
      `staging deploy is ${evidence.deployState}`,
      { headSha: expected, evidence },
    );
  }

  if (
    evidence.deployState === 'queued' ||
    evidence.deployState === 'in_progress' ||
    evidence.deployState === 'neutral'
  ) {
    return block(
      'pending',
      `staging deploy is still ${evidence.deployState}`,
      { headSha: expected, evidence },
    );
  }

  if (evidence.deployState === 'skipped') {
    return block('incomplete', 'staging deploy was skipped', {
      headSha: expected,
      evidence,
    });
  }

  // deployState === 'success' from here.
  const required =
    input.requiredSuites && input.requiredSuites.length > 0
      ? [...input.requiredSuites]
      : [...DEFAULT_STAGING_REQUIRED_SUITES];

  const byName = new Map(evidence.suites.map((s) => [s.name, s]));
  for (const name of required) {
    const suite = byName.get(name);
    if (!suite || suite.state === 'missing') {
      return block(
        'incomplete',
        `missing required staging suite "${name}"`,
        { headSha: expected, evidence },
      );
    }
    if (suite.commitSha && !ciShasMatch(suite.commitSha, expected)) {
      return block(
        'wrong_sha',
        `staging suite "${name}" targets ${normalizeCiSha(suite.commitSha)}, expected ${expected}`,
        { headSha: expected, evidence },
      );
    }
    if (suite.state === 'failure' || suite.state === 'skipped') {
      return block(
        'failed',
        `staging suite "${name}" is ${suite.state}`,
        { headSha: expected, evidence },
      );
    }
    if (suite.state === 'pending') {
      return block(
        'pending',
        `staging suite "${name}" is still pending`,
        { headSha: expected, evidence },
      );
    }
  }

  for (const migration of evidence.migrations ?? []) {
    if (migration.state === 'failure' || migration.state === 'skipped') {
      return block(
        'failed',
        `staging migration "${migration.name}" is ${migration.state}`,
        { headSha: expected, evidence },
      );
    }
    if (migration.state === 'pending' || migration.state === 'missing') {
      return block(
        'incomplete',
        `staging migration "${migration.name}" is ${migration.state}`,
        { headSha: expected, evidence },
      );
    }
  }

  return { ready: true, headSha: expected, evidence };
}

/** Stable ledger key — one staging deploy intent per project+environment+SHA. */
export function stagingDeployOperationId(parts: {
  projectId?: string;
  environment: string;
  commitSha: string;
}): string {
  const project = parts.projectId?.trim() || 'default';
  const env = parts.environment.trim() || 'staging';
  const sha = normalizeCiSha(parts.commitSha);
  return `staging_deploy:${project}:${env}:${sha}`;
}

/** Build a panel-ready evidence snapshot from deploy + suite rows. */
export function buildStagingEvidence(input: {
  commitSha: string;
  environment: string;
  deployState: CiCheckState;
  suites?: readonly StagingSuiteEvidence[];
  migrations?: readonly StagingMigrationEvidence[];
  environmentUrl?: string;
  deployedAt?: string;
  buildId?: string;
  providerId?: string;
  operationId?: string;
}): StagingEvidence {
  const commitSha = normalizeCiSha(input.commitSha);
  return {
    commitSha,
    environment: input.environment.trim() || 'staging',
    deployState: input.deployState,
    suites: (input.suites ?? []).map((s) => ({
      ...s,
      ...(s.commitSha ? { commitSha: normalizeCiSha(s.commitSha) } : {}),
    })),
    ...(input.migrations ? { migrations: [...input.migrations] } : {}),
    ...(input.environmentUrl ? { environmentUrl: input.environmentUrl } : {}),
    ...(input.deployedAt ? { deployedAt: input.deployedAt } : {}),
    ...(input.buildId ? { buildId: input.buildId } : {}),
    ...(input.providerId ? { providerId: input.providerId } : {}),
    ...(input.operationId ? { operationId: input.operationId } : {}),
  };
}

export interface AttemptStagingDeployInput {
  dataDir: string;
  provider: CiProvider;
  actor: string;
  commitSha: string;
  environment?: string;
  projectId?: string;
  taskId?: string;
  workflow?: string;
  ref?: string;
  operationId?: string;
  /** Inbound webhook delivery id — duplicates short-circuit before ledger/forge. */
  deliveryId?: string;
  webhookGuard?: CiWebhookReplayGuard;
  now?: () => number;
  newEventId?: () => string;
  env?: NodeJS.ProcessEnv;
}

export type AttemptStagingDeployResult =
  | {
      ok: true;
      outcome: 'dispatched' | 'replayed';
      buildId: string;
      commitSha: string;
      environment: string;
      operationId: string;
      diagnostic: StructuredDiagnostic;
    }
  | {
      ok: false;
      reason: string;
      code:
        | 'invalid_sha'
        | 'capability_unavailable'
        | 'dispatch_rejected'
        | 'ledger_refused'
        | 'webhook_duplicate'
        | 'webhook_rejected';
      operationId?: string;
      buildId?: string;
      diagnostic?: StructuredDiagnostic;
    };

function resultFromDispatch(
  dispatch: Extract<DispatchBuildResult, { status: 'dispatched' | 'replay' }>,
  environment: string,
  operationId: string,
  diagnostic: StructuredDiagnostic,
  outcome: 'dispatched' | 'replayed',
): AttemptStagingDeployResult {
  return {
    ok: true,
    outcome,
    buildId: dispatch.buildId,
    commitSha: normalizeCiSha(dispatch.commitSha),
    environment,
    operationId,
    diagnostic,
  };
}

/**
 * Dispatch a staging deploy for an exact SHA. Same `operationId` (and the same
 * webhook delivery id) replays the stored build without a second workflow run.
 */
export async function attemptStagingDeploy(
  input: AttemptStagingDeployInput,
): Promise<AttemptStagingDeployResult> {
  const commitSha = normalizeCiSha(input.commitSha);
  if (!SHA_RE.test(commitSha)) {
    return { ok: false, reason: 'commit SHA is invalid', code: 'invalid_sha' };
  }

  const environment = (input.environment?.trim() || 'staging');
  const operationId =
    input.operationId ??
    stagingDeployOperationId({
      projectId: input.projectId,
      environment,
      commitSha,
    });

  if (input.deliveryId !== undefined) {
    const guard = input.webhookGuard;
    if (!guard) {
      return {
        ok: false,
        reason: 'webhook delivery id requires a replay guard',
        code: 'webhook_rejected',
        operationId,
      };
    }
    const admit = guard.admit(input.deliveryId);
    if (admit.status === 'rejected') {
      return {
        ok: false,
        reason: admit.reason,
        code: 'webhook_rejected',
        operationId,
      };
    }
    if (admit.status === 'duplicate') {
      // Duplicate delivery must not fan out another dispatch; prefer ledger replay.
      const beginDup = beginSideEffect(input.dataDir, {
        operationId,
        kind: 'staging_deploy',
        actor: input.actor,
        projectId: input.projectId,
        taskId: input.taskId,
        headSha: commitSha,
        detail: `staging ${environment}@${commitSha.slice(0, 12)}`,
        now: input.now,
        newEventId: input.newEventId,
        env: input.env ?? {},
      });
      if (beginDup.status === 'replay') {
        const buildId =
          typeof beginDup.record.result?.buildId === 'string'
            ? beginDup.record.result.buildId
            : undefined;
        if (!buildId) {
          return {
            ok: false,
            reason: 'webhook duplicate and ledger replay is missing buildId',
            code: 'ledger_refused',
            operationId,
            diagnostic: beginDup.diagnostic,
          };
        }
        return {
          ok: true,
          outcome: 'replayed',
          buildId,
          commitSha:
            typeof beginDup.record.result?.commitSha === 'string'
              ? normalizeCiSha(beginDup.record.result.commitSha)
              : commitSha,
          environment,
          operationId,
          diagnostic: beginDup.diagnostic,
        };
      }
      return {
        ok: false,
        reason: 'duplicate webhook delivery — staging deploy already admitted',
        code: 'webhook_duplicate',
        operationId,
      };
    }
  }

  if (!input.provider.dispatchBuild) {
    return {
      ok: false,
      reason: `${input.provider.id} does not support dispatchBuild`,
      code: 'capability_unavailable',
      operationId,
    };
  }

  const clock = {
    now: input.now,
    newEventId: input.newEventId,
    env: input.env ?? {},
  };

  const begin = beginSideEffect(input.dataDir, {
    operationId,
    kind: 'staging_deploy',
    actor: input.actor,
    projectId: input.projectId,
    taskId: input.taskId,
    headSha: commitSha,
    detail: `staging ${environment}@${commitSha.slice(0, 12)}`,
    ...clock,
  });

  if (begin.status === 'replay') {
    const buildId =
      typeof begin.record.result?.buildId === 'string'
        ? begin.record.result.buildId
        : undefined;
    if (!buildId) {
      return {
        ok: false,
        reason: 'ledger replay is missing buildId',
        code: 'ledger_refused',
        operationId,
        diagnostic: begin.diagnostic,
      };
    }
    return {
      ok: true,
      outcome: 'replayed',
      buildId,
      commitSha:
        typeof begin.record.result?.commitSha === 'string'
          ? normalizeCiSha(begin.record.result.commitSha)
          : commitSha,
      environment,
      operationId,
      diagnostic: begin.diagnostic,
    };
  }

  // resume_pending / proceed — ask the CI provider once under this key.
  const dispatch = await input.provider.dispatchBuild({
    commitSha,
    operationId: `${operationId}:ci`,
    actor: input.actor,
    projectId: input.projectId,
    taskId: input.taskId,
    workflow: input.workflow ?? 'staging.yml',
    ...(input.ref ? { ref: input.ref } : {}),
    inputs: { environment },
  });

  if (dispatch.status === 'rejected') {
    failSideEffect(input.dataDir, {
      operationId,
      actor: input.actor,
      headSha: commitSha,
      detail: dispatch.reason,
      ...clock,
    });
    return {
      ok: false,
      reason: dispatch.reason,
      code:
        dispatch.code === 'capability_unavailable'
          ? 'capability_unavailable'
          : 'dispatch_rejected',
      operationId,
      diagnostic: begin.diagnostic,
    };
  }

  completeSideEffect(input.dataDir, {
    operationId,
    actor: input.actor,
    headSha: commitSha,
    result: {
      buildId: dispatch.buildId,
      commitSha: normalizeCiSha(dispatch.commitSha),
      environment,
      providerId: input.provider.id,
      dispatched: dispatch.status === 'dispatched',
    },
    detail: `staging build ${dispatch.buildId}`,
    ...clock,
  });

  // Seed deployment row when the mock provider exposes putDeployment.
  const putDeployment = (
    input.provider as { putDeployment?: (r: {
      environment: string;
      commitSha: string;
      state: CiCheckState;
    }) => void }
  ).putDeployment;
  if (typeof putDeployment === 'function') {
    putDeployment.call(input.provider, {
      environment,
      commitSha,
      state: 'in_progress',
    });
  }

  return resultFromDispatch(
    dispatch,
    environment,
    operationId,
    begin.diagnostic,
    dispatch.status === 'replay' ? 'replayed' : 'dispatched',
  );
}

export interface StagingDeployWebhookInput {
  dataDir: string;
  provider: CiProvider;
  actor: string;
  commitSha: string;
  body: string | Buffer;
  signatureHeader: string | undefined;
  secret: string;
  deliveryId: string;
  webhookGuard: CiWebhookReplayGuard;
  environment?: string;
  projectId?: string;
  taskId?: string;
  workflow?: string;
  ref?: string;
  operationId?: string;
  now?: () => number;
  newEventId?: () => string;
  env?: NodeJS.ProcessEnv;
}

export type StagingDeployWebhookResult =
  | AttemptStagingDeployResult
  | {
      ok: false;
      reason: string;
      code: 'webhook_signature' | 'webhook_rejected' | 'webhook_duplicate';
      admit?: CiWebhookAdmitResult;
    };

/**
 * Verify HMAC, admit the delivery id, then dispatch (or replay) staging deploy.
 * A second delivery with the same id never starts another workflow run.
 */
export async function handleStagingDeployWebhook(
  input: StagingDeployWebhookInput,
): Promise<StagingDeployWebhookResult> {
  const verified = verifyCiWebhookSignature({
    body: input.body,
    signatureHeader: input.signatureHeader,
    secret: input.secret,
  });
  if (!verified.ok) {
    return { ok: false, reason: verified.reason, code: 'webhook_signature' };
  }

  return attemptStagingDeploy({
    dataDir: input.dataDir,
    provider: input.provider,
    actor: input.actor,
    commitSha: input.commitSha,
    environment: input.environment,
    projectId: input.projectId,
    taskId: input.taskId,
    workflow: input.workflow,
    ref: input.ref,
    operationId: input.operationId,
    deliveryId: input.deliveryId,
    webhookGuard: input.webhookGuard,
    now: input.now,
    newEventId: input.newEventId,
    env: input.env,
  });
}
