/**
 * CI-403 — confirmed Woodpecker CI API capability matrix (FR-501 reduced set).
 *
 * Baseline: Woodpecker server OpenAPI as published for v2.7+ (OpenAPI 3.0 in
 * 2.7.0) through the v3.x docs at https://woodpecker-ci.org/api. Live wire-up
 * still goes through the mock-first `WoodpeckerCiProvider`; this module is the
 * documented contract the adapter and smoke tests pin.
 *
 * Sources consulted (2026-11-19):
 * - https://woodpecker-ci.org/api (pipeline list/get, manual trigger, cancel,
 *   restart with `event=deployment` + `deploy_to`)
 * - https://ci.woodpecker-ci.org/swagger/index.html
 * - No first-class build-artifacts download endpoint in that surface — only
 *   pipeline config / logs — so `getArtifacts` stays unavailable.
 */

import type { CiCapability } from './types.ts';

/** Lowest Woodpecker server line whose OpenAPI matches this matrix. */
export const WOODPECKER_API_BASELINE = '2.7+';

/** Docs / swagger revision the matrix was checked against. */
export const WOODPECKER_API_DOCS_REVISION = '3.x';

export const WOODPECKER_PROVIDER_ID = 'woodpecker';

/**
 * FR-501 methods Woodpecker exposes via its REST API.
 * `getDeploymentStatus` is derived from pipelines with `event=deployment`
 * (restart with `deploy_to=<env>`), not a separate deployments resource.
 */
export const WOODPECKER_AVAILABLE_CAPABILITIES = [
  'dispatchBuild',
  'getBuildStatus',
  'getCommitSha',
  'getDeploymentStatus',
  'cancelBuild',
] as const satisfies readonly CiCapability[];

/** Explicit gaps — keep reasons stable for UI / diagnostics. */
export const WOODPECKER_UNAVAILABLE_REASONS: Partial<
  Record<CiCapability, string>
> = {
  getArtifacts:
    `Woodpecker ${WOODPECKER_API_BASELINE} has no build-artifacts API (logs/config only)`,
};

export function isWoodpeckerCapabilityAvailable(cap: CiCapability): boolean {
  return (WOODPECKER_AVAILABLE_CAPABILITIES as readonly string[]).includes(cap);
}
