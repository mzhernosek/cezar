/**
 * GIT-301 / GIT-302 / GIT-303 / GIT-304 — feature branch naming, safe push,
 * idempotent draft PR, independent AI review, and CI check aggregation.
 *
 * Builds on SEC-701 (`evaluatePush` / `evaluatePrBase`), OPS-801
 * (side-effect ledger) and CI-401 (provider read seam). Draft PRs target the
 * configured integration base. AI review and CI readiness bind to an exact
 * head SHA (FR-401 / FR-402).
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

export {
  FINDING_SEVERITIES,
  FINDING_STATUSES,
  normalizeReviewSha,
  reviewShasMatch,
  isValidRepoRelativePath,
  normalizeFindingPath,
  validateFindingPath,
  validateAiReviewFinding,
  validateAiReviewFindings,
  evaluateReviewIndependence,
  selectReviewerCandidate,
  openBlockingFindings,
  buildAiReviewRecord,
  evaluateAiReviewReadiness,
  invalidateAiReviewOnShaChange,
  type FindingSeverity,
  type FindingStatus,
  type AiReviewFinding,
  type ReviewAgentIdentity,
  type ReviewIndependence,
  type AiReviewRecord,
  type AiReviewReadiness,
  type ValidateFindingResult,
} from './ai-review.ts';

export {
  mergeCiChecksByName,
  aggregateCiChecksForSha,
  evaluateStoredCiAggregation,
  invalidateCiChecksOnShaChange,
  type CiAggregationCode,
  type CiCheckRecord,
  type CiAggregationResult,
  type AggregateCiChecksInput,
} from './ci-checks.ts';
