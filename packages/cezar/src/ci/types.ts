/**
 * CI-401 — CI provider contract (FR-501) shared with GIT-304's check aggregation.
 *
 * Read methods (`getBuildStatus`, `getCommitSha`) are the seam GIT-304 uses.
 * Write/dispatch methods exist on the same interface so a reduced-capability
 * provider can declare them unavailable instead of inventing a second shape.
 */

/** Closed set of CI endpoint capabilities from FR-501. */
export const CI_CAPABILITIES = [
  'dispatchBuild',
  'getBuildStatus',
  'getArtifacts',
  'getCommitSha',
  'getDeploymentStatus',
  'cancelBuild',
] as const;
export type CiCapability = (typeof CI_CAPABILITIES)[number];

/** Check/build lifecycle states normalized across providers. */
export const CI_CHECK_STATES = [
  'queued',
  'in_progress',
  'success',
  'failure',
  'cancelled',
  'skipped',
  'neutral',
  'unknown',
] as const;
export type CiCheckState = (typeof CI_CHECK_STATES)[number];

/** One named check bound to an exact commit SHA. */
export interface CiCheck {
  name: string;
  state: CiCheckState;
  /** Full or abbreviated commit SHA the check ran against. */
  commitSha: string;
  detailsUrl?: string;
  startedAt?: string;
  completedAt?: string;
}

export interface CiUnavailableCapability {
  capability: CiCapability;
  reason: string;
}

/** Documented capability set — unavailable entries stay visible, never silent. */
export interface CiCapabilityReport {
  provider: string;
  available: readonly CiCapability[];
  unavailable: readonly CiUnavailableCapability[];
}

export type CiBuildStatus =
  | {
      available: true;
      buildId: string;
      commitSha: string;
      state: CiCheckState;
      checks: CiCheck[];
    }
  | { available: false; reason: string };

export type CiCommitShaResult =
  | { available: true; buildId: string; commitSha: string }
  | { available: false; reason: string };

export type CiArtifactsResult =
  | { available: true; buildId: string; artifacts: readonly { name: string; url?: string }[] }
  | { available: false; reason: string };

export type CiDeploymentStatus =
  | {
      available: true;
      environment: string;
      commitSha: string;
      state: CiCheckState;
      url?: string;
    }
  | { available: false; reason: string };

export type CiCancelResult =
  | { available: true; buildId: string; cancelled: boolean }
  | { available: false; reason: string };

export interface DispatchBuildInput {
  /** Exact commit SHA the build must target. */
  commitSha: string;
  workflow?: string;
  ref?: string;
  /** Stable idempotency key — same key must not spawn a second build. */
  operationId: string;
  actor: string;
  projectId?: string;
  taskId?: string;
  inputs?: Record<string, string>;
}

export type DispatchBuildResult =
  | {
      status: 'dispatched' | 'replay';
      buildId: string;
      commitSha: string;
      operationId: string;
    }
  | {
      status: 'rejected';
      reason: string;
      /** Closed reason tags for UI / GIT-304. */
      code:
        | 'capability_unavailable'
        | 'bound_exceeded'
        | 'invalid_sha'
        | 'token_revoked'
        | 'rejected';
    };

/** Inputs for the GIT-304 readiness evaluation over a read snapshot. */
export interface CiReadinessInput {
  expectedSha: string;
  checks: readonly CiCheck[];
  /** When set, every name must appear with a non-blocking state. */
  requiredNames?: readonly string[];
  /** Provider reported auth failure / revoked credential. */
  tokenRevoked?: boolean;
}

export type CiReadiness =
  | { ready: true; headSha: string; checks: CiCheck[] }
  | {
      ready: false;
      reason: string;
      code: 'wrong_sha' | 'missing' | 'skipped' | 'failed' | 'pending' | 'token_revoked' | 'empty';
      headSha?: string;
      checks?: CiCheck[];
    };
