import { execFileSync } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync, mkdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import {
  DEFAULT_VERIFY_COMMANDS,
  evaluatePromoteToIntegration,
  planSyncBranch,
  prepareUpstreamSync,
  syncBranchName,
  type GitRunner,
} from './upstream-sync.ts';

// FORK-006: trial sync branch keeps history, conflicts stay manual, tests gate promote.

const roots: string[] = [];

afterEach(() => {
  for (const root of roots.splice(0)) {
    rmSync(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 });
  }
});

const GIT_ID = ['-c', 'user.name=fork-sync', '-c', 'user.email=fork-sync@local'];

function gitRunner(cwd: string): GitRunner {
  return (args) => {
    try {
      const stdout = execFileSync('git', [...GIT_ID, ...args], {
        cwd,
        encoding: 'utf8',
        stdio: ['ignore', 'pipe', 'pipe'],
      });
      return { ok: true, stdout: stdout ?? '', stderr: '' };
    } catch (err) {
      const e = err as { stdout?: string; stderr?: string };
      return { ok: false, stdout: e.stdout ?? '', stderr: e.stderr ?? '' };
    }
  };
}

function git(cwd: string, args: string[]): string {
  return execFileSync('git', [...GIT_ID, ...args], {
    cwd,
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'pipe'],
  }).trim();
}

/** Upstream remote + fork clone with shared history, then divergent commits. */
function fixture(kind: 'clean' | 'conflict'): {
  fork: string;
  upstreamSha: string;
  baseSha: string;
} {
  const root = mkdtempSync(join(tmpdir(), 'cez-upstream-sync-'));
  roots.push(root);
  const upstream = join(root, 'upstream');
  const fork = join(root, 'fork');
  mkdirSync(upstream);
  git(upstream, ['init', '-q', '-b', 'main']);
  writeFileSync(join(upstream, 'shared.txt'), 'base\n');
  writeFileSync(join(upstream, 'LICENSE'), 'MIT\n');
  git(upstream, ['add', '-A']);
  git(upstream, ['commit', '-q', '-m', 'upstream base']);

  git(root, ['clone', '-q', upstream, fork]);
  git(fork, ['checkout', '-q', '-b', 'develop']);
  writeFileSync(join(fork, 'fork-only.txt'), 'fork\n');
  git(fork, ['add', '-A']);
  git(fork, ['commit', '-q', '-m', 'fork commit']);
  const baseSha = git(fork, ['rev-parse', 'HEAD']);

  writeFileSync(join(upstream, 'upstream-only.txt'), 'upstream\n');
  if (kind === 'conflict') {
    writeFileSync(join(upstream, 'shared.txt'), 'upstream-side\n');
  } else {
    writeFileSync(join(upstream, 'shared.txt'), 'base\nupstream-note\n');
  }
  git(upstream, ['add', '-A']);
  git(upstream, ['commit', '-q', '-m', 'upstream advance']);
  const upstreamSha = git(upstream, ['rev-parse', 'HEAD']);

  git(fork, ['remote', 'add', 'upstream', upstream]);
  git(fork, ['fetch', '-q', 'upstream']);

  if (kind === 'conflict') {
    writeFileSync(join(fork, 'shared.txt'), 'fork-side\n');
    git(fork, ['add', '-A']);
    git(fork, ['commit', '-q', '-m', 'fork edits shared']);
  }

  return { fork, upstreamSha, baseSha: git(fork, ['rev-parse', 'develop']) || baseSha };
}

describe('upstream sync helpers (FORK-006)', () => {
  it('names a dedicated sync branch from the upstream SHA', () => {
    const name = syncBranchName('abcdef0123456789', new Date('2026-11-19T12:00:00Z'));
    expect(name).toBe('sync/upstream-abcdef01-20261119');
    expect(planSyncBranch({
      baseRef: 'develop',
      upstreamRef: 'upstream/main',
      upstreamSha: 'abcdef0123456789',
      now: new Date('2026-11-19T12:00:00Z'),
    }).mergeStrategy).toBe('merge-no-ff');
  });

  it('lists the UPSTREAM.md verification commands before promote', () => {
    expect(DEFAULT_VERIFY_COMMANDS).toEqual([
      'npm run typecheck',
      'npm test',
      'npm run test:unit',
      'npm run build',
      'npm run test:package',
    ]);
  });
});

describe('prepareUpstreamSync', () => {
  it('creates a trial branch that keeps base and upstream history', () => {
    const { fork, upstreamSha } = fixture('clean');
    const baseSha = git(fork, ['rev-parse', 'develop']);
    const prepared = prepareUpstreamSync({
      cwd: fork,
      baseRef: 'develop',
      upstreamRef: 'upstream/main',
      now: new Date('2026-11-19T12:00:00Z'),
      git: gitRunner(fork),
    });

    expect(prepared.ok).toBe(true);
    expect(prepared.status).toBe('merged');
    expect(prepared.historyPreserved).toBe(true);
    expect(prepared.plan.branchName).toBe(`sync/upstream-${upstreamSha.slice(0, 8)}-20261119`);
    expect(prepared.plan.mergeStrategy).toBe('merge-no-ff');
    expect(git(fork, ['merge-base', '--is-ancestor', baseSha, 'HEAD'])).toBe('');
    expect(git(fork, ['merge-base', '--is-ancestor', upstreamSha, 'HEAD'])).toBe('');
    // Merge commit — not a squash/rebase rewrite of either side.
    expect(git(fork, ['log', '-1', '--format=%p', 'HEAD']).split(' ')).toHaveLength(2);
    // LICENSE blob from upstream history stays reachable.
    expect(git(fork, ['cat-file', '-t', `${upstreamSha}:LICENSE`])).toBe('blob');
  });

  it('stops on conflict for manual resolution and still keeps both tips reachable', () => {
    const { fork, upstreamSha } = fixture('conflict');
    const baseBefore = git(fork, ['rev-parse', 'develop']);
    const prepared = prepareUpstreamSync({
      cwd: fork,
      baseRef: 'develop',
      upstreamRef: 'upstream/main',
      now: new Date('2026-11-19T12:00:00Z'),
      git: gitRunner(fork),
    });

    expect(prepared.ok).toBe(false);
    expect(prepared.status).toBe('conflict');
    expect(prepared.code).toBe('unresolved_conflict');
    expect(prepared.conflictedFiles).toContain('shared.txt');
    expect(prepared.historyPreserved).toBe(true);
    expect(git(fork, ['rev-parse', 'MERGE_HEAD'])).toBe(upstreamSha);
    expect(git(fork, ['rev-parse', 'HEAD'])).toBe(
      git(fork, ['rev-parse', prepared.plan.branchName]),
    );
    // Sync branch exists; tip still has fork history; no auto-resolve applied.
    expect(git(fork, ['merge-base', '--is-ancestor', baseBefore, 'HEAD'])).toBe('');
    expect(git(fork, ['show', ':2:shared.txt']).trim()).toMatch(/fork-side|upstream-side/);
  });

  it('refuses to start when the working tree is dirty', () => {
    const { fork } = fixture('clean');
    writeFileSync(join(fork, 'dirt.txt'), 'nope\n');
    const prepared = prepareUpstreamSync({
      cwd: fork,
      baseRef: 'develop',
      upstreamRef: 'upstream/main',
      git: gitRunner(fork),
    });
    expect(prepared.ok).toBe(false);
    expect(prepared.code).toBe('dirty_worktree');
  });
});

describe('evaluatePromoteToIntegration', () => {
  const mergedOk = {
    ok: true,
    status: 'merged' as const,
    historyPreserved: true,
    conflictedFiles: [] as string[],
  };

  it('blocks promote until verification has passed', () => {
    const blocked = evaluatePromoteToIntegration({ testsPassed: false, prepare: mergedOk });
    expect(blocked).toEqual({
      ok: false,
      code: 'tests_required',
      reason: expect.stringContaining('npm run typecheck'),
    });
  });

  it('blocks promote while conflicts remain', () => {
    const blocked = evaluatePromoteToIntegration({
      testsPassed: true,
      prepare: {
        ok: false,
        status: 'conflict',
        historyPreserved: true,
        conflictedFiles: ['shared.txt'],
      },
    });
    expect(blocked.ok).toBe(false);
    if (!blocked.ok) expect(blocked.code).toBe('unresolved_conflict');
  });

  it('blocks promote onto main even when tests passed', () => {
    const blocked = evaluatePromoteToIntegration({
      testsPassed: true,
      prepare: mergedOk,
      targetBranch: 'main',
    });
    expect(blocked.ok).toBe(false);
    if (!blocked.ok) expect(blocked.code).toBe('protected_target');
  });

  it('allows promote to develop only after a clean, tested sync', () => {
    const allowed = evaluatePromoteToIntegration({
      testsPassed: true,
      prepare: mergedOk,
      targetBranch: 'develop',
    });
    expect(allowed).toEqual({ ok: true, targetBranch: 'develop' });
  });
});
