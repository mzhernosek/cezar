import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { lookupSideEffect } from '../ops/index.ts';
import { createGithubActionsCiProvider } from './github-actions.ts';
import {
  attemptStagingDeploy,
  buildStagingEvidence,
  DEFAULT_STAGING_REQUIRED_SUITES,
  evaluateStagingReadiness,
  handleStagingDeployWebhook,
  stagingDeployOperationId,
  type StagingEvidence,
} from './staging.ts';
import { CiWebhookReplayGuard, signCiWebhookBody } from './webhook.ts';

/**
 * CI-402 acceptance:
 * 1. incomplete / failed / foreign-SHA staging blocks RC,
 * 2. webhook replay does not start a second staging deploy.
 */

const SHA_A = 'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa';
const SHA_B = 'bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb';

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
  dataDir = mkdtempSync(join(tmpdir(), 'cez-ci-402-'));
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

describe('evaluateStagingReadiness (RC gate)', () => {
  it('requires smoke + e2e by default', () => {
    expect(DEFAULT_STAGING_REQUIRED_SUITES).toEqual(['smoke', 'e2e']);
  });

  it('passes when deploy + required suites succeed for the expected SHA', () => {
    const evidence = readyEvidence(SHA_A);
    const result = evaluateStagingReadiness({ expectedSha: SHA_A, evidence });
    expect(result).toEqual({ ready: true, headSha: SHA_A, evidence });
  });

  it('blocks RC when staging evidence is missing', () => {
    const result = evaluateStagingReadiness({ expectedSha: SHA_A, evidence: null });
    expect(result.ready).toBe(false);
    if (result.ready) throw new Error('expected block');
    expect(result.code).toBe('empty');
    expect(result.phase).toBe('staging_blocked');
  });

  it('blocks RC when evidence targets a foreign SHA', () => {
    const evidence = readyEvidence(SHA_B);
    const result = evaluateStagingReadiness({ expectedSha: SHA_A, evidence });
    expect(result.ready).toBe(false);
    if (result.ready) throw new Error('expected block');
    expect(result.code).toBe('wrong_sha');
    expect(result.reason).toMatch(/expected/);
  });

  it('blocks RC when staging deploy failed', () => {
    const evidence = readyEvidence(SHA_A, { deployState: 'failure' });
    const result = evaluateStagingReadiness({ expectedSha: SHA_A, evidence });
    expect(result.ready).toBe(false);
    if (result.ready) throw new Error('expected block');
    expect(result.code).toBe('failed');
  });

  it('blocks RC when smoke/e2e are incomplete or still pending', () => {
    const incomplete = readyEvidence(SHA_A, {
      suites: [{ name: 'smoke', state: 'success', commitSha: SHA_A }],
    });
    const missing = evaluateStagingReadiness({ expectedSha: SHA_A, evidence: incomplete });
    expect(missing.ready).toBe(false);
    if (missing.ready) throw new Error('expected block');
    expect(missing.code).toBe('incomplete');
    expect(missing.reason).toMatch(/e2e/);

    const pending = readyEvidence(SHA_A, {
      suites: [
        { name: 'smoke', state: 'success', commitSha: SHA_A },
        { name: 'e2e', state: 'pending', commitSha: SHA_A },
      ],
    });
    const pendingResult = evaluateStagingReadiness({ expectedSha: SHA_A, evidence: pending });
    expect(pendingResult.ready).toBe(false);
    if (pendingResult.ready) throw new Error('expected block');
    expect(pendingResult.code).toBe('pending');
  });

  it('blocks RC when a required suite failed', () => {
    const evidence = readyEvidence(SHA_A, {
      suites: [
        { name: 'smoke', state: 'failure', commitSha: SHA_A },
        { name: 'e2e', state: 'success', commitSha: SHA_A },
      ],
    });
    const result = evaluateStagingReadiness({ expectedSha: SHA_A, evidence });
    expect(result.ready).toBe(false);
    if (result.ready) throw new Error('expected block');
    expect(result.code).toBe('failed');
    expect(result.reason).toMatch(/smoke/);
  });
});

describe('attemptStagingDeploy + webhook replay', () => {
  it('dispatches once and ledger-replays the same operationId', async () => {
    const dir = tmpData();
    const provider = createGithubActionsCiProvider({
      dataDir: dir,
      now: () => ++clock,
      newBuildId: () => `gha-stg-${++seq}`,
    });

    const opId = stagingDeployOperationId({
      projectId: 'demo',
      environment: 'staging',
      commitSha: SHA_A,
    });

    const first = await attemptStagingDeploy({
      dataDir: dir,
      provider,
      actor: 'owner',
      commitSha: SHA_A,
      projectId: 'demo',
      operationId: opId,
      now: () => ++clock,
      newEventId: () => `evt-${++seq}`,
      env: {},
    });
    expect(first.ok).toBe(true);
    if (!first.ok) throw new Error(first.reason);
    expect(first.outcome).toBe('dispatched');
    expect(first.buildId).toMatch(/^gha-stg-/);
    expect(provider.listBuilds()).toHaveLength(1);

    const again = await attemptStagingDeploy({
      dataDir: dir,
      provider,
      actor: 'owner',
      commitSha: SHA_A,
      projectId: 'demo',
      operationId: opId,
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
    expect(ledger?.kind).toBe('staging_deploy');
    expect(ledger?.status).toBe('succeeded');
    expect(ledger?.result?.buildId).toBe(first.buildId);
  });

  it('does not start a second deploy on duplicate webhook delivery', async () => {
    const dir = tmpData();
    const provider = createGithubActionsCiProvider({
      dataDir: dir,
      now: () => ++clock,
      newBuildId: () => `gha-wh-${++seq}`,
    });
    const guard = new CiWebhookReplayGuard({ now: () => ++clock });
    const secret = 'staging-webhook-secret';
    const body = JSON.stringify({ action: 'deploy', sha: SHA_A, environment: 'staging' });
    const signature = `sha256=${signCiWebhookBody(body, secret)}`;

    const first = await handleStagingDeployWebhook({
      dataDir: dir,
      provider,
      actor: 'owner',
      commitSha: SHA_A,
      body,
      signatureHeader: signature,
      secret,
      deliveryId: 'delivery-staging-1',
      webhookGuard: guard,
      projectId: 'demo',
      now: () => ++clock,
      newEventId: () => `evt-${++seq}`,
      env: {},
    });
    expect(first.ok).toBe(true);
    if (!first.ok) throw new Error(first.reason);
    expect(first.outcome).toBe('dispatched');
    expect(provider.listBuilds()).toHaveLength(1);

    const replay = await handleStagingDeployWebhook({
      dataDir: dir,
      provider,
      actor: 'owner',
      commitSha: SHA_A,
      body,
      signatureHeader: signature,
      secret,
      deliveryId: 'delivery-staging-1',
      webhookGuard: guard,
      projectId: 'demo',
      now: () => ++clock,
      newEventId: () => `evt-${++seq}`,
      env: {},
    });
    expect(replay.ok).toBe(true);
    if (!replay.ok) throw new Error(replay.reason);
    expect(replay.outcome).toBe('replayed');
    expect(replay.buildId).toBe(first.buildId);
    expect(provider.listBuilds()).toHaveLength(1);
  });

  it('rejects a tampered webhook body before dispatch', async () => {
    const dir = tmpData();
    const provider = createGithubActionsCiProvider({ dataDir: dir });
    const guard = new CiWebhookReplayGuard();
    const secret = 'staging-webhook-secret';
    const body = JSON.stringify({ action: 'deploy', sha: SHA_A });
    const signature = `sha256=${signCiWebhookBody(body, secret)}`;

    const bad = await handleStagingDeployWebhook({
      dataDir: dir,
      provider,
      actor: 'owner',
      commitSha: SHA_A,
      body: body + ' ',
      signatureHeader: signature,
      secret,
      deliveryId: 'delivery-bad',
      webhookGuard: guard,
      env: {},
    });
    expect(bad.ok).toBe(false);
    if (bad.ok) throw new Error('expected signature failure');
    expect(bad.code).toBe('webhook_signature');
    expect(provider.listBuilds()).toHaveLength(0);
  });
});
