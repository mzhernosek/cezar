/**
 * GIT-301 / GIT-302 / GIT-303 / GIT-304 / GIT-305 / GIT-306 / GIT-307 / GIT-308 —
 * feature branch naming, safe push, idempotent draft PR, independent AI review,
 * CI check aggregation, the bounded auto-fix / re-review loop, opt-in
 * auto-merge to the integration branch, conflict reconciliation / resync with
 * retest, and duplicate-finding resolution with reviewer quality metrics.
 *
 * Builds on SEC-701 (`evaluatePush` / `evaluatePrBase` / `evaluateMergeTarget`),
 * OPS-801 (side-effect ledger) and CI-401 (provider read seam). Draft PRs
 * target the configured integration base. AI review and CI readiness bind to
 * an exact head SHA (FR-401 / FR-402). Auto-fix stays on the same feature
 * branch, re-reviews the new tip, and escalates to `needs_human` at the
 * attempt cap (FR-403). Auto-merge is default OFF and fail-closed (FR-404).
 * Base drift merges into the feature branch without force push; critical-path
 * conflicts escalate to a human and a new tip must be re-verified (FR-305).
 * Re-analysis collapses duplicate findings and never hides a new blocker.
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
  type ReviewerQualitySnapshot,
  type AiReviewRecord,
  type AiReviewReadiness,
  type ValidateFindingResult,
} from './ai-review.ts';

export {
  findingFingerprint,
  dedupeFindingsWithinPass,
  resolveReReviewFindings,
  emptyResolutionMetrics,
  findingSeverityRank,
  qualitySnapshotFromMetrics,
  buildResolvedAiReviewRecord,
  type FindingResolutionMetrics,
  type ResolveReReviewFindingsResult,
} from './finding-resolution.ts';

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

export {
  DEFAULT_AUTO_FIX_MAX_ATTEMPTS,
  createAutoFixLoop,
  serializeAutoFixLoopState,
  parseAutoFixLoopState,
  assertSameFeatureBranch,
  attemptsRemaining,
  evaluateAutoFixDecision,
  beginAutoFixAttempt,
  completeAutoFixPush,
  applyReReviewResult,
  type AutoFixTrigger,
  type AutoFixLoopStatus,
  type AutoFixAttempt,
  type AutoFixLoopState,
  type AutoFixDecision,
} from './auto-fix-loop.ts';

export {
  DEFAULT_AUTO_MERGE_ENABLED,
  resolveAutoMergePolicy,
  isAutoMergeEnabled,
  mergeIntegrationOperationId,
  evaluateAutoMergeGate,
  attemptAutoMerge,
  type AutoMergePolicy,
  type AutoMergeRunStatus,
  type AutoMergeApproval,
  type AutoMergeBlockCode,
  type AutoMergeGateResult,
  type AutoMergeForge,
  type AttemptAutoMergeInput,
  type AttemptAutoMergeResult,
} from './auto-merge.ts';

export {
  isCriticalPathConflict,
  classifyConflictFiles,
  conflictResyncOperationId,
  evaluateConflictResync,
  attemptConflictResync,
  type ConflictResyncPhase,
  type ConflictResyncBlockCode,
  type AttemptConflictResyncInput,
  type AttemptConflictResyncResult,
} from './conflict-resync.ts';
