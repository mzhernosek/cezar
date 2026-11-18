/**
 * REL-501 — Release Candidate records (FR-503 half: immutable SHA snapshot).
 *
 * Creation is gated by CI-402 staging readiness. Approval identity / expiry
 * land in REL-502; this package already clears approval when staging evidence
 * changes so a drifted environment cannot keep a stale production go-ahead.
 */

export {
  RELEASE_CANDIDATE_STATUSES,
  RELEASE_RISK_LEVELS,
  fingerprintStagingEvidence,
  buildReleaseRiskReport,
  createReleaseCandidate,
  attachReleaseApproval,
  updateReleaseCandidateStagingEvidence,
  evaluateReleaseApprovalValidity,
  type ReleaseCandidateStatus,
  type ReleaseRiskLevel,
  type ReleaseRefs,
  type ReleasePrEntry,
  type ReleasePrDiff,
  type ReleaseRiskReport,
  type ReleaseApproval,
  type ReleaseCandidate,
  type CreateReleaseCandidateResult,
  type CreateReleaseCandidateInput,
  type ReleaseApprovalValidity,
} from './release-candidate.ts';

export {
  releaseCandidatesPath,
  loadReleaseCandidates,
  getReleaseCandidate,
  saveReleaseCandidate,
  saveReleaseCandidates,
} from './store.ts';
