import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { buildStagingEvidence, type StagingEvidence } from '../ci/staging.ts';
import { createGithubActionsCiProvider } from '../ci/github-actions.ts';
import type { CiCheck } from '../ci/types.ts';
import { buildChildEnv } from '../core/agent-env.ts';
import { lookupSideEffect, readAuditEvents } from '../ops/index.ts';
import {
  buildControllerEnv,
  controllerHasDeployCredentials,
  isPrivilegedCredentialName,
} from '../security/credentials.ts';
import { approveReleaseCandidate } from './release-approval.ts';
import { createReleaseCandidate } from './release-candidate.ts';
import {
  DEFAULT_PRODUCTION_WORKFLOW,
  dispatchProductionRelease,
  releaseDeployOperationId,
} from './production-dispatch.ts';
import { getReleaseCandidate } from './store.ts';

/**
 * REL-503 acceptance:
 * 1. Mock-agent does not see deploy credentials (controller does),
 * 2. Duplicate dispatch yields one CI run,
 * 3. Approval for SHA A does not authorize SHA B.
 */

const SHA_A = 'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa';
const SHA_B = 'bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb';
const PREV = 'cccccccccccccccccccccccccccccccccccccccc';

const HOST_WITH_SECRETS: NodeJS.ProcessEnv = {
  PATH: '/usr/bin:/bin',
  HOME: '/home/owner',
  GITHUB_TOKEN: 'gho_forge_content',
  ANTHROPIC_API_KEY: 'sk-ant-agent-auth',
  CEZ_DRY_RUN: '1',
  CEZ_DEPLOY_TOKEN: 'deploy-controller-only',
  CEZ_PRODUCTION_TOKEN: 'prod-controller-only',
  PRODUCTION_DEPLOY_CREDENTIAL: 'prod-deploy-secret',
  STRIPE_SECRET_KEY: 'sk_live_should_stay_host',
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
  dataDir = mkdtempSync(join(tmpdir(), 'cez-rel-503-'));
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

function openApprovedRc(sha = SHA_A) {
  const opened = createReleaseCandidate({
    projectId: 'demo',
    commitSha: sha,
    refs: { sourceBranch: 'dev', previousReleaseSha: PREV },
    stagingEvidence: readyEvidence(sha),
    pullRequests: [{ number: 1, title: 'ship it', mergeCommitSha: sha }],
    prDiff: { untilSha: sha, filesChanged: 1, additions: 2, deletions: 0 },
    requiredChecks: ['ci'],
    id: `rc-503-${sha.slice(0, 8)}`,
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
  return approved.candidate;
}

describe('REL-503 — credential isolation (agent vs controller)', () => {
  it('mock-agent child env never sees deploy credentials; controller does', () => {
    const agentEnv = buildChildEnv({ backend: 'claude', source: HOST_WITH_SECRETS });
    expect(agentEnv.CEZ_DEPLOY_TOKEN).toBeUndefined();
    expect(agentEnv.CEZ_PRODUCTION_TOKEN).toBeUndefined();
    expect(agentEnv.PRODUCTION_DEPLOY_CREDENTIAL).toBeUndefined();
    expect(controllerHasDeployCredentials(agentEnv)).toBe(false);
    for (const name of Object.keys(agentEnv)) {
      expect(isPrivilegedCredentialName(name), name).toBe(false);
    }

    const controllerEnv = buildControllerEnv(HOST_WITH_SECRETS);
    expect(controllerEnv.CEZ_DEPLOY_TOKEN).toBe('deploy-controller-only');
    expect(controllerEnv.CEZ_PRODUCTION_TOKEN).toBe('prod-controller-only');
    expect(controllerEnv.PRODUCTION_DEPLOY_CREDENTIAL).toBe('prod-deploy-secret');
    expect(controllerHasDeployCredentials(controllerEnv)).toBe(true);
    // Agent forge / arbitrary host secrets stay out of the controller bag.
    expect(controllerEnv.GITHUB_TOKEN).toBeUndefined();
    expect(controllerEnv.ANTHROPIC_API_KEY).toBeUndefined();
    expect(controllerEnv.STRIPE_SECRET_KEY).toBeUndefined();
    expect(controllerEnv.PATH).toBe('/usr/bin:/bin');
  });

  it('agent role cannot dispatch even when host carries deploy secrets', async () => {
    const dir = tmpData();
    const rc = openApprovedRc(SHA_A);
    const provider = createGithubActionsCiProvider({
      dataDir: dir,
      now: () => ++clock,
      newBuildId: () => `gha-prod-${++seq}`,
    });

    const denied = await dispatchProductionRelease({
      candidate: rc,
      provider,
      actorId: 'agent@example.test',
      role: 'agent',
      commitSha: SHA_A,
      hostEnv: HOST_WITH_SECRETS,
      dataDir: dir,
      now: () => ++clock,
      newEventId: () => `evt-${++seq}`,
      env: {},
    });
    expect(denied.ok).toBe(false);
    if (denied.ok) throw new Error('expected role_denied');
    expect(denied.code).toBe('role_denied');
    expect(denied.reason).toMatch(/access_deploy_credentials/);
    expect(provider.listBuilds()).toHaveLength(0);
  });

  it('refuses dispatch when the privileged controller has no deploy credentials', async () => {
    const dir = tmpData();
    const rc = openApprovedRc(SHA_A);
    const provider = createGithubActionsCiProvider({
      dataDir: dir,
      now: () => ++clock,
      newBuildId: () => `gha-prod-${++seq}`,
    });

    const denied = await dispatchProductionRelease({
      candidate: rc,
      provider,
      actorId: 'owner@example.test',
      role: 'owner',
      commitSha: SHA_A,
      hostEnv: { PATH: '/usr/bin', HOME: '/home/owner' },
      dataDir: dir,
      now: () => ++clock,
      newEventId: () => `evt-${++seq}`,
      env: {},
    });
    expect(denied.ok).toBe(false);
    if (denied.ok) throw new Error('expected missing_credentials');
    expect(denied.code).toBe('missing_credentials');
    expect(provider.listBuilds()).toHaveLength(0);
  });
});

describe('REL-503 — duplicate dispatch is one CI run', () => {
  it('dispatches once and ledger-replays the same operationId', async () => {
    const dir = tmpData();
    const rc = openApprovedRc(SHA_A);
    const provider = createGithubActionsCiProvider({
      dataDir: dir,
      now: () => ++clock,
      newBuildId: () => `gha-prod-${++seq}`,
    });
    const opId = releaseDeployOperationId({
      projectId: 'demo',
      releaseId: rc.id,
      commitSha: SHA_A,
    });

    const first = await dispatchProductionRelease({
      candidate: rc,
      provider,
      actorId: 'owner@example.test',
      role: 'owner',
      commitSha: SHA_A,
      hostEnv: HOST_WITH_SECRETS,
      dataDir: dir,
      operationId: opId,
      checks: greenChecks(SHA_A),
      now: () => ++clock,
      newEventId: () => `evt-${++seq}`,
      env: {},
    });
    expect(first.ok).toBe(true);
    if (!first.ok) throw new Error(first.reason);
    expect(first.outcome).toBe('dispatched');
    expect(first.buildId).toMatch(/^gha-prod-/);
    expect(first.deploy.workflow).toBe(DEFAULT_PRODUCTION_WORKFLOW);
    expect(first.candidate.status).toBe('deploying');
    expect(controllerHasDeployCredentials(first.controllerEnv)).toBe(true);
    expect(provider.listBuilds()).toHaveLength(1);

    const stored = getReleaseCandidate(dir, rc.id);
    expect(stored?.status).toBe('deploying');
    expect(stored?.productionDeploy?.buildId).toBe(first.buildId);

    const again = await dispatchProductionRelease({
      candidate: first.candidate,
      provider,
      actorId: 'owner@example.test',
      role: 'owner',
      commitSha: SHA_A,
      hostEnv: HOST_WITH_SECRETS,
      dataDir: dir,
      operationId: opId,
      checks: greenChecks(SHA_A),
      now: () => ++clock,
      newEventId: () => `evt-${++seq}`,
      env: {},
    });
    expect(again.ok).toBe(true);
    if (!again.ok) throw new Error(again.reason);
    expect(again.outcome).toBe('replayed');
    expect(again.buildId).toBe(first.buildId);
    expect(provider.listBuilds()).toHaveLength(1);

    const ledger = lookupSideEffect(dir, opId);
    expect(ledger?.kind).toBe('release_deploy');
    expect(ledger?.status).toBe('succeeded');
    expect(ledger?.result?.buildId).toBe(first.buildId);

    const audits = readAuditEvents(dir).filter((e) => e.action === 'release_deploy');
    expect(audits.length).toBeGreaterThanOrEqual(1);
    expect(audits[0]?.headSha).toBe(SHA_A);
  });
});

describe('REL-503 — approval SHA binding', () => {
  it('approval for SHA A does not authorize deploy of SHA B', async () => {
    const dir = tmpData();
    const rcA = openApprovedRc(SHA_A);
    const provider = createGithubActionsCiProvider({
      dataDir: dir,
      now: () => ++clock,
      newBuildId: () => `gha-prod-${++seq}`,
    });

    const denied = await dispatchProductionRelease({
      candidate: rcA,
      provider,
      actorId: 'owner@example.test',
      role: 'owner',
      commitSha: SHA_B,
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
    expect(denied.phase).toBe('deploy_blocked');
    expect(provider.listBuilds()).toHaveLength(0);
  });

  it('refuses deploy when approval is missing', async () => {
    const dir = tmpData();
    const opened = createReleaseCandidate({
      projectId: 'demo',
      commitSha: SHA_A,
      refs: { sourceBranch: 'dev', previousReleaseSha: PREV },
      stagingEvidence: readyEvidence(SHA_A),
      pullRequests: [{ number: 1, title: 'ship it', mergeCommitSha: SHA_A }],
      prDiff: { untilSha: SHA_A, filesChanged: 1, additions: 2, deletions: 0 },
      requiredChecks: ['ci'],
      id: 'rc-503-no-approval',
      now: () => clock,
    });
    expect(opened.ok).toBe(true);
    if (!opened.ok) throw new Error(opened.reason);

    const provider = createGithubActionsCiProvider({
      dataDir: dir,
      now: () => ++clock,
      newBuildId: () => `gha-prod-${++seq}`,
    });

    const denied = await dispatchProductionRelease({
      candidate: opened.candidate,
      provider,
      actorId: 'owner@example.test',
      role: 'owner',
      commitSha: SHA_A,
      hostEnv: HOST_WITH_SECRETS,
      dataDir: dir,
      checks: greenChecks(SHA_A),
      now: () => ++clock,
      newEventId: () => `evt-${++seq}`,
      env: {},
    });
    expect(denied.ok).toBe(false);
    if (denied.ok) throw new Error('expected approval_invalid');
    expect(denied.code).toBe('approval_invalid');
    expect(denied.approvalCode).toBe('missing');
    expect(provider.listBuilds()).toHaveLength(0);
  });
});
