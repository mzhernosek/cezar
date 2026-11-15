import { describe, expect, it } from 'vitest';
import { buildCapabilityRegistry } from './capability-registry.ts';
import { ROUTING_ENV, resolveRoutingPolicy } from './policy.ts';
import { observeQuotaFromError, type QuotaObservation } from './quota-observations.ts';
import { classifyTaskByRules } from './task-classifier.ts';
import {
  ROUTER_POLICY_VERSION,
  STRATEGY_WEIGHTS,
  routeTask,
  routingDecisionSchema,
  type RouteTaskInput,
  type RouterCandidate,
} from './router.ts';
import type { RunnerId } from '../core/agent-runner.ts';
import type { RoutingResolution } from './policy.ts';

/** ROUTE-204 — the deterministic router over the ROUTE-201..203/207 facts. */

const NOW = 1_700_000_000_000;

const REGISTRY = buildCapabilityRegistry([
  { name: 'claude', available: true, version: '1.2.3' },
  { name: 'codex', available: true, version: '0.4.1' },
  { name: 'cursor', available: true },
  { name: 'opencode', available: false, hint: 'not installed on this host' },
]);

const capabilitiesOf = (backend: RunnerId): RouterCandidate['capabilities'] =>
  REGISTRY.find((entry) => entry.backend === backend) ?? { backend, available: false, signals: [] };

const candidate = (backend: RunnerId, extra?: Partial<RouterCandidate>): RouterCandidate => ({
  backend,
  capabilities: capabilitiesOf(backend),
  ...extra,
});

const autoResolution = (): RoutingResolution =>
  resolveRoutingPolicy({ env: { [ROUTING_ENV]: '1' } });

const route = (overrides: Partial<RouteTaskInput> & { candidates: RouterCandidate[] }) =>
  routeTask({
    taskId: 'task-1',
    resolution: autoResolution(),
    classification: classifyTaskByRules({ task: 'fix the failing test' }),
    now: NOW,
    ...overrides,
  });

describe('routeTask — acceptance: candidate order never changes the winner', () => {
  const a = candidate('codex', { observations: { cost: 0.9, reliability: 0.1 } });
  const b = candidate('claude', { observations: { cost: 0.1, reliability: 0.9 } });
  const c = candidate('pi', { observations: { cost: 0.5, reliability: 0.5 } });

  it('every permutation gives the byte-identical decision', () => {
    const permutations = [[a, b, c], [c, b, a], [b, a, c], [c, a, b]];
    const decisions = permutations.map((candidates) => route({ candidates }));
    for (const outcome of decisions) expect(outcome.status).toBe('selected');
    expect(decisions[1]).toEqual(decisions[0]);
    expect(decisions[2]).toEqual(decisions[0]);
    expect(decisions[3]).toEqual(decisions[0]);
    expect(JSON.stringify(decisions[3])).toBe(JSON.stringify(decisions[0]));
  });

  it('an all-neutral field ties on score and resolves by the candidate key, not input order', () => {
    const neutral = [candidate('codex'), candidate('cursor'), candidate('claude')];
    const first = route({ candidates: neutral });
    const reversed = route({ candidates: [...neutral].reverse() });
    expect(first.status).toBe('selected');
    if (first.status !== 'selected' || reversed.status !== 'selected') return;
    expect(reversed.decision.choice?.backend).toBe(first.decision.choice?.backend);
    // 'claude' < 'codex' < 'cursor' — the identity key, not the input position.
    expect(first.decision.choice?.backend).toBe('claude');
    expect(first.decision.eligible.map((entry) => entry.backend)).toEqual(['claude', 'codex', 'cursor']);
  });

  it('duplicate identities collapse to their best-scoring entry, whichever position they held', () => {
    const weak = candidate('codex', { observations: { cost: 0.1 } });
    const strong = candidate('codex', { observations: { cost: 0.9 } });
    const one = route({ candidates: [weak, strong, candidate('claude')] });
    const two = route({ candidates: [strong, weak, candidate('claude')] });
    expect(one).toEqual(two);
    if (one.status !== 'selected') return;
    expect(one.decision.eligible.filter((entry) => entry.backend === 'codex')).toHaveLength(1);
    expect(one.decision.eligible[0]?.backend).toBe('codex');
  });
});

describe('routeTask — acceptance: zero runnable candidates blocks Auto', () => {
  it('no candidates at all is a blocked decision, never a silent pass', () => {
    const outcome = route({ candidates: [] });
    expect(outcome.status).toBe('blocked');
    if (outcome.status !== 'blocked') return;
    expect(outcome.decision.choice).toBeNull();
    expect(outcome.decision.blockedReason).toBe('NO_ELIGIBLE_AGENT');
    expect(outcome.decision.eligible).toEqual([]);
    expect(outcome.decision.reasons.join(' ')).toMatch(/NO_ELIGIBLE_AGENT/);
  });

  it('every excluded candidate names its reason', () => {
    const outcome = route({
      candidates: [
        candidate('opencode'), // CLI not detected (ROUTE-201)
        candidate('claude', { quota: { state: 'auth', source: 'agent-failure-classifier', reliability: 'reported' } }),
        candidate('codex', {
          quota: { state: 'exhausted', source: 'agent-failure-classifier', reliability: 'reported' },
        }),
      ],
    });
    expect(outcome.status).toBe('blocked');
    if (outcome.status !== 'blocked') return;
    expect(outcome.decision.excluded).toEqual([
      { backend: 'claude', reason: expect.stringMatching(/^account authentication failed/) },
      { backend: 'codex', reason: expect.stringMatching(/^quota exhausted/) },
      { backend: 'opencode', reason: expect.stringMatching(/^CLI not detected/) },
    ]);
    expect(outcome.decision.reasons.join(' ')).toMatch(/0 of 3 candidate\(s\) runnable/);
  });

  it('a single quota-exhausted candidate still blocks — it does not silently pick nothing', () => {
    const outcome = route({
      candidates: [
        candidate('claude', {
          quota: { state: 'throttled', source: 'agent-failure-classifier', reliability: 'confirmed', resetAt: NOW + 60_000 },
        }),
      ],
    });
    expect(outcome.status).toBe('blocked');
  });
});

describe('routeTask — acceptance: the decision keeps version and reasons', () => {
  it('records the router policy version and at least three explanation factors', () => {
    const outcome = route({
      candidates: [candidate('claude'), candidate('codex')],
    });
    expect(outcome.status).toBe('selected');
    if (outcome.status !== 'selected') return;
    expect(outcome.decision.version).toBe(ROUTER_POLICY_VERSION);
    expect(outcome.decision.reasons.length).toBeGreaterThanOrEqual(3);
    const reasons = outcome.decision.reasons.join('\n');
    expect(reasons).toMatch(/available: claude CLI detected \(1\.2\.3\)/);
    expect(reasons).toMatch(/quota: no observation — neutral/);
    expect(reasons).toMatch(/score .* under balanced weights \(router policy v1/);
    expect(reasons).toMatch(/ranked #1 of 2 eligible/);
    expect(reasons).toMatch(/risk class medium \(classification: rules\)/);
    // The record validates against its own schema — the journal's contract.
    expect(() => routingDecisionSchema.parse(outcome.decision)).not.toThrow();
  });

  it('carries the quota reading with its source and reliability into the record', () => {
    const quota: QuotaObservation = {
      state: 'available',
      source: 'usage-windows',
      reliability: 'reported',
      usedPercent: 20,
      windowId: 'daily',
    };
    const outcome = route({ candidates: [candidate('claude', { quota })] });
    expect(outcome.status).toBe('selected');
    if (outcome.status !== 'selected') return;
    expect(outcome.decision.choice?.quota).toEqual({ state: 'available', source: 'usage-windows', reliability: 'reported' });
    // 20% used = 0.8 headroom, provider-reported — never computed from nothing.
    expect(outcome.decision.choice?.factors.quotaHeadroom).toEqual({ value: 0.8, neutral: false });
  });
});

describe('routeTask — non-auto resolutions pass through untouched', () => {
  it('manual keeps today\'s pre-routing path', () => {
    const resolution = resolveRoutingPolicy({
      env: { [ROUTING_ENV]: '1' },
      task: { strategy: 'manual', manualRunner: 'codex' },
    });
    const outcome = routeTask({
      taskId: 'task-1',
      resolution,
      classification: classifyTaskByRules({ task: 'x' }),
      candidates: [candidate('claude')],
      now: NOW,
    });
    expect(outcome).toEqual({ status: 'passthrough', resolution });
  });

  it('disabled keeps it too', () => {
    const resolution = resolveRoutingPolicy({ env: { CEZ_ROUTING: '0' } });
    const outcome = routeTask({
      taskId: 'task-1',
      resolution,
      classification: classifyTaskByRules({ task: 'x' }),
      candidates: [candidate('claude')],
      now: NOW,
    });
    expect(outcome).toEqual({ status: 'passthrough', resolution });
  });
});

describe('routeTask — quota admission (ROUTE-207 readings)', () => {
  it('a throttled window that has lifted runs again, one that has not does not', () => {
    const lifted = route({
      candidates: [candidate('claude', {
        quota: { state: 'throttled', source: 'agent-failure-classifier', reliability: 'confirmed', resetAt: NOW - 1 },
      })],
    });
    expect(lifted.status).toBe('selected');
    const holding = route({
      candidates: [candidate('claude', {
        quota: { state: 'throttled', source: 'agent-failure-classifier', reliability: 'confirmed', resetAt: NOW + 1 },
      })],
    });
    expect(holding.status).toBe('blocked');
  });

  it('an exhausted window without a parsed reset stays out until evidence says otherwise', () => {
    const outcome = route({
      candidates: [candidate('claude', {
        quota: { state: 'exhausted', source: 'agent-failure-classifier', reliability: 'reported' },
      })],
    });
    expect(outcome.status).toBe('blocked');
    if (outcome.status !== 'blocked') return;
    expect(outcome.decision.excluded[0]?.reason).toMatch(/no reset time known|window not lifted/);
  });

  it('blocks on a real classifier reading end-to-end', () => {
    const quota = observeQuotaFromError('Claude usage limit reached. Resets 8am (Europe/Berlin)', NOW);
    expect(quota?.state).toBe('exhausted');
    const outcome = route({ candidates: [candidate('claude', { quota: quota ?? undefined })] });
    expect(outcome.status).toBe('blocked');
    if (outcome.status !== 'blocked') return;
    expect(outcome.decision.excluded[0]?.reason).toMatch(/quota exhausted/);
  });
});

describe('routeTask — workflow override (gap analysis: step choices outrank the router)', () => {
  const overrideResolution = (): RoutingResolution => {
    const resolution = autoResolution();
    return resolution.mode === 'auto'
      ? { ...resolution, workflowOverride: { runner: 'codex' } }
      : resolution;
  };

  it('narrows the field to the step\'s backend even when another scores higher', () => {
    const outcome = route({
      resolution: overrideResolution(),
      candidates: [
        candidate('claude', { observations: { reliability: 1 } }),
        candidate('codex', { observations: { reliability: 0.1 } }),
      ],
    });
    expect(outcome.status).toBe('selected');
    if (outcome.status !== 'selected') return;
    expect(outcome.decision.choice?.backend).toBe('codex');
    expect(outcome.decision.reasons.join(' ')).toMatch(/explicitly requested codex/);
    expect(outcome.decision.excluded).toEqual([
      { backend: 'claude', reason: 'the workflow step explicitly requested codex — routing defers to it' },
    ]);
  });

  it('blocks when the step\'s backend cannot run — it never substitutes another backend', () => {
    const outcome = route({
      resolution: overrideResolution(),
      candidates: [candidate('claude'), candidate('opencode')],
    });
    expect(outcome.status).toBe('blocked');
    if (outcome.status !== 'blocked') return;
    expect(outcome.decision.blockedReason).toBe('NO_ELIGIBLE_AGENT');
  });
});

describe('routeTask — strategy weights are policy, measurements are evidence', () => {
  const codex = candidate('codex', { observations: { cost: 0.9, reliability: 0.1 } });
  const claude = candidate('claude', { observations: { cost: 0.1, reliability: 0.9 } });

  const pick = (strategy: 'economy' | 'quality'): RunnerId | undefined => {
    const resolution = resolveRoutingPolicy({ env: { [ROUTING_ENV]: '1' }, task: { strategy } });
    const outcome = route({ resolution, candidates: [codex, claude] });
    expect(outcome.status).toBe('selected');
    if (outcome.status !== 'selected') return undefined;
    return outcome.decision.choice?.backend;
  };

  it('economy chases the cheap observation, quality the reliable one', () => {
    expect(pick('economy')).toBe('codex');
    expect(pick('quality')).toBe('claude');
  });

  it('the weight table stays the versioned policy the reasons cite', () => {
    expect(STRATEGY_WEIGHTS.balanced).toEqual({ cost: 0.3, reliability: 0.25, latency: 0.15, quotaHeadroom: 0.3 });
  });

  it('call-site weight overrides apply, and an all-zero policy scores everyone neutral', () => {
    const outcome = route({
      candidates: [codex, claude],
      weights: { reliability: 1, cost: 0, latency: 0, quotaHeadroom: 0 },
    });
    expect(outcome.status).toBe('selected');
    if (outcome.status !== 'selected') return;
    expect(outcome.decision.choice?.backend).toBe('claude');
    const flat = route({
      candidates: [codex, claude],
      weights: { cost: 0, reliability: 0, latency: 0, quotaHeadroom: 0 },
    });
    expect(flat.status).toBe('selected');
    if (flat.status !== 'selected') return;
    expect(flat.decision.eligible.map((entry) => entry.score)).toEqual([0.5, 0.5]);
    expect(flat.decision.choice?.backend).toBe('claude'); // identity-key tie-break
  });
});

describe('routeTask — record shape', () => {
  it('a blocked decision also validates against the journal schema', () => {
    const outcome = route({ candidates: [] });
    expect(outcome.status).toBe('blocked');
    if (outcome.status !== 'blocked') return;
    expect(() => routingDecisionSchema.parse(outcome.decision)).not.toThrow();
  });

  it('notes the model lock and carries the policy trace', () => {
    const resolution = resolveRoutingPolicy({ env: { [ROUTING_ENV]: '1' }, modelsLocked: true });
    const outcome = route({ resolution, candidates: [candidate('claude')] });
    expect(outcome.status).toBe('selected');
    if (outcome.status !== 'selected') return;
    expect(outcome.decision.modelLocked).toBe(true);
    expect(outcome.decision.reasons.join(' ')).toMatch(/agentModelsLocked/);
    expect(outcome.decision.policyTrace).toEqual([
      { field: 'enabled', layer: 'env', value: 'on' },
      { field: 'strategy', layer: 'builtin', value: 'balanced' },
    ]);
  });

  it('excludes an unknown backend id with a named reason instead of throwing', () => {
    const outcome = route({
      candidates: [
        candidate('claude'),
        { backend: 'not-a-runner' as RunnerId, capabilities: { backend: 'not-a-runner' as RunnerId, available: true, signals: [] } },
      ],
    });
    expect(outcome.status).toBe('selected');
    if (outcome.status !== 'selected') return;
    expect(outcome.decision.excluded).toEqual([
      { backend: 'not-a-runner', reason: 'unknown backend id — not a registered runner' },
    ]);
  });
});
