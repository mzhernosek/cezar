/**
 * REL-501 — Release Candidate snapshot bound to an immutable SHA (FR-503).
 *
 * An RC records refs, risk, migrations, the PR list / diff since the last
 * release, and the CI-402 staging evidence that opened it. Creating an RC
 * requires staging readiness for that exact SHA. Manual approval (REL-502)
 * binds identity, SHA, environment and expiry to the staging evidence
 * fingerprint — any evidence change clears approval so production needs a
 * fresh human confirmation.
 */

import { createHash, randomUUID } from 'node:crypto';
import {
  evaluateStagingReadiness,
  type StagingEvidence,
  type StagingMigrationEvidence,
} from '../ci/staging.ts';
import { ciShasMatch, normalizeCiSha } from '../ci/read-checks.ts';
import type { SecurityRole } from '../security/roles.ts';
import type { DeployProfile } from './deploy-profiles.ts';
import { buildReleaseNotesForCandidate } from './release-notes.ts';

const SHA_RE = /^[0-9a-f]{7,64}$/i;

/**
 * RC lifecycle. REL-503 adds `deploying`; REL-504 owns verifying / terminal
 * deploy outcomes (`deployed` / `failed` / `rolled_back`).
 */
export const RELEASE_CANDIDATE_STATUSES = [
  'awaiting_approval',
  'approved',
  'deploying',
  'verifying',
  'deployed',
  'failed',
  'rolled_back',
  'superseded',
] as const;
export type ReleaseCandidateStatus = (typeof RELEASE_CANDIDATE_STATUSES)[number];

export const RELEASE_RISK_LEVELS = ['low', 'medium', 'high'] as const;
export type ReleaseRiskLevel = (typeof RELEASE_RISK_LEVELS)[number];

/** Git refs that identify what the RC would ship. */
export interface ReleaseRefs {
  sourceBranch: string;
  /** Fully-qualified ref when known (`refs/heads/dev`). */
  sourceRef?: string;
  /** Prior production / last-release SHA the PR diff is measured against. */
  previousReleaseSha?: string;
  targetEnvironment: 'production';
}

/** One PR that lands in this candidate relative to the previous release. */
export interface ReleasePrEntry {
  number: number;
  title: string;
  url?: string;
  mergeCommitSha?: string;
  author?: string;
}

/** Aggregate diff since the previous release (panel / approval surface). */
export interface ReleasePrDiff {
  sinceSha?: string;
  untilSha: string;
  filesChanged: number;
  additions: number;
  deletions: number;
  summary?: string;
}

/** Human-facing risk summary derived from PR + migration pressure. */
export interface ReleaseRiskReport {
  level: ReleaseRiskLevel;
  reasons: string[];
  prCount: number;
  migrationCount: number;
  hasBreakingMigrations: boolean;
}

/**
 * Manual production approval (REL-502 / FR-503). Bound to identity, immutable
 * SHA, target environment, absolute expiry, and the staging evidence fingerprint.
 */
export interface ReleaseApproval {
  actorId: string;
  /** SEC-701 role that granted the approval (must have had `approve_production`). */
  role: SecurityRole;
  /** RC id recorded at grant time. */
  releaseId: string;
  approvedSha: string;
  /** Always `production` for this surface. */
  environment: 'production';
  at: string;
  /** Absolute expiry — past this instant the approval is invalid. */
  expiresAt: string;
  /** Fingerprint of staging evidence at approval time. */
  stagingEvidenceFingerprint: string;
}

/**
 * REL-503 — production CI dispatch recorded on the RC (one build per
 * operationId). Verification / rollback live in REL-504. REL-505 records
 * which deploy profile drove the CI inputs.
 */
export interface ReleaseProductionDeploy {
  buildId: string;
  commitSha: string;
  operationId: string;
  providerId?: string;
  workflow?: string;
  /** REL-505 — fast_deploy | rebuild_deploy when known. */
  profile?: DeployProfile;
  at: string;
}

/**
 * REL-504 — outcome of post-deploy verification against the CI deployment
 * surface. `deployedSha` is what production actually reports (must match the
 * approved RC SHA on success).
 */
export const RELEASE_VERIFICATION_STATES = [
  'verifying',
  'verified',
  'failed',
  'timed_out',
] as const;
export type ReleaseVerificationState = (typeof RELEASE_VERIFICATION_STATES)[number];

export interface ReleaseProductionVerification {
  /** SHA the deployment surface reported (or the expected SHA while pending). */
  deployedSha: string;
  environment: 'production';
  state: ReleaseVerificationState;
  startedAt: string;
  checkedAt: string;
  /** Absolute deadline — past this, verify recovers via timeout path. */
  deadlineAt: string;
  buildId?: string;
  environmentUrl?: string;
  reason?: string;
  /** How many verify polls ran (incl. timeout recoveries). */
  attemptCount: number;
}

/**
 * REL-504 — durable rollback record. `deployedSha` is the SHA left in
 * production after rollback (usually `refs.previousReleaseSha`).
 */
export interface ReleaseRollbackRecord {
  fromSha: string;
  /** SHA production was rolled back to. */
  deployedSha: string;
  at: string;
  actorId: string;
  operationId: string;
  reason?: string;
  buildId?: string;
  automatic?: boolean;
}

/** Durable Release Candidate record. */
export interface ReleaseCandidate {
  schemaVersion: 1;
  id: string;
  projectId: string;
  environment: 'production';
  commitSha: string;
  refs: ReleaseRefs;
  status: ReleaseCandidateStatus;
  requiredChecks: string[];
  stagingEvidence: StagingEvidence;
  /** Stable digest of staging evidence — change ⇒ re-approval. */
  stagingEvidenceFingerprint: string;
  migrations: StagingMigrationEvidence[];
  pullRequests: ReleasePrEntry[];
  prDiff: ReleasePrDiff;
  risk: ReleaseRiskReport;
  rollbackPlan?: string;
  /** REL-505 — Markdown release notes derived from the PR list. */
  releaseNotes?: string;
  approval?: ReleaseApproval;
  /** Set when the privileged controller dispatched production CI (REL-503). */
  productionDeploy?: ReleaseProductionDeploy;
  /** Set while / after REL-504 post-deploy verification. */
  productionVerification?: ReleaseProductionVerification;
  /** Set when a controlled rollback completed (REL-504). */
  rollback?: ReleaseRollbackRecord;
  createdAt: string;
  updatedAt: string;
}

export type CreateReleaseCandidateResult =
  | { ok: true; candidate: ReleaseCandidate }
  | {
      ok: false;
      reason: string;
      code: 'invalid_sha' | 'staging_blocked' | 'invalid_refs' | 'invalid_diff';
      phase?: 'staging_blocked';
    };

function isoNow(now?: () => number): string {
  return new Date(now?.() ?? Date.now()).toISOString();
}

/**
 * Canonical fingerprint of staging evidence. Order-independent for suites and
 * migrations so cosmetic reordering does not force re-approval.
 */
export function fingerprintStagingEvidence(evidence: StagingEvidence): string {
  const suites = [...evidence.suites]
    .map((s) => ({
      name: s.name,
      state: s.state,
      commitSha: s.commitSha ? normalizeCiSha(s.commitSha) : null,
      detailsUrl: s.detailsUrl ?? null,
      completedAt: s.completedAt ?? null,
    }))
    .sort((a, b) => a.name.localeCompare(b.name));
  const migrations = [...(evidence.migrations ?? [])]
    .map((m) => ({ name: m.name, state: m.state }))
    .sort((a, b) => a.name.localeCompare(b.name));
  const payload = {
    commitSha: normalizeCiSha(evidence.commitSha),
    environment: evidence.environment,
    environmentUrl: evidence.environmentUrl ?? null,
    deployState: evidence.deployState,
    deployedAt: evidence.deployedAt ?? null,
    buildId: evidence.buildId ?? null,
    providerId: evidence.providerId ?? null,
    suites,
    migrations,
  };
  return createHash('sha256').update(JSON.stringify(payload)).digest('hex');
}

/** Heuristic risk from PR volume and migration pressure (overridable by caller). */
export function buildReleaseRiskReport(input: {
  pullRequests: readonly ReleasePrEntry[];
  migrations: readonly StagingMigrationEvidence[];
  /** Caller-supplied override (e.g. security-labelled release). */
  levelOverride?: ReleaseRiskLevel;
  extraReasons?: readonly string[];
}): ReleaseRiskReport {
  const prCount = input.pullRequests.length;
  const migrationCount = input.migrations.length;
  const hasBreakingMigrations = input.migrations.some((m) =>
    /break|destructive|drop|irreversible/i.test(m.name),
  );
  const reasons: string[] = [...(input.extraReasons ?? [])];
  let level: ReleaseRiskLevel = 'low';

  if (prCount >= 10) {
    level = 'medium';
    reasons.push(`${prCount} PRs since last release`);
  } else if (prCount > 0) {
    reasons.push(`${prCount} PR${prCount === 1 ? '' : 's'} since last release`);
  } else {
    reasons.push('no PRs listed since last release');
  }

  if (migrationCount > 0) {
    level = level === 'low' ? 'medium' : level;
    reasons.push(`${migrationCount} staging migration${migrationCount === 1 ? '' : 's'}`);
  }
  if (hasBreakingMigrations) {
    level = 'high';
    reasons.push('migration name suggests a breaking/destructive change');
  }
  if (input.levelOverride) {
    level = input.levelOverride;
    reasons.push(`risk overridden to ${input.levelOverride}`);
  }

  return {
    level,
    reasons,
    prCount,
    migrationCount,
    hasBreakingMigrations,
  };
}

function normalizePrDiff(
  diff: ReleasePrDiff,
  commitSha: string,
): { ok: true; diff: ReleasePrDiff } | { ok: false; reason: string } {
  const untilSha = normalizeCiSha(diff.untilSha || commitSha);
  if (!SHA_RE.test(untilSha)) {
    return { ok: false, reason: 'prDiff.untilSha is invalid' };
  }
  if (!ciShasMatch(untilSha, commitSha)) {
    return {
      ok: false,
      reason: `prDiff.untilSha ${untilSha.slice(0, 12)}… does not match commitSha`,
    };
  }
  const sinceSha = diff.sinceSha ? normalizeCiSha(diff.sinceSha) : undefined;
  if (sinceSha !== undefined && !SHA_RE.test(sinceSha)) {
    return { ok: false, reason: 'prDiff.sinceSha is invalid' };
  }
  if (
    !Number.isFinite(diff.filesChanged) ||
    diff.filesChanged < 0 ||
    !Number.isFinite(diff.additions) ||
    diff.additions < 0 ||
    !Number.isFinite(diff.deletions) ||
    diff.deletions < 0
  ) {
    return { ok: false, reason: 'prDiff counts must be non-negative numbers' };
  }
  return {
    ok: true,
    diff: {
      untilSha,
      filesChanged: Math.floor(diff.filesChanged),
      additions: Math.floor(diff.additions),
      deletions: Math.floor(diff.deletions),
      ...(sinceSha ? { sinceSha } : {}),
      ...(diff.summary ? { summary: diff.summary } : {}),
    },
  };
}

export interface CreateReleaseCandidateInput {
  projectId: string;
  commitSha: string;
  refs: Omit<ReleaseRefs, 'targetEnvironment'> & { targetEnvironment?: 'production' };
  stagingEvidence: StagingEvidence;
  pullRequests?: readonly ReleasePrEntry[];
  prDiff: ReleasePrDiff;
  requiredChecks?: readonly string[];
  requiredStagingSuites?: readonly string[];
  riskLevelOverride?: ReleaseRiskLevel;
  riskReasons?: readonly string[];
  rollbackPlan?: string;
  /** Override auto-generated REL-505 notes; empty string skips notes. */
  releaseNotes?: string;
  id?: string;
  now?: () => number;
}

/**
 * Open an RC for an immutable SHA. Staging must already be ready for that SHA
 * (CI-402). The snapshot embeds refs, risk, migrations and the PR diff.
 */
export function createReleaseCandidate(
  input: CreateReleaseCandidateInput,
): CreateReleaseCandidateResult {
  const commitSha = normalizeCiSha(input.commitSha);
  if (!SHA_RE.test(commitSha)) {
    return { ok: false, reason: 'commit SHA is invalid', code: 'invalid_sha' };
  }

  const sourceBranch = input.refs.sourceBranch?.trim() ?? '';
  if (!sourceBranch) {
    return { ok: false, reason: 'sourceBranch is required', code: 'invalid_refs' };
  }

  const readiness = evaluateStagingReadiness({
    expectedSha: commitSha,
    evidence: input.stagingEvidence,
    requiredSuites: input.requiredStagingSuites,
  });
  if (!readiness.ready) {
    return {
      ok: false,
      reason: readiness.reason,
      code: 'staging_blocked',
      phase: 'staging_blocked',
    };
  }

  const diffNorm = normalizePrDiff(input.prDiff, commitSha);
  if (!diffNorm.ok) {
    return { ok: false, reason: diffNorm.reason, code: 'invalid_diff' };
  }

  const migrations = [...(input.stagingEvidence.migrations ?? [])];
  const pullRequests = [...(input.pullRequests ?? [])];
  const fingerprint = fingerprintStagingEvidence(input.stagingEvidence);
  const at = isoNow(input.now);
  const previousReleaseSha = input.refs.previousReleaseSha
    ? normalizeCiSha(input.refs.previousReleaseSha)
    : undefined;

  const risk = buildReleaseRiskReport({
    pullRequests,
    migrations,
    levelOverride: input.riskLevelOverride,
    extraReasons: input.riskReasons,
  });
  const draft: ReleaseCandidate = {
    schemaVersion: 1,
    id: input.id?.trim() || randomUUID(),
    projectId: input.projectId.trim() || 'default',
    environment: 'production',
    commitSha,
    refs: {
      sourceBranch,
      targetEnvironment: 'production',
      ...(input.refs.sourceRef ? { sourceRef: input.refs.sourceRef.trim() } : {}),
      ...(previousReleaseSha ? { previousReleaseSha } : {}),
    },
    status: 'awaiting_approval',
    requiredChecks: [...(input.requiredChecks ?? [])],
    stagingEvidence: readiness.evidence,
    stagingEvidenceFingerprint: fingerprint,
    migrations,
    pullRequests,
    prDiff: diffNorm.diff,
    risk,
    ...(input.rollbackPlan ? { rollbackPlan: input.rollbackPlan } : {}),
    createdAt: at,
    updatedAt: at,
  };

  const notesOverride = input.releaseNotes;
  const releaseNotes =
    notesOverride === undefined
      ? buildReleaseNotesForCandidate(draft)
      : notesOverride.trim() || undefined;

  const candidate: ReleaseCandidate = {
    ...draft,
    ...(releaseNotes ? { releaseNotes } : {}),
  };

  return { ok: true, candidate };
}

/**
 * Replace staging evidence on an existing RC. Identical fingerprint keeps any
 * approval; a real change clears approval and returns to `awaiting_approval`.
 */
export function updateReleaseCandidateStagingEvidence(
  candidate: ReleaseCandidate,
  evidence: StagingEvidence,
  options: { now?: () => number } = {},
): ReleaseCandidate {
  const fingerprint = fingerprintStagingEvidence(evidence);
  const at = isoNow(options.now);
  const migrations = [...(evidence.migrations ?? [])];

  if (fingerprint === candidate.stagingEvidenceFingerprint) {
    return {
      ...candidate,
      stagingEvidence: evidence,
      migrations,
      updatedAt: at,
    };
  }

  return {
    ...candidate,
    stagingEvidence: evidence,
    stagingEvidenceFingerprint: fingerprint,
    migrations,
    risk: buildReleaseRiskReport({
      pullRequests: candidate.pullRequests,
      migrations,
      // Keep prior override signal out — recompute from current evidence.
    }),
    approval: undefined,
    status: 'awaiting_approval',
    updatedAt: at,
  };
}
