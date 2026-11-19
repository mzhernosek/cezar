/**
 * REL-501 / REL-502 / REL-503 — Release Candidate records, manual production
 * approval (FR-503), and privileged production CI dispatch (FR-504). Creation
 * is gated by CI-402 staging readiness. Approval binds identity, SHA,
 * environment and expiry; staging evidence drift or revoked checks clear the
 * go-ahead. Deploy credentials stay on the controller, never in agent envs.
 */

export {
  RELEASE_CANDIDATE_STATUSES,
  RELEASE_RISK_LEVELS,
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
  DEFAULT_PRODUCTION_WORKFLOW,
  releaseDeployOperationId,
  dispatchProductionRelease,
  type ProductionDispatchBlockCode,
  type DispatchProductionResult,
  type DispatchProductionReleaseInput,
} from './production-dispatch.ts';

export {
  releaseCandidatesPath,
  loadReleaseCandidates,
  getReleaseCandidate,
  saveReleaseCandidate,
  saveReleaseCandidates,
} from './store.ts';
