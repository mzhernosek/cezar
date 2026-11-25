import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { Hono } from 'hono';
import {
  analyticsExportResponseSchema,
  analyticsReportSchema,
} from '@open-mercato/cezar-contract';
import { DashboardReader } from '../workspace/dashboard.ts';
import { dashboardRoutes } from './dashboard.ts';
import {
  appendReviewAnalyticsSummary,
  summarizeAiReviewForAnalytics,
} from '../ops/review-analytics-journal.ts';
import { buildAiReviewRecord } from '../git/ai-review.ts';

/** OPS-803 — HTTP analytics + scoped export. */

const roots: string[] = [];
afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});

function projectRoot(id: string, runs: unknown[]): string {
  const root = mkdtempSync(join(tmpdir(), `cez-analytics-${id}-`));
  roots.push(root);
  const dir = join(root, '.ai/cezar');
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, 'runs.json'), JSON.stringify(runs));
  return root;
}

describe('OPS-803 analytics HTTP', () => {
  it('aggregates multiple projects, labels unknown cost, and refuses out-of-scope export', async () => {
    const alpha = projectRoot('alpha', [
      {
        id: 'a1',
        title: 'Alpha done',
        workflow: 'quick-task',
        task: 'secret-prompt-must-not-export',
        status: 'done',
        createdAt: '2026-11-24T10:00:00.000Z',
        finishedAt: '2026-11-24T11:00:00.000Z',
        startedAt: '2026-11-24T10:15:00.000Z',
        archived: false,
        tokensUsed: 10,
        runner: 'codex',
        model: 'gpt-5',
        costUsd: 2.5,
        steps: [],
      },
      {
        id: 'a2',
        title: 'Alpha unknown cost',
        workflow: 'quick-task',
        task: 'x',
        status: 'done',
        createdAt: '2026-11-24T10:00:00.000Z',
        finishedAt: '2026-11-24T11:30:00.000Z',
        archived: false,
        tokensUsed: 0,
        runner: 'codex',
        steps: [],
      },
    ]);
    const beta = projectRoot('beta', [
      {
        id: 'b1',
        title: 'Beta done',
        workflow: 'quick-task',
        task: 'y',
        status: 'done',
        createdAt: '2026-11-24T10:00:00.000Z',
        finishedAt: '2026-11-24T12:00:00.000Z',
        archived: false,
        tokensUsed: 20,
        runner: 'claude',
        model: 'sonnet',
        costUsd: 4,
        steps: [
          {
            id: 's',
            name: 'S',
            kind: 'agent',
            status: 'done',
            iterations: 1,
            tokensUsed: 0,
            retriesUsed: 2,
          },
        ],
      },
    ]);

    const built = buildAiReviewRecord({
      headSha: 'abcdef0123456789',
      findings: [
        {
          severity: 'medium',
          path: 'src/a.ts',
          finding: 'should not appear in export body',
          evidence: 'line 1',
          confidence: 0.8,
          status: 'open',
        },
      ],
      author: { runner: 'claude', model: 'opus' },
      reviewer: { runner: 'codex', model: 'gpt-5' },
      knownPaths: ['src/a.ts'],
      reviewEvidence: 'ok',
      completedAt: '2026-11-24T12:30:00.000Z',
    });
    expect(built.ok).toBe(true);
    if (!built.ok) return;
    appendReviewAnalyticsSummary(
      join(alpha, '.ai/cezar'),
      summarizeAiReviewForAnalytics({
        projectId: 'alpha',
        taskId: 'a1',
        review: built.review,
      }),
    );

    const reader = new DashboardReader({
      projects: async () => [
        { id: 'alpha', root: alpha },
        { id: 'beta', root: beta },
      ],
      now: () => Date.parse('2026-11-25T12:00:00.000Z'),
    });
    let policy = { tokens: true, cost: true };
    const app = new Hono().route(
      '/api/v1',
      dashboardRoutes(reader, () => policy),
    );

    const reportRes = await app.request('/api/v1/workspace/analytics?period=7d&tzOffsetMinutes=0');
    expect(reportRes.status).toBe(200);
    const report = analyticsReportSchema.parse(await reportRes.json());
    expect(report.tasks.tasks).toBe(3);
    expect(report.tasks.retries).toBe(2);
    expect(report.reviewers.reviews).toBe(1);
    expect(report.projects.map((p) => p.projectId)).toEqual(['alpha', 'beta']);
    expect(report.costs.costUsd).toEqual({
      value: 6.5,
      reported: 2,
      total: 3,
      completeness: 'partial',
    });
    // ROUTE-210 — acceptedCosts explains source and skips unknown-cost accepted work.
    expect(report.acceptedCosts?.source.kind).toBe('run-record');
    expect(report.acceptedCosts?.accepted).toBe(3);
    expect(report.acceptedCosts?.costUsd).toMatchObject({
      value: 6.5,
      reported: 2,
      total: 3,
      completeness: 'partial',
    });
    expect(report.acceptedCosts?.skips).toContainEqual({ reason: 'missing_cost', count: 1 });

    const denied = await app.request(
      '/api/v1/workspace/analytics/export?format=csv&projectId=not-allowed',
    );
    expect(denied.status).toBe(403);

    const scoped = await app.request(
      '/api/v1/workspace/analytics/export?format=json&projectId=alpha',
    );
    expect(scoped.status).toBe(200);
    const exported = analyticsExportResponseSchema.parse(await scoped.json());
    expect(exported.report.projects.map((p) => p.projectId)).toEqual(['alpha']);
    expect(exported.body).not.toContain('secret-prompt-must-not-export');
    expect(exported.body).not.toContain('should not appear in export body');
    expect(exported.report.costs.costUsd).toMatchObject({
      value: 2.5,
      reported: 1,
      total: 2,
      completeness: 'partial',
    });

    policy = { tokens: false, cost: false };
    const hidden = analyticsReportSchema.parse(
      await (await app.request('/api/v1/workspace/analytics?period=all')).json(),
    );
    expect(hidden.costs.costUsd).toBeUndefined();
    expect(hidden.visibility).toEqual({ tokens: false, cost: false });
  });
});
