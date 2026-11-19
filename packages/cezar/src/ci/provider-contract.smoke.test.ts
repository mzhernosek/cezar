import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import {
  assertCapabilityPartition,
  smokeDispatchReplay,
  smokeShaBoundReads,
} from './contract-fixtures.ts';
import { createGithubActionsCiProvider } from './github-actions.ts';
import type { CiProvider } from './provider.ts';
import { createWoodpeckerCiProvider } from './woodpecker.ts';

/**
 * CI-403 — shared FR-501 smoke across GitHub Actions and Woodpecker.
 * Only exercises capabilities each provider reports as available.
 */

type Factory = (opts: { dataDir: string; now: () => number }) => CiProvider;

const providers: { id: string; create: Factory }[] = [
  {
    id: 'github-actions',
    create: (opts) => createGithubActionsCiProvider(opts),
  },
  {
    id: 'woodpecker',
    create: (opts) => createWoodpeckerCiProvider(opts),
  },
];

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
  dataDir = mkdtempSync(join(tmpdir(), 'cez-ci-contract-'));
  return dataDir;
}

describe.each(providers)('FR-501 contract smoke — $id', ({ id, create }) => {
  it('partitions capabilities with reasons for every gap', () => {
    const provider = create({ dataDir: tmpData(), now: () => ++clock });
    expect(provider.id).toBe(id);
    assertCapabilityPartition(provider.capabilities());
  });

  it('smoke SHA-bound getBuildStatus / getCommitSha', async () => {
    const provider = create({ dataDir: tmpData(), now: () => ++clock });
    const caps = provider.capabilities();
    expect(caps.available).toContain('getBuildStatus');
    expect(caps.available).toContain('getCommitSha');
    await smokeShaBoundReads(provider);
  });

  it('smoke dispatch + ledger replay when available', async () => {
    const provider = create({ dataDir: tmpData(), now: () => ++clock });
    const caps = provider.capabilities();
    if (!caps.available.includes('dispatchBuild')) {
      expect(caps.unavailable.some((u) => u.capability === 'dispatchBuild')).toBe(true);
      return;
    }
    const { first, again } = await smokeDispatchReplay(provider, `${id}:contract:replay`);
    expect(first.status).toBe('dispatched');
    expect(again.status).toBe('replay');
  });

  it('refuses getArtifacts when the capability is unavailable', async () => {
    const provider = create({ dataDir: tmpData(), now: () => ++clock });
    const caps = provider.capabilities();
    if (caps.available.includes('getArtifacts')) {
      // Full providers still answer the method; skip the reduced-set assertion.
      expect(typeof provider.getArtifacts).toBe('function');
      return;
    }
    expect(provider.getArtifacts).toBeTypeOf('function');
    const result = await provider.getArtifacts!({ buildId: 'missing' });
    expect(result.available).toBe(false);
    if (result.available) throw new Error('expected unavailable');
    expect(result.reason.length).toBeGreaterThan(0);
  });
});
