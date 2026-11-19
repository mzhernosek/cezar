/**
 * REL-501..505 — Release Candidate records, manual production approval
 * (FR-503), privileged production CI dispatch, post-deploy verification and
 * rollback records (FR-504), fast/rebuild deploy profiles and release notes
 * (FR-505). Creation is gated by CI-402 staging readiness. Approval binds
 * identity, SHA, environment and expiry; staging evidence drift or revoked
 * checks clear the go-ahead. Deploy credentials stay on the controller, never
 * in agent envs.
 */

export {
  RELEASE_CANDIDATE_STATUSES,
  RELEASE_RISK_LEVELS,
  RELEASE_VERIFICATION_STATES,
  fingerprintStagingEvidence,
  buildReleaseRiskReport,
  createReleaseCandidate,
  updateReleaseCandidateStagingEvidence,
  type ReleaseCandidateStatus,
  type ReleaseRiskLevel,
  type ReleaseRefs,
  type ReleasePrEntry,
  type ReleasePrDiff,
  type ReleaseRiskReport,
  type ReleaseApproval,
  type ReleaseProductionDeploy,
  type ReleaseVerificationState,
  type ReleaseProductionVerification,
  type ReleaseRollbackRecord,
  type ReleaseCandidate,
  type CreateReleaseCandidateResult,
  type CreateReleaseCandidateInput,
} from './release-candidate.ts';

export {
  DEFAULT_RELEASE_APPROVAL_TTL_MS,
  releaseApproveOperationId,
  evaluateApprovalChecks,
  evaluateReleaseApprovalValidity,
  approveReleaseCandidate,
  attachReleaseApproval,
  type ReleaseApproveBlockCode,
  type ReleaseApprovalInvalidCode,
  type ApproveReleaseResult,
  type ReleaseApprovalValidity,
  type ApproveReleaseCandidateInput,
} from './release-approval.ts';

export {
  DEPLOY_PROFILES,
  DEFAULT_DEPLOY_PROFILE,
  DEFAULT_PRODUCTION_WORKFLOW,
  isDeployProfile,
  resolveDeployProfile,
  listDeployProfiles,
  type DeployProfile,
  type DeployProfileConfig,
} from './deploy-profiles.ts';

export {
  buildReleaseNotes,
  buildReleaseNotesForCandidate,
  type ReleaseNotesInput,
} from './release-notes.ts';

export {
  releaseDeployOperationId,
  dispatchProductionRelease,
  type ProductionDispatchBlockCode,
  type DispatchProductionResult,
  type DispatchProductionReleaseInput,
} from './production-dispatch.ts';

export {
  DEFAULT_PRODUCTION_VERIFY_TIMEOUT_MS,
  DEFAULT_PRODUCTION_ROLLBACK_WORKFLOW,
  releaseRollbackOperationId,
  verifyProductionRelease,
  rollbackProductionRelease,
  type ProductionVerifyBlockCode,
  type ProductionVerifyOutcome,
  type VerifyProductionResult,
  type VerifyProductionReleaseInput,
  type ProductionRollbackBlockCode,
  type RollbackProductionResult,
  type RollbackProductionReleaseInput,
} from './production-verification.ts';

export {
  releaseCandidatesPath,
  loadReleaseCandidates,
  getReleaseCandidate,
  saveReleaseCandidate,
  saveReleaseCandidates,
} from './store.ts';
