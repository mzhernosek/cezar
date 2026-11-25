import { parseRemote } from '../../git-remotes.ts';
import type { RepoInfo } from '../git.ts';
import { createGithubDriver } from './github.ts';
import { createGitlabDriver } from './gitlab.ts';
import { createGiteaDriver } from './gitea.ts';
import { forgeKindOfHost } from './hosts.ts';
import type { ForgeDriver, ForgeKind } from './types.ts';

/**
 * Forge resolution (cockpit-ui redesign spec §"Forge-driver seam"): map the
 * repo's origin remote to a driver — github.com / GHE → GitHub, gitlab.com →
 * GitLab, gitea.com / codeberg.org → Gitea, anything else → null. The health
 * route serializes the result as `forge: {kind, available, reason?} | null`; a
 * null forge means plain-git features only (diffs, commit, push, branches).
 */

export { parseRemote, type ParsedRemote } from '../../git-remotes.ts';
export { forgeKindOfHost, FORGE_CLI_NAME } from './hosts.ts';

/**
 * Which forge a remote URL belongs to, without building a driver (#698): the
 * registry's per-project probe classifies each root from its remote alone —
 * plain string parsing, no CLI shell-out — so the sidebar can gate each
 * project's forge tab on the project's own remote.
 */
export function forgeKindOfRemote(remote: string | undefined): ForgeKind | null {
  const parsed = remote ? parseRemote(remote) : null;
  return parsed ? forgeKindOfHost(parsed.host) : null;
}

/**
 * A remote's web root — `https://github.com/owner/repo` — or null for anything not on a known
 * forge host.
 *
 * Built from the PARSED remote, never by string-editing the raw one, and that is the point: a
 * remote may carry credentials (`https://user:token@github.com/o/r.git`), and this is a value the
 * cockpit renders and links to. Rebuilding it from `{host, owner, repo}` leaves nothing to leak.
 */
export function forgeWebRoot(remote: string | undefined): string | null {
  const parsed = remote ? parseRemote(remote) : null;
  if (!parsed || !forgeKindOfHost(parsed.host)) return null;
  return `https://${parsed.host}/${parsed.owner}/${parsed.repo}`;
}

/** Remote host → driver | null. */
export function resolveForge(repoInfo: RepoInfo | null): ForgeDriver | null {
  if (!repoInfo?.remote) return null;
  const parsed = parseRemote(repoInfo.remote);
  if (!parsed) return null;
  const kind = forgeKindOfHost(parsed.host);
  const ref = { host: parsed.host, owner: parsed.owner, repo: parsed.repo };
  if (kind === 'github') return createGithubDriver(repoInfo.root, ref);
  if (kind === 'gitlab') return createGitlabDriver(repoInfo.root, ref);
  if (kind === 'gitea') return createGiteaDriver(repoInfo.root, ref);
  return null;
}

export type { ForgeDriver, ForgeAvailability, ForgeItem, ForgeKind, ForgePrStatus, ForgeRefKind } from './types.ts';
