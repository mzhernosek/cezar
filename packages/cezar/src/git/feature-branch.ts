/**
 * GIT-301 — feature branch naming and idempotent resolve (FR-302).
 *
 * Template `ai/{taskId}-{slug}` (prefix allowlisted by SEC-701). Same task id
 * always yields the same primary name; an already-present local or remote
 * branch is reused rather than force-renamed. Path-prefix collisions get a
 * short stable suffix — never a force overwrite of someone else's ref.
 */

import { execFile } from 'node:child_process';
import { isSafeGitRef } from '../git-refs.ts';
import { resolveTaskRemotes } from '../git-remotes.ts';
import {
  DEFAULT_FEATURE_BRANCH_PREFIXES,
  isAllowedFeaturePushTarget,
  type ProtectedRefPolicy,
} from '../security/protected-refs.ts';

export const DEFAULT_FEATURE_BRANCH_PREFIX = DEFAULT_FEATURE_BRANCH_PREFIXES[0] ?? 'ai/';

/** Max slug length so `ai/{taskId}-{slug}` stays comfortably under git's ref limit. */
const SLUG_MAX = 48;
const TASK_ID_MAX = 64;

interface GitResult {
  ok: boolean;
  stdout: string;
  stderr: string;
}

function git(cwd: string, args: string[]): Promise<GitResult> {
  return new Promise((resolve) => {
    execFile('git', args, { cwd, maxBuffer: 4 * 1024 * 1024, encoding: 'utf8' }, (err, stdout, stderr) =>
      resolve({ ok: !err, stdout: stdout ?? '', stderr: stderr ?? '' }),
    );
  });
}

/** Kebab segment safe for a git branch path component. */
export function slugifyBranchSegment(raw: string, max = SLUG_MAX): string {
  return raw
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, max)
    .replace(/-+$/g, '');
}

export interface FeatureBranchNameInput {
  taskId: string;
  /** Optional human title / short label; omitted → `ai/{taskId}`. */
  slug?: string;
  /** Defaults to `ai/`. Must stay on the feature-prefix allowlist. */
  prefix?: string;
  policy?: ProtectedRefPolicy;
}

/**
 * Deterministic feature branch name for a task. Returns null when the inputs
 * cannot form an allowlisted, option-safe ref.
 */
export function featureBranchName(input: FeatureBranchNameInput): string | null {
  const prefix = input.prefix ?? DEFAULT_FEATURE_BRANCH_PREFIX;
  if (!prefix.endsWith('/')) return null;
  const task = slugifyBranchSegment(input.taskId, TASK_ID_MAX);
  if (!task) return null;
  const slug = input.slug ? slugifyBranchSegment(input.slug) : '';
  const name = slug ? `${prefix}${task}-${slug}` : `${prefix}${task}`;
  if (!isSafeGitRef(name)) return null;
  if (!isAllowedFeaturePushTarget(name, input.policy)) return null;
  return name;
}

export interface ResolveFeatureBranchInput extends FeatureBranchNameInput {
  repoRoot: string;
  /**
   * Stable disambiguator when a path-prefix collision blocks the primary name
   * (another ref owns a parent path). Prefer the run id; falls back to taskId.
   */
  collisionKey?: string;
}

export type ResolveFeatureBranchResult =
  | {
      ok: true;
      branch: string;
      /** True when local or remote already held this exact name (idempotent reuse). */
      reused: boolean;
      localExists: boolean;
      remoteExists: boolean;
      /** Primary name before any collision suffix. */
      primary: string;
    }
  | { ok: false; reason: string };

async function refExists(repoRoot: string, ref: string): Promise<boolean> {
  const res = await git(repoRoot, ['show-ref', '--verify', '--quiet', ref]);
  return res.ok;
}

async function branchExistsLocal(repoRoot: string, name: string): Promise<boolean> {
  return refExists(repoRoot, `refs/heads/${name}`);
}

async function branchExistsOnRemote(
  repoRoot: string,
  remote: string | null,
  name: string,
): Promise<boolean> {
  if (!remote) return false;
  return refExists(repoRoot, `refs/remotes/${remote}/${name}`);
}

/** Path-prefix / nested-ref collision — same rule as `uniqueBranchName`. */
async function pathBlocked(
  repoRoot: string,
  remote: string | null,
  name: string,
): Promise<boolean> {
  const parts = name.split('/');
  for (let i = 1; i < parts.length; i++) {
    const parent = parts.slice(0, i).join('/');
    if (await branchExistsLocal(repoRoot, parent)) return true;
    if (await branchExistsOnRemote(repoRoot, remote, parent)) return true;
  }
  const nestedLocal = await git(repoRoot, [
    'for-each-ref',
    '--count=1',
    '--format=%(refname)',
    `refs/heads/${name}/`,
  ]);
  if (nestedLocal.ok && nestedLocal.stdout.trim() !== '') return true;
  if (remote) {
    const nestedRemote = await git(repoRoot, [
      'for-each-ref',
      '--count=1',
      '--format=%(refname)',
      `refs/remotes/${remote}/${name}/`,
    ]);
    if (nestedRemote.ok && nestedRemote.stdout.trim() !== '') return true;
  }
  return false;
}

/**
 * Resolve the feature branch name for a task against a real repo: reuse an
 * existing local/remote ref of the primary name; only invent a collision
 * suffix when a *different* path blocks creating it.
 */
export async function resolveFeatureBranch(
  input: ResolveFeatureBranchInput,
): Promise<ResolveFeatureBranchResult> {
  const primary = featureBranchName(input);
  if (!primary) {
    return { ok: false, reason: 'cannot form an allowlisted feature branch name from taskId/slug' };
  }
  const wellFormed = await git(input.repoRoot, ['check-ref-format', '--branch', primary]);
  if (!wellFormed.ok) {
    return { ok: false, reason: `git rejects branch name: ${primary}` };
  }

  const remotes = await resolveTaskRemotes((args) => git(input.repoRoot, args));
  const pushRemote = remotes.push;

  const localExists = await branchExistsLocal(input.repoRoot, primary);
  const remoteExists = await branchExistsOnRemote(input.repoRoot, pushRemote, primary);
  if (localExists || remoteExists) {
    return {
      ok: true,
      branch: primary,
      reused: true,
      localExists,
      remoteExists,
      primary,
    };
  }

  if (!(await pathBlocked(input.repoRoot, pushRemote, primary))) {
    return {
      ok: true,
      branch: primary,
      reused: false,
      localExists: false,
      remoteExists: false,
      primary,
    };
  }

  const key = slugifyBranchSegment(input.collisionKey ?? input.taskId, 8) || 'x';
  const suffixed = `${primary}-${key}`;
  if (!isSafeGitRef(suffixed) || !isAllowedFeaturePushTarget(suffixed, input.policy)) {
    return { ok: false, reason: `path collision blocks ${primary}; collision suffix is not allowlisted` };
  }
  if (await pathBlocked(input.repoRoot, pushRemote, suffixed)) {
    return { ok: false, reason: `path collision blocks both ${primary} and ${suffixed}` };
  }
  const suffixLocal = await branchExistsLocal(input.repoRoot, suffixed);
  const suffixRemote = await branchExistsOnRemote(input.repoRoot, pushRemote, suffixed);
  return {
    ok: true,
    branch: suffixed,
    reused: suffixLocal || suffixRemote,
    localExists: suffixLocal,
    remoteExists: suffixRemote,
    primary,
  };
}

/**
 * Stable ledger / audit key for one feature push of a concrete SHA.
 * Same task + branch + tip → same id across restart (OPS-801).
 */
export function pushFeatureOperationId(parts: {
  projectId?: string;
  taskId: string;
  branch: string;
  headSha: string;
}): string {
  const project = parts.projectId?.trim() || 'default';
  const sha = parts.headSha.trim().toLowerCase();
  return `push_feature:${project}:${parts.taskId}:${parts.branch}:${sha}`;
}
