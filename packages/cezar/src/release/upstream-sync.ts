/**
 * FORK-006 — safe upstream sync for the public fork.
 *
 * Automates the UPSTREAM.md procedure: dedicated trial branch, history-preserving
 * `git merge --no-ff`, stop on conflict for a human, and refuse promote into the
 * fork integration branch until verification has passed. Never force-pushes,
 * never squash/rebases upstream, never auto-merges without an explicit tests gate.
 */

import { execFileSync } from 'node:child_process';

export const DEFAULT_INTEGRATION_BRANCH = 'develop';
export const DEFAULT_UPSTREAM_REMOTE = 'upstream';
export const DEFAULT_UPSTREAM_REF = 'upstream/main';

/** Gates from UPSTREAM.md § Verification — run on the sync branch before promote. */
export const DEFAULT_VERIFY_COMMANDS = [
  'npm run typecheck',
  'npm test',
  'npm run test:unit',
  'npm run build',
  'npm run test:package',
] as const;

export type SyncBlockCode =
  | 'dirty_worktree'
  | 'missing_ref'
  | 'branch_exists'
  | 'merge_failed'
  | 'unresolved_conflict'
  | 'tests_required'
  | 'history_not_preserved'
  | 'protected_target';

export type SyncPrepareStatus = 'merged' | 'conflict' | 'up_to_date';

export interface SyncBranchPlan {
  baseRef: string;
  upstreamRef: string;
  branchName: string;
  /** Strategy pinned so callers cannot silently switch to squash/rebase. */
  mergeStrategy: 'merge-no-ff';
}

export interface SyncPrepareResult {
  ok: boolean;
  status: SyncPrepareStatus;
  plan: SyncBranchPlan;
  baseSha: string;
  upstreamSha: string;
  headSha: string;
  conflictedFiles: string[];
  /** Both base and upstream tips remain ancestors of HEAD (or MERGE_HEAD). */
  historyPreserved: boolean;
  code?: SyncBlockCode;
  reason?: string;
}

export interface SyncPromoteInput {
  testsPassed: boolean;
  prepare: Pick<
    SyncPrepareResult,
    'ok' | 'status' | 'historyPreserved' | 'conflictedFiles'
  >;
  /** Integration branch the sync PR would land on (never main/production). */
  targetBranch?: string;
}

export type SyncPromoteResult =
  | { ok: true; targetBranch: string }
  | { ok: false; code: SyncBlockCode; reason: string };

export interface GitRunner {
  (args: readonly string[], cwd: string): { ok: boolean; stdout: string; stderr: string };
}

const SHA_RE = /^[0-9a-f]{7,64}$/i;

/** Hard-protected refs a sync must never land on directly. */
const PROTECTED_TARGETS = new Set(['main', 'master', 'production', 'prod']);

export function syncBranchName(upstreamSha: string, now = new Date()): string {
  const short = upstreamSha.replace(/^[^0-9a-f]+/i, '').slice(0, 8).toLowerCase();
  if (!SHA_RE.test(short)) {
    throw new Error(`upstream SHA is not a commit id: ${upstreamSha}`);
  }
  const stamp = now.toISOString().slice(0, 10).replace(/-/g, '');
  return `sync/upstream-${short}-${stamp}`;
}

export function defaultGitRunner(args: readonly string[], cwd: string): {
  ok: boolean;
  stdout: string;
  stderr: string;
} {
  try {
    const stdout = execFileSync('git', args, {
      cwd,
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    return { ok: true, stdout: stdout ?? '', stderr: '' };
  } catch (err) {
    const e = err as { stdout?: string; stderr?: string; status?: number };
    return {
      ok: false,
      stdout: e.stdout ?? '',
      stderr: e.stderr ?? (err instanceof Error ? err.message : String(err)),
    };
  }
}

function gitOut(git: GitRunner, cwd: string, args: readonly string[]): string {
  const res = git(args, cwd);
  if (!res.ok) {
    throw new Error(res.stderr.trim() || res.stdout.trim() || `git ${args.join(' ')} failed`);
  }
  return res.stdout.trim();
}

function isAncestor(git: GitRunner, cwd: string, ancestor: string, descendant: string): boolean {
  return git(['merge-base', '--is-ancestor', ancestor, descendant], cwd).ok;
}

function listConflicted(git: GitRunner, cwd: string): string[] {
  const res = git(['diff', '--name-only', '--diff-filter=U'], cwd);
  if (!res.ok) return [];
  return res.stdout
    .split('\n')
    .map((l) => l.trim())
    .filter(Boolean);
}

function worktreeDirty(git: GitRunner, cwd: string): boolean {
  const res = git(['status', '--porcelain'], cwd);
  return !res.ok || res.stdout.trim().length > 0;
}

export function planSyncBranch(input: {
  baseRef: string;
  upstreamRef: string;
  upstreamSha: string;
  now?: Date;
  branchName?: string;
}): SyncBranchPlan {
  return {
    baseRef: input.baseRef,
    upstreamRef: input.upstreamRef,
    branchName: input.branchName ?? syncBranchName(input.upstreamSha, input.now),
    mergeStrategy: 'merge-no-ff',
  };
}

/**
 * Create a trial sync branch from `baseRef` and merge `upstreamRef` with `--no-ff`.
 * On conflict the merge is left in progress for a human — never auto-resolved.
 */
export function prepareUpstreamSync(input: {
  cwd: string;
  baseRef?: string;
  upstreamRef?: string;
  branchName?: string;
  now?: Date;
  /** When true, skip creating a branch if upstream is already an ancestor of base. */
  allowUpToDate?: boolean;
  git?: GitRunner;
}): SyncPrepareResult {
  const git = input.git ?? defaultGitRunner;
  const cwd = input.cwd;
  const baseRef = input.baseRef ?? DEFAULT_INTEGRATION_BRANCH;
  const upstreamRef = input.upstreamRef ?? DEFAULT_UPSTREAM_REF;

  const emptyPlan: SyncBranchPlan = {
    baseRef,
    upstreamRef,
    branchName: input.branchName ?? 'sync/upstream-pending',
    mergeStrategy: 'merge-no-ff',
  };

  if (worktreeDirty(git, cwd)) {
    return {
      ok: false,
      status: 'conflict',
      plan: emptyPlan,
      baseSha: '',
      upstreamSha: '',
      headSha: '',
      conflictedFiles: [],
      historyPreserved: false,
      code: 'dirty_worktree',
      reason: 'working tree is dirty — commit or stash before sync',
    };
  }

  const baseShaRes = git(['rev-parse', `${baseRef}^{commit}`], cwd);
  const upstreamShaRes = git(['rev-parse', `${upstreamRef}^{commit}`], cwd);
  if (!baseShaRes.ok) {
    return {
      ok: false,
      status: 'conflict',
      plan: emptyPlan,
      baseSha: '',
      upstreamSha: '',
      headSha: '',
      conflictedFiles: [],
      historyPreserved: false,
      code: 'missing_ref',
      reason: `base ref not found: ${baseRef}`,
    };
  }
  if (!upstreamShaRes.ok) {
    return {
      ok: false,
      status: 'conflict',
      plan: emptyPlan,
      baseSha: '',
      upstreamSha: '',
      headSha: '',
      conflictedFiles: [],
      historyPreserved: false,
      code: 'missing_ref',
      reason: `upstream ref not found: ${upstreamRef}`,
    };
  }

  const baseSha = baseShaRes.stdout.trim();
  const upstreamSha = upstreamShaRes.stdout.trim();
  const plan = planSyncBranch({
    baseRef,
    upstreamRef,
    upstreamSha,
    now: input.now,
    branchName: input.branchName,
  });

  if (input.allowUpToDate !== false && isAncestor(git, cwd, upstreamSha, baseSha)) {
    return {
      ok: true,
      status: 'up_to_date',
      plan,
      baseSha,
      upstreamSha,
      headSha: baseSha,
      conflictedFiles: [],
      historyPreserved: true,
    };
  }

  const existing = git(['show-ref', '--verify', '--quiet', `refs/heads/${plan.branchName}`], cwd);
  if (existing.ok) {
    return {
      ok: false,
      status: 'conflict',
      plan,
      baseSha,
      upstreamSha,
      headSha: baseSha,
      conflictedFiles: [],
      historyPreserved: false,
      code: 'branch_exists',
      reason: `sync branch already exists: ${plan.branchName}`,
    };
  }

  const checkout = git(['checkout', '-b', plan.branchName, baseSha], cwd);
  if (!checkout.ok) {
    return {
      ok: false,
      status: 'conflict',
      plan,
      baseSha,
      upstreamSha,
      headSha: baseSha,
      conflictedFiles: [],
      historyPreserved: false,
      code: 'merge_failed',
      reason: checkout.stderr.trim() || `failed to create ${plan.branchName}`,
    };
  }

  // History-preserving merge only — no squash, no rebase, no -X ours/theirs.
  const merge = git(
    [
      'merge',
      '--no-ff',
      '--no-edit',
      '-m',
      `chore(sync): merge ${upstreamRef} (${upstreamSha.slice(0, 8)}) into ${plan.branchName}`,
      upstreamSha,
    ],
    cwd,
  );

  if (!merge.ok) {
    const conflictedFiles = listConflicted(git, cwd);
    const mergeHead = git(['rev-parse', '-q', '--verify', 'MERGE_HEAD'], cwd);
    const headSha = git(['rev-parse', 'HEAD'], cwd).stdout.trim() || baseSha;
    // Mid-merge: HEAD stays on the fork tip, MERGE_HEAD is upstream — both reachable.
    // Never auto-resolve; the operator finishes the merge on this trial branch.
    const historyPreserved =
      mergeHead.ok &&
      mergeHead.stdout.trim() === upstreamSha &&
      isAncestor(git, cwd, baseSha, headSha);

    return {
      ok: false,
      status: 'conflict',
      plan,
      baseSha,
      upstreamSha,
      headSha,
      conflictedFiles,
      historyPreserved,
      code: 'unresolved_conflict',
      reason:
        conflictedFiles.length > 0
          ? `merge conflict in ${conflictedFiles.length} file(s) — resolve manually on ${plan.branchName}`
          : merge.stderr.trim() || 'merge failed',
    };
  }

  const headSha = gitOut(git, cwd, ['rev-parse', 'HEAD']);
  const historyPreserved =
    isAncestor(git, cwd, baseSha, headSha) && isAncestor(git, cwd, upstreamSha, headSha);

  if (!historyPreserved) {
    return {
      ok: false,
      status: 'merged',
      plan,
      baseSha,
      upstreamSha,
      headSha,
      conflictedFiles: [],
      historyPreserved: false,
      code: 'history_not_preserved',
      reason: 'merge completed but base/upstream tips are not both ancestors of HEAD',
    };
  }

  return {
    ok: true,
    status: 'merged',
    plan,
    baseSha,
    upstreamSha,
    headSha,
    conflictedFiles: [],
    historyPreserved: true,
  };
}

/**
 * Gate for landing the trial sync branch on the fork integration ref.
 * Tests must have been run on the sync branch; conflicts block; main is refused.
 */
export function evaluatePromoteToIntegration(input: SyncPromoteInput): SyncPromoteResult {
  const targetBranch = input.targetBranch ?? DEFAULT_INTEGRATION_BRANCH;
  const normalized = targetBranch.replace(/^refs\/heads\//, '').trim();

  if (!normalized || PROTECTED_TARGETS.has(normalized.toLowerCase())) {
    return {
      ok: false,
      code: 'protected_target',
      reason: `refusing promote onto protected branch ${targetBranch}`,
    };
  }

  if (input.prepare.status === 'conflict' || input.prepare.conflictedFiles.length > 0) {
    return {
      ok: false,
      code: 'unresolved_conflict',
      reason: 'resolve merge conflicts on the sync branch before promote',
    };
  }

  if (!input.prepare.ok && input.prepare.status !== 'up_to_date') {
    return {
      ok: false,
      code: 'merge_failed',
      reason: 'sync prepare did not succeed',
    };
  }

  if (!input.prepare.historyPreserved) {
    return {
      ok: false,
      code: 'history_not_preserved',
      reason: 'refusing promote when upstream/base history is not preserved on the sync tip',
    };
  }

  if (!input.testsPassed) {
    return {
      ok: false,
      code: 'tests_required',
      reason: `run verification on the sync branch before merge into ${normalized}: ${DEFAULT_VERIFY_COMMANDS.join(
        ' && ',
      )}`,
    };
  }

  return { ok: true, targetBranch: normalized };
}
