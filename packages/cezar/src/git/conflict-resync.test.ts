import { execFile } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { promisify } from 'node:util';
import { afterEach, describe, expect, it } from 'vitest';
import { lookupSideEffect } from '../ops/side-effect-ledger.ts';
import {
  buildAiReviewRecord,
  type AiReviewRecord,
  type ReviewAgentIdentity,
} from './ai-review.ts';
import type { CiCheckRecord } from './ci-checks.ts';
import {
  attemptConflictResync,
  classifyConflictFiles,
  conflictResyncOperationId,
  evaluateConflictResync,
  isCriticalPathConflict,
} from './conflict-resync.ts';
import { pushArgvContainsForce } from './safe-push.ts';

/**
 * GIT-307 acceptance:
 * 1. critical-path conflict → needs_human,
 * 2. successful resync clears prior checks and books retest for the new SHA,
 * 3. force push is refused and never reaches argv.
 */

const run = promisify(execFile);
const GIT_ID = ['-c', 'user.name=test', '-c', 'user.email=test@local'];
const roots: string[] = [];

afterEach(() => {
  for (const root of roots.splice(0)) {
    rmSync(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 });
  }
});

const SHA_A = 'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa';
const SHA_B = 'bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb';

const author: ReviewAgentIdentity = {
  runner: 'claude',
  model: 'claude-sonnet-4',
  accountId: 'acct-author',
};

function reviewAt(sha: string): AiReviewRecord {
  const built = buildAiReviewRecord({
    headSha: sha,
    findings: [],
    author,
    reviewer: { runner: 'codex', model: 'gpt-5', accountId: 'rev' },
    reviewEvidence: 'independent review transcript',
  });
  expect(built.ok).toBe(true);
  if (!built.ok) throw new Error(built.reason);
  return built.review;
}

function ciRecord(sha: string): CiCheckRecord {
  const checks = [{ name: 'ci', state: 'success' as const, commitSha: sha }];
  return {
    headSha: sha,
    providerId: 'github-actions',
    buildId: 'gha-1',
    checks,
    rollup: 'success',
    aggregatedAt: '2026-11-18T00:00:00.000Z',
    readiness: { ready: true, headSha: sha, checks },
  };
}

async function tempResyncFixture(opts?: {
  criticalConflict?: boolean;
  ordinaryConflict?: boolean;
}): Promise<{
  dir: string;
  work: string;
  remote: string;
  dataDir: string;
  featureBranch: string;
  headSha: string;
  baseSha: string;
}> {
  const dir = mkdtempSync(join(tmpdir(), 'cez-conflict-resync-'));
  roots.push(dir);
  const remote = join(dir, 'remote.git');
  const work = join(dir, 'work');
  const dataDir = join(dir, 'data');
  await run('git', ['init', '--bare', '-b', 'develop', remote]);
  await run('git', ['clone', '-q', remote, work]);
  writeFileSync(join(work, 'README.md'), 'base\n');
  await run('git', ['add', '-A'], { cwd: work });
  await run('git', [...GIT_ID, 'commit', '-q', '-m', 'base'], { cwd: work });
  await run('git', ['push', '-q', '-u', 'origin', 'develop'], { cwd: work });

  const featureBranch = 'ai/git-307-resync';
  await run('git', ['checkout', '-q', '-b', featureBranch], { cwd: work });
  writeFileSync(join(work, 'feature.txt'), 'feat\n');
  await run('git', ['add', '-A'], { cwd: work });
  await run('git', [...GIT_ID, 'commit', '-q', '-m', 'feature'], { cwd: work });
  await run('git', ['push', '-q', '-u', 'origin', featureBranch], { cwd: work });
  const headSha = (await run('git', ['rev-parse', 'HEAD'], { cwd: work })).stdout.trim();

  // Advance develop with a divergent commit so the feature branch needs a sync.
  await run('git', ['checkout', '-q', 'develop'], { cwd: work });
  if (opts?.criticalConflict) {
    mkdirSync(join(work, 'migrations'), { recursive: true });
    writeFileSync(join(work, 'migrations', '001_init.sql'), 'create table a;\n');
    await run('git', ['add', '-A'], { cwd: work });
    await run('git', [...GIT_ID, 'commit', '-q', '-m', 'dev migration'], { cwd: work });
  } else if (opts?.ordinaryConflict) {
    writeFileSync(join(work, 'feature.txt'), 'dev-side\n');
    await run('git', ['add', '-A'], { cwd: work });
    await run('git', [...GIT_ID, 'commit', '-q', '-m', 'dev edits feature.txt'], { cwd: work });
  } else {
    writeFileSync(join(work, 'develop-only.txt'), 'from-dev\n');
    await run('git', ['add', '-A'], { cwd: work });
    await run('git', [...GIT_ID, 'commit', '-q', '-m', 'dev advance'], { cwd: work });
  }
  await run('git', ['push', '-q', 'origin', 'develop'], { cwd: work });
  const baseSha = (await run('git', ['rev-parse', 'HEAD'], { cwd: work })).stdout.trim();

  if (opts?.criticalConflict) {
    await run('git', ['checkout', '-q', featureBranch], { cwd: work });
    mkdirSync(join(work, 'migrations'), { recursive: true });
    writeFileSync(join(work, 'migrations', '001_init.sql'), 'create table b;\n');
    await run('git', ['add', '-A'], { cwd: work });
    await run('git', [...GIT_ID, 'commit', '-q', '-m', 'feature migration'], { cwd: work });
    await run('git', ['push', '-q', 'origin', featureBranch], { cwd: work });
  } else if (opts?.ordinaryConflict) {
    await run('git', ['checkout', '-q', featureBranch], { cwd: work });
    writeFileSync(join(work, 'feature.txt'), 'feature-side\n');
    await run('git', ['add', '-A'], { cwd: work });
    await run('git', [...GIT_ID, 'commit', '-q', '-m', 'feature edits feature.txt'], { cwd: work });
    await run('git', ['push', '-q', 'origin', featureBranch], { cwd: work });
  } else {
    await run('git', ['checkout', '-q', featureBranch], { cwd: work });
  }

  const tip = (await run('git', ['rev-parse', 'HEAD'], { cwd: work })).stdout.trim();
  return { dir, work, remote, dataDir, featureBranch, headSha: tip, baseSha };
}

describe('isCriticalPathConflict / classifyConflictFiles', () => {
  it('flags migrations, auth, billing and shared config', () => {
    expect(isCriticalPathConflict('migrations/001_init.sql')).toBe(true);
    expect(isCriticalPathConflict('db/migrate/20240101_users.rb')).toBe(true);
    expect(isCriticalPathConflict('src/auth/session.ts')).toBe(true);
    expect(isCriticalPathConflict('packages/billing/invoice.ts')).toBe(true);
    expect(isCriticalPathConflict('config/shared.yaml')).toBe(true);
    expect(isCriticalPathConflict('shared-config/app.json')).toBe(true);
    expect(isCriticalPathConflict('src/ui/button.tsx')).toBe(false);
    expect(isCriticalPathConflict('README.md')).toBe(false);
  });

  it('splits critical vs ordinary paths', () => {
    const { critical, ordinary } = classifyConflictFiles([
      'migrations/001.sql',
      'src/ui/page.tsx',
      'src/auth/login.ts',
      'src/ui/page.tsx',
    ]);
    expect(critical).toEqual(['migrations/001.sql', 'src/auth/login.ts']);
    expect(ordinary).toEqual(['src/ui/page.tsx']);
  });
});

describe('evaluateConflictResync', () => {
  it('refuses force and escalates critical conflicts to needs_human', () => {
    const forced = evaluateConflictResync({
      force: true,
      actor: 'agent',
      featureBranch: 'ai/git-307',
      headSha: SHA_A,
      baseSha: SHA_B,
      baseIsAncestor: false,
    });
    expect(forced.ok).toBe(false);
    if (forced.ok) throw new Error('expected refusal');
    expect(forced.code).toBe('force_refused');

    const critical = evaluateConflictResync({
      actor: 'agent',
      featureBranch: 'ai/git-307',
      headSha: SHA_A,
      baseSha: SHA_B,
      baseIsAncestor: false,
      conflictFiles: ['migrations/001.sql', 'readme.md'],
    });
    expect(critical.ok).toBe(false);
    if (critical.ok) throw new Error('expected needs_human');
    expect(critical.code).toBe('needs_human');
    expect(critical.phase).toBe('needs_human');
    expect(critical.criticalFiles).toEqual(['migrations/001.sql']);
  });

  it('reports ordinary conflicts separately and allows sync when mergeable', () => {
    const ordinary = evaluateConflictResync({
      actor: 'developer',
      featureBranch: 'ai/git-307',
      headSha: SHA_A,
      baseSha: SHA_B,
      baseIsAncestor: false,
      conflictFiles: ['src/ui/page.tsx'],
    });
    expect(ordinary.ok).toBe(false);
    if (ordinary.ok) throw new Error('expected conflict');
    expect(ordinary.code).toBe('conflict');
    expect(ordinary.phase).toBe('conflict');

    const sync = evaluateConflictResync({
      actor: 'agent',
      featureBranch: 'ai/git-307',
      headSha: SHA_A,
      baseSha: SHA_B,
      baseIsAncestor: false,
    });
    expect(sync.ok).toBe(true);
    if (!sync.ok) throw new Error('expected sync');
    expect(sync.action).toBe('sync');
    expect(sync.phase).toBe('synced_pending_retest');
  });
});

describe('attemptConflictResync — critical path → needs_human', () => {
  it('leaves a migration conflict for a human and does not push', async () => {
    const fx = await tempResyncFixture({ criticalConflict: true });
    const result = await attemptConflictResync({
      repoRoot: fx.work,
      dataDir: fx.dataDir,
      featureBranch: fx.featureBranch,
      baseBranch: 'develop',
      headSha: fx.headSha,
      actor: 'agent',
      taskId: 'GIT-307',
      projectId: 'demo',
      previousAiReview: reviewAt(fx.headSha),
      previousCiRecord: ciRecord(fx.headSha),
      env: {},
    });

    expect(result.ok).toBe(false);
    if (result.ok) throw new Error('expected needs_human');
    expect(result.code).toBe('needs_human');
    expect(result.phase).toBe('needs_human');
    expect(result.criticalFiles?.some((f) => f.includes('migrations'))).toBe(true);

    const mergeHead = await run('git', ['rev-parse', '-q', '--verify', 'MERGE_HEAD'], {
      cwd: fx.work,
    }).catch(() => null);
    expect(mergeHead).not.toBeNull();

    const remoteTip = (
      await run('git', ['ls-remote', '--heads', fx.remote, `refs/heads/${fx.featureBranch}`])
    ).stdout.trim();
    // Remote still at the pre-conflict feature tip — no force, no rewrite.
    expect(remoteTip.startsWith(fx.headSha.slice(0, 7)) || remoteTip.includes(fx.headSha.slice(0, 12))).toBe(
      true,
    );
  });
});

describe('attemptConflictResync — new SHA retested, no force push', () => {
  it('merges develop, clears prior CI/review, books pendingRetestSha, never force-pushes', async () => {
    const fx = await tempResyncFixture();
    const priorReview = reviewAt(fx.headSha);
    const priorCi = ciRecord(fx.headSha);

    const result = await attemptConflictResync({
      repoRoot: fx.work,
      dataDir: fx.dataDir,
      featureBranch: fx.featureBranch,
      baseBranch: 'develop',
      headSha: fx.headSha,
      actor: 'agent',
      taskId: 'GIT-307',
      projectId: 'demo',
      previousAiReview: priorReview,
      previousCiRecord: priorCi,
      env: {},
    });

    if (!result.ok) throw new Error(`${result.code}: ${result.reason}`);
    expect(result.ok).toBe(true);
    expect(result.outcome).toBe('synced');
    expect(result.phase).toBe('synced_pending_retest');
    expect(result.pendingRetestSha).toBe(result.headSha);
    expect(result.headSha).not.toBe(fx.headSha);
    expect(result.previousHeadSha).toBe(fx.headSha);
    expect(result.aiReview).toBeNull();
    expect(result.ciRecord).toBeNull();
    expect(result.argv).toBeDefined();
    expect(pushArgvContainsForce(result.argv ?? [])).toBe(false);

    const remoteSha = (
      (
        await run('git', ['ls-remote', '--heads', 'origin', `refs/heads/${fx.featureBranch}`], {
          cwd: fx.work,
        })
      ).stdout
        .trim()
        .split(/[\s\t]/)[0] ?? ''
    ).toLowerCase();
    expect(remoteSha).toBe(result.headSha);

    // Duplicate delivery replays without a second merge/push mutation.
    const again = await attemptConflictResync({
      repoRoot: fx.work,
      dataDir: fx.dataDir,
      featureBranch: fx.featureBranch,
      baseBranch: 'develop',
      headSha: result.headSha,
      actor: 'agent',
      taskId: 'GIT-307',
      projectId: 'demo',
      previousAiReview: priorReview,
      previousCiRecord: priorCi,
      env: {},
      operationId: result.operationId,
    });
    expect(again.ok).toBe(true);
    if (!again.ok) throw new Error(again.reason);
    expect(again.outcome).toBe('replayed');
    expect(again.headSha).toBe(result.headSha);
    expect(again.pendingRetestSha).toBe(result.headSha);
    expect(again.aiReview).toBeNull();
    expect(again.ciRecord).toBeNull();

    expect(
      lookupSideEffect(
        fx.dataDir,
        conflictResyncOperationId({
          projectId: 'demo',
          taskId: 'GIT-307',
          featureBranch: fx.featureBranch,
          baseSha: fx.baseSha,
        }),
      )?.status,
    ).toBe('succeeded');
  });

  it('refuses an explicit force request before touching git', async () => {
    const fx = await tempResyncFixture();
    const before = (await run('git', ['rev-parse', 'HEAD'], { cwd: fx.work })).stdout.trim();
    const result = await attemptConflictResync({
      repoRoot: fx.work,
      dataDir: fx.dataDir,
      featureBranch: fx.featureBranch,
      baseBranch: 'develop',
      headSha: fx.headSha,
      actor: 'agent',
      taskId: 'GIT-307',
      force: true,
      env: {},
    });
    expect(result.ok).toBe(false);
    if (result.ok) throw new Error('expected force refusal');
    expect(result.code).toBe('force_refused');
    const after = (await run('git', ['rev-parse', 'HEAD'], { cwd: fx.work })).stdout.trim();
    expect(after).toBe(before);
  });
});
