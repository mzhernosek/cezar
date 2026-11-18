import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { buildStagingEvidence, type StagingEvidence } from '../ci/staging.ts';
import type { CiCheck } from '../ci/types.ts';
import { lookupSideEffect, readAuditEvents } from '../ops/index.ts';
import { createReleaseCandidate } from './release-candidate.ts';
import {
  DEFAULT_RELEASE_APPROVAL_TTL_MS,
  approveReleaseCandidate,
  evaluateReleaseApprovalValidity,
  releaseApproveOperationId,
} from './release-approval.ts';
import { getReleaseCandidate, saveReleaseCandidate } from './store.ts';

/**
 * REL-502 acceptance: tests reject wrong role, expiry, revoked checks,
 * wrong SHA and wrong environment.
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
  dataDir = mkdtempSync(join(tmpdir(), 'cez-rel-502-'));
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

function openRc(sha = SHA_A) {
  const result = createReleaseCandidate({
    projectId: 'demo',
    commitSha: sha,
    refs: { sourceBranch: 'dev', previousReleaseSha: PREV },
    stagingEvidence: readyEvidence(sha),
    pullRequests: [{ number: 1, title: 'ship it', mergeCommitSha: sha }],
    prDiff: { untilSha: sha, filesChanged: 1, additions: 2, deletions: 0 },
    requiredChecks: ['ci'],
    id: 'rc-502',
    now: () => clock,
  });
  expect(result.ok).toBe(true);
  if (!result.ok) throw new Error(result.reason);
  return result.candidate;
}

describe('approveReleaseCandidate — acceptance gates', () => {
  it('rejects a non-owner role (developer / agent)', () => {
    const rc = openRc();
    for (const role of ['developer', 'agent'] as const) {
      const denied = approveReleaseCandidate({
        candidate: rc,
        actorId: `${role}@example.test`,
        role,
        confirmedSha: SHA_A,
        environment: 'production',
        checks: greenChecks(SHA_A),
        now: () => clock,
      });
      expect(denied.ok).toBe(false);
      if (denied.ok) throw new Error('expected role_denied');
      expect(denied.code).toBe('role_denied');
      expect(denied.phase).toBe('approval_blocked');
      expect(denied.reason).toMatch(/not allowed to approve_production/);
    }
  });

  it('rejects a confirmed SHA that does not match the RC', () => {
    const rc = openRc();
    const denied = approveReleaseCandidate({
      candidate: rc,
      actorId: 'owner@example.test',
      role: 'owner',
      confirmedSha: SHA_B,
      environment: 'production',
      checks: greenChecks(SHA_A),
      now: () => clock,
    });
    expect(denied.ok).toBe(false);
    if (denied.ok) throw new Error('expected sha_mismatch');
    expect(denied.code).toBe('sha_mismatch');
  });

  it('rejects a non-production environment confirmation', () => {
    const rc = openRc();
    const denied = approveReleaseCandidate({
      candidate: rc,
      actorId: 'owner@example.test',
      role: 'owner',
      confirmedSha: SHA_A,
      environment: 'staging',
      checks: greenChecks(SHA_A),
      now: () => clock,
    });
    expect(denied.ok).toBe(false);
    if (denied.ok) throw new Error('expected environment_mismatch');
    expect(denied.code).toBe('environment_mismatch');
  });

  it('rejects revoked / cancelled required checks', () => {
    const rc = openRc();
    const cancelled = approveReleaseCandidate({
      candidate: rc,
      actorId: 'owner@example.test',
      role: 'owner',
      confirmedSha: SHA_A,
      environment: 'production',
      checks: [{ name: 'ci', state: 'cancelled', commitSha: SHA_A }],
      now: () => clock,
    });
    expect(cancelled.ok).toBe(false);
    if (cancelled.ok) throw new Error('expected checks_revoked');
    expect(cancelled.code).toBe('checks_revoked');

    const revokedToken = approveReleaseCandidate({
      candidate: rc,
      actorId: 'owner@example.test',
      role: 'owner',
      confirmedSha: SHA_A,
      environment: 'production',
      checks: greenChecks(SHA_A),
      tokenRevoked: true,
      now: () => clock,
    });
    expect(revokedToken.ok).toBe(false);
    if (revokedToken.ok) throw new Error('expected checks_revoked');
    expect(revokedToken.code).toBe('checks_revoked');
  });

  it('grants an owner approval bound to SHA, environment, identity and expiry', () => {
    const dir = tmpData();
    const rc = openRc();
    let eventSeq = 0;
    const granted = approveReleaseCandidate({
      candidate: rc,
      actorId: 'owner@example.test',
      role: 'owner',
      confirmedSha: SHA_A,
      environment: 'production',
      checks: greenChecks(SHA_A),
      dataDir: dir,
      now: () => clock,
      newEventId: () => `evt-approve-${++eventSeq}`,
    });
    expect(granted.ok).toBe(true);
    if (!granted.ok) throw new Error(granted.reason);

    expect(granted.candidate.status).toBe('approved');
    expect(granted.approval).toMatchObject({
      actorId: 'owner@example.test',
      role: 'owner',
      releaseId: 'rc-502',
      approvedSha: SHA_A,
      environment: 'production',
    });
    expect(Date.parse(granted.approval.expiresAt)).toBe(clock + DEFAULT_RELEASE_APPROVAL_TTL_MS);

    const reloaded = getReleaseCandidate(dir, 'rc-502');
    expect(reloaded?.approval?.expiresAt).toBe(granted.approval.expiresAt);
    expect(
      evaluateReleaseApprovalValidity(reloaded!, {
        now: () => clock + 1_000,
        checks: greenChecks(SHA_A),
      }).valid,
    ).toBe(true);

    const opId = releaseApproveOperationId({
      projectId: 'demo',
      releaseId: 'rc-502',
      commitSha: SHA_A,
    });
    expect(lookupSideEffect(dir, opId)?.status).toBe('succeeded');
    expect(readAuditEvents(dir).some((e) => e.action === 'release_approve')).toBe(true);
  });
});

describe('evaluateReleaseApprovalValidity — post-grant rejection', () => {
  function grant() {
    const rc = openRc();
    const granted = approveReleaseCandidate({
      candidate: rc,
      actorId: 'owner@example.test',
      role: 'owner',
      confirmedSha: SHA_A,
      environment: 'production',
      checks: greenChecks(SHA_A),
      now: () => clock,
      ttlMs: 60_000,
    });
    expect(granted.ok).toBe(true);
    if (!granted.ok) throw new Error(granted.reason);
    return granted.candidate;
  }

  it('rejects an expired approval', () => {
    const approved = grant();
    const validity = evaluateReleaseApprovalValidity(approved, {
      now: () => clock + 60_001,
    });
    expect(validity.valid).toBe(false);
    if (validity.valid) throw new Error('expected expired');
    expect(validity.code).toBe('expired');
  });

  it('rejects when the RC SHA drifted past the approved tip', () => {
    const approved = grant();
    const validity = evaluateReleaseApprovalValidity(
      { ...approved, commitSha: SHA_B },
      { now: () => clock + 1_000 },
    );
    expect(validity.valid).toBe(false);
    if (validity.valid) throw new Error('expected sha_mismatch');
    expect(validity.code).toBe('sha_mismatch');
  });

  it('rejects when live checks were revoked after the grant', () => {
    const approved = grant();
    const cancelled = evaluateReleaseApprovalValidity(approved, {
      now: () => clock + 1_000,
      checks: [{ name: 'ci', state: 'cancelled', commitSha: SHA_A }],
    });
    expect(cancelled.valid).toBe(false);
    if (cancelled.valid) throw new Error('expected checks_revoked');
    expect(cancelled.code).toBe('checks_revoked');

    const token = evaluateReleaseApprovalValidity(approved, {
      now: () => clock + 1_000,
      checks: greenChecks(SHA_A),
      tokenRevoked: true,
    });
    expect(token.valid).toBe(false);
    if (token.valid) throw new Error('expected checks_revoked');
    expect(token.code).toBe('checks_revoked');
  });

  it('rejects when the approval environment does not match production', () => {
    const approved = grant();
    const validity = evaluateReleaseApprovalValidity(
      {
        ...approved,
        approval: {
          ...approved.approval!,
          // Simulate a tampered / migrated record pointing at the wrong env.
          environment: 'staging' as 'production',
        },
      },
      { now: () => clock + 1_000 },
    );
    expect(validity.valid).toBe(false);
    if (validity.valid) throw new Error('expected environment_mismatch');
    expect(validity.code).toBe('environment_mismatch');
  });

  it('survives restart while still inside the TTL window', () => {
    const dir = tmpData();
    const rc = openRc();
    const granted = approveReleaseCandidate({
      candidate: rc,
      actorId: 'owner@example.test',
      role: 'owner',
      confirmedSha: SHA_A,
      environment: 'production',
      checks: greenChecks(SHA_A),
      dataDir: dir,
      now: () => clock,
    });
    expect(granted.ok).toBe(true);
    if (!granted.ok) throw new Error(granted.reason);

    // Cold load — no in-memory handle.
    const reloaded = getReleaseCandidate(dir, 'rc-502');
    expect(reloaded).toBeDefined();
    saveReleaseCandidate(dir, reloaded!);
    const again = getReleaseCandidate(dir, 'rc-502');
    expect(
      evaluateReleaseApprovalValidity(again!, {
        now: () => clock + 3_600_000,
        checks: greenChecks(SHA_A),
      }).valid,
    ).toBe(true);
  });
});
