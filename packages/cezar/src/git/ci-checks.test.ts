import { describe, expect, it } from 'vitest';
import { createGithubActionsCiProvider } from '../ci/index.ts';
import {
  aggregateCiChecksForSha,
  evaluateStoredCiAggregation,
  invalidateCiChecksOnShaChange,
  mergeCiChecksByName,
  type CiCheckRecord,
} from './ci-checks.ts';

/**
 * GIT-304 acceptance:
 * - CI skipped / missing / wrong SHA / revoked token block readiness
 * - GitHub forge answers only through the CI-401 read seam
 */

const SHA_A = 'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa';
const SHA_B = 'bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb';

describe('mergeCiChecksByName', () => {
  it('keeps the worse state when the same check name appears twice', () => {
    const merged = mergeCiChecksByName([
      { name: 'ci', state: 'success', commitSha: SHA_A },
      { name: 'ci', state: 'failure', commitSha: SHA_A },
      { name: 'lint', state: 'success', commitSha: SHA_A },
    ]);
    expect(merged).toEqual([
      { name: 'ci', state: 'failure', commitSha: SHA_A },
      { name: 'lint', state: 'success', commitSha: SHA_A },
    ]);
  });
});

describe('aggregateCiChecksForSha (GitHub forge via read seam)', () => {
  it('is ready when forge checks for the head SHA all succeed', async () => {
    const provider = createGithubActionsCiProvider();
    provider.putBuild({
      buildId: 'gha-1',
      commitSha: SHA_A,
      workflow: 'ci.yml',
      state: 'success',
      checks: [
        { name: 'ci', state: 'success', commitSha: SHA_A },
        { name: 'lint', state: 'success', commitSha: SHA_A },
      ],
      artifacts: [],
      operationId: 'seed-ok',
    });

    const result = await aggregateCiChecksForSha({
      provider,
      headSha: SHA_A,
      requiredNames: ['ci', 'lint'],
      now: () => 1_700_000_000_000,
    });

    expect(result.ready).toBe(true);
    if (!result.ready) throw new Error('expected ready');
    expect(result.headSha).toBe(SHA_A);
    expect(result.buildId).toBe('gha-1');
    expect(result.providerId).toBe('github-actions');
    expect(result.rollup).toBe('success');
    expect(result.record.headSha).toBe(SHA_A);
    expect(result.record.readiness.ready).toBe(true);
  });

  it('blocks when a check was skipped', async () => {
    const provider = createGithubActionsCiProvider();
    provider.putBuild({
      buildId: 'gha-1',
      commitSha: SHA_A,
      workflow: 'ci.yml',
      state: 'skipped',
      checks: [{ name: 'ci', state: 'skipped', commitSha: SHA_A }],
      artifacts: [],
      operationId: 'seed-skip',
    });

    const result = await aggregateCiChecksForSha({ provider, headSha: SHA_A });
    expect(result.ready).toBe(false);
    if (result.ready) throw new Error('expected block');
    expect(result.code).toBe('skipped');
  });

  it('blocks when a required check is missing', async () => {
    const provider = createGithubActionsCiProvider();
    provider.putBuild({
      buildId: 'gha-1',
      commitSha: SHA_A,
      workflow: 'ci.yml',
      state: 'success',
      checks: [{ name: 'ci', state: 'success', commitSha: SHA_A }],
      artifacts: [],
      operationId: 'seed-missing',
    });

    const result = await aggregateCiChecksForSha({
      provider,
      headSha: SHA_A,
      requiredNames: ['ci', 'e2e'],
    });
    expect(result.ready).toBe(false);
    if (result.ready) throw new Error('expected block');
    expect(result.code).toBe('missing');
    expect(result.reason).toMatch(/e2e/);
  });

  it('blocks wrong SHA via getBuildStatus and getCommitSha', async () => {
    const provider = createGithubActionsCiProvider();
    provider.putBuild({
      buildId: 'gha-b',
      commitSha: SHA_B,
      workflow: 'ci.yml',
      state: 'success',
      checks: [{ name: 'ci', state: 'success', commitSha: SHA_B }],
      artifacts: [],
      operationId: 'seed-b',
    });

    const noBuild = await aggregateCiChecksForSha({ provider, headSha: SHA_A });
    expect(noBuild.ready).toBe(false);
    if (noBuild.ready) throw new Error('expected empty');
    expect(noBuild.code).toBe('empty');

    const wrongId = await aggregateCiChecksForSha({
      provider,
      headSha: SHA_A,
      buildId: 'gha-b',
    });
    expect(wrongId.ready).toBe(false);
    if (wrongId.ready) throw new Error('expected wrong_sha');
    expect(wrongId.code).toBe('wrong_sha');
  });

  it('blocks when the forge token is revoked', async () => {
    const provider = createGithubActionsCiProvider({ tokenRevoked: true });
    provider.putBuild({
      buildId: 'gha-1',
      commitSha: SHA_A,
      workflow: 'ci.yml',
      state: 'success',
      checks: [{ name: 'ci', state: 'success', commitSha: SHA_A }],
      artifacts: [],
      operationId: 'seed',
    });

    const result = await aggregateCiChecksForSha({ provider, headSha: SHA_A });
    expect(result.ready).toBe(false);
    if (result.ready) throw new Error('expected token_revoked');
    expect(result.code).toBe('token_revoked');
    expect(result.reason).toMatch(/revoked/i);
  });

  it('reads only through CiProvider (no direct forge bypass)', async () => {
    let statusCalls = 0;
    let shaCalls = 0;
    const inner = createGithubActionsCiProvider();
    inner.putBuild({
      buildId: 'gha-1',
      commitSha: SHA_A,
      workflow: 'ci.yml',
      state: 'success',
      checks: [{ name: 'ci', state: 'success', commitSha: SHA_A }],
      artifacts: [],
      operationId: 'seed',
    });
    const provider = {
      id: inner.id,
      capabilities: () => inner.capabilities(),
      getBuildStatus: async (input: Parameters<typeof inner.getBuildStatus>[0]) => {
        statusCalls += 1;
        return inner.getBuildStatus(input);
      },
      getCommitSha: async (input: Parameters<typeof inner.getCommitSha>[0]) => {
        shaCalls += 1;
        return inner.getCommitSha(input);
      },
    };

    const result = await aggregateCiChecksForSha({
      provider,
      headSha: SHA_A,
      buildId: 'gha-1',
    });
    expect(result.ready).toBe(true);
    expect(statusCalls).toBe(1);
    expect(shaCalls).toBe(1);
  });
});

describe('stored aggregation + SHA invalidation', () => {
  it('clears readiness when the head SHA changes', async () => {
    const provider = createGithubActionsCiProvider();
    provider.putBuild({
      buildId: 'gha-1',
      commitSha: SHA_A,
      workflow: 'ci.yml',
      state: 'success',
      checks: [{ name: 'ci', state: 'success', commitSha: SHA_A }],
      artifacts: [],
      operationId: 'seed',
    });
    const first = await aggregateCiChecksForSha({ provider, headSha: SHA_A });
    expect(first.ready).toBe(true);
    if (!first.ready) throw new Error('expected ready');

    const stale = evaluateStoredCiAggregation({
      currentHeadSha: SHA_B,
      record: first.record,
    });
    expect(stale.ready).toBe(false);
    if (stale.ready) throw new Error('expected stale');
    expect(stale.stale).toBe(true);
    expect(stale.code).toBe('wrong_sha');

    expect(invalidateCiChecksOnShaChange(first.record, SHA_B)).toBeNull();
    expect(invalidateCiChecksOnShaChange(first.record, SHA_A)).toEqual(first.record);
  });

  it('keeps a matching stored record ready without re-fetch', () => {
    const record: CiCheckRecord = {
      headSha: SHA_A,
      providerId: 'github-actions',
      buildId: 'gha-1',
      checks: [{ name: 'ci', state: 'success', commitSha: SHA_A }],
      rollup: 'success',
      aggregatedAt: '2026-11-18T00:00:00.000Z',
      readiness: { ready: true, headSha: SHA_A, checks: [{ name: 'ci', state: 'success', commitSha: SHA_A }] },
    };
    const result = evaluateStoredCiAggregation({
      currentHeadSha: SHA_A,
      record,
      requiredNames: ['ci'],
    });
    expect(result.ready).toBe(true);
  });
});
