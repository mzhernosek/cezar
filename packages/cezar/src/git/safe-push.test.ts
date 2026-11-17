import { execFile } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { promisify } from 'node:util';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { beginSideEffect, lookupSideEffect } from '../ops/side-effect-ledger.ts';
import { featureBranchName, pushFeatureOperationId } from './feature-branch.ts';
import {
  buildSafePushArgv,
  pushArgvContainsForce,
  safePushFeature,
} from './safe-push.ts';

/**
 * GIT-301 acceptance — temporary Git repo confirms:
 * 1. reconcile after a crashed mid-push (stranded pending → remote tip),
 * 2. force push is refused and never reaches argv,
 * 3. protected targets are refused before git runs.
 */

const run = promisify(execFile);
const GIT_ID = ['-c', 'user.name=test', '-c', 'user.email=test@local'];
const roots: string[] = [];

afterEach(() => {
  vi.unstubAllEnvs();
  for (const root of roots.splice(0)) {
    rmSync(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 });
  }
});

async function tempPushFixture(branch: string): Promise<{
  dir: string;
  work: string;
  remote: string;
  dataDir: string;
  headSha: string;
}> {
  const dir = mkdtempSync(join(tmpdir(), 'cez-safe-push-'));
  roots.push(dir);
  const remote = join(dir, 'remote.git');
  const work = join(dir, 'work');
  const dataDir = join(dir, 'data');
  await run('git', ['init', '--bare', '-b', 'main', remote]);
  await run('git', ['clone', '-q', remote, work]);
  writeFileSync(join(work, 'base.txt'), 'base\n');
  await run('git', ['add', '-A'], { cwd: work });
  await run('git', [...GIT_ID, 'commit', '-q', '-m', 'base'], { cwd: work });
  await run('git', ['push', '-q', '-u', 'origin', 'main'], { cwd: work });

  const onBranch = (
    await run('git', ['rev-parse', '--abbrev-ref', 'HEAD'], { cwd: work })
  ).stdout.trim();
  if (onBranch !== branch) {
    await run('git', ['checkout', '-q', '-b', branch], { cwd: work });
  }
  writeFileSync(join(work, 'feature.txt'), 'feat\n');
  await run('git', ['add', '-A'], { cwd: work });
  await run('git', [...GIT_ID, 'commit', '-q', '-m', 'feature'], { cwd: work });
  const headSha = (await run('git', ['rev-parse', 'HEAD'], { cwd: work })).stdout.trim();
  return { dir, work, remote, dataDir, headSha };
}

describe('buildSafePushArgv', () => {
  it('never emits force flags', () => {
    const argv = buildSafePushArgv('origin', 'ai/git-301');
    expect(Array.isArray(argv)).toBe(true);
    if (!Array.isArray(argv)) throw new Error('expected argv');
    expect(pushArgvContainsForce(argv)).toBe(false);
    expect(argv).toEqual(['-c', 'credential.interactive=false', 'push', '-u', 'origin', 'ai/git-301']);
    expect(pushArgvContainsForce(['push', '--force', 'origin', 'ai/x'])).toBe(true);
    expect(pushArgvContainsForce(['push', '--force-with-lease=main', 'origin', 'ai/x'])).toBe(true);
  });
});

describe('safePushFeature — protected target refusal', () => {
  it('refuses an agent push to main before touching the remote', async () => {
    const { work, dataDir, headSha } = await tempPushFixture('main');
    // Ensure we are on main with the fixture tip.
    await run('git', ['checkout', '-q', 'main'], { cwd: work });
    const tip = (await run('git', ['rev-parse', 'HEAD'], { cwd: work })).stdout.trim();

    const result = await safePushFeature({
      repoRoot: work,
      dataDir,
      branch: 'main',
      headSha: tip || headSha,
      actor: 'agent',
      taskId: 'GIT-301',
      projectId: 'demo',
      env: {},
    });
    expect(result.ok).toBe(false);
    if (result.ok) throw new Error('expected refusal');
    expect(result.code).toBe('policy_denied');
    expect(result.reason).toMatch(/protected ref main/i);

    // Remote still has only main from the initial push — no ledger claim.
    expect(lookupSideEffect(dataDir, pushFeatureOperationId({
      projectId: 'demo',
      taskId: 'GIT-301',
      branch: 'main',
      headSha: tip,
    }))).toBeUndefined();
    const remoteBranches = (
      await run('git', ['ls-remote', '--heads', 'origin'], { cwd: work })
    ).stdout;
    expect(remoteBranches).not.toMatch(/refs\/heads\/ai\//);
  });
});

describe('safePushFeature — no force push', () => {
  it('refuses an explicit force request and keeps argv force-free on a real push', async () => {
    const branch = featureBranchName({ taskId: 'GIT-301', slug: 'force' })!;
    const { work, dataDir, headSha } = await tempPushFixture(branch);

    const forced = await safePushFeature({
      repoRoot: work,
      dataDir,
      branch,
      headSha,
      actor: 'agent',
      taskId: 'GIT-301',
      force: true,
      env: {},
    });
    expect(forced).toMatchObject({ ok: false, code: 'force_refused' });

    const pushed = await safePushFeature({
      repoRoot: work,
      dataDir,
      branch,
      headSha,
      actor: 'agent',
      taskId: 'GIT-301',
      projectId: 'demo',
      env: {},
    });
    expect(pushed.ok).toBe(true);
    if (!pushed.ok) throw new Error('expected push');
    expect(pushed.outcome).toBe('pushed');
    expect(pushArgvContainsForce(pushed.argv)).toBe(false);
    expect(pushed.argv).not.toContain('--force');
    expect(pushed.argv).not.toContain('-f');

    const remoteSha = (
      await run('git', ['ls-remote', 'origin', `refs/heads/${branch}`], { cwd: work })
    ).stdout
      .trim()
      .split(/\s+/)[0] ?? '';
    expect(remoteSha.toLowerCase()).toBe(headSha.toLowerCase());
  });
});

describe('safePushFeature — reconcile after crash mid-push', () => {
  it('reconstructs success when restart finds the tip already on the remote', async () => {
    const branch = featureBranchName({ taskId: 'GIT-301', slug: 'reconcile' })!;
    const { work, dataDir, headSha } = await tempPushFixture(branch);
    const operationId = pushFeatureOperationId({
      projectId: 'demo',
      taskId: 'GIT-301',
      branch,
      headSha,
    });

    // Crash after the remote write landed but before completeSideEffect:
    // claim pending, push with raw git, leave the ledger stranded.
    expect(
      beginSideEffect(dataDir, {
        operationId,
        kind: 'push_feature',
        actor: 'agent',
        projectId: 'demo',
        taskId: 'GIT-301',
        headSha,
        env: {},
      }).status,
    ).toBe('proceed');
    await run('git', ['push', '-q', '-u', 'origin', branch], { cwd: work });
    expect(lookupSideEffect(dataDir, operationId)?.status).toBe('pending');

    const afterCrash = await safePushFeature({
      repoRoot: work,
      dataDir,
      branch,
      headSha,
      actor: 'agent',
      taskId: 'GIT-301',
      projectId: 'demo',
      operationId,
      env: {},
    });
    expect(afterCrash.ok).toBe(true);
    if (!afterCrash.ok) throw new Error('expected reconcile');
    expect(afterCrash.outcome).toBe('already_on_remote');
    expect(lookupSideEffect(dataDir, operationId)?.status).toBe('succeeded');

    // A later retry replays — no second mutation.
    const replay = await safePushFeature({
      repoRoot: work,
      dataDir,
      branch,
      headSha,
      actor: 'agent',
      taskId: 'GIT-301',
      projectId: 'demo',
      operationId,
      env: {},
    });
    expect(replay).toMatchObject({ ok: true, outcome: 'replayed' });
  });

  it('refuses to force-push when a stranded pending finds a diverged remote', async () => {
    const branch = featureBranchName({ taskId: 'GIT-301', slug: 'diverged' })!;
    const { dir, work, remote, dataDir, headSha } = await tempPushFixture(branch);
    const operationId = pushFeatureOperationId({
      projectId: 'demo',
      taskId: 'GIT-301',
      branch,
      headSha,
    });

    beginSideEffect(dataDir, {
      operationId,
      kind: 'push_feature',
      actor: 'agent',
      projectId: 'demo',
      taskId: 'GIT-301',
      headSha,
      env: {},
    });

    // Someone else landed a different tip on the same feature branch name.
    const other = join(dir, 'other');
    await run('git', ['clone', '-q', remote, other]);
    await run('git', ['checkout', '-q', '-b', branch], { cwd: other });
    writeFileSync(join(other, 'other.txt'), 'theirs\n');
    await run('git', ['add', '-A'], { cwd: other });
    await run('git', [...GIT_ID, 'commit', '-q', '-m', 'theirs'], { cwd: other });
    await run('git', ['push', '-q', '-u', 'origin', branch], { cwd: other });

    const result = await safePushFeature({
      repoRoot: work,
      dataDir,
      branch,
      headSha,
      actor: 'agent',
      taskId: 'GIT-301',
      projectId: 'demo',
      operationId,
      env: {},
    });
    expect(result.ok).toBe(false);
    if (result.ok) throw new Error('expected diverged');
    expect(result.code).toBe('diverged');
    expect(result.reason).toMatch(/no force push/i);
    expect(result.argv && pushArgvContainsForce(result.argv)).toBe(false);

    // Remote tip stays theirs — we did not overwrite.
    const remoteSha = (
      (
        await run('git', ['ls-remote', 'origin', `refs/heads/${branch}`], { cwd: work })
      ).stdout
        .trim()
        .split(/\s+/)[0] ?? ''
    ).toLowerCase();
    expect(remoteSha).not.toBe(headSha.toLowerCase());
  });
});
