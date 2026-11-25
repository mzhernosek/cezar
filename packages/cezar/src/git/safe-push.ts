/**
 * GIT-301 — safe feature-branch push (FR-302 / FR-303).
 *
 * Gates with SEC-701 `evaluatePush` + `canRole`, never passes `--force` /
 * `--force-with-lease` to git, and wraps the mutation in the OPS-801
 * side-effect ledger so a crash mid-push reconciles remote state instead of
 * inventing a second (force) push.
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
  type ProtectedRefPolicy,
} from '../security/protected-refs.ts';
import { pushFeatureOperationId } from './feature-branch.ts';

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
      { cwd, maxBuffer: 4 * 1024 * 1024, encoding: 'utf8', timeout: opts.timeout, env: opts.env },
      (err, stdout, stderr) => resolve({ ok: !err, stdout: stdout ?? '', stderr: stderr ?? '' }),
    );
  });
}

/** Args that would rewrite remote history — always stripped / refused. */
const FORCE_FLAGS = new Set([
  '--force',
  '-f',
  '--force-with-lease',
  '--force-if-includes',
]);

export function pushArgvContainsForce(args: readonly string[]): boolean {
  return args.some((a) => FORCE_FLAGS.has(a) || a.startsWith('--force-with-lease='));
}

/** Build the exact `git push` argv. Never includes a force flag. */
export function buildSafePushArgv(remote: string, branch: string): string[] | { error: string } {
  if (!isSafeGitRef(remote) || !isSafeGitRef(branch)) {
    return { error: 'ref looks like a CLI option or is empty' };
  }
  if (remote.includes(':') || remote.includes(' ')) {
    return { error: 'remote name is not a simple git remote' };
  }
  const argv = ['-c', 'credential.interactive=false', 'push', '-u', remote, branch];
  if (pushArgvContainsForce(argv)) {
    return { error: 'internal: force flag leaked into push argv' };
  }
  return argv;
}

export interface SafePushFeatureInput {
  repoRoot: string;
  /** Project data dir for the OPS-801 ledger (`.ai/cezar`). */
  dataDir: string;
  branch: string;
  headSha: string;
  actor: SecurityRole;
  taskId: string;
  projectId?: string;
  /** Explicit force request — always refused for agents; never forwarded to git. */
  force?: boolean;
  policy?: ProtectedRefPolicy;
  /** Override operation id (tests). Default is pushFeatureOperationId(...). */
  operationId?: string;
  now?: () => number;
  newEventId?: () => string;
  env?: NodeJS.ProcessEnv;
}

export type SafePushFeatureResult =
  | {
      ok: true;
      outcome: 'pushed' | 'replayed' | 'already_on_remote';
      branch: string;
      remote: string;
      headSha: string;
      operationId: string;
      diagnostic: StructuredDiagnostic;
      /** Exact argv used (or that would be used); never contains force flags. */
      argv: string[];
    }
  | {
      ok: false;
      reason: string;
      code:
        | 'role_denied'
        | 'policy_denied'
        | 'force_refused'
        | 'no_remote'
        | 'unsafe_ref'
        | 'diverged'
        | 'push_failed'
        | 'sha_mismatch';
      operationId?: string;
      diagnostic?: StructuredDiagnostic;
      argv?: string[];
    };

async function revParse(repoRoot: string, rev: string): Promise<string | null> {
  if (!isSafeGitRef(rev)) return null;
  const res = await git(repoRoot, ['rev-parse', `${rev}^{commit}`]);
  if (!res.ok) return null;
  const sha = res.stdout.trim();
  return /^[0-9a-f]{7,64}$/i.test(sha) ? sha.toLowerCase() : null;
}

async function remoteTip(
  repoRoot: string,
  remote: string,
  branch: string,
): Promise<string | null> {
  // Prefer already-fetched tracking ref; fall back to ls-remote (no update of local refs).
  const tracking = await revParse(repoRoot, `${remote}/${branch}`);
  if (tracking) return tracking;
  const listed = await git(
    repoRoot,
    ['ls-remote', '--heads', remote, `refs/heads/${branch}`],
    { env: { ...process.env, GIT_TERMINAL_PROMPT: '0' }, timeout: 15_000 },
  );
  if (!listed.ok) return null;
  const line = listed.stdout.trim().split('\n')[0] ?? '';
  const sha = line.split(/[\s\t]/)[0] ?? '';
  return /^[0-9a-f]{7,64}$/i.test(sha) ? sha.toLowerCase() : null;
}

function normalizeSha(sha: string): string {
  return sha.trim().toLowerCase();
}

function shasMatch(a: string, b: string): boolean {
  const x = normalizeSha(a);
  const y = normalizeSha(b);
  if (!x || !y) return false;
  const n = Math.min(x.length, y.length);
  return n >= 7 && x.slice(0, n) === y.slice(0, n);
}

/**
 * Reconcile a stranded `pending` push: if the remote already has our tip,
 * complete the ledger without pushing; if the remote is absent or strictly
 * behind our tip, allow a non-force retry / fast-forward; if it diverged
 * (remote tip is not an ancestor), stop — never force-push.
 */
async function reconcilePendingPush(opts: {
  repoRoot: string;
  remote: string;
  branch: string;
  headSha: string;
}): Promise<
  | { status: 'already_on_remote'; remoteSha: string }
  | { status: 'missing_on_remote' }
  | { status: 'fast_forward'; remoteSha: string }
  | { status: 'diverged'; remoteSha: string }
> {
  const tip = await remoteTip(opts.repoRoot, opts.remote, opts.branch);
  if (!tip) return { status: 'missing_on_remote' };
  if (shasMatch(tip, opts.headSha)) return { status: 'already_on_remote', remoteSha: tip };
  // Ancestor check: remote behind us → plain `git push` (no --force) is enough.
  const ancestor = await git(opts.repoRoot, [
    'merge-base',
    '--is-ancestor',
    tip,
    opts.headSha,
  ]);
  if (ancestor.ok) return { status: 'fast_forward', remoteSha: tip };
  return { status: 'diverged', remoteSha: tip };
}

/**
 * Push `branch` to the task push remote under the SEC-701 / OPS-801 gates.
 * Idempotent for the same operationId; never force-pushes.
 */
export async function safePushFeature(input: SafePushFeatureInput): Promise<SafePushFeatureResult> {
  const headSha = normalizeSha(input.headSha);
  const operationId =
    input.operationId ??
    pushFeatureOperationId({
      projectId: input.projectId,
      taskId: input.taskId,
      branch: input.branch,
      headSha,
    });

  if (!canRole(input.actor, 'push_feature_branch')) {
    return {
      ok: false,
      code: 'role_denied',
      reason: `role ${input.actor} is not allowed to push_feature_branch`,
      operationId,
    };
  }

  if (input.force) {
    return {
      ok: false,
      code: 'force_refused',
      reason: 'force push is refused; reconcile or open a new branch instead',
      operationId,
    };
  }

  const decision = evaluatePush({
    branch: input.branch,
    actor: input.actor,
    force: false,
    policy: input.policy,
  });
  if (!decision.ok) {
    return {
      ok: false,
      code: 'policy_denied',
      reason: decision.reason,
      operationId,
    };
  }

  const remotes = await resolveTaskRemotes((args) => git(input.repoRoot, args));
  const remote = remotes.push;
  if (!remote) {
    return { ok: false, code: 'no_remote', reason: 'no git remote', operationId };
  }

  const argvOrErr = buildSafePushArgv(remote, input.branch);
  if ('error' in argvOrErr) {
    return { ok: false, code: 'unsafe_ref', reason: argvOrErr.error, operationId };
  }
  const argv = argvOrErr;

  const localSha = await revParse(input.repoRoot, input.branch);
  if (!localSha) {
    return {
      ok: false,
      code: 'sha_mismatch',
      reason: `local branch ${input.branch} is missing`,
      operationId,
      argv,
    };
  }
  if (!shasMatch(localSha, headSha)) {
    return {
      ok: false,
      code: 'sha_mismatch',
      reason: `local ${input.branch} tip ${localSha.slice(0, 12)} does not match expected ${headSha.slice(0, 12)}`,
      operationId,
      argv,
    };
  }

  const clock = {
    now: input.now,
    newEventId: input.newEventId,
    env: input.env ?? {},
  };

  const begin = beginSideEffect(input.dataDir, {
    operationId,
    kind: 'push_feature',
    actor: input.actor,
    projectId: input.projectId,
    taskId: input.taskId,
    headSha,
    detail: `${remote}:${input.branch}`,
    ...clock,
  });

  if (begin.status === 'replay') {
    const storedRemote =
      typeof begin.record.result?.remote === 'string' ? begin.record.result.remote : remote;
    return {
      ok: true,
      outcome: 'replayed',
      branch: input.branch,
      remote: storedRemote,
      headSha,
      operationId,
      diagnostic: begin.diagnostic,
      argv,
    };
  }

  let mayPush = begin.status === 'proceed';

  if (begin.status === 'resume_pending') {
    const reconciled = await reconcilePendingPush({
      repoRoot: input.repoRoot,
      remote,
      branch: input.branch,
      headSha,
    });
    if (reconciled.status === 'already_on_remote') {
      completeSideEffect(input.dataDir, {
        operationId,
        actor: input.actor,
        headSha,
        result: {
          remote,
          branch: input.branch,
          headSha,
          outcome: 'already_on_remote',
          remoteSha: reconciled.remoteSha,
        },
        detail: 'reconciled: remote already has tip',
        ...clock,
      });
      return {
        ok: true,
        outcome: 'already_on_remote',
        branch: input.branch,
        remote,
        headSha,
        operationId,
        diagnostic: begin.diagnostic,
        argv,
      };
    }
    if (reconciled.status === 'diverged') {
      failSideEffect(input.dataDir, {
        operationId,
        actor: input.actor,
        headSha,
        detail: `remote ${remote}/${input.branch} is at ${reconciled.remoteSha.slice(0, 12)}; refusing force push`,
        ...clock,
      });
      return {
        ok: false,
        code: 'diverged',
        reason: `remote branch diverged at ${reconciled.remoteSha.slice(0, 12)}; manual reconcile required (no force push)`,
        operationId,
        diagnostic: begin.diagnostic,
        argv,
      };
    }
    // missing_on_remote / fast_forward — crash before the push landed, or the tip
    // advanced locally (e.g. conflict resync merge); retry without a second begin.
    mayPush = true;
  }

  if (!mayPush) {
    return {
      ok: false,
      code: 'push_failed',
      reason: 'side-effect ledger refused to proceed',
      operationId,
      diagnostic: begin.diagnostic,
      argv,
    };
  }

  // Fast path: tip already on remote (duplicate call without a stranded pending).
  const existing = await reconcilePendingPush({
    repoRoot: input.repoRoot,
    remote,
    branch: input.branch,
    headSha,
  });
  if (existing.status === 'already_on_remote') {
    completeSideEffect(input.dataDir, {
      operationId,
      actor: input.actor,
      headSha,
      result: {
        remote,
        branch: input.branch,
        headSha,
        outcome: 'already_on_remote',
        remoteSha: existing.remoteSha,
      },
      ...clock,
    });
    return {
      ok: true,
      outcome: 'already_on_remote',
      branch: input.branch,
      remote,
      headSha,
      operationId,
      diagnostic: begin.diagnostic,
      argv,
    };
  }
  if (existing.status === 'diverged') {
    failSideEffect(input.dataDir, {
      operationId,
      actor: input.actor,
      headSha,
      detail: `remote ${remote}/${input.branch} diverged; refusing force push`,
      ...clock,
    });
    return {
      ok: false,
      code: 'diverged',
      reason: `remote branch diverged; manual reconcile required (no force push)`,
      operationId,
      diagnostic: begin.diagnostic,
      argv,
    };
  }
  // missing_on_remote or fast_forward → non-force push below.

  if (process.env.CEZ_DRY_RUN === '1') {
    completeSideEffect(input.dataDir, {
      operationId,
      actor: input.actor,
      headSha,
      result: { remote, branch: input.branch, headSha, outcome: 'pushed', dryRun: true },
      detail: 'CEZ_DRY_RUN',
      ...clock,
    });
    return {
      ok: true,
      outcome: 'pushed',
      branch: input.branch,
      remote,
      headSha,
      operationId,
      diagnostic: begin.diagnostic,
      argv,
    };
  }

  const pushed = await git(input.repoRoot, argv, {
    env: { ...process.env, GIT_TERMINAL_PROMPT: '0' },
    timeout: 60_000,
  });
  if (!pushed.ok) {
    const detail = (pushed.stderr || pushed.stdout).trim().split('\n')[0] || 'git push failed';
    failSideEffect(input.dataDir, {
      operationId,
      actor: input.actor,
      headSha,
      detail,
      ...clock,
    });
    return {
      ok: false,
      code: 'push_failed',
      reason: detail,
      operationId,
      diagnostic: begin.diagnostic,
      argv,
    };
  }

  completeSideEffect(input.dataDir, {
    operationId,
    actor: input.actor,
    headSha,
    result: { remote, branch: input.branch, headSha, outcome: 'pushed' },
    ...clock,
  });
  return {
    ok: true,
    outcome: 'pushed',
    branch: input.branch,
    remote,
    headSha,
    operationId,
    diagnostic: begin.diagnostic,
    argv,
  };
}
