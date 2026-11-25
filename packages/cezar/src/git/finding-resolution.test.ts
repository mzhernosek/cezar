import { describe, expect, it } from 'vitest';
import {
  buildAiReviewRecord,
  evaluateAiReviewReadiness,
  openBlockingFindings,
  type AiReviewFinding,
} from './ai-review.ts';
import {
  allFindingSeveritiesRanked,
  buildResolvedAiReviewRecord,
  dedupeFindingsWithinPass,
  findingFingerprint,
  resolveReReviewFindings,
} from './finding-resolution.ts';

/**
 * GIT-308 acceptance:
 * 1. re-analysis does not duplicate a finding,
 * 2. re-analysis does not hide a new blocker.
 */

const KNOWN = ['src/a.ts', 'src/b.ts', 'README.md'] as const;
const SHA_A = 'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa';
const SHA_B = 'bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb';

function finding(over: Partial<AiReviewFinding> = {}): AiReviewFinding {
  return {
    severity: 'medium',
    path: 'src/a.ts',
    finding: 'Missing null check',
    evidence: 'diff hunk leaves deref unchecked',
    confidence: 0.8,
    status: 'open',
    ...over,
  };
}

describe('findingFingerprint', () => {
  it('matches the same issue across whitespace / case / line drift', () => {
    const a = finding({ line: 10, finding: 'Missing  null check' });
    const b = finding({ line: 42, finding: 'missing null check' });
    expect(findingFingerprint(a)).toBe(findingFingerprint(b));
  });

  it('distinguishes different paths or texts', () => {
    expect(findingFingerprint(finding({ path: 'src/a.ts' }))).not.toBe(
      findingFingerprint(finding({ path: 'src/b.ts' })),
    );
    expect(findingFingerprint(finding({ finding: 'Missing null check' }))).not.toBe(
      findingFingerprint(finding({ finding: 'Race on shared cache' })),
    );
  });
});

describe('dedupeFindingsWithinPass', () => {
  it('collapses duplicate fingerprints and keeps the stronger severity', () => {
    const { findings, duplicatesCollapsed } = dedupeFindingsWithinPass([
      finding({ severity: 'medium', confidence: 0.5 }),
      finding({ severity: 'high', confidence: 0.9, evidence: 'stronger evidence' }),
      finding({ severity: 'low', confidence: 0.2 }),
    ]);
    expect(duplicatesCollapsed).toBe(2);
    expect(findings).toHaveLength(1);
    expect(findings[0]?.severity).toBe('high');
    expect(findings[0]?.evidence).toBe('stronger evidence');
  });
});

describe('resolveReReviewFindings — acceptance', () => {
  it('does not duplicate a finding on re-analysis', () => {
    const previous = [
      finding({ finding: 'Missing null check', severity: 'high', line: 12 }),
    ];
    const incoming = [
      finding({ finding: 'Missing null check', severity: 'high', line: 18 }),
      finding({ finding: 'Missing null check', severity: 'medium', line: 18 }),
    ];
    const { findings, metrics } = resolveReReviewFindings({ previous, incoming });

    const matches = findings.filter((f) => findingFingerprint(f) === findingFingerprint(previous[0]!));
    expect(matches).toHaveLength(1);
    expect(matches[0]?.status).toBe('open');
    expect(metrics.duplicatesCollapsed).toBe(1);
    expect(metrics.matchedPrevious).toBe(1);
    expect(metrics.newlyOpened).toBe(0);
  });

  it('does not hide a new blocker introduced on re-analysis', () => {
    const previous = [finding({ finding: 'Missing null check', severity: 'medium' })];
    const incoming = [
      finding({ finding: 'Missing null check', severity: 'medium', status: 'resolved' }),
      finding({
        severity: 'blocker',
        path: 'src/b.ts',
        finding: 'Auth bypass in middleware',
        evidence: 'unauthenticated path reaches admin handler',
        status: 'open',
        confidence: 0.95,
      }),
    ];
    const { findings, metrics } = resolveReReviewFindings({ previous, incoming });

    const blockers = openBlockingFindings(findings);
    expect(blockers).toHaveLength(1);
    expect(blockers[0]?.finding).toMatch(/Auth bypass/);
    expect(metrics.newlyOpenedBlockers).toBe(1);
    expect(metrics.resolvedThisPass).toBe(0); // prior matched as resolved via incoming status
    expect(metrics.openBlockersAfter).toBe(1);

    // Gate still sees the new blocker after the merge is recorded.
    const built = buildAiReviewRecord({
      headSha: SHA_B,
      findings,
      author: { runner: 'claude', model: 'opus' },
      reviewer: { runner: 'codex', model: 'gpt-5' },
      reviewEvidence: 're-review-2',
      knownPaths: KNOWN,
    });
    expect(built.ok).toBe(true);
    if (!built.ok) return;
    const readiness = evaluateAiReviewReadiness({
      currentHeadSha: SHA_B,
      review: built.review,
    });
    expect(readiness.ready).toBe(false);
    if (readiness.ready) return;
    expect(readiness.reason).toMatch(/open blocker\/high/);
  });

  it('marks a prior open finding resolved when the new pass omits it', () => {
    const previous = [
      finding({ finding: 'Missing null check', severity: 'high' }),
      finding({
        path: 'README.md',
        finding: 'Docs drift',
        evidence: 'README claims feature X',
        severity: 'low',
      }),
    ];
    const incoming = [
      finding({
        path: 'README.md',
        finding: 'Docs drift',
        evidence: 'still drifted',
        severity: 'low',
      }),
    ];
    const { findings, metrics } = resolveReReviewFindings({ previous, incoming });
    expect(metrics.resolvedThisPass).toBe(1);
    expect(metrics.matchedPrevious).toBe(1);
    const nullCheck = findings.find((f) => f.finding === 'Missing null check');
    expect(nullCheck?.status).toBe('resolved');
    expect(openBlockingFindings(findings)).toHaveLength(0);
  });
});

describe('buildResolvedAiReviewRecord', () => {
  it('attaches quality snapshot and keeps first-pass blockers visible', () => {
    const built = buildResolvedAiReviewRecord({
      headSha: SHA_A,
      previousFindings: [finding()],
      incomingFindings: [
        finding(),
        finding(), // duplicate within pass
        finding({
          severity: 'blocker',
          path: 'src/b.ts',
          finding: 'SQL injection',
          evidence: 'raw concat in query builder',
          confidence: 0.99,
        }),
      ],
      author: { runner: 'claude', model: 'opus' },
      reviewer: { runner: 'codex', model: 'gpt-5', accountId: 'rev' },
      reviewEvidence: 'transcript-r2',
      knownPaths: KNOWN,
      completedAt: '2026-11-25T12:00:00.000Z',
    });
    expect(built.ok).toBe(true);
    if (!built.ok) return;
    expect(built.review.quality?.duplicatesCollapsed).toBe(1);
    expect(built.review.quality?.matchedPrevious).toBe(1);
    expect(built.review.quality?.newlyOpenedBlockers).toBe(1);
    expect(built.metrics.openBlockersAfter).toBe(1);
    expect(openBlockingFindings(built.review.findings)).toHaveLength(1);
  });
});

describe('severity rank table', () => {
  it('covers every FINDING_SEVERITIES entry', () => {
    expect(allFindingSeveritiesRanked()).toBe(true);
  });
});
