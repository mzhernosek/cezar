import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { lookupSideEffect } from '../ops/index.ts';
import { formatCapabilityDisplay, hasCapabilities } from './capabilities.ts';
import {
  createGithubActionsCiProvider,
  DEFAULT_CI_DISPATCH_BOUND,
} from './github-actions.ts';
import { evaluateCiChecksReadiness } from './read-checks.ts';
import {
  CiWebhookReplayGuard,
  signCiWebhookBody,
  verifyCiWebhookSignature,
} from './webhook.ts';

/**
 * CI-401 acceptance:
 * 1. Mock GitHub binds checks to an exact SHA,
 * 2. dispatch is bounded and ledger-replayed,
 * 3. webhook delivery ids dedupe inside the replay window,
 * 4. unavailable capabilities stay visible in the report.
 */

const SHA_A = 'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa';
const SHA_B = 'bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb';

let dataDir: string | undefined;
let clock = 1_700_000_000_000;

afterEach(() => {
  if (dataDir) {
    rmSync(dataDir, { recursive: true, force: true });
    dataDir = undefined;
  }
  clock = 1_700_000_000_000;
});

function tmpData(): string {
  dataDir = mkdtempSync(join(tmpdir(), 'cez-ci-401-'));
  return dataDir;
}

describe('unavailable capabilities display', () => {
  it('lists every missing FR-501 method with a reason', () => {
    const provider = createGithubActionsCiProvider({ readOnly: true });
    const report = provider.capabilities();
    expect(report.available).toEqual(['getBuildStatus', 'getCommitSha']);
    expect(report.unavailable.map((u) => u.capability)).toEqual([
      'dispatchBuild',
      'getArtifacts',
      'getDeploymentStatus',
      'cancelBuild',
    ]);
    for (const row of report.unavailable) {
      expect(row.reason.length).toBeGreaterThan(0);
    }
    const lines = formatCapabilityDisplay(report);
    expect(lines.some((l) => l.startsWith('getBuildStatus: available'))).toBe(true);
    expect(lines.some((l) => l.includes('dispatchBuild: unavailable'))).toBe(true);
    expect(hasCapabilities(report, ['getBuildStatus', 'dispatchBuild'])).toBe(false);
  });

  it('refuses dispatch / artifacts when marked read-only', async () => {
    const provider = createGithubActionsCiProvider({ readOnly: true, dataDir: tmpData() });
    const dispatch = await provider.dispatchBuild({
      commitSha: SHA_A,
      operationId: 'ci:op-1',
      actor: 'owner',
    });
    expect(dispatch).toEqual({
      status: 'rejected',
      reason: 'read-only mock: workflow_dispatch disabled',
      code: 'capability_unavailable',
    });
    const artifacts = await provider.getArtifacts!({ buildId: 'missing' });
    expect(artifacts.available).toBe(false);
  });
});

describe('SHA-bound reads', () => {
  it('returns checks only for the requested SHA and blocks wrong-SHA readiness', async () => {
    const provider = createGithubActionsCiProvider();
    provider.putBuild({
      buildId: 'gha-1',
      commitSha: SHA_A,
      workflow: 'ci.yml',
      state: 'success',
      checks: [{ name: 'ci', state: 'success', commitSha: SHA_A }],
      artifacts: [],
      operationId: 'seed-a',
    });
    provider.putBuild({
      buildId: 'gha-2',
      commitSha: SHA_B,
      workflow: 'ci.yml',
      state: 'success',
      checks: [{ name: 'ci', state: 'success', commitSha: SHA_B }],
      artifacts: [],
      operationId: 'seed-b',
    });

    const forA = await provider.getBuildStatus({ commitSha: SHA_A });
    expect(forA.available).toBe(true);
    if (!forA.available) throw new Error('expected A');
    expect(forA.commitSha).toBe(SHA_A);
    expect(forA.checks.every((c) => c.commitSha === SHA_A)).toBe(true);

    const wrongId = await provider.getBuildStatus({ buildId: 'gha-2', commitSha: SHA_A });
    expect(wrongId.available).toBe(false);

    const readiness = evaluateCiChecksReadiness({
      expectedSha: SHA_A,
      checks: forA.checks,
    });
    expect(readiness.ready).toBe(true);

    const cross = evaluateCiChecksReadiness({
      expectedSha: SHA_A,
      checks: [{ name: 'ci', state: 'success', commitSha: SHA_B }],
    });
    expect(cross.ready).toBe(false);
    if (cross.ready) throw new Error('expected wrong_sha');
    expect(cross.code).toBe('wrong_sha');
  });

  it('surfaces revoked token on reads and readiness', async () => {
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
    const status = await provider.getBuildStatus({ commitSha: SHA_A });
    expect(status).toEqual({
      available: false,
      reason: 'GitHub token revoked or unusable',
    });
    expect(
      evaluateCiChecksReadiness({
        expectedSha: SHA_A,
        checks: [{ name: 'ci', state: 'success', commitSha: SHA_A }],
        tokenRevoked: true,
      }).ready,
    ).toBe(false);
  });
});

describe('bounded dispatch + ledger replay', () => {
  it(`admits at most ${DEFAULT_CI_DISPATCH_BOUND} in-flight builds`, async () => {
    const dir = tmpData();
    const provider = createGithubActionsCiProvider({
      dataDir: dir,
      maxInFlight: DEFAULT_CI_DISPATCH_BOUND,
      now: () => ++clock,
    });

    const first = await provider.dispatchBuild({
      commitSha: SHA_A,
      operationId: 'ci:dispatch:1',
      actor: 'owner',
      workflow: 'ci.yml',
    });
    const second = await provider.dispatchBuild({
      commitSha: SHA_B,
      operationId: 'ci:dispatch:2',
      actor: 'owner',
      workflow: 'ci.yml',
    });
    expect(first.status).toBe('dispatched');
    expect(second.status).toBe('dispatched');

    const third = await provider.dispatchBuild({
      commitSha: 'cccccccccccccccccccccccccccccccccccccccc',
      operationId: 'ci:dispatch:3',
      actor: 'owner',
    });
    expect(third).toEqual({
      status: 'rejected',
      reason: `CI dispatch bound exceeded (max ${DEFAULT_CI_DISPATCH_BOUND} in flight)`,
      code: 'bound_exceeded',
    });
    expect(provider.listBuilds()).toHaveLength(2);
  });

  it('replays a settled dispatch instead of starting a second build', async () => {
    const dir = tmpData();
    const provider = createGithubActionsCiProvider({
      dataDir: dir,
      now: () => ++clock,
    });

    const first = await provider.dispatchBuild({
      commitSha: SHA_A,
      operationId: 'ci:dispatch:same',
      actor: 'owner',
    });
    expect(first.status).toBe('dispatched');
    if (first.status === 'rejected') throw new Error('expected dispatch');

    const again = await provider.dispatchBuild({
      commitSha: SHA_A,
      operationId: 'ci:dispatch:same',
      actor: 'owner',
    });
    expect(again.status).toBe('replay');
    if (again.status === 'rejected') throw new Error('expected replay');
    expect(again.buildId).toBe(first.buildId);
    expect(provider.listBuilds()).toHaveLength(1);

    const ledger = lookupSideEffect(dir, 'ci:dispatch:same');
    expect(ledger?.status).toBe('succeeded');
    expect(ledger?.kind).toBe('ci_dispatch');
    expect(ledger?.result?.buildId).toBe(first.buildId);
  });
});

describe('webhook HMAC + replay dedupe', () => {
  it('accepts a valid signature and rejects a tampered body', () => {
    const secret = 'gha-webhook-secret';
    const body = JSON.stringify({ action: 'completed', sha: SHA_A });
    const digest = signCiWebhookBody(body, secret);
    expect(
      verifyCiWebhookSignature({
        body,
        signatureHeader: `sha256=${digest}`,
        secret,
      }),
    ).toEqual({ ok: true, digest });

    expect(
      verifyCiWebhookSignature({
        body: body + ' ',
        signatureHeader: `sha256=${digest}`,
        secret,
      }).ok,
    ).toBe(false);
  });

  it('dedupes the same delivery id inside the replay window', () => {
    let now = 1_000_000;
    const guard = new CiWebhookReplayGuard({
      windowMs: 60_000,
      now: () => now,
    });

    expect(guard.admit('delivery-1')).toEqual({
      status: 'accepted',
      deliveryId: 'delivery-1',
    });
    expect(guard.admit('delivery-1')).toEqual({
      status: 'duplicate',
      deliveryId: 'delivery-1',
    });

    now += 120_000;
    expect(guard.admit('delivery-1')).toEqual({
      status: 'accepted',
      deliveryId: 'delivery-1',
    });
  });
});
