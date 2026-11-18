/**
 * CI-401 / CI-402 — CI provider adapter, GitHub Actions mock (FR-501), and
 * staging deployment tracking with smoke/E2E evidence (FR-502).
 *
 * Read seam (`getBuildStatus` / `getCommitSha` / `evaluateCiChecksReadiness`)
 * is the contract GIT-304 (`git/ci-checks.ts`) aggregates against. Staging
 * evidence gates Release Candidates (REL-501); deploy dispatch is ledger- and
 * webhook-idempotent so a replay never starts a second run.
 */

export {
  CI_CAPABILITIES,
  CI_CHECK_STATES,
  type CiCapability,
  type CiCheckState,
  type CiCheck,
  type CiUnavailableCapability,
  type CiCapabilityReport,
  type CiBuildStatus,
  type CiCommitShaResult,
  type CiArtifactsResult,
  type CiDeploymentStatus,
  type CiCancelResult,
  type DispatchBuildInput,
  type DispatchBuildResult,
  type CiReadinessInput,
  type CiReadiness,
} from './types.ts';

export {
  isCiCapability,
  reportCapabilities,
  formatCapabilityDisplay,
  hasCapabilities,
} from './capabilities.ts';

export {
  normalizeCiSha,
  ciShasMatch,
  evaluateCiChecksReadiness,
  rollupCiCheckState,
} from './read-checks.ts';

export {
  unavailableResult,
  type CiProvider,
  type GetBuildStatusInput,
  type GetCommitShaInput,
  type GetArtifactsInput,
  type GetDeploymentStatusInput,
  type CancelBuildInput,
} from './provider.ts';

export {
  parseHubSignature256,
  signCiWebhookBody,
  verifyCiWebhookSignature,
  CiWebhookReplayGuard,
  type CiWebhookVerifyInput,
  type CiWebhookVerifyResult,
  type CiWebhookDedupeOptions,
  type CiWebhookAdmitResult,
} from './webhook.ts';

export {
  GITHUB_ACTIONS_PROVIDER_ID,
  DEFAULT_CI_DISPATCH_BOUND,
  GithubActionsCiProvider,
  createGithubActionsCiProvider,
  type MockBuildRecord,
  type MockDeploymentRecord,
  type GithubActionsProviderOptions,
} from './github-actions.ts';

export {
  DEFAULT_STAGING_REQUIRED_SUITES,
  STAGING_SUITE_STATES,
  evaluateStagingReadiness,
  stagingDeployOperationId,
  buildStagingEvidence,
  attemptStagingDeploy,
  handleStagingDeployWebhook,
  type StagingSuiteState,
  type StagingSuiteEvidence,
  type StagingMigrationEvidence,
  type StagingEvidence,
  type StagingReadinessCode,
  type StagingReadiness,
  type EvaluateStagingReadinessInput,
  type AttemptStagingDeployInput,
  type AttemptStagingDeployResult,
  type StagingDeployWebhookInput,
  type StagingDeployWebhookResult,
} from './staging.ts';
