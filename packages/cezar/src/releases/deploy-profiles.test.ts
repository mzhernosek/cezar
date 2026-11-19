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
import {
  DEFAULT_DEPLOY_PROFILE,
  DEFAULT_PRODUCTION_WORKFLOW,
  listDeployProfiles,
  resolveDeployProfile,
} from './deploy-profiles.ts';
import {
  dispatchProductionRelease,
  releaseDeployOperationId,
} from './production-dispatch.ts';
import { getReleaseCandidate } from './store.ts';

/**
 * REL-505 acceptance:
 *  - fast_deploy and rebuild_deploy share the same SHA gates;
 *  - both operations are journaled (distinct ledger keys);
 *  - CI receives deploy_mode / deploy_profile inputs (controller-only).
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
  dataDir = mkdtempSync(join(tmpdir(), 'cez-rel-505-'));
  return dataDir;
}

function readyEvidence(sha: string): StagingEvidence {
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
  });
}

function greenChecks(sha: string): CiCheck[] {
  return [{ name: 'ci', state: 'success', commitSha: sha }];
}

function openApprovedRc(sha = SHA_A) {
  const opened = createReleaseCandidate({
    projectId: 'demo',
    commitSha: sha,
    refs: { sourceBranch: 'dev', previousReleaseSha: PREV },
    stagingEvidence: readyEvidence(sha),
    pullRequests: [
      { number: 12, title: 'feat: ship profiles', author: 'dev', mergeCommitSha: sha },
    ],
    prDiff: {
      untilSha: sha,
      sinceSha: PREV,
      filesChanged: 3,
      additions: 10,
      deletions: 1,
      summary: 'Deploy profiles for production.',
    },
    requiredChecks: ['ci'],
    id: `rc-505-${sha.slice(0, 8)}`,
    now: () => clock,
  });
  expect(opened.ok).toBe(true);
  if (!opened.ok) throw new Error(opened.reason);
  expect(opened.candidate.releaseNotes).toMatch(/# Release/);
  expect(opened.candidate.releaseNotes).toMatch(/#12/);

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
  return approved.candidate;
}

describe('REL-505 — deploy profile catalog', () => {
  it('lists fast and rebuild with the shared production workflow', () => {
    const list = listDeployProfiles();
    expect(list.map((p) => p.id)).toEqual(['fast_deploy', 'rebuild_deploy']);
    expect(DEFAULT_DEPLOY_PROFILE).toBe('rebuild_deploy');
    expect(resolveDeployProfile('fast_deploy').inputs.deploy_mode).toBe('fast');
    expect(resolveDeployProfile('rebuild_deploy').workflow).toBe(DEFAULT_PRODUCTION_WORKFLOW);
  });
});

describe('REL-505 — fast/rebuild share SHA gates and journal separately', () => {
  it('both profiles dispatch for the approved SHA and write distinct ledger rows', async () => {
    const dir = tmpData();
    const rc = openApprovedRc(SHA_A);
    const provider = createGithubActionsCiProvider({
      dataDir: dir,
      now: () => ++clock,
      newBuildId: () => `gha-prod-${++seq}`,
    });

    const fast = await dispatchProductionRelease({
      candidate: rc,
      provider,
      actorId: 'owner@example.test',
      role: 'owner',
      commitSha: SHA_A,
      profile: 'fast_deploy',
      hostEnv: HOST_WITH_SECRETS,
      dataDir: dir,
      checks: greenChecks(SHA_A),
      now: () => ++clock,
      newEventId: () => `evt-${++seq}`,
      env: {},
    });
    expect(fast.ok).toBe(true);
    if (!fast.ok) throw new Error(fast.reason);
    expect(fast.outcome).toBe('dispatched');
    expect(fast.deploy.profile).toBe('fast_deploy');
    expect(fast.deploy.workflow).toBe(DEFAULT_PRODUCTION_WORKFLOW);
    expect(fast.operationId).toBe(
      releaseDeployOperationId({
        projectId: 'demo',
        releaseId: rc.id,
        commitSha: SHA_A,
        profile: 'fast_deploy',
      }),
    );

    const rebuild = await dispatchProductionRelease({
      candidate: fast.candidate,
      provider,
      actorId: 'owner@example.test',
      role: 'owner',
      commitSha: SHA_A,
      profile: 'rebuild_deploy',
      hostEnv: HOST_WITH_SECRETS,
      dataDir: dir,
      checks: greenChecks(SHA_A),
      now: () => ++clock,
      newEventId: () => `evt-${++seq}`,
      env: {},
    });
    expect(rebuild.ok).toBe(true);
    if (!rebuild.ok) throw new Error(rebuild.reason);
    expect(rebuild.outcome).toBe('dispatched');
    expect(rebuild.deploy.profile).toBe('rebuild_deploy');
    expect(provider.listBuilds()).toHaveLength(2);

    const fastLedger = lookupSideEffect(dir, fast.operationId);
    const rebuildLedger = lookupSideEffect(dir, rebuild.operationId);
    expect(fastLedger?.kind).toBe('release_deploy');
    expect(fastLedger?.status).toBe('succeeded');
    expect(fastLedger?.result?.profile).toBe('fast_deploy');
    expect(rebuildLedger?.kind).toBe('release_deploy');
    expect(rebuildLedger?.status).toBe('succeeded');
    expect(rebuildLedger?.result?.profile).toBe('rebuild_deploy');
    expect(fast.operationId).not.toBe(rebuild.operationId);

    const audits = readAuditEvents(dir).filter((e) => e.action === 'release_deploy');
    expect(audits.some((e) => e.data?.profile === 'fast_deploy')).toBe(true);
    expect(audits.some((e) => e.data?.profile === 'rebuild_deploy')).toBe(true);

    const stored = getReleaseCandidate(dir, rc.id);
    expect(stored?.productionDeploy?.profile).toBe('rebuild_deploy');
  });

  it('rejects the wrong SHA for either profile', async () => {
    const dir = tmpData();
    const rc = openApprovedRc(SHA_A);
    const provider = createGithubActionsCiProvider({
      dataDir: dir,
      now: () => ++clock,
      newBuildId: () => `gha-prod-${++seq}`,
    });

    for (const profile of ['fast_deploy', 'rebuild_deploy'] as const) {
      const denied = await dispatchProductionRelease({
        candidate: rc,
        provider,
        actorId: 'owner@example.test',
        role: 'owner',
        commitSha: SHA_B,
        profile,
        hostEnv: HOST_WITH_SECRETS,
        dataDir: dir,
        checks: greenChecks(SHA_A),
        now: () => ++clock,
        newEventId: () => `evt-${++seq}`,
        env: {},
      });
      expect(denied.ok).toBe(false);
      if (denied.ok) throw new Error('expected sha_mismatch');
      expect(denied.code).toBe('sha_mismatch');
    }
    expect(provider.listBuilds()).toHaveLength(0);
  });
});
