/**
 * OPS-805 — Gitea / Codeberg forge adapter (`tea`).
 *
 * Same mock/dry-run posture as the GitLab adapter: ForgeDriver seam + offline
 * fixtures; live `tea` CLI transport lands later.
 */

import { createMockForgeDriver, type ForgeRepoRef } from './mock-driver.ts';
import type { ForgeDriver } from './types.ts';

export type GiteaRepoRef = ForgeRepoRef;

const GITEA_PATHS = {
  issue: 'issues',
  pr: 'pulls',
  branch: 'src/branch',
  commit: 'commit',
} as const;

export function createGiteaDriver(
  repoRoot: string,
  repoRef: GiteaRepoRef | null,
  opts?: { forceAvailable?: boolean; forceUnavailableReason?: string },
): ForgeDriver {
  return createMockForgeDriver({
    kind: 'gitea',
    repoRoot,
    repoRef,
    paths: GITEA_PATHS,
    label: 'Gitea',
    cli: 'tea',
    forceAvailable: opts?.forceAvailable,
    forceUnavailableReason: opts?.forceUnavailableReason,
  });
}
