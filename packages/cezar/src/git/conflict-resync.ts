/**
 * GIT-307 — conflict reconciliation / resync with retest (FR-305).
 *
 * When the integration base moves, check mergeability and optionally merge it
 * into the feature branch. Critical-path conflicts (migrations, auth, billing,
 * shared config) escalate to `needs_human`. A successful resync yields a new
 * head SHA that must be re-verified — prior CI / AI-review records are cleared.
 * Never rebases a published tip and never force-pushes.
 */

import { execFile } from 'node:child_process';
import { isSafeGitRef } from '../git-refs.ts';
import { resolveTaskRemotes } from '../git-remotes.ts';
import {
  beginSideEffect,
  completeSideEffect,
  failSideEffect,
  type StructuredDiagnostic,
} from '../ops/index.ts';
import { canRole, type SecurityRole } from '../security/roles.ts';
import {
  evaluatePush,
  isAllowedFeaturePushTarget,
  normalizeBranchRef,
  type ProtectedRefPolicy,
} from '../security/protected-refs.ts';
import {
  invalidateAiReviewOnShaChange,
  type AiReviewRecord,
} from './ai-review.ts';
import {
  invalidateCiChecksOnShaChange,
  type CiCheckRecord,
} from './ci-checks.ts';
import { pushArgvContainsForce, safePushFeature } from './safe-push.ts';

const SHA_RE = /^[0-9a-f]{7,64}$/i;

/**
 * Path segments / names that FR-305 treats as critical — agent auto-resolve
 * is refused; a human must reconcile.
 */
const CRITICAL_PATH_RULES: readonly RegExp[] = [
  /(^|\/)migrations?(\/|$)/i,
  /(^|\/)db\/migrate(s)?(\/|$)/i,
  /(^|\/)auth(entication)?(\/|$)/i,
  /(^|\/)billing(\/|$)/i,
  /(^|\/)payments?(\/|$)/i,
  /(^|\/)shared[-_/]?config(\/|$|\.)/i,
  /(^|\/)config\/shared(\/|$|\.)/i,
];

export type ConflictResyncPhase =
  | 'up_to_date'
  | 'synced_pending_retest'
  | 'needs_human'
  | 'conflict'
  | 'failed';

export type ConflictResyncBlockCode =
  | 'force_refused'
  | 'role_denied'
  | 'policy_denied'
  | 'unsafe_ref'
  | 'sha_mismatch'
  | 'needs_human'
  | 'conflict'
  | 'merge_failed'
  | 'push_failed'
  | 'diverged'
  | 'ledger_refused';

interface GitResult {
  ok: boolean;
  stdout: string;
  stderr: string;
}

function git(
  cwd: string,
  args: string[],
  opts: { env?: NodeJS.ProcessEnv; timeout?: number } = {},
): Promise<GitResult> {
  return new Promise((resolve) => {
    execFile(
      'git',
      args,
      {
        cwd,
        maxBuffer: 4 * 1024 * 1024,
        encoding: 'utf8',
        timeout: opts.timeout,
        env: opts.env,
      },
      (err, stdout, stderr) =>
        resolve({ ok: !err, stdout: stdout ?? '', stderr: stderr ?? '' }),
    );
  });
}

function normalizeSha(sha: string): string {
  return sha.trim().toLowerCase();
}

function shasMatch(a: string, b: string): boolean {
  const left = normalizeSha(a);
  const right = normalizeSha(b);
  if (!SHA_RE.test(left) || !SHA_RE.test(right)) return false;
  const n = Math.min(left.length, right.length);
  return n >= 7 && left.slice(0, n) === right.slice(0, n);
}

/** True when a conflicted path is on the FR-305 critical list. */
export function isCriticalPathConflict(path: string): boolean {
  const normalized = path.trim().replace(/\\/g, '/');
  if (!normalized) return false;
  return CRITICAL_PATH_RULES.some((re) => re.test(normalized));
}

/** Split conflicted paths into critical (human) vs ordinary (agent-ok). */
export function classifyConflictFiles(files: readonly string[]): {
  critical: string[];
  ordinary: string[];
} {
  const critical: string[] = [];
  const ordinary: string[] = [];
  const seen = new Set<string>();
  for (const raw of files) {
    const path = raw.trim().replace(/\\/g, '/');
    if (!path || seen.has(path)) continue;
    seen.add(path);
    if (isCriticalPathConflict(path)) critical.push(path);
    else ordinary.push(path);
  }
  return { critical, ordinary };
}

/** Stable ledger key — one resync intent per project+task+feature+base tip. */
export function conflictResyncOperationId(parts: {
  projectId?: string;
  taskId: string;
  featureBranch: string;
  baseSha: string;
}): string {
  const project = parts.projectId?.trim() || 'default';
  const sha = normalizeSha(parts.baseSha);
  return `conflict_resync:${project}:${parts.taskId}:${parts.featureBranch}:${sha}`;
}

/**
 * Pure gate: refuse force, escalate critical conflicts, otherwise allow sync.
 * Controllers call this before (or after probing) a merge.
 */
export function evaluateConflictResync(input: {
  force?: boolean;
  actor: SecurityRole;
  featureBranch: string;
  /** Current feature tip. */
  headSha: string;
  /** Integration-base tip under consideration. */
  baseSha: string;
  /** True when `baseSha` is already an ancestor of `headSha`. */
  baseIsAncestor: boolean;
  /** Unmerged paths from a merge attempt / merge-tree probe. */
  conflictFiles?: readonly string[] | null;
  policy?: ProtectedRefPolicy;
}):
  | {
      ok: true;
      action: 'noop' | 'sync';
      phase: ConflictResyncPhase;
      headSha: string;
      baseSha: string;
      reason: string;
    }
  | {
      ok: false;
      code: ConflictResyncBlockCode;
      phase: ConflictResyncPhase;
      reason: string;
      criticalFiles?: string[];
      conflictFiles?: string[];
    } {
  if (input.force) {
    return {
      ok: false,
      code: 'force_refused',
      phase: 'failed',
      reason: 'force push is refused; resync merges the base into the feature branch instead',
    };
  }

  if (!canRole(input.actor, 'push_feature_branch')) {
    return {
      ok: false,
      code: 'role_denied',
      phase: 'failed',
      reason: `role ${input.actor} is not allowed to push_feature_branch`,
    };
  }

  const branch = input.featureBranch.trim();
  if (!branch || !isSafeGitRef(branch)) {
    return {
      ok: false,
      code: 'unsafe_ref',
      phase: 'failed',
      reason: 'feature branch ref is empty or option-like',
    };
  }
  if (!isAllowedFeaturePushTarget(branch, input.policy)) {
    return {
      ok: false,
      code: 'policy_denied',
      phase: 'failed',
      reason: `feature branch ${branch} is not an allowed push target`,
    };
  }

  const pushDecision = evaluatePush({
    branch,
    actor: input.actor,
    force: false,
    policy: input.policy,
  });
  if (!pushDecision.ok) {
    return {
      ok: false,
      code: 'policy_denied',
      phase: 'failed',
      reason: pushDecision.reason,
    };
  }

  const headSha = normalizeSha(input.headSha);
  const baseSha = normalizeSha(input.baseSha);
  if (!SHA_RE.test(headSha) || !SHA_RE.test(baseSha)) {
    return {
      ok: false,
      code: 'sha_mismatch',
      phase: 'failed',
      reason: 'head or base SHA is invalid',
    };
  }

  const conflicts = (input.conflictFiles ?? [])
    .map((f) => f.trim().replace(/\\/g, '/'))
    .filter(Boolean);
  if (conflicts.length > 0) {
    const { critical, ordinary } = classifyConflictFiles(conflicts);
    if (critical.length > 0) {
      return {
        ok: false,
        code: 'needs_human',
        phase: 'needs_human',
        reason: `critical-path conflict in ${critical.length} file(s); manual resolution required`,
        criticalFiles: critical,
        conflictFiles: [...critical, ...ordinary],
      };
    }
    return {
      ok: false,
      code: 'conflict',
      phase: 'conflict',
      reason: `merge conflict in ${ordinary.length} file(s); resolve without force push`,
      conflictFiles: ordinary,
    };
  }

  if (input.baseIsAncestor || shasMatch(headSha, baseSha)) {
    return {
      ok: true,
      action: 'noop',
      phase: 'up_to_date',
      headSha,
      baseSha,
      reason: 'feature branch already contains the integration base tip',
    };
  }

  return {
    ok: true,
    action: 'sync',
    phase: 'synced_pending_retest',
    headSha,
    baseSha,
    reason: 'integration base moved; safe merge into the feature branch is required',
  };
}

async function revParse(repoRoot: string, rev: string): Promise<string | null> {
  if (!isSafeGitRef(rev) && !SHA_RE.test(rev.trim())) return null;
  const res = await git(repoRoot, ['rev-parse', `${rev}^{commit}`]);
  if (!res.ok) return null;
  const sha = res.stdout.trim();
  return SHA_RE.test(sha) ? sha.toLowerCase() : null;
}

async function isAncestor(
  repoRoot: string,
  ancestor: string,
  descendant: string,
): Promise<boolean> {
  const res = await git(repoRoot, [
    'merge-base',
    '--is-ancestor',
    ancestor,
    descendant,
  ]);
  return res.ok;
}

async function listUnmerged(repoRoot: string): Promise<string[]> {
  const unmerged = await git(repoRoot, ['diff', '--name-only', '--diff-filter=U']);
  return unmerged.stdout
    .split('\n')
    .map((l) => l.trim())
    .filter(Boolean);
}

async function resolveBaseRef(
  repoRoot: string,
  baseBranch: string,
): Promise<{ ok: true; ref: string; sha: string } | { ok: false; reason: string }> {
  const normalized = normalizeBranchRef(baseBranch);
  if (!normalized || !isSafeGitRef(normalized)) {
    return { ok: false, reason: 'base branch ref is empty or option-like' };
  }

  const remotes = await resolveTaskRemotes((args) => git(repoRoot, args));
  let ref = normalized;
  if (remotes.base && process.env.CEZ_DRY_RUN !== '1') {
    await git(repoRoot, ['fetch', '--quiet', remotes.base, normalized], {
      timeout: 60_000,
      env: { ...process.env, GIT_TERMINAL_PROMPT: '0' },
    });
    const remoteRef = `${remotes.base}/${normalized}`;
    const remoteSha = await revParse(repoRoot, remoteRef);
    if (remoteSha) {
      return { ok: true, ref: remoteRef, sha: remoteSha };
    }
  }

  const localSha = await revParse(repoRoot, ref);
  if (!localSha) {
    return { ok: false, reason: `base branch ${normalized} is missing` };
  }
  return { ok: true, ref, sha: localSha };
}

export interface AttemptConflictResyncInput {
  repoRoot: string;
  dataDir: string;
  featureBranch: string;
  baseBranch: string;
  /** Expected feature tip before the resync. */
  headSha: string;
  actor: SecurityRole;
  taskId: string;
  projectId?: string;
  /** Explicit force — always refused; never forwarded to git. */
  force?: boolean;
  previousAiReview?: AiReviewRecord | null;
  previousCiRecord?: CiCheckRecord | null;
  policy?: ProtectedRefPolicy;
  /** When false, skip the safe push (local merge + retest booking only). */
  push?: boolean;
  operationId?: string;
  now?: () => number;
  newEventId?: () => string;
  env?: NodeJS.ProcessEnv;
}

export type AttemptConflictResyncResult =
  | {
      ok: true;
      outcome: 'up_to_date' | 'synced' | 'replayed';
      phase: ConflictResyncPhase;
      headSha: string;
      baseSha: string;
      previousHeadSha?: string;
      /** Exact tip that must receive fresh CI + AI review. */
      pendingRetestSha?: string;
      aiReview: AiReviewRecord | null;
      ciRecord: CiCheckRecord | null;
      operationId: string;
      diagnostic: StructuredDiagnostic;
      /** Push argv when a push ran — never contains force flags. */
      argv?: string[];
    }
  | {
      ok: false;
      code: ConflictResyncBlockCode;
      phase: ConflictResyncPhase;
      reason: string;
      criticalFiles?: string[];
      conflictFiles?: string[];
      operationId?: string;
      diagnostic?: StructuredDiagnostic;
      argv?: string[];
    };

function resultFromLedger(
  record: { result?: Record<string, unknown>; headSha?: string },
  baseSha: string,
  operationId: string,
  diagnostic: StructuredDiagnostic,
  previousAiReview: AiReviewRecord | null | undefined,
  previousCiRecord: CiCheckRecord | null | undefined,
): AttemptConflictResyncResult {
  const headSha =
    typeof record.result?.headSha === 'string'
      ? normalizeSha(record.result.headSha)
      : typeof record.headSha === 'string'
        ? normalizeSha(record.headSha)
        : '';
  if (!headSha || !SHA_RE.test(headSha)) {
    return {
      ok: false,
      code: 'ledger_refused',
      phase: 'failed',
      reason: 'ledger replay is missing a head SHA',
      operationId,
      diagnostic,
    };
  }
  const previousHeadSha =
    typeof record.result?.previousHeadSha === 'string'
      ? normalizeSha(record.result.previousHeadSha)
      : undefined;
  const pending =
    typeof record.result?.pendingRetestSha === 'string'
      ? normalizeSha(record.result.pendingRetestSha)
      : headSha;
  const outcome =
    record.result?.outcome === 'up_to_date'
      ? 'up_to_date'
      : record.result?.outcome === 'synced'
        ? 'synced'
        : 'replayed';
  const phase: ConflictResyncPhase =
    outcome === 'up_to_date' ? 'up_to_date' : 'synced_pending_retest';
  return {
    ok: true,
    outcome: outcome === 'up_to_date' ? 'up_to_date' : 'replayed',
    phase,
    headSha,
    baseSha:
      typeof record.result?.baseSha === 'string'
        ? normalizeSha(record.result.baseSha)
        : baseSha,
    previousHeadSha,
    pendingRetestSha: phase === 'synced_pending_retest' ? pending : undefined,
    aiReview: invalidateAiReviewOnShaChange(previousAiReview, headSha),
    ciRecord: invalidateCiChecksOnShaChange(previousCiRecord, headSha),
    operationId,
    diagnostic,
  };
}

/**
 * Merge the integration base into the feature branch when needed, push without
 * force, and book a retest for the new tip. Critical-path conflicts leave the
 * merge in progress and escalate to `needs_human`.
 */
export async function attemptConflictResync(
  input: AttemptConflictResyncInput,
): Promise<AttemptConflictResyncResult> {
  const headSha = normalizeSha(input.headSha);
  const featureBranch = input.featureBranch.trim();

  // Refuse force / role / policy before any fetch or merge.
  const earlyGate = evaluateConflictResync({
    force: input.force,
    actor: input.actor,
    featureBranch,
    headSha: SHA_RE.test(headSha) ? headSha : '0'.repeat(40),
    baseSha: '0'.repeat(40),
    baseIsAncestor: true,
    policy: input.policy,
  });
  if (
    !earlyGate.ok &&
    (earlyGate.code === 'force_refused' ||
      earlyGate.code === 'role_denied' ||
      earlyGate.code === 'policy_denied' ||
      earlyGate.code === 'unsafe_ref')
  ) {
    return {
      ok: false,
      code: earlyGate.code,
      phase: earlyGate.phase,
      reason: earlyGate.reason,
    };
  }
  if (!SHA_RE.test(headSha)) {
    return {
      ok: false,
      code: 'sha_mismatch',
      phase: 'failed',
      reason: 'head SHA is invalid',
    };
  }

  const baseResolved = await resolveBaseRef(input.repoRoot, input.baseBranch);
  if (!baseResolved.ok) {
    return {
      ok: false,
      code: 'merge_failed',
      phase: 'failed',
      reason: baseResolved.reason,
    };
  }

  const localTip = await revParse(input.repoRoot, featureBranch);
  if (!localTip) {
    return {
      ok: false,
      code: 'sha_mismatch',
      phase: 'failed',
      reason: `feature branch ${featureBranch} is missing`,
    };
  }
  if (!shasMatch(localTip, headSha)) {
    return {
      ok: false,
      code: 'sha_mismatch',
      phase: 'failed',
      reason: `local ${featureBranch} tip ${localTip.slice(0, 12)} does not match expected ${headSha.slice(0, 12)}`,
    };
  }

  const checkedOut = await git(input.repoRoot, ['rev-parse', '--abbrev-ref', 'HEAD']);
  const onBranch = checkedOut.stdout.trim();
  if (onBranch !== featureBranch) {
    const checkout = await git(input.repoRoot, ['checkout', '-q', featureBranch]);
    if (!checkout.ok) {
      return {
        ok: false,
        code: 'merge_failed',
        phase: 'failed',
        reason: `cannot check out ${featureBranch}`,
      };
    }
  }

  const ancestor = await isAncestor(input.repoRoot, baseResolved.sha, localTip);
  const pre = evaluateConflictResync({
    force: false,
    actor: input.actor,
    featureBranch,
    headSha: localTip,
    baseSha: baseResolved.sha,
    baseIsAncestor: ancestor,
    policy: input.policy,
  });
  if (!pre.ok) {
    return {
      ok: false,
      code: pre.code,
      phase: pre.phase,
      reason: pre.reason,
      criticalFiles: pre.criticalFiles,
      conflictFiles: pre.conflictFiles,
    };
  }

  const operationId =
    input.operationId ??
    conflictResyncOperationId({
      projectId: input.projectId,
      taskId: input.taskId,
      featureBranch,
      baseSha: baseResolved.sha,
    });

  const clock = {
    now: input.now,
    newEventId: input.newEventId,
    env: input.env ?? {},
  };

  const begin = beginSideEffect(input.dataDir, {
    operationId,
    kind: 'conflict_resync',
    actor: input.actor,
    projectId: input.projectId,
    taskId: input.taskId,
    headSha: localTip,
    detail: `resync ${featureBranch}←${baseResolved.ref}@${baseResolved.sha.slice(0, 12)}`,
    ...clock,
  });

  if (begin.status === 'replay') {
    return resultFromLedger(
      begin.record,
      baseResolved.sha,
      operationId,
      begin.diagnostic,
      input.previousAiReview,
      input.previousCiRecord,
    );
  }

  if (pre.action === 'noop') {
    completeSideEffect(input.dataDir, {
      operationId,
      actor: input.actor,
      headSha: localTip,
      result: {
        outcome: 'up_to_date',
        headSha: localTip,
        baseSha: baseResolved.sha,
        baseRef: baseResolved.ref,
      },
      detail: 'already up to date with integration base',
      ...clock,
    });
    return {
      ok: true,
      outcome: 'up_to_date',
      phase: 'up_to_date',
      headSha: localTip,
      baseSha: baseResolved.sha,
      aiReview: input.previousAiReview ?? null,
      ciRecord: input.previousCiRecord ?? null,
      operationId,
      diagnostic: begin.diagnostic,
    };
  }

  const identity = await git(input.repoRoot, ['config', '--get', 'user.email']);
  const identityArgs = identity.ok
    ? []
    : ['-c', 'user.name=cezar', '-c', 'user.email=cezar@local'];

  // History-preserving merge only — a rebase of a published tip would need force push.
  const merge = await git(input.repoRoot, [
    ...identityArgs,
    'merge',
    '--no-edit',
    '-m',
    `cezar: sync ${featureBranch} with ${normalizeBranchRef(input.baseBranch) ?? input.baseBranch}`,
    baseResolved.ref,
  ]);

  if (!merge.ok) {
    const conflictFiles = await listUnmerged(input.repoRoot);
    if (conflictFiles.length > 0) {
      const classified = evaluateConflictResync({
        force: false,
        actor: input.actor,
        featureBranch,
        headSha: localTip,
        baseSha: baseResolved.sha,
        baseIsAncestor: false,
        conflictFiles,
        policy: input.policy,
      });
      // Leave the merge in progress for a human / agent resolver (same as git.sync-base).
      failSideEffect(input.dataDir, {
        operationId,
        actor: input.actor,
        headSha: localTip,
        detail: classified.ok
          ? 'unexpected ok after conflicts'
          : classified.reason,
        ...clock,
      });
      if (!classified.ok) {
        return {
          ok: false,
          code: classified.code,
          phase: classified.phase,
          reason: classified.reason,
          criticalFiles: classified.criticalFiles,
          conflictFiles: classified.conflictFiles,
          operationId,
          diagnostic: begin.diagnostic,
        };
      }
    }
    await git(input.repoRoot, ['merge', '--abort']);
    failSideEffect(input.dataDir, {
      operationId,
      actor: input.actor,
      headSha: localTip,
      detail: (merge.stderr || merge.stdout).trim().split('\n')[0] || 'git merge failed',
      ...clock,
    });
    return {
      ok: false,
      code: 'merge_failed',
      phase: 'failed',
      reason: (merge.stderr || merge.stdout).trim().split('\n')[0] || 'git merge failed',
      operationId,
      diagnostic: begin.diagnostic,
    };
  }

  const newHeadSha = await revParse(input.repoRoot, 'HEAD');
  if (!newHeadSha) {
    failSideEffect(input.dataDir, {
      operationId,
      actor: input.actor,
      headSha: localTip,
      detail: 'merge succeeded but HEAD is unreadable',
      ...clock,
    });
    return {
      ok: false,
      code: 'merge_failed',
      phase: 'failed',
      reason: 'merge succeeded but HEAD is unreadable',
      operationId,
      diagnostic: begin.diagnostic,
    };
  }

  const aiReview = invalidateAiReviewOnShaChange(input.previousAiReview, newHeadSha);
  const ciRecord = invalidateCiChecksOnShaChange(input.previousCiRecord, newHeadSha);

  let argv: string[] | undefined;
  if (input.push !== false) {
    // Refresh the tracking tip so safePushFeature's ancestor check sees the
    // published feature tip (fast-forward) rather than a stale ls-remote miss.
    const remotes = await resolveTaskRemotes((args) => git(input.repoRoot, args));
    if (remotes.push && process.env.CEZ_DRY_RUN !== '1') {
      await git(input.repoRoot, ['fetch', '--quiet', remotes.push, featureBranch], {
        timeout: 60_000,
        env: { ...process.env, GIT_TERMINAL_PROMPT: '0' },
      });
    }
    const pushed = await safePushFeature({
      repoRoot: input.repoRoot,
      dataDir: input.dataDir,
      branch: featureBranch,
      headSha: newHeadSha,
      actor: input.actor,
      taskId: input.taskId,
      projectId: input.projectId,
      force: false,
      policy: input.policy,
      now: input.now,
      newEventId: input.newEventId,
      env: input.env,
    });
    if (!pushed.ok) {
      failSideEffect(input.dataDir, {
        operationId,
        actor: input.actor,
        headSha: newHeadSha,
        detail: pushed.reason,
        ...clock,
      });
      return {
        ok: false,
        code: pushed.code === 'force_refused'
          ? 'force_refused'
          : pushed.code === 'diverged'
            ? 'diverged'
            : 'push_failed',
        phase: 'failed',
        reason: pushed.reason,
        operationId,
        diagnostic: begin.diagnostic,
        argv: pushed.argv,
      };
    }
    argv = pushed.argv;
    if (argv && pushArgvContainsForce(argv)) {
      // Belt-and-braces — safePushFeature already refuses; never complete as synced.
      failSideEffect(input.dataDir, {
        operationId,
        actor: input.actor,
        headSha: newHeadSha,
        detail: 'internal: force flag leaked into push argv',
        ...clock,
      });
      return {
        ok: false,
        code: 'force_refused',
        phase: 'failed',
        reason: 'internal: force flag leaked into push argv',
        operationId,
        diagnostic: begin.diagnostic,
        argv,
      };
    }
  }

  completeSideEffect(input.dataDir, {
    operationId,
    actor: input.actor,
    headSha: newHeadSha,
    result: {
      outcome: 'synced',
      headSha: newHeadSha,
      previousHeadSha: localTip,
      baseSha: baseResolved.sha,
      baseRef: baseResolved.ref,
      pendingRetestSha: newHeadSha,
    },
    detail: `synced; retest ${newHeadSha.slice(0, 12)}`,
    ...clock,
  });

  return {
    ok: true,
    outcome: 'synced',
    phase: 'synced_pending_retest',
    headSha: newHeadSha,
    baseSha: baseResolved.sha,
    previousHeadSha: localTip,
    pendingRetestSha: newHeadSha,
    aiReview,
    ciRecord,
    operationId,
    diagnostic: begin.diagnostic,
    argv,
  };
}
