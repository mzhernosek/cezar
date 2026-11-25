/**
 * OPS-805 — shared mock/dry-run ForgeDriver for GitLab and Gitea.
 *
 * Live CLI transport (`glab` / `tea`) is a follow-up; until then the driver
 * answers the ForgeDriver contract offline so resolveForge, health and the
 * shared contract smoke stay provider-agnostic without inventing network I/O.
 */

import type {
  DraftPrInput,
  DraftPrOutcome,
  ForgeAvailability,
  ForgeDriver,
  ForgeItem,
  ForgeKind,
  ForgeListOptions,
  ForgePrStatus,
  ForgeRefKind,
  ForgeSearchData,
} from './types.ts';

export interface ForgeRepoRef {
  host: string;
  owner: string;
  repo: string;
}

export interface MockForgePaths {
  /** Path segment for issues in web URLs (`-/issues` on GitLab, `issues` on Gitea). */
  issue: string;
  /** Path segment for merge requests / PRs. */
  pr: string;
  /** Path segment for branches. */
  branch: string;
  /** Path segment for commits. */
  commit: string;
}

export interface MockForgeOptions {
  kind: Exclude<ForgeKind, 'github'>;
  repoRoot: string;
  repoRef: ForgeRepoRef | null;
  paths: MockForgePaths;
  /** Human name in unavailable reasons (`GitLab` / `Gitea`). */
  label: string;
  /** Host CLI name (`glab` / `tea`). */
  cli: 'glab' | 'tea';
  /**
   * When true (tests), treat the forge as reachable without CEZ_DRY_RUN.
   * Production callers leave this unset — availability then follows dry-run
   * or an explicit `forceUnavailable` reason.
   */
  forceAvailable?: boolean;
  forceUnavailableReason?: string;
}

function fixtureItems(kind: 'issue' | 'pr', ref: ForgeRepoRef, paths: MockForgePaths): ForgeItem[] {
  const n = kind === 'issue' ? 11 : 22;
  const path = kind === 'issue' ? paths.issue : paths.pr;
  return [
    {
      kind,
      number: n,
      title: kind === 'issue' ? 'Mock forge issue' : 'Mock forge merge request',
      author: 'cezar-mock',
      createdAt: '2026-01-15T12:00:00.000Z',
      labels: ['ops-805'],
      body: `Offline ${kind} fixture for contract smoke.`,
      url: `https://${ref.host}/${ref.owner}/${ref.repo}/${path}/${n}`,
      comments: 0,
      ...(kind === 'pr' ? { isDraft: true } : {}),
    },
  ];
}

/**
 * Build a ForgeDriver that satisfies the required seam offline.
 * Optional merge/diff capabilities stay omitted — callers degrade as with any
 * reduced forge.
 */
export function createMockForgeDriver(opts: MockForgeOptions): ForgeDriver {
  let cached: ForgeAvailability | null = null;

  const resolveAvailability = (): ForgeAvailability => {
    if (opts.forceUnavailableReason) {
      return { available: false, reason: opts.forceUnavailableReason };
    }
    if (opts.forceAvailable || process.env.CEZ_DRY_RUN === '1') {
      return { available: true };
    }
    return {
      available: false,
      reason: `${opts.label} CLI (${opts.cli}) is not configured for live use — set CEZ_DRY_RUN=1 for offline fixtures, or install and authenticate \`${opts.cli}\``,
    };
  };

  const requireRef = (): ForgeRepoRef | null => opts.repoRef;

  return {
    kind: opts.kind,

    detect: async () => {
      cached = resolveAvailability();
      return cached;
    },
    detectCached: () => cached ?? (cached = resolveAvailability()),

    listIssues: async (_opts?: ForgeListOptions) => {
      const avail = resolveAvailability();
      if (!avail.available) return [];
      const ref = requireRef();
      return ref ? fixtureItems('issue', ref, opts.paths) : [];
    },

    listPRs: async (_opts?: ForgeListOptions) => {
      const avail = resolveAvailability();
      if (!avail.available) return [];
      const ref = requireRef();
      return ref ? fixtureItems('pr', ref, opts.paths) : [];
    },

    searchItems: async (kind, query, searchOpts): Promise<ForgeSearchData> => {
      const avail = resolveAvailability();
      if (!avail.available) {
        return { available: false, reason: avail.reason ?? `${opts.label} unavailable`, items: [] };
      }
      const ref = requireRef();
      if (!ref) return { available: false, reason: 'No remote', items: [] };
      const items = fixtureItems(kind, ref, opts.paths).filter((item) =>
        `${item.number} ${item.title} ${item.body ?? ''}`.toLowerCase().includes(query.toLowerCase()),
      );
      const limit = searchOpts?.limit ?? 30;
      return { available: true, items: items.slice(0, limit) };
    },

    createPR: async (_input: DraftPrInput): Promise<DraftPrOutcome> => {
      const avail = resolveAvailability();
      if (!avail.available) {
        return { ok: false, error: avail.reason ?? `${opts.label} unavailable` };
      }
      const ref = requireRef();
      if (!ref) return { ok: false, error: 'No remote' };
      const url = `https://${ref.host}/${ref.owner}/${ref.repo}/${opts.paths.pr}/1`;
      return {
        ok: true,
        url,
        dryRun: process.env.CEZ_DRY_RUN === '1' || !!opts.forceAvailable,
        updated: false,
      };
    },

    prStatus: async (_branch: string): Promise<ForgePrStatus | null> => {
      const avail = resolveAvailability();
      if (!avail.available) return null;
      const ref = requireRef();
      if (!ref) return null;
      return {
        number: 1,
        url: `https://${ref.host}/${ref.owner}/${ref.repo}/${opts.paths.pr}/1`,
        state: 'open',
        isDraft: true,
        checks: null,
      };
    },

    viewUrl: (kind: ForgeRefKind, ref: string | number): string | null => {
      const repo = requireRef();
      if (!repo) return null;
      const base = `https://${repo.host}/${repo.owner}/${repo.repo}`;
      const path = String(ref).split('/').map(encodeURIComponent).join('/');
      switch (kind) {
        case 'repo':
          return base;
        case 'issue':
          return `${base}/${opts.paths.issue}/${path}`;
        case 'pr':
          return `${base}/${opts.paths.pr}/${path}`;
        case 'branch':
          return `${base}/${opts.paths.branch}/${path}`;
        case 'commit':
          return `${base}/${opts.paths.commit}/${path}`;
      }
    },
  };
}
