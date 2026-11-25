import { describe, expect, it } from 'vitest';
import { routeTask } from './router.ts';
import { resolveRoutingPolicy } from './policy.ts';
import { buildCapabilityRegistry } from './capability-registry.ts';
import type { BackendCheck } from '../core/backend-detect.ts';
import {
  observeOutcomeMetrics,
  outcomeObservationsForBackend,
  OUTCOME_METRICS_VERSION,
  type OutcomeTaskRow,
} from './outcome-observations.ts';
import { readOutcomeObservations } from './live-facts.ts';

/** ROUTE-210 — metrics-based routing recommendations from accepted-run history. */

const checks: BackendCheck[] = [
  { name: 'claude', available: true, version: '1.0' },
  { name: 'codex', available: true, version: '1.0' },
];
const registry = buildCapabilityRegistry(checks);

function row(
  over: Partial<OutcomeTaskRow> & Pick<OutcomeTaskRow, 'id' | 'backend'>,
): OutcomeTaskRow {
  return {
    projectId: 'p',
    status: 'done',
    accepted: true,
    createdAt: '2026-11-24T10:00:00.000Z',
    startedAt: '2026-11-24T10:00:00.000Z',
    finishedAt: '2026-11-24T11:00:00.000Z',
    ...over,
  };
}

describe('observeOutcomeMetrics', () => {
  it('ranks cheaper accepted backends higher on cost and leaves sparse data neutral', () => {
    const result = observeOutcomeMetrics([
      row({ id: '1', backend: 'codex', costUsd: 1 }),
      row({ id: '2', backend: 'codex', costUsd: 1 }),
      row({ id: '3', backend: 'claude', costUsd: 10 }),
      row({ id: '4', backend: 'claude', costUsd: 10 }),
      // Failed only — contributes to reliability, not cost.
      row({ id: '5', backend: 'claude', status: 'failed', accepted: false }),
      row({ id: '6', backend: 'codex', status: 'failed', accepted: false }),
    ]);

    expect(result.version).toBe(OUTCOME_METRICS_VERSION);
    expect(result.byBackend.codex?.observations.cost).toBe(1);
    expect(result.byBackend.claude?.observations.cost).toBe(0);
    expect(result.byBackend.codex?.observations.reliability).toBeCloseTo(2 / 3);
    expect(result.byBackend.claude?.observations.reliability).toBeCloseTo(2 / 3);
    expect(result.byBackend.codex?.source).toBe('accepted-runs');
  });

  it('skips duplicate runs so a replayed projection cannot bias the recommendation', () => {
    const once = observeOutcomeMetrics([
      row({ id: '1', backend: 'codex', costUsd: 1 }),
      row({ id: '2', backend: 'claude', costUsd: 10 }),
    ]);
    const duped = observeOutcomeMetrics([
      row({ id: '1', backend: 'codex', costUsd: 1 }),
      row({ id: '1', backend: 'codex', costUsd: 1 }),
      row({ id: '2', backend: 'claude', costUsd: 10 }),
    ]);
    expect(duped.byBackend.codex?.observations.cost).toBe(once.byBackend.codex?.observations.cost);
    expect(duped.skips).toContainEqual({ reason: 'duplicate_run', count: 1 });
  });

  it('records insufficient_backends when only one backend has cost samples', () => {
    const result = observeOutcomeMetrics([
      row({ id: '1', backend: 'codex', costUsd: 2 }),
      row({ id: '2', backend: 'codex', costUsd: 3 }),
    ]);
    expect(result.byBackend.codex?.observations.cost).toBeUndefined();
    expect(result.skips).toContainEqual({ reason: 'insufficient_backends', count: 1 });
    expect(result.byBackend.codex?.skips).toContainEqual({
      reason: 'insufficient_backends',
      count: 1,
    });
  });

  it('omits reliability below the sample floor and names the skip', () => {
    const result = observeOutcomeMetrics([
      row({ id: '1', backend: 'codex', costUsd: 1 }),
    ]);
    expect(result.byBackend.codex?.observations.reliability).toBeUndefined();
    expect(result.byBackend.codex?.skips).toContainEqual({
      reason: 'insufficient_samples',
      count: 1,
    });
  });
});

describe('metrics feed the router (ROUTE-210)', () => {
  it('economy prefers the historically cheaper backend when outcomes exist', () => {
    const { byBackend } = readOutcomeObservations([
      row({ id: '1', backend: 'codex', costUsd: 1 }),
      row({ id: '2', backend: 'codex', costUsd: 1 }),
      row({ id: '3', backend: 'claude', costUsd: 20 }),
      row({ id: '4', backend: 'claude', costUsd: 20 }),
      row({ id: '5', backend: 'codex', status: 'failed', accepted: false }),
      row({ id: '6', backend: 'claude', status: 'failed', accepted: false }),
    ]);

    const resolution = resolveRoutingPolicy({
      env: { CEZ_ROUTING: '1' },
      task: { strategy: 'economy' },
    });
    expect(resolution.mode).toBe('auto');
    if (resolution.mode !== 'auto') return;

    const outcome = routeTask({
      taskId: 't1',
      resolution,
      classification: { riskClass: 'low', source: 'rules', signals: [] },
      candidates: registry.map((entry) => ({
        backend: entry.backend,
        capabilities: entry,
        ...(byBackend[entry.backend]
          ? { observations: byBackend[entry.backend] }
          : {}),
      })),
      now: 1_700_000_000_000,
    });

    expect(outcome.status).toBe('selected');
    if (outcome.status !== 'selected') return;
    expect(outcome.decision.choice?.backend).toBe('codex');
    expect(outcome.decision.reasons.some((r) => /accepted-run history/.test(r))).toBe(true);
    expect(outcomeObservationsForBackend(
      observeOutcomeMetrics([
        row({ id: '1', backend: 'codex', costUsd: 1 }),
        row({ id: '2', backend: 'claude', costUsd: 20 }),
      ]),
      'codex',
    )?.cost).toBe(1);
  });
});
