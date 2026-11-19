/**
 * CI-403 — shared FR-501 contract fixtures for CI providers.
 *
 * Both GitHub Actions (CI-401) and Woodpecker (CI-403) exercise these helpers
 * so the read/dispatch/cancel smoke stays identical for every capability a
 * provider marks available.
 */

import type { CiProvider } from './provider.ts';
import { evaluateCiChecksReadiness } from './read-checks.ts';
import type {
  CiCapability,
  CiCapabilityReport,
  CiCheck,
  DispatchBuildResult,
} from './types.ts';

export const CI_CONTRACT_SHA_A = 'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa';
export const CI_CONTRACT_SHA_B = 'bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb';

export interface SeedBuildOptions {
  buildId: string;
  commitSha: string;
  checkName?: string;
  operationId?: string;
}

/**
 * Seed a successful SHA-bound build through the provider's test hooks when
 * present (`putBuild` / `putPipeline`); otherwise dispatch + update is the
 * caller's job.
 */
export function seedSuccessfulCheck(
  provider: CiProvider & {
    putBuild?: (r: {
      buildId: string;
      commitSha: string;
      workflow: string;
      state: 'success';
      checks: CiCheck[];
      artifacts: [];
      operationId: string;
    }) => void;
    putPipeline?: (r: {
      buildId: string;
      commitSha: string;
      workflow: string;
      state: 'success';
      checks: CiCheck[];
      operationId: string;
    }) => void;
  },
  opts: SeedBuildOptions,
): CiCheck {
  const name = opts.checkName ?? 'ci';
  const check: CiCheck = {
    name,
    state: 'success',
    commitSha: opts.commitSha,
  };
  const operationId = opts.operationId ?? `seed:${opts.buildId}`;
  if (typeof provider.putBuild === 'function') {
    provider.putBuild({
      buildId: opts.buildId,
      commitSha: opts.commitSha,
      workflow: name,
      state: 'success',
      checks: [check],
      artifacts: [],
      operationId,
    });
  } else if (typeof provider.putPipeline === 'function') {
    provider.putPipeline({
      buildId: opts.buildId,
      commitSha: opts.commitSha,
      workflow: name,
      state: 'success',
      checks: [check],
      operationId,
    });
  } else {
    throw new Error(`${provider.id} has no putBuild/putPipeline seed hook`);
  }
  return check;
}

/** Assert capabilities() lists every FR-501 method exactly once across both sides. */
export function assertCapabilityPartition(report: CiCapabilityReport): void {
  const all = new Set<string>([...report.available, ...report.unavailable.map((u) => u.capability)]);
  const expected: CiCapability[] = [
    'dispatchBuild',
    'getBuildStatus',
    'getArtifacts',
    'getCommitSha',
    'getDeploymentStatus',
    'cancelBuild',
  ];
  for (const cap of expected) {
    if (!all.has(cap)) {
      throw new Error(`${report.provider} capabilities omit ${cap}`);
    }
  }
  for (const row of report.unavailable) {
    if (!row.reason.trim()) {
      throw new Error(`${report.provider} unavailable ${row.capability} has empty reason`);
    }
  }
}

/** SHA-bound read smoke shared by every provider that exposes getBuildStatus. */
export async function smokeShaBoundReads(provider: CiProvider): Promise<void> {
  seedSuccessfulCheck(provider as Parameters<typeof seedSuccessfulCheck>[0], {
    buildId: `${provider.id}-a`,
    commitSha: CI_CONTRACT_SHA_A,
    checkName: 'ci',
  });
  seedSuccessfulCheck(provider as Parameters<typeof seedSuccessfulCheck>[0], {
    buildId: `${provider.id}-b`,
    commitSha: CI_CONTRACT_SHA_B,
    checkName: 'ci',
  });

  const forA = await provider.getBuildStatus({ commitSha: CI_CONTRACT_SHA_A });
  if (!forA.available) throw new Error(`expected build for ${CI_CONTRACT_SHA_A}`);
  if (forA.commitSha !== CI_CONTRACT_SHA_A) {
    throw new Error(`SHA mismatch: ${forA.commitSha}`);
  }
  if (!forA.checks.every((c) => c.commitSha === CI_CONTRACT_SHA_A)) {
    throw new Error('check list leaked another commit');
  }

  const wrong = await provider.getBuildStatus({
    buildId: `${provider.id}-b`,
    commitSha: CI_CONTRACT_SHA_A,
  });
  if (wrong.available) throw new Error('wrong-SHA buildId must refuse');

  const ready = evaluateCiChecksReadiness({
    expectedSha: CI_CONTRACT_SHA_A,
    checks: forA.checks,
  });
  if (!ready.ready) throw new Error(`expected ready, got ${ready.code}`);

  const sha = await provider.getCommitSha({ buildId: forA.buildId });
  if (!sha.available || sha.commitSha !== CI_CONTRACT_SHA_A) {
    throw new Error('getCommitSha must return the seeded SHA');
  }
}

/** Dispatch + ledger replay smoke (requires dataDir on the provider). */
export async function smokeDispatchReplay(
  provider: CiProvider,
  operationId: string,
): Promise<{ first: DispatchBuildResult; again: DispatchBuildResult }> {
  if (!provider.dispatchBuild) {
    throw new Error(`${provider.id} does not expose dispatchBuild`);
  }
  const first = await provider.dispatchBuild({
    commitSha: CI_CONTRACT_SHA_A,
    operationId,
    actor: 'owner',
    workflow: 'ci',
  });
  if (first.status === 'rejected') {
    throw new Error(`dispatch rejected: ${first.reason}`);
  }
  const again = await provider.dispatchBuild({
    commitSha: CI_CONTRACT_SHA_A,
    operationId,
    actor: 'owner',
    workflow: 'ci',
  });
  if (again.status !== 'replay') {
    throw new Error(`expected replay, got ${again.status}`);
  }
  if (again.buildId !== first.buildId) {
    throw new Error('replay must return the same buildId');
  }
  return { first, again };
}
