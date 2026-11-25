/**
 * GIT-303 — independent AI review: structured findings + separate-model policy
 * (FR-401). Pure over its inputs — no I/O, no LLM calls. Controllers feed
 * known diff paths and agent identities; this module validates grounding,
 * marks same-model reviews, and ties readiness to an exact head SHA.
 *
 * Any new head SHA clears readiness for the previous review (FR-403/404).
 * LLM text never feeds permission checks — only structured identities do.
 */

/** Closed severity set from FR-401. */
export const FINDING_SEVERITIES = ['blocker', 'high', 'medium', 'low', 'info'] as const;
export type FindingSeverity = (typeof FINDING_SEVERITIES)[number];

/** Lifecycle of one finding inside a review record. */
export const FINDING_STATUSES = ['open', 'resolved', 'wontfix', 'deferred'] as const;
export type FindingStatus = (typeof FINDING_STATUSES)[number];

const SEVERITY_SET = new Set<string>(FINDING_SEVERITIES);
const STATUS_SET = new Set<string>(FINDING_STATUSES);

/** One grounded finding — invented paths / empty evidence are refused. */
export interface AiReviewFinding {
  severity: FindingSeverity;
  /** Repo-relative posix path that appears in the known changed-file set. */
  path: string;
  line?: number;
  finding: string;
  /** Reproducible evidence (command output, diff hunk, cited line). Required. */
  evidence: string;
  suggestedChange?: string;
  /** 0..1 inclusive. */
  confidence: number;
  status: FindingStatus;
}

/** Author or reviewer identity used only for independence (never permissions). */
export interface ReviewAgentIdentity {
  runner: string;
  model?: string;
  accountId?: string;
}

export type ReviewIndependence =
  | {
      independent: true;
      sameModel: false;
      reasons: string[];
    }
  | {
      independent: false;
      sameModel: true;
      /** Spec FR-401 label — not independent when only one model/account exists. */
      label: 'same-model review';
      reasons: string[];
    };

/**
 * GIT-308 allowlisted quality counters on a review record. Counts only —
 * never finding prose (safe for OPS-803 journal projection).
 */
export interface ReviewerQualitySnapshot {
  duplicatesCollapsed: number;
  matchedPrevious: number;
  newlyOpened: number;
  newlyOpenedBlockers: number;
  resolvedThisPass: number;
  openBlockersAfter: number;
}

export interface AiReviewRecord {
  headSha: string;
  findings: AiReviewFinding[];
  independence: ReviewIndependence;
  author: ReviewAgentIdentity;
  reviewer: ReviewAgentIdentity;
  /** Non-empty proof the review ran (summary, transcript id, artifact path…). */
  reviewEvidence: string;
  completedAt?: string;
  /** Present when GIT-308 resolution ran for this pass (optional for old records). */
  quality?: ReviewerQualitySnapshot;
}

export type AiReviewReadiness =
  | {
      ready: true;
      headSha: string;
      independent: boolean;
      sameModel: boolean;
      openBlockers: number;
    }
  | {
      ready: false;
      reason: string;
      /** True when a prior review exists but targets a different SHA. */
      stale?: boolean;
      headSha?: string;
      reviewHeadSha?: string;
      sameModel?: boolean;
      independent?: boolean;
    };

export type ValidateFindingResult =
  | { ok: true; finding: AiReviewFinding }
  | { ok: false; reason: string };

const SHA_RE = /^[0-9a-f]{7,64}$/i;

/** Normalize a commit SHA for equality checks (lowercase, trimmed). */
export function normalizeReviewSha(sha: string): string {
  return sha.trim().toLowerCase();
}

/** True when both look like the same commit (prefix match, ≥7 hex chars). */
export function reviewShasMatch(a: string, b: string): boolean {
  const x = normalizeReviewSha(a);
  const y = normalizeReviewSha(b);
  if (!SHA_RE.test(x) || !SHA_RE.test(y)) return false;
  const n = Math.min(x.length, y.length);
  return n >= 7 && x.slice(0, n) === y.slice(0, n);
}

/**
 * Lexical repo-relative path check: no absolute roots, no `..`, no backslashes,
 * no empty segments. Does not touch the filesystem.
 */
export function isValidRepoRelativePath(raw: string): boolean {
  const path = raw.trim();
  if (!path || path.length > 512) return false;
  if (path.startsWith('/') || path.startsWith('\\')) return false;
  if (/^[a-zA-Z]:[\\/]/.test(path)) return false;
  if (path.includes('\\') || path.includes('\0')) return false;
  const parts = path.split('/');
  if (parts.some((p) => p === '' || p === '.' || p === '..')) return false;
  return true;
}

/** Normalize path spelling for set membership (posix, no leading `./`). */
export function normalizeFindingPath(raw: string): string | null {
  const trimmed = raw.trim().replace(/^\.\//, '');
  if (!isValidRepoRelativePath(trimmed)) return null;
  return trimmed;
}

/**
 * Ground a finding path against the known changed-file set (diff paths).
 * Unknown / traversal / absolute paths are refused — reviews must not invent files.
 */
export function validateFindingPath(
  raw: string,
  knownPaths: readonly string[],
): { ok: true; path: string } | { ok: false; reason: string } {
  const path = normalizeFindingPath(raw);
  if (!path) {
    return { ok: false, reason: 'finding path is not a valid repo-relative path' };
  }
  const known = new Set(
    knownPaths
      .map((p) => normalizeFindingPath(p))
      .filter((p): p is string => p != null),
  );
  if (known.size === 0) {
    return { ok: false, reason: 'no known changed paths to ground findings against' };
  }
  if (!known.has(path)) {
    return { ok: false, reason: `finding path is not in the known changed-file set: ${path}` };
  }
  return { ok: true, path };
}

function isFiniteConfidence(value: unknown): value is number {
  return typeof value === 'number' && Number.isFinite(value) && value >= 0 && value <= 1;
}

/**
 * Validate one raw finding. Evidence and a grounded path are mandatory
 * (FR-401 «grounded», acceptance «evidence и валидные пути»).
 */
export function validateAiReviewFinding(
  raw: unknown,
  knownPaths: readonly string[],
): ValidateFindingResult {
  if (raw == null || typeof raw !== 'object' || Array.isArray(raw)) {
    return { ok: false, reason: 'finding must be an object' };
  }
  const obj = raw as Record<string, unknown>;

  const severity = typeof obj.severity === 'string' ? obj.severity : '';
  if (!SEVERITY_SET.has(severity)) {
    return { ok: false, reason: `invalid severity: ${severity || '(empty)'}` };
  }

  if (typeof obj.path !== 'string') {
    return { ok: false, reason: 'finding path is required' };
  }
  const grounded = validateFindingPath(obj.path, knownPaths);
  if (!grounded.ok) return grounded;

  const finding = typeof obj.finding === 'string' ? obj.finding.trim() : '';
  if (!finding) return { ok: false, reason: 'finding text is required' };

  const evidence = typeof obj.evidence === 'string' ? obj.evidence.trim() : '';
  if (!evidence) return { ok: false, reason: 'finding evidence is required' };

  if (!isFiniteConfidence(obj.confidence)) {
    return { ok: false, reason: 'confidence must be a number between 0 and 1' };
  }

  const statusRaw = obj.status === undefined ? 'open' : obj.status;
  if (typeof statusRaw !== 'string' || !STATUS_SET.has(statusRaw)) {
    return { ok: false, reason: `invalid status: ${String(statusRaw)}` };
  }

  let line: number | undefined;
  if (obj.line !== undefined && obj.line !== null) {
    if (typeof obj.line !== 'number' || !Number.isInteger(obj.line) || obj.line < 1) {
      return { ok: false, reason: 'line must be a positive integer when set' };
    }
    line = obj.line;
  }

  const suggested =
    typeof obj.suggestedChange === 'string' && obj.suggestedChange.trim()
      ? obj.suggestedChange.trim()
      : undefined;

  const out: AiReviewFinding = {
    severity: severity as FindingSeverity,
    path: grounded.path,
    finding,
    evidence,
    confidence: obj.confidence,
    status: statusRaw as FindingStatus,
  };
  if (line !== undefined) out.line = line;
  if (suggested !== undefined) out.suggestedChange = suggested;
  return { ok: true, finding: out };
}

/** Validate a list; first failure stops (callers want a precise reason). */
export function validateAiReviewFindings(
  rawFindings: unknown,
  knownPaths: readonly string[],
): { ok: true; findings: AiReviewFinding[] } | { ok: false; reason: string; index?: number } {
  if (!Array.isArray(rawFindings)) {
    return { ok: false, reason: 'findings must be an array' };
  }
  const findings: AiReviewFinding[] = [];
  for (let i = 0; i < rawFindings.length; i++) {
    const one = validateAiReviewFinding(rawFindings[i], knownPaths);
    if (!one.ok) return { ok: false, reason: one.reason, index: i };
    findings.push(one.finding);
  }
  return { ok: true, findings };
}

function normId(value: string | undefined): string {
  return (value ?? '').trim().toLowerCase();
}

/**
 * FR-401 separate-model policy: independent when at least one of runner /
 * model / account differs. Identical (or empty-vs-empty) identities →
 * `same-model review`, not independent.
 */
export function evaluateReviewIndependence(
  author: ReviewAgentIdentity,
  reviewer: ReviewAgentIdentity,
): ReviewIndependence {
  const reasons: string[] = [];
  const authorRunner = normId(author.runner);
  const reviewerRunner = normId(reviewer.runner);
  const authorModel = normId(author.model);
  const reviewerModel = normId(reviewer.model);
  const authorAccount = normId(author.accountId);
  const reviewerAccount = normId(reviewer.accountId);

  if (!authorRunner || !reviewerRunner) {
    return {
      independent: false,
      sameModel: true,
      label: 'same-model review',
      reasons: ['runner identity missing — cannot claim independence'],
    };
  }

  if (authorRunner !== reviewerRunner) {
    reasons.push(`different runner (${author.runner} → ${reviewer.runner})`);
  }
  if (authorModel && reviewerModel && authorModel !== reviewerModel) {
    reasons.push(`different model (${author.model} → ${reviewer.model})`);
  }
  if (authorAccount && reviewerAccount && authorAccount !== reviewerAccount) {
    reasons.push(`different account (${author.accountId} → ${reviewer.accountId})`);
  }

  // Same runner with one side missing model/account is still same-model unless
  // another dimension already differed.
  if (reasons.length > 0) {
    return { independent: true, sameModel: false, reasons };
  }

  const detail: string[] = [`same runner (${reviewer.runner})`];
  if (authorModel || reviewerModel) {
    detail.push(
      authorModel && reviewerModel && authorModel === reviewerModel
        ? `same model (${reviewer.model})`
        : 'model not distinguished',
    );
  }
  if (authorAccount || reviewerAccount) {
    detail.push(
      authorAccount && reviewerAccount && authorAccount === reviewerAccount
        ? `same account (${reviewer.accountId})`
        : 'account not distinguished',
    );
  }

  return {
    independent: false,
    sameModel: true,
    label: 'same-model review',
    reasons: detail,
  };
}

/**
 * Prefer an independent reviewer among candidates; fall back to the first
 * available and mark same-model. Deterministic: candidates keep caller order;
 * first independent wins, else first candidate.
 */
export function selectReviewerCandidate(
  author: ReviewAgentIdentity,
  candidates: readonly ReviewAgentIdentity[],
):
  | { ok: true; reviewer: ReviewAgentIdentity; independence: ReviewIndependence }
  | { ok: false; reason: string } {
  if (candidates.length === 0) {
    return { ok: false, reason: 'no reviewer candidates available' };
  }

  for (const candidate of candidates) {
    const independence = evaluateReviewIndependence(author, candidate);
    if (independence.independent) {
      return { ok: true, reviewer: candidate, independence };
    }
  }

  const reviewer = candidates[0]!;
  return {
    ok: true,
    reviewer,
    independence: evaluateReviewIndependence(author, reviewer),
  };
}

const BLOCKING = new Set<FindingSeverity>(['blocker', 'high']);

/** Open blocker/high findings that keep the gate closed (FR-404). */
export function openBlockingFindings(findings: readonly AiReviewFinding[]): AiReviewFinding[] {
  return findings.filter((f) => f.status === 'open' && BLOCKING.has(f.severity));
}

/**
 * Build a review record once findings are grounded and identities known.
 * Refuses empty reviewEvidence — a PASS still needs proof the review ran.
 */
export function buildAiReviewRecord(input: {
  headSha: string;
  findings: readonly AiReviewFinding[];
  author: ReviewAgentIdentity;
  reviewer: ReviewAgentIdentity;
  reviewEvidence: string;
  completedAt?: string;
  /** When set, re-validate paths against this set (defense in depth). */
  knownPaths?: readonly string[];
}): { ok: true; review: AiReviewRecord } | { ok: false; reason: string } {
  const headSha = normalizeReviewSha(input.headSha);
  if (!SHA_RE.test(headSha)) {
    return { ok: false, reason: 'headSha must be a 7–64 hex commit id' };
  }
  const reviewEvidence = input.reviewEvidence.trim();
  if (!reviewEvidence) {
    return { ok: false, reason: 'reviewEvidence is required' };
  }

  let findings = [...input.findings];
  if (input.knownPaths) {
    const checked = validateAiReviewFindings(findings, input.knownPaths);
    if (!checked.ok) return { ok: false, reason: checked.reason };
    findings = checked.findings;
  }

  const independence = evaluateReviewIndependence(input.author, input.reviewer);
  const review: AiReviewRecord = {
    headSha,
    findings,
    independence,
    author: input.author,
    reviewer: input.reviewer,
    reviewEvidence,
  };
  if (input.completedAt) review.completedAt = input.completedAt;
  return { ok: true, review };
}

/**
 * Gate readiness for the *current* head SHA.
 *
 * - Missing review → not ready.
 * - Review SHA ≠ current → not ready (`stale: true`) — new SHA clears readiness.
 * - Open blocker/high → not ready.
 * - Same-model reviews remain readable but `independent: false` (still may be
 *   ready for a soft gate; callers that require independence check the flag).
 */
export function evaluateAiReviewReadiness(opts: {
  currentHeadSha: string;
  review: AiReviewRecord | null | undefined;
  /** When true, same-model reviews cannot be ready (strict independence). */
  requireIndependent?: boolean;
}): AiReviewReadiness {
  const current = normalizeReviewSha(opts.currentHeadSha);
  if (!SHA_RE.test(current)) {
    return { ready: false, reason: 'currentHeadSha is not a valid commit id' };
  }
  if (!opts.review) {
    return { ready: false, reason: 'no AI review recorded', headSha: current };
  }

  if (!reviewShasMatch(opts.review.headSha, current)) {
    return {
      ready: false,
      reason: 'AI review is stale — head SHA changed; readiness cleared',
      stale: true,
      headSha: current,
      reviewHeadSha: normalizeReviewSha(opts.review.headSha),
      sameModel: opts.review.independence.sameModel,
      independent: opts.review.independence.independent,
    };
  }

  if (!opts.review.reviewEvidence.trim()) {
    return {
      ready: false,
      reason: 'AI review has no reviewEvidence',
      headSha: current,
      sameModel: opts.review.independence.sameModel,
      independent: opts.review.independence.independent,
    };
  }

  const blockers = openBlockingFindings(opts.review.findings);
  if (blockers.length > 0) {
    return {
      ready: false,
      reason: `${blockers.length} open blocker/high finding(s)`,
      headSha: current,
      sameModel: opts.review.independence.sameModel,
      independent: opts.review.independence.independent,
    };
  }

  if (opts.requireIndependent && !opts.review.independence.independent) {
    return {
      ready: false,
      reason: 'same-model review — not independent',
      headSha: current,
      sameModel: true,
      independent: false,
    };
  }

  return {
    ready: true,
    headSha: current,
    independent: opts.review.independence.independent,
    sameModel: opts.review.independence.sameModel,
    openBlockers: 0,
  };
}

/**
 * Explicit invalidation helper: when the branch tip moves, drop readiness.
 * Returns `null` so callers store «no current review» for the new SHA.
 */
export function invalidateAiReviewOnShaChange(
  review: AiReviewRecord | null | undefined,
  newHeadSha: string,
): AiReviewRecord | null {
  if (!review) return null;
  if (reviewShasMatch(review.headSha, newHeadSha)) return review;
  return null;
}
