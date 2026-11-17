/**
 * GIT-301 / GIT-302 — feature branch naming, safe push, idempotent draft PR.
 *
 * Builds on SEC-701 (`evaluatePush` / `evaluatePrBase`) and OPS-801
 * (side-effect ledger). Draft PRs target the configured integration base.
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

export {
  draftPrOperationId,
  resolveDraftPrBase,
  classifyOpenHeadPr,
  ensureDraftPr,
  type OpenHeadPr,
  type ClassifiedHeadPr,
  type DraftPrForge,
  type EnsureDraftPrInput,
  type EnsureDraftPrResult,
} from './draft-pr.ts';
