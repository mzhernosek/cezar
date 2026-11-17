/**
 * SEC-701 — protected branch / ref policy.
 *
 * Hard denylist for production-like refs (spec FR-404 / FR-302): auto-merge and
 * agent push never target `main` / `master` / `production` / `release/*` by
 * default. Integration merges are limited to an allowlist (`dev` / `develop` /
 * configured). Feature pushes are limited to `ai/*` and the upstream `cez/*`
 * worktree prefix.
 *
 * Pure over its inputs — GIT-301+ call these helpers before `git push` / merge.
 */

import { isSafeGitRef } from '../git-refs.ts';

/** Branches that are always protected, even if someone misconfigures the integration target. */
export const DEFAULT_PROTECTED_BRANCHES: readonly string[] = [
  'main',
  'master',
  'production',
  'prod',
];

/** Prefixes that are always protected (trailing slash required). */
export const DEFAULT_PROTECTED_PREFIXES: readonly string[] = ['release/', 'hotfix/'];

/** Opt-in auto-merge may land only on these names unless the project overrides. */
export const DEFAULT_INTEGRATION_BRANCHES: readonly string[] = ['dev', 'develop'];

/** Agent / automation push targets — fork `ai/*` plus upstream worktree `cez/*`. */
export const DEFAULT_FEATURE_BRANCH_PREFIXES: readonly string[] = ['ai/', 'cez/'];

export interface ProtectedRefPolicy {
  protectedBranches?: readonly string[];
  protectedPrefixes?: readonly string[];
  integrationBranches?: readonly string[];
  featureBranchPrefixes?: readonly string[];
}

export type RefDecision =
  | { ok: true }
  | { ok: false; reason: string };

function stripRemote(ref: string): string {
  // `origin/main`, `refs/heads/main`, `refs/remotes/origin/main` → `main`
  let name = ref.trim();
  if (name.startsWith('refs/heads/')) name = name.slice('refs/heads/'.length);
  else if (name.startsWith('refs/remotes/')) {
    const rest = name.slice('refs/remotes/'.length);
    const slash = rest.indexOf('/');
    name = slash >= 0 ? rest.slice(slash + 1) : rest;
  } else {
    const slash = name.indexOf('/');
    // A single `remote/branch` segment — only strip when the remainder is a known shape.
    // Feature branches themselves contain `/` (`ai/foo`), so leave those alone when
    // they already match a feature prefix; for `origin/main` strip the remote.
    if (slash > 0 && !name.includes('/', slash + 1)) {
      const maybeRemote = name.slice(0, slash);
      const branch = name.slice(slash + 1);
      if (maybeRemote && branch && !branch.includes('/')) {
        // Heuristic: short first segment without a feature prefix → remote name.
        if (
          !DEFAULT_FEATURE_BRANCH_PREFIXES.some((p) => name.startsWith(p)) &&
          !name.startsWith('release/') &&
          !name.startsWith('hotfix/')
        ) {
          name = branch;
        }
      }
    }
  }
  return name;
}

function policyLists(policy: ProtectedRefPolicy = {}) {
  return {
    protectedBranches: policy.protectedBranches ?? DEFAULT_PROTECTED_BRANCHES,
    protectedPrefixes: policy.protectedPrefixes ?? DEFAULT_PROTECTED_PREFIXES,
    integrationBranches: policy.integrationBranches ?? DEFAULT_INTEGRATION_BRANCHES,
    featureBranchPrefixes: policy.featureBranchPrefixes ?? DEFAULT_FEATURE_BRANCH_PREFIXES,
  };
}

/** Normalize a ref to a branch name for policy checks; empty / option-like → null. */
export function normalizeBranchRef(ref: string): string | null {
  if (!isSafeGitRef(ref)) return null;
  const name = stripRemote(ref);
  return name.length > 0 ? name : null;
}

/** True when the ref is on the hard protected denylist (production / release lines). */
export function isProtectedRef(ref: string, policy: ProtectedRefPolicy = {}): boolean {
  const name = normalizeBranchRef(ref);
  if (!name) return true; // fail closed on garbage
  const { protectedBranches, protectedPrefixes } = policyLists(policy);
  const lower = name.toLowerCase();
  if (protectedBranches.some((b) => b.toLowerCase() === lower)) return true;
  return protectedPrefixes.some((p) => lower.startsWith(p.toLowerCase()));
}

/** True when auto-merge may target this integration branch (and it is not hard-protected). */
export function isAllowedIntegrationTarget(ref: string, policy: ProtectedRefPolicy = {}): boolean {
  const name = normalizeBranchRef(ref);
  if (!name) return false;
  if (isProtectedRef(name, policy)) return false;
  const { integrationBranches } = policyLists(policy);
  return integrationBranches.some((b) => b.toLowerCase() === name.toLowerCase());
}

/** True when an agent may push this feature branch (prefix allowlist, never protected). */
export function isAllowedFeaturePushTarget(ref: string, policy: ProtectedRefPolicy = {}): boolean {
  const name = normalizeBranchRef(ref);
  if (!name) return false;
  if (isProtectedRef(name, policy)) return false;
  const { featureBranchPrefixes } = policyLists(policy);
  return featureBranchPrefixes.some((p) => name.startsWith(p));
}

/** Gate a push: agents only to feature prefixes; nobody force-pushes protected refs. */
export function evaluatePush(opts: {
  branch: string;
  actor: 'owner' | 'developer' | 'agent';
  force?: boolean;
  policy?: ProtectedRefPolicy;
}): RefDecision {
  const policy = opts.policy ?? {};
  if (!isSafeGitRef(opts.branch)) {
    return { ok: false, reason: 'ref looks like a CLI option or is empty' };
  }
  if (isProtectedRef(opts.branch, policy)) {
    if (opts.force) {
      return { ok: false, reason: `force push to protected ref ${opts.branch} is refused` };
    }
    if (opts.actor === 'agent') {
      return { ok: false, reason: `agent push to protected ref ${opts.branch} is refused` };
    }
    // Humans may push non-force to a protected ref when GitHub branch protection allows it;
    // cezar still refuses agent automation against those names.
    return { ok: true };
  }
  if (opts.actor === 'agent' && !isAllowedFeaturePushTarget(opts.branch, policy)) {
    return {
      ok: false,
      reason: `agent may only push to feature branches (${(policy.featureBranchPrefixes ?? DEFAULT_FEATURE_BRANCH_PREFIXES).join(', ')}*)`,
    };
  }
  if (opts.force && opts.actor === 'agent') {
    return { ok: false, reason: 'agent force push is refused' };
  }
  return { ok: true };
}

/** Gate an opt-in auto-merge: only an allowlisted integration branch, never a hard-protected ref. */
export function evaluateMergeTarget(ref: string, policy: ProtectedRefPolicy = {}): RefDecision {
  if (!isSafeGitRef(ref)) {
    return { ok: false, reason: 'ref looks like a CLI option or is empty' };
  }
  if (isProtectedRef(ref, policy)) {
    return { ok: false, reason: `merge to protected ref ${ref} is refused` };
  }
  if (!isAllowedIntegrationTarget(ref, policy)) {
    return {
      ok: false,
      reason: `merge target must be an integration branch (${(policy.integrationBranches ?? DEFAULT_INTEGRATION_BRANCHES).join(', ')})`,
    };
  }
  return { ok: true };
}

/**
 * Gate a draft-PR base (FR-304 / GIT-302): only an allowlisted integration
 * branch (`dev` / `develop` / configured), never `main` / production lines.
 */
export function evaluatePrBase(ref: string, policy: ProtectedRefPolicy = {}): RefDecision {
  if (!isSafeGitRef(ref)) {
    return { ok: false, reason: 'ref looks like a CLI option or is empty' };
  }
  if (isProtectedRef(ref, policy)) {
    return {
      ok: false,
      reason: `PR base ${ref} is a protected ref; use an integration branch`,
    };
  }
  if (!isAllowedIntegrationTarget(ref, policy)) {
    return {
      ok: false,
      reason: `PR base must be an integration branch (${(policy.integrationBranches ?? DEFAULT_INTEGRATION_BRANCHES).join(', ')})`,
    };
  }
  return { ok: true };
}
