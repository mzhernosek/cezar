import { describe, expect, it } from 'vitest';
import type { AnalyticsTaskRow } from './analytics.ts';
import {
  acceptedCostEventId,
  buildAcceptedCostReport,
  foldAcceptedCostEvents,
  type AcceptedCostEvent,
} from './accepted-cost.ts';

/** ROUTE-210 — cost-of-accepted source/skips and replay idempotency. */

const AT = Date.parse('2026-11-25T12:00:00.000Z');
const visibility = { tokens: true, cost: true };
const scope = { allowedProjectIds: ['alpha', 'beta'], deniedProjectIds: [] };
const query = { period: 'all' as const, tzOffsetMinutes: 0 };

function task(
  over: Partial<AnalyticsTaskRow> & Pick<AnalyticsTaskRow, 'projectId' | 'id'>,
): AnalyticsTaskRow {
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

describe('buildAcceptedCostReport — source and skips', () => {
  it('names the run-record source and labels missing / non-accepted skips', () => {
    const report = buildAcceptedCostReport({
      tasks: [
        task({ projectId: 'alpha', id: 'a1', costUsd: 2 }),
        task({ projectId: 'alpha', id: 'a2' }), // accepted, no cost
        task({ projectId: 'alpha', id: 'a3', status: 'failed', accepted: false, costUsd: 9 }),
        task({ projectId: 'beta', id: 'b1', backend: 'claude', costUsd: 3 }),
      ],
      query,
      visibility,
      scope,
      projectIds: ['alpha', 'beta'],
      at: AT,
    });

    expect(report.source).toEqual({
      kind: 'run-record',
      fields: ['run.costUsd', 'steps[].costUsd'],
      note: expect.stringMatching(/run\.costUsd/),
    });
    expect(report.accepted).toBe(3);
    expect(report.costUsd).toEqual({
      value: 5,
      reported: 2,
      total: 3,
      completeness: 'partial',
    });
    expect(report.skips).toEqual(
      expect.arrayContaining([
        { reason: 'missing_cost', count: 1 },
        { reason: 'not_accepted', count: 1 },
      ]),
    );
    expect(report.byBackend.map((b) => b.backend).sort()).toEqual(['claude', 'codex']);
  });

  it('does not double-count when the same accepted run appears twice', () => {
    const row = task({ projectId: 'alpha', id: 'a1', costUsd: 4 });
    const once = buildAcceptedCostReport({
      tasks: [row],
      query,
      visibility,
      scope,
      projectIds: ['alpha'],
      at: AT,
    });
    const twice = buildAcceptedCostReport({
      tasks: [row, { ...row }],
      query,
      visibility,
      scope,
      projectIds: ['alpha'],
      at: AT,
    });
    expect(twice.costUsd?.value).toBe(once.costUsd?.value);
    expect(twice.accepted).toBe(once.accepted);
    expect(twice.skips).toContainEqual({ reason: 'duplicate_event', count: 1 });
  });

  it('hides dollars when cost visibility is off but still reports skips', () => {
    const report = buildAcceptedCostReport({
      tasks: [
        task({ projectId: 'alpha', id: 'a1', costUsd: 2 }),
        task({ projectId: 'alpha', id: 'a2', status: 'failed', accepted: false }),
      ],
      query,
      visibility: { tokens: true, cost: false },
      scope,
      projectIds: ['alpha'],
      at: AT,
    });
    expect(report.costUsd).toBeUndefined();
    expect(report.byBackend[0]?.costUsd).toBeUndefined();
    expect(report.accepted).toBe(1);
    expect(report.skips).toContainEqual({ reason: 'not_accepted', count: 1 });
  });
});

describe('foldAcceptedCostEvents — replay does not double-count', () => {
  const base: AcceptedCostEvent = {
    eventId: acceptedCostEventId({
      projectId: 'alpha',
      runId: 'a1',
      finishedAt: '2026-11-24T12:00:00.000Z',
    }),
    projectId: 'alpha',
    runId: 'a1',
    backend: 'codex',
    costUsd: 2.5,
    finishedAt: '2026-11-24T12:00:00.000Z',
    accepted: true,
  };

  it('ignores a replayed eventId and keeps a single counted run', () => {
    const first = foldAcceptedCostEvents([base]);
    expect(first.counted.size).toBe(1);
    const replay = foldAcceptedCostEvents([base, base], first.seenEventIds);
    expect(replay.counted.size).toBe(0);
    expect(replay.skips).toContainEqual({ reason: 'duplicate_event', count: 2 });

    const report = buildAcceptedCostReport({
      tasks: [task({ projectId: 'alpha', id: 'a1', costUsd: 2.5 })],
      query,
      visibility,
      scope,
      projectIds: ['alpha'],
      at: AT,
      foldedEvents: foldAcceptedCostEvents([base, base]),
    });
    expect(report.costUsd?.value).toBe(2.5);
    expect(report.costUsd?.reported).toBe(1);
    expect(report.skips).toContainEqual({ reason: 'duplicate_event', count: 1 });
  });

  it('skips non-accepted and missing-cost events without inventing dollars', () => {
    const folded = foldAcceptedCostEvents([
      { ...base, eventId: 'e1', accepted: false, costUsd: 99 },
      { ...base, eventId: 'e2', runId: 'a2', costUsd: undefined },
    ]);
    expect(folded.counted.size).toBe(0);
    expect(folded.skips).toEqual(
      expect.arrayContaining([
        { reason: 'not_accepted', count: 1 },
        { reason: 'missing_cost', count: 1 },
      ]),
    );
  });
});
