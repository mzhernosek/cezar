import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { lookupSideEffect } from '../ops/index.ts';
import { formatCapabilityDisplay, hasCapabilities } from './capabilities.ts';
import {
  CI_CONTRACT_SHA_A,
  CI_CONTRACT_SHA_B,
  assertCapabilityPartition,
  seedSuccessfulCheck,
  smokeDispatchReplay,
  smokeShaBoundReads,
} from './contract-fixtures.ts';
import { evaluateCiChecksReadiness } from './read-checks.ts';
import {
  WOODPECKER_API_BASELINE,
  WOODPECKER_API_DOCS_REVISION,
  WOODPECKER_AVAILABLE_CAPABILITIES,
  WOODPECKER_UNAVAILABLE_REASONS,
} from './woodpecker-capabilities.ts';
import {
  DEFAULT_WOODPECKER_DISPATCH_BOUND,
  createWoodpeckerCiProvider,
} from './woodpecker.ts';

/**
 * CI-403 acceptance:
 * 1. Woodpecker version capabilities are documented and reported,
 * 2. shared contract fixtures smoke supported ops,
 * 3. getArtifacts stays unavailable with a stable reason,
 * 4. dispatch is bounded + ledger-replayed like CI-401.
 */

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
  dataDir = mkdtempSync(join(tmpdir(), 'cez-ci-403-'));
  return dataDir;
}

describe('Woodpecker capability matrix', () => {
  it(`pins the ${WOODPECKER_API_BASELINE} / ${WOODPECKER_API_DOCS_REVISION} reduced set`, () => {
    const provider = createWoodpeckerCiProvider();
    const report = provider.capabilities();
    expect(report.provider).toBe('woodpecker');
    expect(report.available).toEqual([...WOODPECKER_AVAILABLE_CAPABILITIES]);
    expect(report.unavailable).toEqual([
      {
        capability: 'getArtifacts',
        reason: WOODPECKER_UNAVAILABLE_REASONS.getArtifacts,
      },
    ]);
    assertCapabilityPartition(report);
    expect(hasCapabilities(report, ['getBuildStatus', 'dispatchBuild', 'cancelBuild'])).toBe(
      true,
    );
    expect(hasCapabilities(report, ['getArtifacts'])).toBe(false);
    const lines = formatCapabilityDisplay(report);
    expect(lines.some((l) => l.startsWith('getBuildStatus: available'))).toBe(true);
    expect(lines.some((l) => l.includes('getArtifacts: unavailable'))).toBe(true);
  });

  it('refuses getArtifacts without pretending the endpoint exists', async () => {
    const provider = createWoodpeckerCiProvider();
    const artifacts = await provider.getArtifacts({ buildId: 'wp-1' });
    expect(artifacts).toEqual({
      available: false,
      reason: WOODPECKER_UNAVAILABLE_REASONS.getArtifacts,
    });
  });
});

describe('Woodpecker SHA-bound reads', () => {
  it('returns checks only for the requested SHA', async () => {
    const provider = createWoodpeckerCiProvider();
    await smokeShaBoundReads(provider);
  });

  it('surfaces revoked token on reads and readiness', async () => {
    const provider = createWoodpeckerCiProvider({ tokenRevoked: true });
    seedSuccessfulCheck(provider, {
      buildId: 'wp-1',
      commitSha: CI_CONTRACT_SHA_A,
    });
    const status = await provider.getBuildStatus({ commitSha: CI_CONTRACT_SHA_A });
    expect(status).toEqual({
      available: false,
      reason: 'Woodpecker token revoked or unusable',
    });
    expect(
      evaluateCiChecksReadiness({
        expectedSha: CI_CONTRACT_SHA_A,
        checks: [{ name: 'ci', state: 'success', commitSha: CI_CONTRACT_SHA_A }],
        tokenRevoked: true,
      }).ready,
    ).toBe(false);
  });
});

describe('Woodpecker dispatch + cancel + deploy', () => {
  it(`admits at most ${DEFAULT_WOODPECKER_DISPATCH_BOUND} in-flight pipelines`, async () => {
    const dir = tmpData();
    const provider = createWoodpeckerCiProvider({
      dataDir: dir,
      maxInFlight: DEFAULT_WOODPECKER_DISPATCH_BOUND,
      now: () => ++clock,
    });

    const first = await provider.dispatchBuild({
      commitSha: CI_CONTRACT_SHA_A,
      operationId: 'wp:dispatch:1',
      actor: 'owner',
    });
    const second = await provider.dispatchBuild({
      commitSha: CI_CONTRACT_SHA_B,
      operationId: 'wp:dispatch:2',
      actor: 'owner',
    });
    expect(first.status).toBe('dispatched');
    expect(second.status).toBe('dispatched');

    const third = await provider.dispatchBuild({
      commitSha: 'cccccccccccccccccccccccccccccccccccccccc',
      operationId: 'wp:dispatch:3',
      actor: 'owner',
    });
    expect(third).toEqual({
      status: 'rejected',
      reason: `CI dispatch bound exceeded (max ${DEFAULT_WOODPECKER_DISPATCH_BOUND} in flight)`,
      code: 'bound_exceeded',
    });
    expect(provider.listPipelines()).toHaveLength(2);
  });

  it('replays a settled dispatch instead of starting a second pipeline', async () => {
    const dir = tmpData();
    const provider = createWoodpeckerCiProvider({
      dataDir: dir,
      now: () => ++clock,
    });
    const { first, again } = await smokeDispatchReplay(provider, 'wp:dispatch:same');
    expect(first.status).toBe('dispatched');
    expect(again.status).toBe('replay');
    if (first.status === 'rejected' || again.status === 'rejected') {
      throw new Error('expected dispatch + replay');
    }
    expect(again.buildId).toBe(first.buildId);
    expect(provider.listPipelines()).toHaveLength(1);

    const ledger = lookupSideEffect(dir, 'wp:dispatch:same');
    expect(ledger?.status).toBe('succeeded');
    expect(ledger?.kind).toBe('ci_dispatch');
    expect(ledger?.result?.buildId).toBe(first.buildId);
  });

  it('cancels an in-flight pipeline and reports deployment status', async () => {
    const dir = tmpData();
    const provider = createWoodpeckerCiProvider({
      dataDir: dir,
      now: () => ++clock,
    });

    const dispatched = await provider.dispatchBuild({
      commitSha: CI_CONTRACT_SHA_A,
      operationId: 'wp:deploy:staging',
      actor: 'owner',
      inputs: { environment: 'staging' },
    });
    expect(dispatched.status).toBe('dispatched');
    if (dispatched.status === 'rejected') throw new Error('expected dispatch');

    const pending = await provider.getDeploymentStatus({
      environment: 'staging',
      commitSha: CI_CONTRACT_SHA_A,
    });
    expect(pending).toEqual({
      available: true,
      environment: 'staging',
      commitSha: CI_CONTRACT_SHA_A,
      state: 'queued',
    });

    const cancelled = await provider.cancelBuild({ buildId: dispatched.buildId });
    expect(cancelled).toEqual({
      available: true,
      buildId: dispatched.buildId,
      cancelled: true,
    });

    const after = await provider.getDeploymentStatus({
      environment: 'staging',
      commitSha: CI_CONTRACT_SHA_A,
    });
    expect(after.available).toBe(true);
    if (!after.available) throw new Error('expected deployment');
    expect(after.state).toBe('cancelled');
  });
});
