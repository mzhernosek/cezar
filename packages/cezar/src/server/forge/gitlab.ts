/**
 * OPS-805 — GitLab forge adapter (`glab`).
 *
 * Mock/dry-run first: implements the ForgeDriver seam so resolveForge and the
 * shared contract smoke treat GitLab like GitHub. Live `glab` transport is a
 * follow-up; until then CEZ_DRY_RUN (or test `forceAvailable`) answers offline.
 */

import { createMockForgeDriver, type ForgeRepoRef } from './mock-driver.ts';
import type { ForgeDriver } from './types.ts';

export type GitlabRepoRef = ForgeRepoRef;

const GITLAB_PATHS = {
  issue: '-/issues',
  pr: '-/merge_requests',
  branch: '-/tree',
  commit: '-/commit',
} as const;

export function createGitlabDriver(
  repoRoot: string,
  repoRef: GitlabRepoRef | null,
  opts?: { forceAvailable?: boolean; forceUnavailableReason?: string },
): ForgeDriver {
  return createMockForgeDriver({
    kind: 'gitlab',
    repoRoot,
    repoRef,
    paths: GITLAB_PATHS,
    label: 'GitLab',
    cli: 'glab',
    forceAvailable: opts?.forceAvailable,
    forceUnavailableReason: opts?.forceUnavailableReason,
  });
}
