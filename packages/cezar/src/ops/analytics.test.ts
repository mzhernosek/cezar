import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import {
  analyticsMetric,
  buildAnalyticsReport,
  projectAnalyticsTaskRow,
  resolveAnalyticsScope,
  type AnalyticsReviewRow,
  type AnalyticsTaskRow,
} from './analytics.ts';
import { exportAnalyticsReport } from './analytics-export.ts';
import {
  appendReviewAnalyticsSummary,
  readReviewAnalyticsSummaries,
  reviewSummariesToAnalyticsRows,
  summarizeAiReviewForAnalytics,
} from './review-analytics-journal.ts';
import { buildAiReviewRecord, type AiReviewFinding } from '../git/ai-review.ts';

/** OPS-803 — multi-project aggregation, unknown cost labelling, scoped export. */

const AT = Date.parse('2026-11-25T12:00:00.000Z');
const visibility = { tokens: true, cost: true };
const coverage = {
  projects: [
    { projectId: 'alpha', state: 'complete' as const, omittedRuns: 0 },
    { projectId: 'beta', state: 'complete' as const, omittedRuns: 0 },
    { projectId: 'gamma', state: 'complete' as const, omittedRuns: 0 },
  ],
};

function task(over: Partial<AnalyticsTaskRow> & Pick<AnalyticsTaskRow, 'projectId' | 'id'>): AnalyticsTaskRow {
  return {
    status: 'done',
    createdAt: '2026-11-24T10:00:00.000Z',
    finishedAt: '2026-11-24T12:00:00.000Z',
    startedAt: '2026-11-24T10:30:00.000Z',
    backend: 'codex',
    model: 'gpt-5',
    retries: 0,
    accepted: true,
    ...over,
  };
}

function review(
  over: Partial<AnalyticsReviewRow> & Pick<AnalyticsReviewRow, 'projectId' | 'taskId'>,
): AnalyticsReviewRow {
  return {
    headSha: 'abcdef0123456789',
    independent: true,
    sameModel: false,
    completedAt: '2026-11-24T13:00:00.000Z',
    openBlockers: 0,
    findingsBySeverity: { blocker: 0, high: 0, medium: 1, low: 0, info: 0 },
    ...over,
  };
}

describe('resolveAnalyticsScope', () => {
  it('keeps every allowed project when no filter is set', () => {
    const resolved = resolveAnalyticsScope({ allowedProjectIds: ['beta', 'alpha', 'beta'] });
    expect(resolved.ok).toBe(true);
    if (!resolved.ok) return;
    expect(resolved.projectIds).toEqual(['alpha', 'beta']);
    expect(resolved.scope.deniedProjectIds).toEqual([]);
  });

  it('refuses a project outside the access scope', () => {
    const resolved = resolveAnalyticsScope({
      allowedProjectIds: ['alpha'],
      requestedProjectId: 'gamma',
    });
    expect(resolved.ok).toBe(false);
    if (resolved.ok) return;
    expect(resolved.scope.deniedProjectIds).toEqual(['gamma']);
    expect(resolved.reason).toMatch(/outside the analytics access scope/);
  });

  it('narrows to a single allowed project when requested', () => {
    const resolved = resolveAnalyticsScope({
      allowedProjectIds: ['alpha', 'beta'],
      requestedProjectId: 'beta',
    });
    expect(resolved.ok).toBe(true);
    if (!resolved.ok) return;
    expect(resolved.projectIds).toEqual(['beta']);
    expect(resolved.scope.requestedProjectId).toBe('beta');
  });
});

describe('analyticsMetric — unknown cost labelling', () => {
  it('marks a cohort with no reports as unknown with a null value', () => {
    expect(analyticsMetric([], 3)).toEqual({
      value: null,
      reported: 0,
      total: 3,
      completeness: 'unknown',
    });
  });

  it('marks a mixed cohort as partial and sums only reported figures', () => {
    expect(analyticsMetric([1.5, 2.5], 4)).toEqual({
      value: 4,
      reported: 2,
      total: 4,
      completeness: 'partial',
    });
  });

  it('marks a fully reported cohort as complete', () => {
    expect(analyticsMetric([1, 2], 2)).toEqual({
      value: 3,
      reported: 2,
      total: 2,
      completeness: 'complete',
    });
  });
});

describe('buildAnalyticsReport — multi-project aggregation', () => {
  const tasks = [
    task({ projectId: 'alpha', id: 'a1', costUsd: 1.25 }),
    task({ projectId: 'alpha', id: 'a2' }), // unknown cost
    task({ projectId: 'beta', id: 'b1', costUsd: 3, backend: 'claude', model: 'sonnet' }),
    task({
      projectId: 'gamma',
      id: 'g1',
      costUsd: 99,
      status: 'failed',
      accepted: false,
    }),
  ];
  const reviews = [
    review({ projectId: 'alpha', taskId: 'a1', openBlockers: 1 }),
    review({
      projectId: 'beta',
      taskId: 'b1',
      independent: false,
      sameModel: true,
      findingsBySeverity: { blocker: 0, high: 2, medium: 0, low: 1, info: 0 },
    }),
  ];

  it('aggregates tasks, reviewers and costs across several projects', () => {
    const scope = resolveAnalyticsScope({ allowedProjectIds: ['alpha', 'beta', 'gamma'] });
    expect(scope.ok).toBe(true);
    if (!scope.ok) return;
    const report = buildAnalyticsReport({
      tasks,
      reviews,
      coverage,
      query: { period: '7d', tzOffsetMinutes: 0 },
      visibility,
      scope: scope.scope,
      projectIds: scope.projectIds,
      at: AT,
    });

    expect(report.tasks.tasks).toBe(4);
    expect(report.tasks.accepted).toBe(3);
    expect(report.tasks.failed).toBe(1);
    expect(report.reviewers.reviews).toBe(2);
    expect(report.reviewers.independent).toBe(1);
    expect(report.reviewers.sameModel).toBe(1);
    expect(report.reviewers.openBlockers).toBe(1);
    expect(report.reviewers.findingsBySeverity.high).toBe(2);
    // GIT-308 — pre-308 rows without quality counters stay at 0.
    expect(report.reviewers.duplicatesCollapsed).toBe(0);
    expect(report.reviewers.newlyOpenedBlockers).toBe(0);
    expect(report.reviewers.resolvedFindings).toBe(0);
    expect(report.projects.map((p) => p.projectId)).toEqual(['alpha', 'beta', 'gamma']);

    // Unknown cost on a2 → partial fleet metric; value is only reported USD.
    expect(report.costs.costUsd).toEqual({
      value: 1.25 + 3 + 99,
      reported: 3,
      total: 4,
      completeness: 'partial',
    });
    expect(report.projects.find((p) => p.projectId === 'alpha')?.costUsd).toEqual({
      value: 1.25,
      reported: 1,
      total: 2,
      completeness: 'partial',
    });

    // ROUTE-210 — accepted-only cost names its source and skips the failed spend.
    expect(report.acceptedCosts?.source.kind).toBe('run-record');
    expect(report.acceptedCosts?.accepted).toBe(3);
    expect(report.acceptedCosts?.costUsd).toEqual({
      value: 1.25 + 3,
      reported: 2,
      total: 3,
      completeness: 'partial',
    });
    expect(report.acceptedCosts?.skips).toEqual(
      expect.arrayContaining([
        { reason: 'not_accepted', count: 1 },
        { reason: 'missing_cost', count: 1 },
      ]),
    );
  });

  it('drops projects outside the resolved access scope before summing', () => {
    const scope = resolveAnalyticsScope({
      allowedProjectIds: ['alpha', 'beta'],
      requestedProjectId: 'alpha',
    });
    expect(scope.ok).toBe(true);
    if (!scope.ok) return;
    const report = buildAnalyticsReport({
      tasks,
      reviews,
      coverage,
      query: { period: 'all', tzOffsetMinutes: 0 },
      visibility,
      scope: scope.scope,
      projectIds: scope.projectIds,
      at: AT,
    });
    expect(report.projects.map((p) => p.projectId)).toEqual(['alpha']);
    expect(report.tasks.tasks).toBe(2);
    expect(report.costs.costUsd?.value).toBe(1.25);
    expect(report.reviewers.reviews).toBe(1);
    // Coverage is filtered to the scoped projects too.
    expect(report.coverage.projects.map((p) => p.projectId)).toEqual(['alpha']);
  });

  it('omits cost fields when visibility hides them', () => {
    const scope = resolveAnalyticsScope({ allowedProjectIds: ['alpha'] });
    expect(scope.ok).toBe(true);
    if (!scope.ok) return;
    const report = buildAnalyticsReport({
      tasks,
      reviews,
      coverage,
      query: { period: 'all', tzOffsetMinutes: 0 },
      visibility: { tokens: false, cost: false },
      scope: scope.scope,
      projectIds: scope.projectIds,
      at: AT,
    });
    expect(report.costs.costUsd).toBeUndefined();
    expect(report.projects[0]?.costUsd).toBeUndefined();
    expect(report.tasks.byBackend[0]?.costUsd).toBeUndefined();
  });
});

describe('exportAnalyticsReport — access scope', () => {
  it('exports JSON/CSV for the scoped report and never invents missing cost', () => {
    const scope = resolveAnalyticsScope({ allowedProjectIds: ['alpha', 'beta'] });
    expect(scope.ok).toBe(true);
    if (!scope.ok) return;
    const report = buildAnalyticsReport({
      tasks: [
        task({ projectId: 'alpha', id: 'a1', costUsd: 2 }),
        task({ projectId: 'beta', id: 'b1' }),
        task({ projectId: 'gamma', id: 'g1', costUsd: 50 }),
      ],
      reviews: [review({ projectId: 'alpha', taskId: 'a1' })],
      coverage,
      query: { period: 'all', tzOffsetMinutes: 0 },
      visibility,
      scope: scope.scope,
      projectIds: scope.projectIds,
      at: AT,
    });

    const json = exportAnalyticsReport(report, { format: 'json' });
    expect(json.diagnostic.code).toBe('ok');
    expect(json.report.projects.map((p) => p.projectId)).toEqual(['alpha', 'beta']);
    expect(json.body).not.toContain('gamma');
    expect(json.report.costs.costUsd).toMatchObject({
      value: 2,
      reported: 1,
      total: 2,
      completeness: 'partial',
    });

    const csv = exportAnalyticsReport(report, { format: 'csv' });
    expect(csv.body.split('\n')[0]).toContain('completeness');
    expect(csv.body).toContain('partial');
    expect(csv.body).not.toMatch(/gamma/);
    // Denied-scope project must not appear even if it was in the input rows.
    expect(csv.body).not.toContain('50');
  });

  it('records denied project ids when the caller asks outside scope', () => {
    const denied = resolveAnalyticsScope({
      allowedProjectIds: ['alpha'],
      requestedProjectId: 'secret-project',
    });
    expect(denied.ok).toBe(false);
    if (denied.ok) return;
    expect(denied.scope.deniedProjectIds).toEqual(['secret-project']);
  });
});

describe('projectAnalyticsTaskRow', () => {
  it('sums step costs when the run cost is missing and counts retries', () => {
    const row = projectAnalyticsTaskRow('p1', {
      id: 'r1',
      status: 'done',
      createdAt: '2026-11-24T10:00:00.000Z',
      runner: 'codex',
      model: 'gpt-5',
      steps: [
        { backend: 'codex', costUsd: 1, retriesUsed: 2 },
        { backend: 'codex', costUsd: 0.5, retriesUsed: 1 },
      ],
    });
    expect(row.costUsd).toBe(1.5);
    expect(row.retries).toBe(3);
    expect(row.accepted).toBe(true);
    expect(row.backend).toBe('codex');
  });

  it('leaves cost absent for non-finite figures', () => {
    const row = projectAnalyticsTaskRow('p1', {
      id: 'r2',
      status: 'failed',
      createdAt: '2026-11-24T10:00:00.000Z',
      costUsd: -1,
      steps: [{ costUsd: Number.NaN }],
    });
    expect(row).not.toHaveProperty('costUsd');
    expect(row.accepted).toBe(false);
  });
});

describe('review analytics journal', () => {
  let dataDir: string;
  afterEach(() => {
    if (dataDir) rmSync(dataDir, { recursive: true, force: true });
  });

  it('stores allowlisted summaries without finding prose', () => {
    dataDir = mkdtempSync(join(tmpdir(), 'cez-review-analytics-'));
    const finding: AiReviewFinding = {
      severity: 'high',
      path: 'src/a.ts',
      finding: 'SECRET_SHOULD_NOT_PERSIST',
      evidence: 'diff shows leak',
      confidence: 0.9,
      status: 'open',
    };
    const built = buildAiReviewRecord({
      headSha: 'abc1234deadbeef',
      findings: [finding],
      author: { runner: 'claude', model: 'opus' },
      reviewer: { runner: 'codex', model: 'gpt-5', accountId: 'rev' },
      knownPaths: ['src/a.ts'],
      reviewEvidence: 'transcript-1',
      completedAt: '2026-11-24T13:00:00.000Z',
    });
    expect(built.ok).toBe(true);
    if (!built.ok) return;
    const summary = summarizeAiReviewForAnalytics({
      projectId: 'alpha',
      taskId: 't1',
      review: built.review,
    });
    expect(appendReviewAnalyticsSummary(dataDir, summary)).toBe(true);
    const rows = readReviewAnalyticsSummaries(dataDir);
    expect(rows).toHaveLength(1);
    expect(JSON.stringify(rows[0])).not.toContain('SECRET_SHOULD_NOT_PERSIST');
    expect(JSON.stringify(rows[0])).not.toContain('diff shows leak');
    expect(rows[0]?.openBlockers).toBe(1);
    expect(rows[0]?.findingsBySeverity.high).toBe(1);
    expect(rows[0]?.independent).toBe(true);
  });

  it('projects GIT-308 quality counters into the summary and aggregate', () => {
    dataDir = mkdtempSync(join(tmpdir(), 'cez-review-quality-'));
    const finding: AiReviewFinding = {
      severity: 'blocker',
      path: 'src/a.ts',
      finding: 'Auth hole',
      evidence: 'unauthenticated route',
      confidence: 0.95,
      status: 'open',
    };
    const built = buildAiReviewRecord({
      headSha: 'abc1234deadbeef',
      findings: [finding],
      author: { runner: 'claude', model: 'opus' },
      reviewer: { runner: 'codex', model: 'gpt-5', accountId: 'rev' },
      knownPaths: ['src/a.ts'],
      reviewEvidence: 'transcript-q',
      completedAt: '2026-11-24T13:00:00.000Z',
    });
    expect(built.ok).toBe(true);
    if (!built.ok) return;
    built.review.quality = {
      duplicatesCollapsed: 2,
      matchedPrevious: 1,
      newlyOpened: 1,
      newlyOpenedBlockers: 1,
      resolvedThisPass: 3,
      openBlockersAfter: 1,
    };
    const summary = summarizeAiReviewForAnalytics({
      projectId: 'alpha',
      taskId: 't1',
      review: built.review,
    });
    expect(summary.duplicatesCollapsed).toBe(2);
    expect(summary.newlyOpenedBlockers).toBe(1);
    expect(summary.resolvedFindings).toBe(3);
    expect(appendReviewAnalyticsSummary(dataDir, summary)).toBe(true);

    const scope = resolveAnalyticsScope({ allowedProjectIds: ['alpha'] });
    expect(scope.ok).toBe(true);
    if (!scope.ok) return;
    const rows = reviewSummariesToAnalyticsRows(readReviewAnalyticsSummaries(dataDir));
    const report = buildAnalyticsReport({
      tasks: [],
      reviews: rows,
      coverage: { projects: [{ projectId: 'alpha', state: 'complete', omittedRuns: 0 }] },
      query: { period: 'all', tzOffsetMinutes: 0 },
      visibility,
      scope: scope.scope,
      projectIds: scope.projectIds,
      at: AT,
    });
    expect(report.reviewers.duplicatesCollapsed).toBe(2);
    expect(report.reviewers.matchedPrevious).toBe(1);
    expect(report.reviewers.newlyOpenedBlockers).toBe(1);
    expect(report.reviewers.resolvedFindings).toBe(3);
  });
});
