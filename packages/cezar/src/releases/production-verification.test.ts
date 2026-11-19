import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { buildStagingEvidence, type StagingEvidence } from '../ci/staging.ts';
import { createGithubActionsCiProvider } from '../ci/github-actions.ts';
import type { CiCheck } from '../ci/types.ts';
import { lookupSideEffect, readAuditEvents } from '../ops/index.ts';
import { approveReleaseCandidate } from './release-approval.ts';
import { createReleaseCandidate } from './release-candidate.ts';
import { dispatchProductionRelease } from './production-dispatch.ts';
import {
  DEFAULT_PRODUCTION_VERIFY_TIMEOUT_MS,
  releaseRollbackOperationId,
  rollbackProductionRelease,
  verifyProductionRelease,
} from './production-verification.ts';
import { getReleaseCandidate } from './store.ts';

/**
 * REL-504 acceptance:
 * Mock records verified / failed / rolled_back, the correct deployed SHA,
 * and recovery after a verification timeout.
 */

const SHA_A = 'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa';
const SHA_B = 'bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb';
const PREV = 'cccccccccccccccccccccccccccccccccccccccc';

const HOST_WITH_SECRETS: NodeJS.ProcessEnv = {
  PATH: '/usr/bin:/bin',
  HOME: '/home/owner',
  CEZ_DEPLOY_TOKEN: 'deploy-controller-only',
  CEZ_PRODUCTION_TOKEN: 'prod-controller-only',
};

let dataDir: string | undefined;
let clock = 1_700_000_000_000;
let seq = 0;

afterEach(() => {
  if (dataDir) {
    rmSync(dataDir, { recursive: true, force: true });
    dataDir = undefined;
  }
  clock = 1_700_000_000_000;
  seq = 0;
});

function tmpData(): string {
  dataDir = mkdtempSync(join(tmpdir(), 'cez-rel-504-'));
  return dataDir;
}

function readyEvidence(sha: string, overrides: Partial<StagingEvidence> = {}): StagingEvidence {
  return buildStagingEvidence({
    commitSha: sha,
    environment: 'staging',
    deployState: 'success',
    environmentUrl: 'https://staging.example.test',
    deployedAt: '2026-11-18T12:00:00.000Z',
    suites: [
      { name: 'smoke', state: 'success', commitSha: sha },
      { name: 'e2e', state: 'success', commitSha: sha },
    ],
    migrations: [{ name: '001_init', state: 'success' }],
    buildId: 'gha-staging-1',
    providerId: 'github-actions',
    ...overrides,
  });
}

function greenChecks(sha: string): CiCheck[] {
  return [{ name: 'ci', state: 'success', commitSha: sha }];
}

async function openDeployingRc(dir: string, sha = SHA_A) {
  const opened = createReleaseCandidate({
    projectId: 'demo',
    commitSha: sha,
    refs: { sourceBranch: 'dev', previousReleaseSha: PREV },
    stagingEvidence: readyEvidence(sha),
    pullRequests: [{ number: 1, title: 'ship it', mergeCommitSha: sha }],
    prDiff: { untilSha: sha, filesChanged: 1, additions: 2, deletions: 0 },
    requiredChecks: ['ci'],
    rollbackPlan: `redeploy ${PREV}`,
    id: `rc-504-${sha.slice(0, 8)}`,
    now: () => clock,
  });
  expect(opened.ok).toBe(true);
  if (!opened.ok) throw new Error(opened.reason);

  const approved = approveReleaseCandidate({
    candidate: opened.candidate,
    actorId: 'owner@example.test',
    role: 'owner',
    confirmedSha: sha,
    environment: 'production',
    checks: greenChecks(sha),
    now: () => clock,
  });
  expect(approved.ok).toBe(true);
  if (!approved.ok) throw new Error(approved.reason);

  const provider = createGithubActionsCiProvider({
    dataDir: dir,
    now: () => ++clock,
    newBuildId: () => `gha-prod-${++seq}`,
  });

  const dispatched = await dispatchProductionRelease({
    candidate: approved.candidate,
    provider,
    actorId: 'owner@example.test',
    role: 'owner',
    commitSha: sha,
    hostEnv: HOST_WITH_SECRETS,
    dataDir: dir,
    checks: greenChecks(sha),
    now: () => ++clock,
    newEventId: () => `evt-${++seq}`,
    env: {},
  });
  expect(dispatched.ok).toBe(true);
  if (!dispatched.ok) throw new Error(dispatched.reason);
  expect(dispatched.candidate.status).toBe('deploying');

  return { candidate: dispatched.candidate, provider };
}

describe('REL-504 — verified records deployed SHA', () => {
  it('settles verifying → deployed with the mock deployment SHA', async () => {
    const dir = tmpData();
    const { candidate, provider } = await openDeployingRc(dir);

    provider.putDeployment({
      environment: 'production',
      commitSha: SHA_A,
      state: 'success',
      url: 'https://prod.example.test',
    });

    const verified = await verifyProductionRelease({
      candidate,
      provider,
      actorId: 'owner@example.test',
      role: 'owner',
      commitSha: SHA_A,
      dataDir: dir,
      now: () => ++clock,
      newEventId: () => `evt-${++seq}`,
      env: {},
    });
    expect(verified.ok).toBe(true);
    if (!verified.ok) throw new Error(verified.reason);
    expect(verified.outcome).toBe('verified');
    expect(verified.deployedSha).toBe(SHA_A);
    expect(verified.candidate.status).toBe('deployed');
    expect(verified.verification.state).toBe('verified');
    expect(verified.verification.deployedSha).toBe(SHA_A);
    expect(verified.verification.environmentUrl).toBe('https://prod.example.test');

    const stored = getReleaseCandidate(dir, candidate.id);
    expect(stored?.status).toBe('deployed');
    expect(stored?.productionVerification?.deployedSha).toBe(SHA_A);
    expect(stored?.productionVerification?.state).toBe('verified');
  });
});

describe('REL-504 — failed verification', () => {
  it('records failed when the mock deployment fails', async () => {
    const dir = tmpData();
    const { candidate, provider } = await openDeployingRc(dir);

    provider.putDeployment({
      environment: 'production',
      commitSha: SHA_A,
      state: 'failure',
    });

    const failed = await verifyProductionRelease({
      candidate,
      provider,
      actorId: 'owner@example.test',
      role: 'owner',
      commitSha: SHA_A,
      dataDir: dir,
      now: () => ++clock,
    });
    expect(failed.ok).toBe(true);
    if (!failed.ok) throw new Error(failed.reason);
    expect(failed.outcome).toBe('failed');
    expect(failed.candidate.status).toBe('failed');
    expect(failed.verification.state).toBe('failed');
    expect(failed.deployedSha).toBe(SHA_A);

    const stored = getReleaseCandidate(dir, candidate.id);
    expect(stored?.status).toBe('failed');
    expect(stored?.productionVerification?.state).toBe('failed');
  });

  it('fails closed when deployment reports a foreign SHA', async () => {
    const dir = tmpData();
    const { candidate, provider } = await openDeployingRc(dir);

    const lying = {
      ...provider,
      id: provider.id,
      capabilities: () => provider.capabilities(),
      getBuildStatus: (i: Parameters<typeof provider.getBuildStatus>[0]) =>
        provider.getBuildStatus(i),
      getCommitSha: (i: Parameters<typeof provider.getCommitSha>[0]) =>
        provider.getCommitSha(i),
      dispatchBuild: provider.dispatchBuild?.bind(provider),
      async getDeploymentStatus() {
        return {
          available: true as const,
          environment: 'production',
          commitSha: SHA_B,
          state: 'success' as const,
        };
      },
    };

    const failed = await verifyProductionRelease({
      candidate,
      provider: lying,
      actorId: 'owner@example.test',
      role: 'owner',
      commitSha: SHA_A,
      dataDir: dir,
      now: () => ++clock,
    });
    expect(failed.ok).toBe(true);
    if (!failed.ok) throw new Error(failed.reason);
    expect(failed.outcome).toBe('failed');
    expect(failed.verification.state).toBe('failed');
    expect(failed.deployedSha).toBe(SHA_B);
    expect(failed.candidate.status).toBe('failed');
  });
});

describe('REL-504 — timeout recovery', () => {
  it('times out while in_progress then recovers to verified on a later poll', async () => {
    const dir = tmpData();
    const { candidate, provider } = await openDeployingRc(dir);
    const deployAt = Date.parse(candidate.productionDeploy!.at);
    expect(Number.isFinite(deployAt)).toBe(true);

    provider.putDeployment({
      environment: 'production',
      commitSha: SHA_A,
      state: 'in_progress',
    });

    // First poll inside the window — establish verifying + deadline from deploy.at.
    const pending = await verifyProductionRelease({
      candidate,
      provider,
      actorId: 'owner@example.test',
      role: 'owner',
      commitSha: SHA_A,
      dataDir: dir,
      timeoutMs: 60_000,
      now: () => deployAt + 1_000,
    });
    expect(pending.ok).toBe(true);
    if (!pending.ok) throw new Error(pending.reason);
    expect(pending.outcome).toBe('pending');
    expect(pending.verification.state).toBe('verifying');
    expect(pending.candidate.status).toBe('verifying');

    const timedOut = await verifyProductionRelease({
      candidate: pending.candidate,
      provider,
      actorId: 'owner@example.test',
      role: 'owner',
      commitSha: SHA_A,
      dataDir: dir,
      timeoutMs: 60_000,
      now: () => deployAt + 60_000 + 5_000,
    });
    expect(timedOut.ok).toBe(true);
    if (!timedOut.ok) throw new Error(timedOut.reason);
    expect(timedOut.outcome).toBe('timed_out');
    expect(timedOut.verification.state).toBe('timed_out');
    expect(timedOut.candidate.status).toBe('verifying');
    expect(timedOut.deployedSha).toBe(SHA_A);

    provider.putDeployment({
      environment: 'production',
      commitSha: SHA_A,
      state: 'success',
      url: 'https://prod.example.test',
    });

    const recovered = await verifyProductionRelease({
      candidate: timedOut.candidate,
      provider,
      actorId: 'owner@example.test',
      role: 'owner',
      commitSha: SHA_A,
      dataDir: dir,
      timeoutMs: 60_000,
      // Still past the original deadline — recovery must not stick on timed_out.
      now: () => deployAt + DEFAULT_PRODUCTION_VERIFY_TIMEOUT_MS + 10_000,
      newEventId: () => `evt-${++seq}`,
      env: {},
    });
    expect(recovered.ok).toBe(true);
    if (!recovered.ok) throw new Error(recovered.reason);
    expect(recovered.outcome).toBe('recovered');
    expect(recovered.verification.state).toBe('verified');
    expect(recovered.candidate.status).toBe('deployed');
    expect(recovered.deployedSha).toBe(SHA_A);
    expect(recovered.verification.attemptCount).toBeGreaterThanOrEqual(3);

    const stored = getReleaseCandidate(dir, candidate.id);
    expect(stored?.status).toBe('deployed');
    expect(stored?.productionVerification?.deployedSha).toBe(SHA_A);
  });
});

describe('REL-504 — rolled_back record', () => {
  it('records rolled_back with the previousReleaseSha as deployedSha', async () => {
    const dir = tmpData();
    const { candidate, provider } = await openDeployingRc(dir);

    provider.putDeployment({
      environment: 'production',
      commitSha: SHA_A,
      state: 'failure',
    });

    const failed = await verifyProductionRelease({
      candidate,
      provider,
      actorId: 'owner@example.test',
      role: 'owner',
      commitSha: SHA_A,
      dataDir: dir,
      now: () => ++clock,
    });
    expect(failed.ok).toBe(true);
    if (!failed.ok) throw new Error(failed.reason);

    const opId = releaseRollbackOperationId({
      projectId: 'demo',
      releaseId: candidate.id,
      targetSha: PREV,
    });

    const rolled = await rollbackProductionRelease({
      candidate: failed.candidate,
      provider,
      actorId: 'owner@example.test',
      role: 'owner',
      hostEnv: HOST_WITH_SECRETS,
      dataDir: dir,
      operationId: opId,
      reason: 'health check failed',
      now: () => ++clock,
      newEventId: () => `evt-${++seq}`,
      env: {},
    });
    expect(rolled.ok).toBe(true);
    if (!rolled.ok) throw new Error(rolled.reason);
    expect(rolled.outcome).toBe('rolled_back');
    expect(rolled.deployedSha).toBe(PREV);
    expect(rolled.candidate.status).toBe('rolled_back');
    expect(rolled.rollback.fromSha).toBe(SHA_A);
    expect(rolled.rollback.deployedSha).toBe(PREV);

    const stored = getReleaseCandidate(dir, candidate.id);
    expect(stored?.status).toBe('rolled_back');
    expect(stored?.rollback?.deployedSha).toBe(PREV);
    expect(stored?.productionVerification?.deployedSha).toBe(PREV);

    const ledger = lookupSideEffect(dir, opId);
    expect(ledger?.kind).toBe('release_rollback');
    expect(ledger?.status).toBe('succeeded');
    expect(ledger?.result?.deployedSha).toBe(PREV);

    const audits = readAuditEvents(dir).filter((e) => e.action === 'release_rollback');
    expect(audits.length).toBeGreaterThanOrEqual(1);
    expect(audits[0]?.headSha).toBe(PREV);

    // Duplicate rollback replays one CI run.
    const again = await rollbackProductionRelease({
      candidate: rolled.candidate,
      provider,
      actorId: 'owner@example.test',
      role: 'owner',
      hostEnv: HOST_WITH_SECRETS,
      dataDir: dir,
      operationId: opId,
      now: () => ++clock,
      newEventId: () => `evt-${++seq}`,
      env: {},
    });
    expect(again.ok).toBe(true);
    if (!again.ok) throw new Error(again.reason);
    expect(again.outcome).toBe('replayed');
    expect(again.deployedSha).toBe(PREV);
    expect(provider.listBuilds().filter((b) => b.workflow.includes('rollback'))).toHaveLength(1);
  });

  it('denies agent rollback even with deploy secrets present', async () => {
    const dir = tmpData();
    const { candidate, provider } = await openDeployingRc(dir);
    provider.putDeployment({
      environment: 'production',
      commitSha: SHA_A,
      state: 'failure',
    });
    const failed = await verifyProductionRelease({
      candidate,
      provider,
      actorId: 'owner@example.test',
      role: 'owner',
      commitSha: SHA_A,
      dataDir: dir,
      now: () => ++clock,
    });
    expect(failed.ok).toBe(true);
    if (!failed.ok) throw new Error(failed.reason);

    const denied = await rollbackProductionRelease({
      candidate: failed.candidate,
      provider,
      actorId: 'agent@example.test',
      role: 'agent',
      hostEnv: HOST_WITH_SECRETS,
      dataDir: dir,
      now: () => ++clock,
    });
    expect(denied.ok).toBe(false);
    if (denied.ok) throw new Error('expected role_denied');
    expect(denied.code).toBe('role_denied');
  });
});
