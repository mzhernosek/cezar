import { describe, expect, it } from 'vitest';
import {
  ciShasMatch,
  evaluateCiChecksReadiness,
  normalizeCiSha,
  rollupCiCheckState,
} from './read-checks.ts';
import type { CiCheck } from './types.ts';

/**
 * CI-401 / GIT-304 read seam:
 * skipped, missing, wrong SHA and revoked token block readiness.
 */

const SHA_A = 'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa';
const SHA_B = 'bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb';

function check(over: Partial<CiCheck> = {}): CiCheck {
  return {
    name: 'ci',
    state: 'success',
    commitSha: SHA_A,
    ...over,
  };
}

describe('SHA helpers', () => {
  it('normalizes and matches prefixes', () => {
    expect(normalizeCiSha(` ${SHA_A.toUpperCase()} `)).toBe(SHA_A);
    expect(ciShasMatch(SHA_A, SHA_A.slice(0, 12))).toBe(true);
    expect(ciShasMatch(SHA_A, SHA_B)).toBe(false);
    expect(ciShasMatch('short', SHA_A)).toBe(false);
  });
});

describe('evaluateCiChecksReadiness', () => {
  it('is ready when every check matches the expected SHA and succeeds', () => {
    const result = evaluateCiChecksReadiness({
      expectedSha: SHA_A,
      checks: [check(), check({ name: 'lint' })],
      requiredNames: ['ci', 'lint'],
    });
    expect(result).toEqual({
      ready: true,
      headSha: SHA_A,
      checks: [check(), check({ name: 'lint' })],
    });
  });

  it('blocks on revoked token', () => {
    const result = evaluateCiChecksReadiness({
      expectedSha: SHA_A,
      checks: [check()],
      tokenRevoked: true,
    });
    expect(result.ready).toBe(false);
    if (result.ready) throw new Error('expected block');
    expect(result.code).toBe('token_revoked');
  });

  it('blocks on wrong SHA', () => {
    const result = evaluateCiChecksReadiness({
      expectedSha: SHA_A,
      checks: [check({ commitSha: SHA_B })],
    });
    expect(result.ready).toBe(false);
    if (result.ready) throw new Error('expected block');
    expect(result.code).toBe('wrong_sha');
  });

  it('blocks on skipped checks', () => {
    const result = evaluateCiChecksReadiness({
      expectedSha: SHA_A,
      checks: [check({ state: 'skipped' })],
    });
    expect(result.ready).toBe(false);
    if (result.ready) throw new Error('expected block');
    expect(result.code).toBe('skipped');
  });

  it('blocks when a required check is missing', () => {
    const result = evaluateCiChecksReadiness({
      expectedSha: SHA_A,
      checks: [check()],
      requiredNames: ['ci', 'e2e'],
    });
    expect(result.ready).toBe(false);
    if (result.ready) throw new Error('expected block');
    expect(result.code).toBe('missing');
    expect(result.reason).toMatch(/e2e/);
  });

  it('blocks on empty check list', () => {
    const result = evaluateCiChecksReadiness({ expectedSha: SHA_A, checks: [] });
    expect(result.ready).toBe(false);
    if (result.ready) throw new Error('expected block');
    expect(result.code).toBe('empty');
  });

  it('blocks while checks are pending or failed', () => {
    expect(
      evaluateCiChecksReadiness({
        expectedSha: SHA_A,
        checks: [check({ state: 'in_progress' })],
      }).ready,
    ).toBe(false);
    const failed = evaluateCiChecksReadiness({
      expectedSha: SHA_A,
      checks: [check({ state: 'failure' })],
    });
    expect(failed.ready).toBe(false);
    if (failed.ready) throw new Error('expected block');
    expect(failed.code).toBe('failed');
  });
});

describe('rollupCiCheckState', () => {
  it('prefers failure over pending and skipped', () => {
    expect(rollupCiCheckState([])).toBe('unknown');
    expect(
      rollupCiCheckState([
        check({ state: 'success' }),
        check({ name: 'x', state: 'failure' }),
      ]),
    ).toBe('failure');
    expect(
      rollupCiCheckState([
        check({ state: 'success' }),
        check({ name: 'x', state: 'queued' }),
      ]),
    ).toBe('in_progress');
    expect(rollupCiCheckState([check({ state: 'skipped' })])).toBe('skipped');
    expect(rollupCiCheckState([check(), check({ name: 'lint' })])).toBe('success');
  });
});
