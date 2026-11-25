import { describe, expect, it } from 'vitest';
import { routeTask, LEARNED_SCORE_BLEND } from './router.ts';
import { resolveRoutingPolicy } from './policy.ts';
import { buildCapabilityRegistry } from './capability-registry.ts';
import type { BackendCheck } from '../core/backend-detect.ts';
import {
  laplacePreference,
  LEARNED_MIN_SAMPLES_DEFAULT,
  LEARNED_RECOMMENDER_VERSION,
  observeLearnedPreferences,
  type LearnedOutcomeRow,
} from './learned-recommender.ts';
import { mergeCandidateObservations, readLearnedPreferences } from './live-facts.ts';
import {
  isLearnedRecommenderEnabled,
  mergeRoutingRecommender,
  ROUTING_LEARNED_ENV,
} from './policy.ts';

/** ROUTE-211 — optional learned recommender on collected outcomes. */

const checks: BackendCheck[] = [
  { name: 'claude', available: true, version: '1.0' },
  { name: 'codex', available: true, version: '1.0' },
];
const registry = buildCapabilityRegistry(checks);

function row(
  over: Partial<LearnedOutcomeRow> & Pick<LearnedOutcomeRow, 'id' | 'backend'>,
): LearnedOutcomeRow {
  return {
    projectId: 'p',
    status: 'done',
    accepted: true,
    riskClass: 'low',
    createdAt: '2026-11-24T10:00:00.000Z',
    finishedAt: '2026-11-24T11:00:00.000Z',
    ...over,
  };
}

describe('observeLearnedPreferences', () => {
  it('is reproducible for the same rows and prefers the historically successful backend', () => {
    const rows = [
      row({ id: '1', backend: 'codex' }),
      row({ id: '2', backend: 'codex' }),
      row({ id: '3', backend: 'codex' }),
      row({ id: '4', backend: 'claude', status: 'failed', accepted: false }),
      row({ id: '5', backend: 'claude', status: 'failed', accepted: false }),
      row({ id: '6', backend: 'claude', status: 'failed', accepted: false }),
    ];
    const a = observeLearnedPreferences(rows, { riskClass: 'low' });
    const b = observeLearnedPreferences([...rows].reverse(), { riskClass: 'low' });
    expect(a).toEqual(b);
    expect(a.version).toBe(LEARNED_RECOMMENDER_VERSION);
    expect(a.byBackend.codex?.preference).toBe(laplacePreference(3, 0));
    expect(a.byBackend.claude?.preference).toBe(laplacePreference(0, 3));
    expect(a.byBackend.codex!.preference!).toBeGreaterThan(a.byBackend.claude!.preference!);
  });

  it('leaves preference unset below the sample floor and names the skip', () => {
    const result = observeLearnedPreferences(
      [row({ id: '1', backend: 'codex' }), row({ id: '2', backend: 'codex', status: 'failed', accepted: false })],
      { riskClass: 'low', minSamples: LEARNED_MIN_SAMPLES_DEFAULT },
    );
    expect(result.byBackend.codex?.preference).toBeUndefined();
    expect(result.byBackend.codex?.skips).toContainEqual({
      reason: 'insufficient_samples',
      count: 1,
    });
  });

  it('scopes by risk class and records mismatches', () => {
    const result = observeLearnedPreferences(
      [
        row({ id: '1', backend: 'codex', riskClass: 'low' }),
        row({ id: '2', backend: 'codex', riskClass: 'low' }),
        row({ id: '3', backend: 'codex', riskClass: 'low' }),
        row({ id: '4', backend: 'codex', riskClass: 'high' }),
      ],
      { riskClass: 'low' },
    );
    expect(result.byBackend.codex?.samples.settled).toBe(3);
    expect(result.skips).toContainEqual({ reason: 'risk_mismatch', count: 1 });
  });

  it('skips duplicate runs so a replay cannot bias the preference twice', () => {
    const once = observeLearnedPreferences(
      [
        row({ id: '1', backend: 'codex' }),
        row({ id: '2', backend: 'codex' }),
        row({ id: '3', backend: 'codex' }),
      ],
      { riskClass: 'low' },
    );
    const duped = observeLearnedPreferences(
      [
        row({ id: '1', backend: 'codex' }),
        row({ id: '1', backend: 'codex' }),
        row({ id: '2', backend: 'codex' }),
        row({ id: '3', backend: 'codex' }),
      ],
      { riskClass: 'low' },
    );
    expect(duped.byBackend.codex?.preference).toBe(once.byBackend.codex?.preference);
    expect(duped.skips).toContainEqual({ reason: 'duplicate_run', count: 1 });
  });
});

describe('isLearnedRecommenderEnabled', () => {
  it('defaults off and respects env hard off over config', () => {
    expect(isLearnedRecommenderEnabled({ recommender: undefined })).toBe(false);
    expect(isLearnedRecommenderEnabled({ recommender: { enabled: true } })).toBe(true);
    expect(
      isLearnedRecommenderEnabled({
        env: { [ROUTING_LEARNED_ENV]: '0' },
        recommender: { enabled: true },
      }),
    ).toBe(false);
    expect(
      isLearnedRecommenderEnabled({
        env: { [ROUTING_LEARNED_ENV]: '1' },
        recommender: undefined,
      }),
    ).toBe(true);
  });

  it('merges project over global', () => {
    expect(
      mergeRoutingRecommender({ enabled: false, minSamples: 5 }, { enabled: true }),
    ).toEqual({ enabled: true, minSamples: 5 });
    expect(mergeRoutingRecommender(undefined, undefined)).toBeUndefined();
  });
});

describe('learned feeds the router; deny wins independently (ROUTE-211)', () => {
  it('quality prefers the historically successful backend when learned is attached', () => {
    const { byBackend } = readLearnedPreferences(
      [
        row({ id: '1', backend: 'codex' }),
        row({ id: '2', backend: 'codex' }),
        row({ id: '3', backend: 'codex' }),
        row({ id: '4', backend: 'claude', status: 'failed', accepted: false }),
        row({ id: '5', backend: 'claude', status: 'failed', accepted: false }),
        row({ id: '6', backend: 'claude', status: 'failed', accepted: false }),
      ],
      { riskClass: 'low' },
    );

    const resolution = resolveRoutingPolicy({
      env: { CEZ_ROUTING: '1' },
      task: { strategy: 'quality' },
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
        observations: mergeCandidateObservations(undefined, byBackend[entry.backend])!,
      })),
      now: 1_700_000_000_000,
    });

    expect(outcome.status).toBe('selected');
    if (outcome.status !== 'selected') return;
    expect(outcome.decision.choice?.backend).toBe('codex');
    expect(outcome.decision.reasons.some((r) => /learned preference/.test(r))).toBe(true);
    expect(LEARNED_SCORE_BLEND).toBeGreaterThan(0);
  });

  it('deny rules exclude a backend even when learned scores it highest', () => {
    const resolution = resolveRoutingPolicy({
      env: { CEZ_ROUTING: '1' },
      task: { strategy: 'balanced' },
    });
    expect(resolution.mode).toBe('auto');
    if (resolution.mode !== 'auto') return;

    const outcome = routeTask({
      taskId: 't-deny',
      resolution,
      classification: { riskClass: 'low', source: 'rules', signals: [] },
      candidates: registry.map((entry) => ({
        backend: entry.backend,
        capabilities: entry,
        // codex "wins" the forecast with a perfect learned score.
        observations: { learned: entry.backend === 'codex' ? 1 : 0 },
      })),
      deny: ['codex'],
      now: 1_700_000_000_000,
    });

    expect(outcome.status).toBe('selected');
    if (outcome.status !== 'selected') return;
    expect(outcome.decision.choice?.backend).toBe('claude');
    expect(outcome.decision.excluded).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          backend: 'codex',
          reason: 'excluded by the policy denylist',
        }),
      ]),
    );
  });
});
