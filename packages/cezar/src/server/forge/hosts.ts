/**
 * OPS-805 — which remote hosts belong to which forge kind.
 *
 * Zero-config: only well-known public hosts (plus GitHub Enterprise via
 * `github-hosts.ts`). Self-hosted GitLab/Gitea stay unclassified until an
 * explicit allowlist lands — never guess from a hostname substring.
 */

import { isGithubHost } from '../../github-hosts.ts';
import type { ForgeKind } from './types.ts';

const GITLAB_HOSTS = new Set(['gitlab.com']);
const GITEA_HOSTS = new Set(['gitea.com', 'codeberg.org']);

/** Remote host → forge kind, or null when the host is not a known forge. */
export function forgeKindOfHost(host: string): ForgeKind | null {
  const normalized = host.toLowerCase();
  if (isGithubHost(normalized)) return 'github';
  if (GITLAB_HOSTS.has(normalized)) return 'gitlab';
  if (GITEA_HOSTS.has(normalized)) return 'gitea';
  return null;
}

/** CLI the host health probe names for each forge kind. */
export const FORGE_CLI_NAME: Record<ForgeKind, 'gh' | 'glab' | 'tea'> = {
  github: 'gh',
  gitlab: 'glab',
  gitea: 'tea',
};
