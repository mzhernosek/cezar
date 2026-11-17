/**
 * CI-401 — `CiProvider` seam (FR-501).
 *
 * Optional methods mirror documented reduced capabilities: a Woodpecker
 * (CI-403) or stub provider omits them and lists them under `unavailable`.
 * GIT-304 only needs the read half (`getBuildStatus` / `getCommitSha`).
 */

import type {
  CiArtifactsResult,
  CiBuildStatus,
  CiCancelResult,
  CiCapabilityReport,
  CiCommitShaResult,
  CiDeploymentStatus,
  DispatchBuildInput,
  DispatchBuildResult,
} from './types.ts';

export interface GetBuildStatusInput {
  /** Prefer build id when known; otherwise filter by commit SHA. */
  buildId?: string;
  commitSha: string;
}

export interface GetCommitShaInput {
  buildId: string;
}

export interface GetArtifactsInput {
  buildId: string;
}

export interface GetDeploymentStatusInput {
  environment: string;
  commitSha: string;
}

export interface CancelBuildInput {
  buildId: string;
}

/**
 * Provider contract. Implementations MUST answer `capabilities()` even when
 * every write method is missing, so the cockpit can render gaps.
 */
export interface CiProvider {
  readonly id: string;
  capabilities(): CiCapabilityReport;
  getBuildStatus(input: GetBuildStatusInput): Promise<CiBuildStatus>;
  getCommitSha(input: GetCommitShaInput): Promise<CiCommitShaResult>;
  dispatchBuild?(input: DispatchBuildInput): Promise<DispatchBuildResult>;
  getArtifacts?(input: GetArtifactsInput): Promise<CiArtifactsResult>;
  getDeploymentStatus?(input: GetDeploymentStatusInput): Promise<CiDeploymentStatus>;
  cancelBuild?(input: CancelBuildInput): Promise<CiCancelResult>;
}

/** Refuse a method the capability report marked unavailable. */
export function unavailableResult(
  report: CiCapabilityReport,
  capability: import('./types.ts').CiCapability,
): { available: false; reason: string } {
  const row = report.unavailable.find((u) => u.capability === capability);
  return {
    available: false,
    reason: row?.reason ?? `${report.provider} does not support ${capability}`,
  };
}
