/**
 * REL-501 — durable Release Candidate store under `.ai/cezar/releases.json`.
 *
 * Atomic tmp+rename (runs/todos pattern). Corrupt or missing files degrade to
 * an empty list; one bad row is skipped so neighbours stay readable after
 * restart. The filename is a literal `join(dataDir, 'releases.json')` so
 * `data-gitignore.test.ts` sees it.
 */

import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { z } from 'zod';
import { renameSyncWithRetry } from '../fs-rename.ts';
import {
  STAGING_SUITE_STATES,
  type StagingEvidence,
  type StagingMigrationEvidence,
  type StagingSuiteEvidence,
} from '../ci/staging.ts';
import { CI_CHECK_STATES } from '../ci/types.ts';
import {
  RELEASE_CANDIDATE_STATUSES,
  RELEASE_RISK_LEVELS,
  type ReleaseCandidate,
} from './release-candidate.ts';

const stagingSuiteSchema = z
  .object({
    name: z.string().min(1).max(200),
    state: z.enum(STAGING_SUITE_STATES),
    commitSha: z.string().min(7).max(64).optional(),
    detailsUrl: z.string().max(2_000).optional(),
    completedAt: z.string().max(64).optional(),
  })
  .passthrough();

const stagingMigrationSchema = z
  .object({
    name: z.string().min(1).max(200),
    state: z.enum(STAGING_SUITE_STATES),
  })
  .passthrough();

const stagingEvidenceSchema = z
  .object({
    commitSha: z.string().min(7).max(64),
    environment: z.string().min(1).max(128),
    environmentUrl: z.string().max(2_000).optional(),
    deployState: z.enum(CI_CHECK_STATES),
    deployedAt: z.string().max(64).optional(),
    migrations: z.array(stagingMigrationSchema).optional(),
    suites: z.array(stagingSuiteSchema),
    buildId: z.string().max(200).optional(),
    providerId: z.string().max(128).optional(),
    operationId: z.string().max(200).optional(),
  })
  .passthrough();

const releaseCandidateSchema = z
  .object({
    schemaVersion: z.literal(1),
    id: z.string().min(1).max(128),
    projectId: z.string().min(1).max(128),
    environment: z.literal('production'),
    commitSha: z.string().min(7).max(64),
    refs: z
      .object({
        sourceBranch: z.string().min(1).max(256),
        sourceRef: z.string().max(512).optional(),
        previousReleaseSha: z.string().min(7).max(64).optional(),
        targetEnvironment: z.literal('production'),
      })
      .passthrough(),
    status: z.enum(RELEASE_CANDIDATE_STATUSES),
    requiredChecks: z.array(z.string().min(1).max(200)),
    stagingEvidence: stagingEvidenceSchema,
    stagingEvidenceFingerprint: z.string().min(16).max(128),
    migrations: z.array(stagingMigrationSchema),
    pullRequests: z.array(
      z
        .object({
          number: z.number().int().positive(),
          title: z.string().min(1).max(500),
          url: z.string().max(2_000).optional(),
          mergeCommitSha: z.string().min(7).max(64).optional(),
          author: z.string().max(200).optional(),
        })
        .passthrough(),
    ),
    prDiff: z
      .object({
        sinceSha: z.string().min(7).max(64).optional(),
        untilSha: z.string().min(7).max(64),
        filesChanged: z.number().int().nonnegative(),
        additions: z.number().int().nonnegative(),
        deletions: z.number().int().nonnegative(),
        summary: z.string().max(4_000).optional(),
      })
      .passthrough(),
    risk: z
      .object({
        level: z.enum(RELEASE_RISK_LEVELS),
        reasons: z.array(z.string().max(500)),
        prCount: z.number().int().nonnegative(),
        migrationCount: z.number().int().nonnegative(),
        hasBreakingMigrations: z.boolean(),
      })
      .passthrough(),
    rollbackPlan: z.string().max(8_000).optional(),
    releaseNotes: z.string().max(64_000).optional(),
    approval: z
      .object({
        actorId: z.string().min(1).max(128),
        role: z.enum(['owner', 'developer', 'agent']),
        releaseId: z.string().min(1).max(128),
        approvedSha: z.string().min(7).max(64),
        environment: z.literal('production'),
        at: z.string().min(1).max(64),
        expiresAt: z.string().min(1).max(64),
        stagingEvidenceFingerprint: z.string().min(16).max(128),
      })
      .passthrough()
      .optional(),
    productionDeploy: z
      .object({
        buildId: z.string().min(1).max(200),
        commitSha: z.string().min(7).max(64),
        operationId: z.string().min(1).max(200),
        providerId: z.string().max(128).optional(),
        workflow: z.string().max(200).optional(),
        profile: z.enum(['fast_deploy', 'rebuild_deploy']).optional(),
        at: z.string().min(1).max(64),
      })
      .passthrough()
      .optional(),
    productionVerification: z
      .object({
        deployedSha: z.string().min(7).max(64),
        environment: z.literal('production'),
        state: z.enum(['verifying', 'verified', 'failed', 'timed_out']),
        startedAt: z.string().min(1).max(64),
        checkedAt: z.string().min(1).max(64),
        deadlineAt: z.string().min(1).max(64),
        buildId: z.string().max(200).optional(),
        environmentUrl: z.string().max(2_000).optional(),
        reason: z.string().max(2_000).optional(),
        attemptCount: z.number().int().positive(),
      })
      .passthrough()
      .optional(),
    rollback: z
      .object({
        fromSha: z.string().min(7).max(64),
        deployedSha: z.string().min(7).max(64),
        at: z.string().min(1).max(64),
        actorId: z.string().min(1).max(128),
        operationId: z.string().min(1).max(200),
        reason: z.string().max(2_000).optional(),
        buildId: z.string().max(200).optional(),
        automatic: z.boolean().optional(),
      })
      .passthrough()
      .optional(),
    createdAt: z.string().min(1).max(64),
    updatedAt: z.string().min(1).max(64),
  })
  .passthrough();

const storeFileSchema = z
  .object({
    schemaVersion: z.literal(1).default(1),
    candidates: z.array(z.unknown()).default([]),
  })
  .passthrough();

/** Literal first segment so `data-gitignore.test.ts` sees the path. */
export function releaseCandidatesPath(dataDir: string): string {
  return join(dataDir, 'releases.json');
}

function coerceCandidate(raw: unknown): ReleaseCandidate | null {
  const parsed = releaseCandidateSchema.safeParse(raw);
  if (!parsed.success) return null;
  const data = parsed.data;
  const evidence = data.stagingEvidence as StagingEvidence;
  const migrations = data.migrations as StagingMigrationEvidence[];
  const suites = evidence.suites as StagingSuiteEvidence[];
  return {
    ...data,
    stagingEvidence: { ...evidence, suites },
    migrations,
  } as ReleaseCandidate;
}

/** Every readable RC after a restart. Corrupt rows are skipped. */
export function loadReleaseCandidates(dataDir: string): ReleaseCandidate[] {
  let raw: string;
  try {
    raw = readFileSync(releaseCandidatesPath(dataDir), 'utf8');
  } catch {
    return [];
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return [];
  }
  const file = storeFileSchema.safeParse(parsed);
  if (!file.success) {
    // Legacy: bare array of candidates.
    if (Array.isArray(parsed)) {
      return parsed
        .map(coerceCandidate)
        .filter((c): c is ReleaseCandidate => c != null);
    }
    return [];
  }
  return file.data.candidates
    .map(coerceCandidate)
    .filter((c): c is ReleaseCandidate => c != null);
}

export function getReleaseCandidate(
  dataDir: string,
  id: string,
): ReleaseCandidate | undefined {
  return loadReleaseCandidates(dataDir).find((c) => c.id === id);
}

/**
 * Upsert one RC by id. Writes atomically (tmp + rename). Never throws — a
 * read-only data dir degrades to a no-op return of the in-memory candidate.
 */
export function saveReleaseCandidate(
  dataDir: string,
  candidate: ReleaseCandidate,
): ReleaseCandidate {
  const parsed = releaseCandidateSchema.safeParse(candidate);
  if (!parsed.success) return candidate;

  const existing = loadReleaseCandidates(dataDir);
  const next = [...existing.filter((c) => c.id !== parsed.data.id), parsed.data as ReleaseCandidate];
  // Stable order: oldest createdAt first.
  next.sort((a, b) => a.createdAt.localeCompare(b.createdAt) || a.id.localeCompare(b.id));

  const path = releaseCandidatesPath(dataDir);
  const tmp = `${path}.tmp`;
  const body = JSON.stringify(
    { schemaVersion: 1 as const, candidates: next },
    null,
    2,
  );
  try {
    mkdirSync(dataDir, { recursive: true });
    writeFileSync(tmp, body, 'utf8');
    renameSyncWithRetry(tmp, path);
  } catch {
    // Degrade — caller still holds the candidate in memory.
  }
  return parsed.data as ReleaseCandidate;
}

/** Replace the whole store (tests / compact). Same atomic write path. */
export function saveReleaseCandidates(
  dataDir: string,
  candidates: readonly ReleaseCandidate[],
): ReleaseCandidate[] {
  const cleaned: ReleaseCandidate[] = [];
  for (const c of candidates) {
    const parsed = releaseCandidateSchema.safeParse(c);
    if (parsed.success) cleaned.push(parsed.data as ReleaseCandidate);
  }
  cleaned.sort((a, b) => a.createdAt.localeCompare(b.createdAt) || a.id.localeCompare(b.id));

  const path = releaseCandidatesPath(dataDir);
  const tmp = `${path}.tmp`;
  try {
    mkdirSync(dataDir, { recursive: true });
    writeFileSync(
      tmp,
      JSON.stringify({ schemaVersion: 1 as const, candidates: cleaned }, null, 2),
      'utf8',
    );
    renameSyncWithRetry(tmp, path);
  } catch {
    // degrade
  }
  return cleaned;
}
