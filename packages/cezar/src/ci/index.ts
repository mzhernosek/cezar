/**
 * CI-401 — CI provider adapter + GitHub Actions mock (FR-501).
 *
 * Read seam (`getBuildStatus` / `getCommitSha` / `evaluateCiChecksReadiness`)
 * is the contract GIT-304 (`git/ci-checks.ts`) aggregates against. Live
 * GitHub transport and staging wiring continue in M3 (CI-402 / REL-*).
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
