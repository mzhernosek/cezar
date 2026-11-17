/**
 * GIT-301 — feature branch naming / idempotency and safe push.
 *
 * Builds on SEC-701 (`evaluatePush`) and OPS-801 (side-effect ledger).
 * GIT-302+ open draft PRs against branches resolved and pushed here.
 */

export {
  DEFAULT_FEATURE_BRANCH_PREFIX,
  slugifyBranchSegment,
  featureBranchName,
  resolveFeatureBranch,
  pushFeatureOperationId,
  type FeatureBranchNameInput,
  type ResolveFeatureBranchInput,
  type ResolveFeatureBranchResult,
} from './feature-branch.ts';

export {
  pushArgvContainsForce,
  buildSafePushArgv,
  safePushFeature,
  type SafePushFeatureInput,
  type SafePushFeatureResult,
} from './safe-push.ts';
