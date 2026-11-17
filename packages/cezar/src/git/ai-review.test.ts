import { describe, expect, it } from 'vitest';
import {
  buildAiReviewRecord,
  evaluateAiReviewReadiness,
  evaluateReviewIndependence,
  invalidateAiReviewOnShaChange,
  isValidRepoRelativePath,
  normalizeFindingPath,
  openBlockingFindings,
  selectReviewerCandidate,
  validateAiReviewFinding,
  validateAiReviewFindings,
  validateFindingPath,
  type AiReviewFinding,
  type AiReviewRecord,
  type ReviewAgentIdentity,
} from './ai-review.ts';

/**
 * GIT-303 acceptance:
 * 1. findings require evidence and valid (grounded) paths,
 * 2. same-model review is labelled and not independent,
 * 3. a new head SHA clears readiness.
 */

const KNOWN = ['packages/cezar/src/git/ai-review.ts', 'README.md'] as const;

const SHA_A = 'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa';
const SHA_B = 'bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb';

const author: ReviewAgentIdentity = {
  runner: 'claude',
  model: 'claude-sonnet-4',
  accountId: 'acct-author',
};

function finding(over: Partial<AiReviewFinding> = {}): AiReviewFinding {
  return {
    severity: 'medium',
    path: 'README.md',
    finding: 'Missing changelog note',
    evidence: 'diff hunk +0 −0 on CHANGELOG; README claims the feature',
    confidence: 0.8,
    status: 'open',
    ...over,
  };
}

describe('path grounding', () => {
  it('rejects traversal, absolute and empty paths', () => {
    expect(isValidRepoRelativePath('../etc/passwd')).toBe(false);
    expect(isValidRepoRelativePath('/etc/passwd')).toBe(false);
    expect(isValidRepoRelativePath('C:\\Windows\\system32')).toBe(false);
    expect(isValidRepoRelativePath('')).toBe(false);
    expect(isValidRepoRelativePath('foo/../bar')).toBe(false);
    expect(isValidRepoRelativePath('packages/cezar/src/git/ai-review.ts')).toBe(true);
    expect(normalizeFindingPath('./README.md')).toBe('README.md');
  });

  it('grounds only against known changed paths', () => {
    expect(validateFindingPath('README.md', KNOWN)).toEqual({ ok: true, path: 'README.md' });
    expect(validateFindingPath('secret.env', KNOWN).ok).toBe(false);
    expect(validateFindingPath('../README.md', KNOWN).ok).toBe(false);
    expect(validateFindingPath('README.md', []).ok).toBe(false);
  });
});

describe('structured findings — evidence and paths', () => {
  it('accepts a grounded finding with evidence', () => {
    const result = validateAiReviewFinding(
      {
        severity: 'high',
        path: 'packages/cezar/src/git/ai-review.ts',
        line: 42,
        finding: 'Missing SHA invalidation',
        evidence: 'evaluateAiReviewReadiness ignores headSha mismatch in fixture',
        suggestedChange: 'compare review.headSha to currentHeadSha',
        confidence: 0.9,
        status: 'open',
      },
      KNOWN,
    );
    expect(result.ok).toBe(true);
    if (result.ok) {
      expect(result.finding.path).toBe('packages/cezar/src/git/ai-review.ts');
      expect(result.finding.evidence.length).toBeGreaterThan(0);
      expect(result.finding.line).toBe(42);
    }
  });

  it('refuses invented paths and empty evidence', () => {
    expect(
      validateAiReviewFinding(
        {
          severity: 'blocker',
          path: 'packages/cezar/src/does-not-exist.ts',
          finding: 'invented',
          evidence: 'looks bad',
          confidence: 1,
        },
        KNOWN,
      ).ok,
    ).toBe(false);

    expect(
      validateAiReviewFinding(
        {
          severity: 'low',
          path: 'README.md',
          finding: 'style',
          evidence: '   ',
          confidence: 0.5,
        },
        KNOWN,
      ).ok,
    ).toBe(false);

    const batch = validateAiReviewFindings(
      [
        finding(),
        { severity: 'info', path: 'nope.ts', finding: 'x', evidence: 'y', confidence: 0.1 },
      ],
      KNOWN,
    );
    expect(batch.ok).toBe(false);
    if (!batch.ok) expect(batch.index).toBe(1);
  });
});

describe('separate-model / same-model policy', () => {
  it('marks identical identities as same-model review (not independent)', () => {
    const independence = evaluateReviewIndependence(author, { ...author });
    expect(independence.independent).toBe(false);
    expect(independence.sameModel).toBe(true);
    if (!independence.independent) {
      expect(independence.label).toBe('same-model review');
    }
  });

  it('is independent when runner, model or account differs', () => {
    expect(
      evaluateReviewIndependence(author, {
        runner: 'codex',
        model: 'gpt-5',
        accountId: 'acct-author',
      }).independent,
    ).toBe(true);
    expect(
      evaluateReviewIndependence(author, {
        runner: 'claude',
        model: 'claude-opus-4',
        accountId: 'acct-author',
      }).independent,
    ).toBe(true);
    expect(
      evaluateReviewIndependence(author, {
        runner: 'claude',
        model: 'claude-sonnet-4',
        accountId: 'acct-reviewer',
      }).independent,
    ).toBe(true);
  });

  it('selects an independent candidate when one exists, else labels same-model', () => {
    const sameOnly = selectReviewerCandidate(author, [{ ...author }]);
    expect(sameOnly.ok).toBe(true);
    if (sameOnly.ok) {
      expect(sameOnly.independence.sameModel).toBe(true);
      expect(sameOnly.independence.independent).toBe(false);
    }

    const mixed = selectReviewerCandidate(author, [
      { ...author },
      { runner: 'codex', model: 'gpt-5', accountId: 'other' },
    ]);
    expect(mixed.ok).toBe(true);
    if (mixed.ok) {
      expect(mixed.reviewer.runner).toBe('codex');
      expect(mixed.independence.independent).toBe(true);
      expect(mixed.independence.sameModel).toBe(false);
    }

    expect(selectReviewerCandidate(author, []).ok).toBe(false);
  });
});

describe('SHA readiness invalidation', () => {
  function reviewAt(sha: string, findings: AiReviewFinding[] = []): AiReviewRecord {
    const built = buildAiReviewRecord({
      headSha: sha,
      findings,
      author,
      reviewer: { runner: 'codex', model: 'gpt-5', accountId: 'rev' },
      reviewEvidence: 'dry-run transcript #1',
      completedAt: '2026-11-17T00:00:00.000Z',
      knownPaths: KNOWN,
    });
    expect(built.ok).toBe(true);
    if (!built.ok) throw new Error(built.reason);
    return built.review;
  }

  it('is ready for the reviewed SHA without open blocker/high findings', () => {
    const review = reviewAt(SHA_A, [finding({ severity: 'low' })]);
    expect(review.independence.independent).toBe(true);
    const readiness = evaluateAiReviewReadiness({ currentHeadSha: SHA_A, review });
    expect(readiness).toMatchObject({
      ready: true,
      headSha: SHA_A,
      independent: true,
      sameModel: false,
      openBlockers: 0,
    });
  });

  it('clears readiness when the head SHA changes', () => {
    const review = reviewAt(SHA_A, [finding({ severity: 'info' })]);
    const afterPush = evaluateAiReviewReadiness({
      currentHeadSha: SHA_B,
      review,
    });
    expect(afterPush.ready).toBe(false);
    if (!afterPush.ready) {
      expect(afterPush.stale).toBe(true);
      expect(afterPush.reviewHeadSha).toBe(SHA_A);
      expect(afterPush.headSha).toBe(SHA_B);
    }

    expect(invalidateAiReviewOnShaChange(review, SHA_B)).toBeNull();
    expect(invalidateAiReviewOnShaChange(review, SHA_A.slice(0, 12))).toBe(review);
  });

  it('blocks on open blocker/high and on same-model when requireIndependent', () => {
    const blocking = reviewAt(SHA_A, [finding({ severity: 'blocker', path: 'README.md' })]);
    expect(openBlockingFindings(blocking.findings)).toHaveLength(1);
    expect(
      evaluateAiReviewReadiness({ currentHeadSha: SHA_A, review: blocking }).ready,
    ).toBe(false);

    const same = buildAiReviewRecord({
      headSha: SHA_A,
      findings: [],
      author,
      reviewer: { ...author },
      reviewEvidence: 'only one model available',
    });
    expect(same.ok).toBe(true);
    if (!same.ok) throw new Error(same.reason);
    expect(same.review.independence.sameModel).toBe(true);
    expect(same.review.independence.independent).toBe(false);
    if (!same.review.independence.independent) {
      expect(same.review.independence.label).toBe('same-model review');
    }

    expect(
      evaluateAiReviewReadiness({ currentHeadSha: SHA_A, review: same.review }).ready,
    ).toBe(true);
    expect(
      evaluateAiReviewReadiness({
        currentHeadSha: SHA_A,
        review: same.review,
        requireIndependent: true,
      }).ready,
    ).toBe(false);
  });
});
