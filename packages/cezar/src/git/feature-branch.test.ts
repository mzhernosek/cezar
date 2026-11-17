import { execFile } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { promisify } from 'node:util';
import { afterEach, describe, expect, it } from 'vitest';
import {
  featureBranchName,
  pushFeatureOperationId,
  resolveFeatureBranch,
  slugifyBranchSegment,
} from './feature-branch.ts';

const run = promisify(execFile);
const GIT_ID = ['-c', 'user.name=test', '-c', 'user.email=test@local'];
const roots: string[] = [];

afterEach(() => {
  for (const root of roots.splice(0)) {
    rmSync(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 });
  }
});

async function fixtureRepo(): Promise<{ root: string; remote: string }> {
  const dir = mkdtempSync(join(tmpdir(), 'cez-feat-branch-'));
  roots.push(dir);
  const remote = join(dir, 'remote.git');
  const root = join(dir, 'work');
  await run('git', ['init', '--bare', '-b', 'main', remote]);
  await run('git', ['clone', '-q', remote, root]);
  writeFileSync(join(root, 'README'), 'base\n');
  await run('git', ['add', '-A'], { cwd: root });
  await run('git', [...GIT_ID, 'commit', '-q', '-m', 'base'], { cwd: root });
  await run('git', ['push', '-q', '-u', 'origin', 'main'], { cwd: root });
  return { root, remote };
}

describe('featureBranchName (FR-302)', () => {
  it('builds ai/{taskId}-{slug} and rejects unprotected prefixes', () => {
    expect(featureBranchName({ taskId: 'GIT-301', slug: 'Safe Push!' })).toBe(
      'ai/git-301-safe-push',
    );
    expect(featureBranchName({ taskId: 'GIT-301' })).toBe('ai/git-301');
    expect(featureBranchName({ taskId: 'GIT-301', prefix: 'cez/' })).toBe('cez/git-301');
    expect(featureBranchName({ taskId: 'GIT-301', prefix: 'main/' })).toBeNull();
    expect(featureBranchName({ taskId: '!!!' })).toBeNull();
  });

  it('slugify strips unsafe characters', () => {
    expect(slugifyBranchSegment(' Hello / World ')).toBe('hello-world');
    expect(slugifyBranchSegment('')).toBe('');
  });

  it('pushFeatureOperationId is stable for the same tip', () => {
    const a = pushFeatureOperationId({
      projectId: 'demo',
      taskId: 'GIT-301',
      branch: 'ai/git-301',
      headSha: 'ABCDEF1234567',
    });
    const b = pushFeatureOperationId({
      projectId: 'demo',
      taskId: 'GIT-301',
      branch: 'ai/git-301',
      headSha: 'abcdef1234567',
    });
    expect(a).toBe(b);
    expect(a).toContain('push_feature:demo:GIT-301:ai/git-301:abcdef1234567');
  });
});

describe('resolveFeatureBranch idempotency (real git)', () => {
  it('reuses an existing local branch of the primary name', async () => {
    const { root } = await fixtureRepo();
    const name = featureBranchName({ taskId: 'GIT-301', slug: 'safe-push' })!;
    await run('git', ['checkout', '-q', '-b', name], { cwd: root });

    const first = await resolveFeatureBranch({
      repoRoot: root,
      taskId: 'GIT-301',
      slug: 'safe-push',
    });
    const second = await resolveFeatureBranch({
      repoRoot: root,
      taskId: 'GIT-301',
      slug: 'safe-push',
    });
    expect(first).toMatchObject({ ok: true, branch: name, reused: true, localExists: true });
    expect(second).toMatchObject({ ok: true, branch: name, reused: true });
  });

  it('reuses a remote-only feature branch without inventing a new name', async () => {
    const { root } = await fixtureRepo();
    const name = featureBranchName({ taskId: 'TASK-9', slug: 'remote' })!;
    await run('git', ['checkout', '-q', '-b', name], { cwd: root });
    await run('git', ['push', '-q', '-u', 'origin', name], { cwd: root });
    await run('git', ['checkout', '-q', 'main'], { cwd: root });
    await run('git', ['branch', '-q', '-D', name], { cwd: root });

    const resolved = await resolveFeatureBranch({
      repoRoot: root,
      taskId: 'TASK-9',
      slug: 'remote',
    });
    expect(resolved).toMatchObject({
      ok: true,
      branch: name,
      reused: true,
      localExists: false,
      remoteExists: true,
    });
  });

  it('adds a collision suffix when a nested ref blocks the primary name', async () => {
    const { root } = await fixtureRepo();
    // A child under the primary path blocks creating the exact primary ref.
    await run('git', ['checkout', '-q', '-b', 'ai/git-301-blocked/nested'], { cwd: root });
    const resolved = await resolveFeatureBranch({
      repoRoot: root,
      taskId: 'GIT-301',
      slug: 'blocked',
      collisionKey: 'deadbeef-1111-4111-8111-deadbeefdead',
    });
    expect(resolved.ok).toBe(true);
    if (!resolved.ok) throw new Error('expected ok');
    expect(resolved.primary).toBe('ai/git-301-blocked');
    expect(resolved.branch).toBe('ai/git-301-blocked-deadbeef');
    expect(resolved.reused).toBe(false);
  });
});
