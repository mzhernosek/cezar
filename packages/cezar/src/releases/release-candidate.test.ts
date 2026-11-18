import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { buildStagingEvidence, type StagingEvidence } from '../ci/staging.ts';
import type { CiCheck } from '../ci/types.ts';
import {
  createReleaseCandidate,
  fingerprintStagingEvidence,
  updateReleaseCandidateStagingEvidence,
  type ReleaseCandidate,
} from './release-candidate.ts';
import {
  attachReleaseApproval,
  evaluateReleaseApprovalValidity,
} from './release-approval.ts';
import {
  getReleaseCandidate,
  loadReleaseCandidates,
  saveReleaseCandidate,
} from './store.ts';

/**
 * REL-501 acceptance:
 * 1. RC snapshot (refs, risk, migrations, PR diff) survives restart,
 * 2. changing staging evidence requires a new approval.
 */

const SHA_A = 'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa';
const SHA_B = 'bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb';
const PREV = 'cccccccccccccccccccccccccccccccccccccccc';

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
  dataDir = mkdtempSync(join(tmpdir(), 'cez-rel-501-'));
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

function openRc(sha = SHA_A, evidence = readyEvidence(sha)) {
  return createReleaseCandidate({
    projectId: 'demo',
    commitSha: sha,
    refs: {
      sourceBranch: 'dev',
      sourceRef: 'refs/heads/dev',
      previousReleaseSha: PREV,
    },
    stagingEvidence: evidence,
    pullRequests: [
      {
        number: 42,
        title: 'feat: widget',
        url: 'https://github.example/pr/42',
        mergeCommitSha: sha,
      },
    ],
    prDiff: {
      sinceSha: PREV,
      untilSha: sha,
      filesChanged: 3,
      additions: 40,
      deletions: 2,
      summary: '3 files across 1 PR',
    },
    requiredChecks: ['ci'],
    rollbackPlan: 'redeploy previousReleaseSha',
    id: 'rc-demo-1',
    now: () => clock,
  });
}

function approve(candidate: ReleaseCandidate): ReleaseCandidate {
  return attachReleaseApproval(candidate, {
    actorId: 'owner@example.test',
    role: 'owner',
    checks: greenChecks(candidate.commitSha),
    now: () => clock,
  });
}

describe('createReleaseCandidate', () => {
  it('builds a snapshot with refs, risk, migrations and PR diff', () => {
    const result = openRc();
    expect(result.ok).toBe(true);
    if (!result.ok) throw new Error(result.reason);
    const rc = result.candidate;
    expect(rc.commitSha).toBe(SHA_A);
    expect(rc.refs).toEqual({
      sourceBranch: 'dev',
      sourceRef: 'refs/heads/dev',
      previousReleaseSha: PREV,
      targetEnvironment: 'production',
    });
    expect(rc.migrations).toEqual([{ name: '001_init', state: 'success' }]);
    expect(rc.pullRequests).toHaveLength(1);
    expect(rc.prDiff.untilSha).toBe(SHA_A);
    expect(rc.prDiff.filesChanged).toBe(3);
    expect(rc.risk.level).toBe('medium'); // one migration bumps low → medium
    expect(rc.risk.migrationCount).toBe(1);
    expect(rc.status).toBe('awaiting_approval');
    expect(rc.stagingEvidenceFingerprint).toBe(
      fingerprintStagingEvidence(rc.stagingEvidence),
    );
  });

  it('blocks when staging evidence is not ready for the SHA', () => {
    const blocked = createReleaseCandidate({
      projectId: 'demo',
      commitSha: SHA_A,
      refs: { sourceBranch: 'dev' },
      stagingEvidence: readyEvidence(SHA_B),
      prDiff: { untilSha: SHA_A, filesChanged: 0, additions: 0, deletions: 0 },
    });
    expect(blocked.ok).toBe(false);
    if (blocked.ok) throw new Error('expected block');
    expect(blocked.code).toBe('staging_blocked');
    expect(blocked.phase).toBe('staging_blocked');
  });
});

describe('durable store (survives restart)', () => {
  it('round-trips refs, risk, migrations and PR diff through releases.json', () => {
    const dir = tmpData();
    const created = openRc();
    expect(created.ok).toBe(true);
    if (!created.ok) throw new Error(created.reason);

    saveReleaseCandidate(dir, created.candidate);

    // Simulate process restart: new load from disk, no in-memory handle.
    const loaded = loadReleaseCandidates(dir);
    expect(loaded).toHaveLength(1);
    const rc = loaded[0]!;
    expect(rc.id).toBe('rc-demo-1');
    expect(rc.refs.sourceBranch).toBe('dev');
    expect(rc.refs.previousReleaseSha).toBe(PREV);
    expect(rc.risk.level).toBe('medium');
    expect(rc.migrations).toEqual([{ name: '001_init', state: 'success' }]);
    expect(rc.prDiff).toMatchObject({
      sinceSha: PREV,
      untilSha: SHA_A,
      filesChanged: 3,
      additions: 40,
      deletions: 2,
    });
    expect(getReleaseCandidate(dir, 'rc-demo-1')?.commitSha).toBe(SHA_A);
  });
});

describe('staging evidence change requires new approval', () => {
  it('keeps approval when the fingerprint is unchanged', () => {
    const created = openRc();
    if (!created.ok) throw new Error(created.reason);
    clock += 1_000;
    const approved = approve(created.candidate);
    expect(approved.status).toBe('approved');
    expect(evaluateReleaseApprovalValidity(approved, { now: () => clock }).valid).toBe(true);

    clock += 1_000;
    const same = updateReleaseCandidateStagingEvidence(
      approved,
      readyEvidence(SHA_A), // identical content
      { now: () => clock },
    );
    expect(same.approval).toEqual(approved.approval);
    expect(same.status).toBe('approved');
    expect(evaluateReleaseApprovalValidity(same, { now: () => clock }).valid).toBe(true);
  });

  it('clears approval when staging evidence changes', () => {
    const created = openRc();
    if (!created.ok) throw new Error(created.reason);
    const approved = approve(created.candidate);
    expect(evaluateReleaseApprovalValidity(approved, { now: () => clock }).valid).toBe(true);

    const drifted = readyEvidence(SHA_A, {
      environmentUrl: 'https://staging.example.test/v2',
      migrations: [
        { name: '001_init', state: 'success' },
        { name: '002_add_column', state: 'success' },
      ],
    });
    clock += 5_000;
    const updated = updateReleaseCandidateStagingEvidence(approved, drifted, {
      now: () => clock,
    });

    expect(updated.approval).toBeUndefined();
    expect(updated.status).toBe('awaiting_approval');
    expect(updated.migrations).toHaveLength(2);
    expect(updated.stagingEvidenceFingerprint).not.toBe(
      approved.stagingEvidenceFingerprint,
    );

    const validity = evaluateReleaseApprovalValidity(
      {
        ...updated,
        // Even if a stale approval object were reattached, fingerprint mismatch fails.
        approval: approved.approval,
      },
      { now: () => clock },
    );
    expect(validity.valid).toBe(false);
    if (validity.valid) throw new Error('expected invalid');
    expect(validity.code).toBe('staging_evidence_changed');
  });

  it('persists the cleared approval across restart', () => {
    const dir = tmpData();
    const created = openRc();
    if (!created.ok) throw new Error(created.reason);
    const approved = approve(created.candidate);
    saveReleaseCandidate(dir, approved);

    const drifted = readyEvidence(SHA_A, {
      buildId: 'gha-staging-2',
    });
    const cleared = updateReleaseCandidateStagingEvidence(approved, drifted, {
      now: () => clock + 10_000,
    });
    saveReleaseCandidate(dir, cleared);

    const reloaded = getReleaseCandidate(dir, 'rc-demo-1');
    expect(reloaded?.approval).toBeUndefined();
    expect(reloaded?.status).toBe('awaiting_approval');
    expect(evaluateReleaseApprovalValidity(reloaded!, { now: () => clock }).valid).toBe(false);
  });
});
