/**
 * GIT-308 — duplicate-finding resolution and reviewer quality metrics.
 *
 * Pure over its inputs. Controllers keep prior-pass findings across a tip
 * move (GIT-305 invalidates readiness, not the resolution history) and feed
 * them here with the new pass. Re-analysis collapses the same fingerprint to
 * one row and never drops a newly opened blocker/high.
 */

import {
  FINDING_SEVERITIES,
  buildAiReviewRecord,
  openBlockingFindings,
  type AiReviewFinding,
  type AiReviewRecord,
  type FindingSeverity,
  type FindingStatus,
  type ReviewAgentIdentity,
  type ReviewerQualitySnapshot,
} from './ai-review.ts';

const SEVERITY_RANK: Record<FindingSeverity, number> = {
  blocker: 4,
  high: 3,
  medium: 2,
  low: 1,
  info: 0,
};

/** Allowlisted quality counters — never finding prose (OPS-803 journal safe). */
export interface FindingResolutionMetrics {
  previousCount: number;
  incomingCount: number;
  mergedCount: number;
  /** Extra copies removed inside the incoming pass alone. */
  duplicatesCollapsed: number;
  /** Incoming fingerprints that matched a prior-pass finding. */
  matchedPrevious: number;
  /** Open findings first seen on this pass. */
  newlyOpened: number;
  /** Subset of newlyOpened that are open blocker/high — must stay visible. */
  newlyOpenedBlockers: number;
  /** Prior open findings absent from incoming → marked resolved. */
  resolvedThisPass: number;
  /** Open blocker/high count after the merge (gate input). */
  openBlockersAfter: number;
}

export interface ResolveReReviewFindingsResult {
  findings: AiReviewFinding[];
  metrics: FindingResolutionMetrics;
}

/**
 * Stable identity for duplicate collapse: path + normalized finding text.
 * Line and evidence are intentionally excluded so a re-stated issue on a
 * drifted line still matches; severity is resolved by rank when collapsing.
 */
export function findingFingerprint(finding: Pick<AiReviewFinding, 'path' | 'finding'>): string {
  const path = finding.path.trim().replace(/^\.\//, '').toLowerCase();
  const text = finding.finding
    .trim()
    .toLowerCase()
    .replace(/\s+/g, ' ')
    .replace(/[^\p{L}\p{N}\s/_.-]/gu, '');
  return `${path}\0${text}`;
}

function cloneFinding(finding: AiReviewFinding): AiReviewFinding {
  const out: AiReviewFinding = {
    severity: finding.severity,
    path: finding.path,
    finding: finding.finding,
    evidence: finding.evidence,
    confidence: finding.confidence,
    status: finding.status,
  };
  if (finding.line !== undefined) out.line = finding.line;
  if (finding.suggestedChange !== undefined) out.suggestedChange = finding.suggestedChange;
  return out;
}

function preferFinding(a: AiReviewFinding, b: AiReviewFinding): AiReviewFinding {
  const rankA = SEVERITY_RANK[a.severity];
  const rankB = SEVERITY_RANK[b.severity];
  if (rankB !== rankA) return rankB > rankA ? b : a;
  if (b.confidence !== a.confidence) return b.confidence > a.confidence ? b : a;
  // Prefer an open status over a closed one when severities tie — never hide
  // an active issue behind a stale resolved twin in the same pass.
  const openScore = (s: FindingStatus): number => (s === 'open' ? 1 : 0);
  if (openScore(b.status) !== openScore(a.status)) {
    return openScore(b.status) > openScore(a.status) ? b : a;
  }
  if ((b.suggestedChange?.length ?? 0) !== (a.suggestedChange?.length ?? 0)) {
    return (b.suggestedChange?.length ?? 0) > (a.suggestedChange?.length ?? 0) ? b : a;
  }
  return b;
}

/**
 * Collapse duplicate fingerprints inside one analysis pass. Keeps the
 * stronger of each pair; returns how many extras were dropped.
 */
export function dedupeFindingsWithinPass(
  findings: readonly AiReviewFinding[],
): { findings: AiReviewFinding[]; duplicatesCollapsed: number } {
  const byFp = new Map<string, AiReviewFinding>();
  let duplicatesCollapsed = 0;
  for (const raw of findings) {
    const finding = cloneFinding(raw);
    const fp = findingFingerprint(finding);
    const existing = byFp.get(fp);
    if (!existing) {
      byFp.set(fp, finding);
      continue;
    }
    duplicatesCollapsed += 1;
    byFp.set(fp, preferFinding(existing, finding));
  }
  return { findings: [...byFp.values()], duplicatesCollapsed };
}

function isOpenBlocking(finding: AiReviewFinding): boolean {
  return (
    finding.status === 'open' &&
    (finding.severity === 'blocker' || finding.severity === 'high')
  );
}

/**
 * Merge a prior review's findings with a new analysis pass.
 *
 * - Incoming duplicates collapse to one row.
 * - Matching fingerprints stay a single row (incoming evidence wins; severity
 *   takes the higher rank when both remain open).
 * - Prior open findings missing from incoming become `resolved`.
 * - Every newly opened blocker/high from incoming is kept open — the merge
 *   never filters them out.
 */
export function resolveReReviewFindings(input: {
  previous?: readonly AiReviewFinding[];
  incoming: readonly AiReviewFinding[];
}): ResolveReReviewFindingsResult {
  const previous = input.previous ?? [];
  const { findings: uniqueIncoming, duplicatesCollapsed } = dedupeFindingsWithinPass(
    input.incoming,
  );

  const prevByFp = new Map<string, AiReviewFinding>();
  for (const finding of previous) {
    const fp = findingFingerprint(finding);
    const existing = prevByFp.get(fp);
    prevByFp.set(fp, existing ? preferFinding(existing, cloneFinding(finding)) : cloneFinding(finding));
  }

  const merged: AiReviewFinding[] = [];
  const seen = new Set<string>();
  let matchedPrevious = 0;
  let newlyOpened = 0;
  let newlyOpenedBlockers = 0;

  for (const incoming of uniqueIncoming) {
    const fp = findingFingerprint(incoming);
    seen.add(fp);
    const prior = prevByFp.get(fp);
    if (!prior) {
      const next = cloneFinding(incoming);
      merged.push(next);
      if (next.status === 'open') {
        newlyOpened += 1;
        if (isOpenBlocking(next)) newlyOpenedBlockers += 1;
      }
      continue;
    }

    matchedPrevious += 1;
    const next = cloneFinding(incoming);
    if (next.status === 'open' && prior.status === 'open') {
      if (SEVERITY_RANK[prior.severity] > SEVERITY_RANK[next.severity]) {
        next.severity = prior.severity;
      }
    }
    // Preserve a prior closed disposition only when the new pass still says closed.
    if (next.status !== 'open' && prior.status !== 'open' && prior.status !== next.status) {
      // Prefer the incoming closed status (wontfix / deferred / resolved).
    }
    merged.push(next);
  }

  let resolvedThisPass = 0;
  for (const [fp, prior] of prevByFp) {
    if (seen.has(fp)) continue;
    if (prior.status === 'open') {
      const resolved = cloneFinding(prior);
      resolved.status = 'resolved';
      merged.push(resolved);
      resolvedThisPass += 1;
    } else {
      // Keep already-closed prior rows so resolution history stays readable.
      merged.push(cloneFinding(prior));
    }
  }

  // Defense in depth: every open blocker/high from the deduped incoming set
  // must appear open in the merge (acceptance: never hide a new blocker).
  for (const incoming of uniqueIncoming) {
    if (!isOpenBlocking(incoming)) continue;
    const fp = findingFingerprint(incoming);
    const present = merged.find(
      (f) => findingFingerprint(f) === fp && isOpenBlocking(f),
    );
    if (!present) {
      merged.push(cloneFinding(incoming));
      if (!seen.has(fp)) {
        newlyOpened += 1;
        newlyOpenedBlockers += 1;
        seen.add(fp);
      }
    }
  }

  const metrics: FindingResolutionMetrics = {
    previousCount: previous.length,
    incomingCount: input.incoming.length,
    mergedCount: merged.length,
    duplicatesCollapsed,
    matchedPrevious,
    newlyOpened,
    newlyOpenedBlockers,
    resolvedThisPass,
    openBlockersAfter: openBlockingFindings(merged).length,
  };

  return { findings: merged, metrics };
}

/** Empty quality snapshot for a first-pass review (no prior findings). */
export function emptyResolutionMetrics(
  findings: readonly AiReviewFinding[] = [],
): FindingResolutionMetrics {
  const openBlockers = openBlockingFindings(findings).length;
  return {
    previousCount: 0,
    incomingCount: findings.length,
    mergedCount: findings.length,
    duplicatesCollapsed: 0,
    matchedPrevious: 0,
    newlyOpened: findings.filter((f) => f.status === 'open').length,
    newlyOpenedBlockers: openBlockers,
    resolvedThisPass: 0,
    openBlockersAfter: openBlockers,
  };
}

/** Rank helper exported for tests / callers that need severity ordering. */
export function findingSeverityRank(severity: FindingSeverity): number {
  return SEVERITY_RANK[severity];
}

/** True when every severity in FINDING_SEVERITIES has a rank entry (sanity). */
export function allFindingSeveritiesRanked(): boolean {
  return FINDING_SEVERITIES.every((s) => SEVERITY_RANK[s] !== undefined);
}

/** Project resolution metrics onto the allowlisted review-record snapshot. */
export function qualitySnapshotFromMetrics(
  metrics: FindingResolutionMetrics,
): ReviewerQualitySnapshot {
  return {
    duplicatesCollapsed: metrics.duplicatesCollapsed,
    matchedPrevious: metrics.matchedPrevious,
    newlyOpened: metrics.newlyOpened,
    newlyOpenedBlockers: metrics.newlyOpenedBlockers,
    resolvedThisPass: metrics.resolvedThisPass,
    openBlockersAfter: metrics.openBlockersAfter,
  };
}

/**
 * Build a review record after resolving duplicates against an optional prior
 * pass. Controllers that wiped readiness on a tip move still pass the prior
 * findings here so re-analysis does not re-list the same issue or drop a new
 * blocker.
 */
export function buildResolvedAiReviewRecord(input: {
  headSha: string;
  incomingFindings: readonly AiReviewFinding[];
  previousFindings?: readonly AiReviewFinding[];
  author: ReviewAgentIdentity;
  reviewer: ReviewAgentIdentity;
  reviewEvidence: string;
  completedAt?: string;
  knownPaths?: readonly string[];
}):
  | { ok: true; review: AiReviewRecord; metrics: FindingResolutionMetrics }
  | { ok: false; reason: string } {
  const resolved = resolveReReviewFindings({
    previous: input.previousFindings,
    incoming: input.incomingFindings,
  });
  const built = buildAiReviewRecord({
    headSha: input.headSha,
    findings: resolved.findings,
    author: input.author,
    reviewer: input.reviewer,
    reviewEvidence: input.reviewEvidence,
    ...(input.completedAt ? { completedAt: input.completedAt } : {}),
    ...(input.knownPaths ? { knownPaths: input.knownPaths } : {}),
  });
  if (!built.ok) return built;
  const review: AiReviewRecord = {
    ...built.review,
    quality: qualitySnapshotFromMetrics(resolved.metrics),
  };
  return { ok: true, review, metrics: resolved.metrics };
}
