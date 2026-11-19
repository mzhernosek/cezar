/**
 * Release dashboard HTTP surface (UX-602 / FR-502..505).
 *
 * Project-scoped family mirrored under `/api/v1/p/:projectId/…`:
 *  - `GET /releases` — RC list + live CI capability report;
 *  - `GET /releases/:id` — one RC (+ optional deployment status);
 *  - `POST /releases/:id/approve` — SHA-bound production approval (REL-502);
 *  - `POST /releases/:id/deploy` — privileged production dispatch (REL-503/505);
 *  - `POST /releases/:id/rollback` — controlled rollback (REL-504).
 *
 * Thin wrappers over the existing `releases/` modules. The CI provider is the
 * only injection point so dry-run / unit tests can feed a mock without touching
 * the host forge.
 */

import { Hono } from 'hono';
import {
  releaseApproveInputSchema,
  releaseApproveResponseSchema,
  releaseCandidateSchema,
  releaseDeployInputSchema,
  releaseDeployResponseSchema,
  releaseDetailResponseSchema,
  releaseIdParamSchema,
  releaseIntegrationsSchema,
  releaseRollbackInputSchema,
  releaseRollbackResponseSchema,
  releasesListResponseSchema,
  type ReleaseCandidate as WireReleaseCandidate,
} from '@open-mercato/cezar-contract';

import { createGithubActionsCiProvider } from '../ci/github-actions.ts';
import type { CiProvider } from '../ci/provider.ts';
import {
  approveReleaseCandidate,
  dispatchProductionRelease,
  getReleaseCandidate,
  loadReleaseCandidates,
  rollbackProductionRelease,
  type ReleaseCandidate,
} from '../releases/index.ts';
import type { ProjectContext } from './project-context.ts';
import { jsonZodValidator, paramZodValidator } from './validators.ts';

type ReleaseApiEnv = { Variables: { project: ProjectContext } };

export interface ReleaseRoutesDeps {
  /** CI seam — defaults to the GitHub Actions mock/live provider for this project. */
  ciProvider?: (ctx: ProjectContext) => CiProvider;
  /** Local cockpit actor when the body omits `actorId`. */
  defaultActorId?: string;
}

const DEFAULT_ACTOR = 'local-owner';

function integrationsOf(provider: CiProvider) {
  const report = provider.capabilities();
  return releaseIntegrationsSchema.parse({
    provider: report.provider,
    available: [...report.available],
    unavailable: report.unavailable.map((u) => ({
      capability: u.capability,
      reason: u.reason,
    })),
  });
}

/** Project optional keys that JSON.stringify would drop if written as `key: undefined`. */
function toWireCandidate(
  candidate: ReleaseCandidate,
  deploymentStatus?: WireReleaseCandidate['deploymentStatus'],
): WireReleaseCandidate {
  return releaseCandidateSchema.parse({
    schemaVersion: 1 as const,
    id: candidate.id,
    projectId: candidate.projectId,
    environment: candidate.environment,
    commitSha: candidate.commitSha,
    refs: {
      sourceBranch: candidate.refs.sourceBranch,
      ...(candidate.refs.sourceRef ? { sourceRef: candidate.refs.sourceRef } : {}),
      ...(candidate.refs.previousReleaseSha
        ? { previousReleaseSha: candidate.refs.previousReleaseSha }
        : {}),
      targetEnvironment: 'production' as const,
    },
    status: candidate.status,
    requiredChecks: candidate.requiredChecks,
    stagingEvidence: {
      commitSha: candidate.stagingEvidence.commitSha,
      environment: candidate.stagingEvidence.environment,
      ...(candidate.stagingEvidence.environmentUrl
        ? { environmentUrl: candidate.stagingEvidence.environmentUrl }
        : {}),
      deployState: candidate.stagingEvidence.deployState,
      ...(candidate.stagingEvidence.deployedAt
        ? { deployedAt: candidate.stagingEvidence.deployedAt }
        : {}),
      ...(candidate.stagingEvidence.migrations
        ? { migrations: candidate.stagingEvidence.migrations }
        : {}),
      suites: candidate.stagingEvidence.suites,
      ...(candidate.stagingEvidence.buildId ? { buildId: candidate.stagingEvidence.buildId } : {}),
      ...(candidate.stagingEvidence.providerId
        ? { providerId: candidate.stagingEvidence.providerId }
        : {}),
      ...(candidate.stagingEvidence.operationId
        ? { operationId: candidate.stagingEvidence.operationId }
        : {}),
    },
    stagingEvidenceFingerprint: candidate.stagingEvidenceFingerprint,
    migrations: candidate.migrations,
    pullRequests: candidate.pullRequests.map((pr) => ({
      number: pr.number,
      title: pr.title,
      ...(pr.url ? { url: pr.url } : {}),
      ...(pr.mergeCommitSha ? { mergeCommitSha: pr.mergeCommitSha } : {}),
      ...(pr.author ? { author: pr.author } : {}),
    })),
    prDiff: {
      ...(candidate.prDiff.sinceSha ? { sinceSha: candidate.prDiff.sinceSha } : {}),
      untilSha: candidate.prDiff.untilSha,
      filesChanged: candidate.prDiff.filesChanged,
      additions: candidate.prDiff.additions,
      deletions: candidate.prDiff.deletions,
      ...(candidate.prDiff.summary ? { summary: candidate.prDiff.summary } : {}),
    },
    risk: candidate.risk,
    ...(candidate.rollbackPlan ? { rollbackPlan: candidate.rollbackPlan } : {}),
    ...(candidate.releaseNotes ? { releaseNotes: candidate.releaseNotes } : {}),
    ...(candidate.approval ? { approval: candidate.approval } : {}),
    ...(candidate.productionDeploy
      ? {
          productionDeploy: {
            buildId: candidate.productionDeploy.buildId,
            commitSha: candidate.productionDeploy.commitSha,
            operationId: candidate.productionDeploy.operationId,
            at: candidate.productionDeploy.at,
            ...(candidate.productionDeploy.providerId
              ? { providerId: candidate.productionDeploy.providerId }
              : {}),
            ...(candidate.productionDeploy.workflow
              ? { workflow: candidate.productionDeploy.workflow }
              : {}),
            ...(candidate.productionDeploy.profile
              ? { profile: candidate.productionDeploy.profile }
              : {}),
          },
        }
      : {}),
    ...(candidate.productionVerification
      ? {
          productionVerification: {
            deployedSha: candidate.productionVerification.deployedSha,
            environment: candidate.productionVerification.environment,
            state: candidate.productionVerification.state,
            startedAt: candidate.productionVerification.startedAt,
            checkedAt: candidate.productionVerification.checkedAt,
            deadlineAt: candidate.productionVerification.deadlineAt,
            attemptCount: candidate.productionVerification.attemptCount,
            ...(candidate.productionVerification.buildId
              ? { buildId: candidate.productionVerification.buildId }
              : {}),
            ...(candidate.productionVerification.environmentUrl
              ? { environmentUrl: candidate.productionVerification.environmentUrl }
              : {}),
            ...(candidate.productionVerification.reason
              ? { reason: candidate.productionVerification.reason }
              : {}),
          },
        }
      : {}),
    ...(candidate.rollback
      ? {
          rollback: {
            fromSha: candidate.rollback.fromSha,
            deployedSha: candidate.rollback.deployedSha,
            at: candidate.rollback.at,
            actorId: candidate.rollback.actorId,
            operationId: candidate.rollback.operationId,
            ...(candidate.rollback.reason ? { reason: candidate.rollback.reason } : {}),
            ...(candidate.rollback.buildId ? { buildId: candidate.rollback.buildId } : {}),
            ...(candidate.rollback.automatic !== undefined
              ? { automatic: candidate.rollback.automatic }
              : {}),
          },
        }
      : {}),
    createdAt: candidate.createdAt,
    updatedAt: candidate.updatedAt,
    ...(deploymentStatus ? { deploymentStatus } : {}),
  });
}

async function attachDeploymentStatus(
  provider: CiProvider,
  candidate: ReleaseCandidate,
): Promise<WireReleaseCandidate['deploymentStatus'] | undefined> {
  if (!provider.getDeploymentStatus) return undefined;
  try {
    const status = await provider.getDeploymentStatus({
      environment: 'production',
      commitSha: candidate.commitSha,
    });
    if (status.available) {
      return {
        available: true as const,
        environment: status.environment,
        commitSha: status.commitSha,
        state: status.state,
        ...(status.url ? { url: status.url } : {}),
      };
    }
    return { available: false as const, reason: status.reason };
  } catch (err) {
    return {
      available: false as const,
      reason: err instanceof Error ? err.message : String(err),
    };
  }
}

function blockStatus(code: string): 400 | 403 | 409 {
  if (code === 'role_denied') return 403;
  if (
    code === 'invalid_actor' ||
    code === 'invalid_sha' ||
    code === 'invalid_status' ||
    code === 'invalid_profile' ||
    code === 'missing_target_sha'
  ) {
    return 400;
  }
  return 409;
}

export function releaseRoutes(deps: ReleaseRoutesDeps = {}) {
  const resolveProvider =
    deps.ciProvider ??
    ((ctx: ProjectContext) => createGithubActionsCiProvider({ dataDir: ctx.dataDir }));
  const defaultActor = deps.defaultActorId ?? DEFAULT_ACTOR;

  return new Hono<ReleaseApiEnv>()
    .get('/releases', async (c) => {
      const project = c.get('project');
      const provider = resolveProvider(project);
      const candidates = loadReleaseCandidates(project.dataDir);
      const wired = await Promise.all(
        candidates.map(async (candidate) => {
          const deploymentStatus = await attachDeploymentStatus(provider, candidate);
          return toWireCandidate(candidate, deploymentStatus);
        }),
      );
      c.header('Cache-Control', 'no-store');
      return c.json(
        releasesListResponseSchema.parse({
          candidates: wired,
          integrations: integrationsOf(provider),
        }),
      );
    })

    .get('/releases/:id', paramZodValidator(releaseIdParamSchema), async (c) => {
      const { id } = c.req.valid('param');
      const project = c.get('project');
      const candidate = getReleaseCandidate(project.dataDir, id);
      if (!candidate) return c.json({ error: `unknown release: ${id}` }, 404);
      const provider = resolveProvider(project);
      const deploymentStatus = await attachDeploymentStatus(provider, candidate);
      c.header('Cache-Control', 'no-store');
      return c.json(
        releaseDetailResponseSchema.parse({
          candidate: toWireCandidate(candidate, deploymentStatus),
          integrations: integrationsOf(provider),
        }),
      );
    })

    .post(
      '/releases/:id/approve',
      paramZodValidator(releaseIdParamSchema),
      jsonZodValidator(releaseApproveInputSchema),
      async (c) => {
        const { id } = c.req.valid('param');
        const body = c.req.valid('json');
        const project = c.get('project');
        const candidate = getReleaseCandidate(project.dataDir, id);
        if (!candidate) return c.json({ error: `unknown release: ${id}` }, 404);

        const result = approveReleaseCandidate({
          candidate,
          actorId: body.actorId?.trim() || defaultActor,
          role: 'owner',
          confirmedSha: body.confirmedSha,
          environment: body.environment ?? 'production',
          dataDir: project.dataDir,
          env: {},
        });

        if (!result.ok) {
          return c.json({ error: result.reason, code: result.code }, blockStatus(result.code));
        }

        const provider = resolveProvider(project);
        const deploymentStatus = await attachDeploymentStatus(provider, result.candidate);
        c.header('Cache-Control', 'no-store');
        return c.json(
          releaseApproveResponseSchema.parse({
            candidate: toWireCandidate(result.candidate, deploymentStatus),
            outcome: result.outcome,
            operationId: result.operationId,
          }),
        );
      },
    )

    .post(
      '/releases/:id/deploy',
      paramZodValidator(releaseIdParamSchema),
      jsonZodValidator(releaseDeployInputSchema, { absent: {} }),
      async (c) => {
        const { id } = c.req.valid('param');
        const body = c.req.valid('json');
        const project = c.get('project');
        const candidate = getReleaseCandidate(project.dataDir, id);
        if (!candidate) return c.json({ error: `unknown release: ${id}` }, 404);

        const provider = resolveProvider(project);
        const result = await dispatchProductionRelease({
          candidate,
          provider,
          actorId: body.actorId?.trim() || defaultActor,
          role: 'owner',
          commitSha: candidate.commitSha,
          ...(body.profile ? { profile: body.profile } : {}),
          hostEnv: process.env,
          dataDir: project.dataDir,
          env: {},
        });

        if (!result.ok) {
          return c.json({ error: result.reason, code: result.code }, blockStatus(result.code));
        }

        const deploymentStatus = await attachDeploymentStatus(provider, result.candidate);
        c.header('Cache-Control', 'no-store');
        return c.json(
          releaseDeployResponseSchema.parse({
            candidate: toWireCandidate(result.candidate, deploymentStatus),
            outcome: result.outcome,
            operationId: result.operationId,
            buildId: result.buildId,
            ...(result.deploy.profile ? { profile: result.deploy.profile } : {}),
          }),
        );
      },
    )

    .post(
      '/releases/:id/rollback',
      paramZodValidator(releaseIdParamSchema),
      jsonZodValidator(releaseRollbackInputSchema, { absent: {} }),
      async (c) => {
        const { id } = c.req.valid('param');
        const body = c.req.valid('json');
        const project = c.get('project');
        const candidate = getReleaseCandidate(project.dataDir, id);
        if (!candidate) return c.json({ error: `unknown release: ${id}` }, 404);

        const provider = resolveProvider(project);
        const result = await rollbackProductionRelease({
          candidate,
          provider,
          actorId: body.actorId?.trim() || defaultActor,
          role: 'owner',
          ...(body.targetSha ? { targetSha: body.targetSha } : {}),
          ...(body.reason ? { reason: body.reason } : {}),
          hostEnv: process.env,
          dataDir: project.dataDir,
          env: {},
        });

        if (!result.ok) {
          return c.json({ error: result.reason, code: result.code }, blockStatus(result.code));
        }

        const deploymentStatus = await attachDeploymentStatus(provider, result.candidate);
        c.header('Cache-Control', 'no-store');
        return c.json(
          releaseRollbackResponseSchema.parse({
            candidate: toWireCandidate(result.candidate, deploymentStatus),
            outcome: result.outcome,
            operationId: result.operationId,
          }),
        );
      },
    );
}
