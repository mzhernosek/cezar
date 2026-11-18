/**
 * REL-501 — Release Candidate snapshot bound to an immutable SHA (FR-503).
 *
 * An RC records refs, risk, migrations, the PR list / diff since the last
 * release, and the CI-402 staging evidence that opened it. Creating an RC
 * requires staging readiness for that exact SHA. Approval (REL-502) binds to
 * both the SHA and a fingerprint of the staging evidence — any evidence change
 * clears approval so production needs a fresh human confirmation.
 */

import { createHash, randomUUID } from 'node:crypto';
import {
  evaluateStagingReadiness,
  type StagingEvidence,
  type StagingMigrationEvidence,
} from '../ci/staging.ts';
import { ciShasMatch, normalizeCiSha } from '../ci/read-checks.ts';

const SHA_RE = /^[0-9a-f]{7,64}$/i;

/** Closed RC lifecycle before REL-503 deploy transitions take over. */
export const RELEASE_CANDIDATE_STATUSES = [
  'awaiting_approval',
  'approved',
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
 * Approval stub for REL-502. Bound to `approvedSha` AND the staging evidence
 * fingerprint that was current when the human approved.
 */
export interface ReleaseApproval {
  actorId: string;
  approvedSha: string;
  at: string;
  /** Fingerprint of staging evidence at approval time. */
  stagingEvidenceFingerprint: string;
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
  approval?: ReleaseApproval;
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

  const candidate: ReleaseCandidate = {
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
    risk: buildReleaseRiskReport({
      pullRequests,
      migrations,
      levelOverride: input.riskLevelOverride,
      extraReasons: input.riskReasons,
    }),
    ...(input.rollbackPlan ? { rollbackPlan: input.rollbackPlan } : {}),
    createdAt: at,
    updatedAt: at,
  };

  return { ok: true, candidate };
}

/**
 * Attach a provisional approval (REL-502 will harden role / expiry). The
 * approval records the current staging fingerprint so a later evidence change
 * can invalidate it without touching the SHA.
 */
export function attachReleaseApproval(
  candidate: ReleaseCandidate,
  input: { actorId: string; at?: string; now?: () => number },
): ReleaseCandidate {
  const actorId = input.actorId.trim();
  if (!actorId) return candidate;
  const at = input.at ?? isoNow(input.now);
  return {
    ...candidate,
    status: 'approved',
    approval: {
      actorId,
      approvedSha: candidate.commitSha,
      at,
      stagingEvidenceFingerprint: candidate.stagingEvidenceFingerprint,
    },
    updatedAt: at,
  };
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

export type ReleaseApprovalValidity =
  | { valid: true; approval: ReleaseApproval }
  | {
      valid: false;
      reason: string;
      code: 'missing' | 'sha_mismatch' | 'staging_evidence_changed';
    };

/**
 * True only when an approval still matches the RC's SHA and staging fingerprint.
 * Staging evidence drift always requires a new approval.
 */
export function evaluateReleaseApprovalValidity(
  candidate: ReleaseCandidate,
): ReleaseApprovalValidity {
  const approval = candidate.approval;
  if (!approval) {
    return { valid: false, reason: 'no approval recorded', code: 'missing' };
  }
  if (!ciShasMatch(approval.approvedSha, candidate.commitSha)) {
    return {
      valid: false,
      reason: `approval SHA ${normalizeCiSha(approval.approvedSha).slice(0, 12)}… does not match RC`,
      code: 'sha_mismatch',
    };
  }
  const current = candidate.stagingEvidenceFingerprint;
  if (approval.stagingEvidenceFingerprint !== current) {
    return {
      valid: false,
      reason: 'staging evidence changed since approval — new approval required',
      code: 'staging_evidence_changed',
    };
  }
  // Defense in depth: recompute from embedded evidence.
  const live = fingerprintStagingEvidence(candidate.stagingEvidence);
  if (approval.stagingEvidenceFingerprint !== live) {
    return {
      valid: false,
      reason: 'staging evidence changed since approval — new approval required',
      code: 'staging_evidence_changed',
    };
  }
  return { valid: true, approval };
}
