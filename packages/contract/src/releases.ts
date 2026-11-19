import { z } from 'zod';

/**
 * Release dashboard contract (UX-602 / FR-502..505).
 *
 * Wire shapes for Release Candidates, production approval, deploy/rollback,
 * fast/rebuild profiles, release notes and the CI integration status the
 * cockpit surfaces. The service modules own the durable store; this package
 * owns the HTTP boundary so the typed client and the cockpit never invent a
 * second schema.
 */

export const releaseCandidateStatusSchema = z.enum([
  'awaiting_approval',
  'approved',
  'deploying',
  'verifying',
  'deployed',
  'failed',
  'rolled_back',
  'superseded',
]);
export type ReleaseCandidateStatus = z.infer<typeof releaseCandidateStatusSchema>;

export const releaseRiskLevelSchema = z.enum(['low', 'medium', 'high']);
export type ReleaseRiskLevel = z.infer<typeof releaseRiskLevelSchema>;

export const releaseVerificationStateSchema = z.enum([
  'verifying',
  'verified',
  'failed',
  'timed_out',
]);
export type ReleaseVerificationState = z.infer<typeof releaseVerificationStateSchema>;

/** REL-505 / FR-505 — controller CI profiles (never agent-executed). */
export const deployProfileSchema = z.enum(['fast_deploy', 'rebuild_deploy']);
export type DeployProfile = z.infer<typeof deployProfileSchema>;

export const ciCheckStateSchema = z.enum([
  'queued',
  'in_progress',
  'success',
  'failure',
  'cancelled',
  'skipped',
  'neutral',
  'unknown',
]);

export const ciCapabilitySchema = z.enum([
  'dispatchBuild',
  'getBuildStatus',
  'getArtifacts',
  'getCommitSha',
  'getDeploymentStatus',
  'cancelBuild',
]);

const stagingSuiteStateSchema = z.enum([
  'success',
  'failure',
  'pending',
  'skipped',
  'missing',
]);

const stagingSuiteSchema = z.object({
  name: z.string().min(1),
  state: stagingSuiteStateSchema,
  commitSha: z.string().optional(),
  detailsUrl: z.string().optional(),
  completedAt: z.string().optional(),
});

const stagingMigrationSchema = z.object({
  name: z.string().min(1),
  state: stagingSuiteStateSchema,
});

const stagingEvidenceSchema = z.object({
  commitSha: z.string().min(7).max(64),
  environment: z.string().min(1),
  environmentUrl: z.string().optional(),
  deployState: ciCheckStateSchema,
  deployedAt: z.string().optional(),
  migrations: z.array(stagingMigrationSchema).optional(),
  suites: z.array(stagingSuiteSchema),
  buildId: z.string().optional(),
  providerId: z.string().optional(),
  operationId: z.string().optional(),
});

const releaseApprovalSchema = z.object({
  actorId: z.string().min(1),
  role: z.enum(['owner', 'developer', 'agent']),
  releaseId: z.string().min(1),
  approvedSha: z.string().min(7).max(64),
  environment: z.literal('production'),
  at: z.string().min(1),
  expiresAt: z.string().min(1),
  stagingEvidenceFingerprint: z.string().min(1),
});

const releaseProductionDeploySchema = z.object({
  buildId: z.string().min(1),
  commitSha: z.string().min(7).max(64),
  operationId: z.string().min(1),
  providerId: z.string().optional(),
  workflow: z.string().optional(),
  profile: deployProfileSchema.optional(),
  at: z.string().min(1),
});

const releaseProductionVerificationSchema = z.object({
  deployedSha: z.string().min(7).max(64),
  environment: z.literal('production'),
  state: releaseVerificationStateSchema,
  startedAt: z.string().min(1),
  checkedAt: z.string().min(1),
  deadlineAt: z.string().min(1),
  buildId: z.string().optional(),
  environmentUrl: z.string().optional(),
  reason: z.string().optional(),
  attemptCount: z.number().int().positive(),
});

const releaseRollbackSchema = z.object({
  fromSha: z.string().min(7).max(64),
  deployedSha: z.string().min(7).max(64),
  at: z.string().min(1),
  actorId: z.string().min(1),
  operationId: z.string().min(1),
  reason: z.string().optional(),
  buildId: z.string().optional(),
  automatic: z.boolean().optional(),
});

/** One Release Candidate as the dashboard reads it. */
export const releaseCandidateSchema = z.object({
  schemaVersion: z.literal(1),
  id: z.string().min(1),
  projectId: z.string().min(1),
  environment: z.literal('production'),
  commitSha: z.string().min(7).max(64),
  refs: z.object({
    sourceBranch: z.string().min(1),
    sourceRef: z.string().optional(),
    previousReleaseSha: z.string().min(7).max(64).optional(),
    targetEnvironment: z.literal('production'),
  }),
  status: releaseCandidateStatusSchema,
  requiredChecks: z.array(z.string()),
  stagingEvidence: stagingEvidenceSchema,
  stagingEvidenceFingerprint: z.string().min(1),
  migrations: z.array(stagingMigrationSchema),
  pullRequests: z.array(
    z.object({
      number: z.number().int().positive(),
      title: z.string().min(1),
      url: z.string().optional(),
      mergeCommitSha: z.string().optional(),
      author: z.string().optional(),
    }),
  ),
  prDiff: z.object({
    sinceSha: z.string().optional(),
    untilSha: z.string().min(7).max(64),
    filesChanged: z.number().int().nonnegative(),
    additions: z.number().int().nonnegative(),
    deletions: z.number().int().nonnegative(),
    summary: z.string().optional(),
  }),
  risk: z.object({
    level: releaseRiskLevelSchema,
    reasons: z.array(z.string()),
    prCount: z.number().int().nonnegative(),
    migrationCount: z.number().int().nonnegative(),
    hasBreakingMigrations: z.boolean(),
  }),
  rollbackPlan: z.string().optional(),
  /** REL-505 — Markdown notes from the PR list. */
  releaseNotes: z.string().optional(),
  approval: releaseApprovalSchema.optional(),
  productionDeploy: releaseProductionDeploySchema.optional(),
  productionVerification: releaseProductionVerificationSchema.optional(),
  rollback: releaseRollbackSchema.optional(),
  createdAt: z.string().min(1),
  updatedAt: z.string().min(1),
  /** Live CI deployment probe for this SHA when the provider supports it. */
  deploymentStatus: z
    .discriminatedUnion('available', [
      z.object({
        available: z.literal(true),
        environment: z.string(),
        commitSha: z.string(),
        state: ciCheckStateSchema,
        url: z.string().optional(),
      }),
      z.object({
        available: z.literal(false),
        reason: z.string(),
      }),
    ])
    .optional(),
});
export type ReleaseCandidate = z.infer<typeof releaseCandidateSchema>;

/** Real CI capability report — never a hardcoded mock label. */
export const releaseIntegrationsSchema = z.object({
  provider: z.string().min(1),
  available: z.array(ciCapabilitySchema),
  unavailable: z.array(
    z.object({
      capability: ciCapabilitySchema,
      reason: z.string().min(1),
    }),
  ),
});
export type ReleaseIntegrations = z.infer<typeof releaseIntegrationsSchema>;

export const releasesListResponseSchema = z.object({
  candidates: z.array(releaseCandidateSchema),
  integrations: releaseIntegrationsSchema,
});
export type ReleasesListResponse = z.infer<typeof releasesListResponseSchema>;

export const releaseDetailResponseSchema = z.object({
  candidate: releaseCandidateSchema,
  integrations: releaseIntegrationsSchema,
});
export type ReleaseDetailResponse = z.infer<typeof releaseDetailResponseSchema>;

export const releaseIdParamSchema = z.object({
  id: z.string().min(1).max(128),
});

/** Approve production for the immutable SHA shown in the dialog. */
export const releaseApproveInputSchema = z.object({
  confirmedSha: z.string().min(7).max(64),
  /** Local cockpit defaults to the machine owner when omitted. */
  actorId: z.string().min(1).max(128).optional(),
  environment: z.literal('production').optional(),
});
export type ReleaseApproveInput = z.infer<typeof releaseApproveInputSchema>;

export const releaseApproveResponseSchema = z.object({
  candidate: releaseCandidateSchema,
  outcome: z.enum(['approved', 'replayed']),
  operationId: z.string().min(1),
});
export type ReleaseApproveResponse = z.infer<typeof releaseApproveResponseSchema>;

export const releaseDeployInputSchema = z.object({
  actorId: z.string().min(1).max(128).optional(),
  /** REL-505 — defaults to rebuild_deploy on the server. */
  profile: deployProfileSchema.optional(),
});
export type ReleaseDeployInput = z.infer<typeof releaseDeployInputSchema>;

export const releaseDeployResponseSchema = z.object({
  candidate: releaseCandidateSchema,
  outcome: z.enum(['dispatched', 'replayed']),
  operationId: z.string().min(1),
  buildId: z.string().min(1),
  profile: deployProfileSchema.optional(),
});
export type ReleaseDeployResponse = z.infer<typeof releaseDeployResponseSchema>;

export const releaseRollbackInputSchema = z.object({
  actorId: z.string().min(1).max(128).optional(),
  reason: z.string().max(2_000).optional(),
  /** Explicit target SHA; otherwise previousReleaseSha on the RC. */
  targetSha: z.string().min(7).max(64).optional(),
});
export type ReleaseRollbackInput = z.infer<typeof releaseRollbackInputSchema>;

export const releaseRollbackResponseSchema = z.object({
  candidate: releaseCandidateSchema,
  outcome: z.enum(['rolled_back', 'replayed']),
  operationId: z.string().min(1),
});
export type ReleaseRollbackResponse = z.infer<typeof releaseRollbackResponseSchema>;

/** Mutation failures — `{error, code?}` so the UI can show SHA rejection distinctly. */
export const releaseMutationErrorSchema = z.object({
  error: z.string().min(1),
  code: z.string().optional(),
});
export type ReleaseMutationError = z.infer<typeof releaseMutationErrorSchema>;
