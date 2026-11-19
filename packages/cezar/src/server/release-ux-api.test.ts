import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { buildStagingEvidence } from '../ci/staging.ts';
import { createReleaseCandidate } from '../releases/release-candidate.ts';
import { saveReleaseCandidate } from '../releases/store.ts';
import { RunStore } from '../runs/store.ts';
import type { RunManager } from '../workflows/run.ts';
import { apiRequest } from './loopback-request.testkit.ts';
import { createApp } from './server.ts';

/**
 * UX-602 — release dashboard HTTP.
 *
 * Acceptance pieces covered here:
 *  - integrations report real CiProvider capabilities (not hardcoded labels);
 *  - approving with a wrong SHA answers refusal (`sha_mismatch`), never success;
 *  - approving the RC SHA succeeds and persists.
 */

const SHA_A = 'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa';
const SHA_B = 'bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb';
const PREV = 'cccccccccccccccccccccccccccccccccccccccc';

describe('UX-602 release dashboard HTTP', () => {
  let root: string;
  let home: string;
  let store: RunStore;
  let previousHome: string | undefined;
  let app: ReturnType<typeof createApp>;
  let clock = 1_700_000_000_000;

  beforeEach(() => {
    root = mkdtempSync(join(tmpdir(), 'cez-release-ux-'));
    home = mkdtempSync(join(tmpdir(), 'cez-release-ux-home-'));
    previousHome = process.env.CEZ_HOME;
    process.env.CEZ_HOME = home;
    clock = 1_700_000_000_000;
    store = RunStore.open(join(root, '.ai/cezar'));
    const manager = {
      startRun: () => {
        throw new Error('release UX routes must not start a run');
      },
      isActive: () => false,
    } as unknown as RunManager;
    app = createApp({
      repoRoot: root,
      store,
      manager,
      version: 'test',
      backendProbes: async () => [{ name: 'claude', available: true, version: '1.0.0' }],
    });
  });

  afterEach(() => {
    store.flush();
    if (previousHome === undefined) delete process.env.CEZ_HOME;
    else process.env.CEZ_HOME = previousHome;
    rmSync(root, { recursive: true, force: true });
    rmSync(home, { recursive: true, force: true });
  });

  function seedRc(sha = SHA_A) {
    const evidence = buildStagingEvidence({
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
    const created = createReleaseCandidate({
      projectId: 'default',
      commitSha: sha,
      refs: {
        sourceBranch: 'dev',
        sourceRef: 'refs/heads/dev',
        previousReleaseSha: PREV,
      },
      stagingEvidence: evidence,
      pullRequests: [{ number: 7, title: 'feat: release panel', mergeCommitSha: sha }],
      prDiff: {
        sinceSha: PREV,
        untilSha: sha,
        filesChanged: 2,
        additions: 20,
        deletions: 1,
      },
      requiredChecks: [],
      rollbackPlan: 'redeploy previousReleaseSha',
      id: 'rc-ux-1',
      now: () => clock,
    });
    if (!created.ok) throw new Error(created.reason);
    saveReleaseCandidate(join(root, '.ai/cezar'), created.candidate);
    return created.candidate;
  }

  it('GET /releases reports live CI capabilities and seeded candidates', async () => {
    seedRc();
    const response = await apiRequest(app, '/api/v1/releases');
    expect(response.status).toBe(200);
    const body = (await response.json()) as {
      candidates: Array<{ id: string; commitSha: string; status: string }>;
      integrations: {
        provider: string;
        available: string[];
        unavailable: Array<{ capability: string; reason: string }>;
      };
    };
    expect(body.candidates).toHaveLength(1);
    expect(body.candidates[0]?.id).toBe('rc-ux-1');
    expect(body.candidates[0]?.commitSha).toBe(SHA_A);
    expect(body.candidates[0]?.status).toBe('awaiting_approval');
    expect(body.integrations.provider).toBe('github-actions');
    expect(body.integrations.available).toContain('getDeploymentStatus');
    expect(Array.isArray(body.integrations.unavailable)).toBe(true);
  });

  it('POST approve with a changed SHA refuses with sha_mismatch', async () => {
    seedRc();
    const response = await apiRequest(app, '/api/v1/releases/rc-ux-1/approve', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ confirmedSha: SHA_B }),
    });
    expect(response.status).toBe(409);
    const body = (await response.json()) as { error: string; code?: string };
    expect(body.code).toBe('sha_mismatch');
    expect(body.error).toMatch(/does not match/i);

    const reload = await apiRequest(app, '/api/v1/releases/rc-ux-1');
    expect(reload.status).toBe(200);
    const detail = (await reload.json()) as { candidate: { status: string; approval?: unknown } };
    expect(detail.candidate.status).toBe('awaiting_approval');
    expect(detail.candidate.approval).toBeUndefined();
  });

  it('POST approve with the RC SHA grants approval', async () => {
    seedRc();
    const response = await apiRequest(app, '/api/v1/releases/rc-ux-1/approve', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ confirmedSha: SHA_A, actorId: 'owner@test' }),
    });
    expect(response.status).toBe(200);
    const body = (await response.json()) as {
      outcome: string;
      candidate: { status: string; approval?: { approvedSha: string; actorId: string } };
    };
    expect(body.outcome).toBe('approved');
    expect(body.candidate.status).toBe('approved');
    expect(body.candidate.approval?.approvedSha).toBe(SHA_A);
    expect(body.candidate.approval?.actorId).toBe('owner@test');
  });

  it('GET /releases includes release notes on the candidate', async () => {
    seedRc();
    const response = await apiRequest(app, '/api/v1/releases');
    expect(response.status).toBe(200);
    const body = (await response.json()) as {
      candidates: Array<{ releaseNotes?: string }>;
    };
    expect(body.candidates[0]?.releaseNotes).toMatch(/# Release rc-ux-1/);
    expect(body.candidates[0]?.releaseNotes).toMatch(/#7/);
  });
});
