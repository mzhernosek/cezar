import { describe, expect, it } from 'vitest';
import { buildCapabilityRegistry } from './capability-registry.ts';
import { resolveRoutingPolicy } from './policy.ts';
import { routeTask } from './router.ts';
import { classifyTaskByRules } from './task-classifier.ts';
import { simulateRouting } from './simulator.ts';
import type { BackendCheck } from '../core/backend-detect.ts';

/**
 * ROUTE-205 — the simulator's own guarantees.
 *
 * The acceptance is one sentence with three parts: the endpoint validates the body, it explains
 * the SAME decision the router would make, and it starts nothing. The first and the third are
 * the HTTP suite's job (`server/routing-simulate-api.test.ts`); this file pins the middle one —
 * the simulator must not be a second, weaker router — plus the shapes the API answers with.
 */

const checks: BackendCheck[] = [
  { name: 'claude', available: true, version: '1.2.3' },
  { name: 'codex', available: true, version: '0.9.0' },
  { name: 'opencode', available: false, hint: 'optional: install the OpenCode CLI' },
];

const registry = buildCapabilityRegistry(checks);

const autoPolicy = { env: { CEZ_ROUTING: '1' } } as const;

describe('the routing simulator (ROUTE-205)', () => {
  it('answers the router\'s own decision, not a second opinion', () => {
    const simulation = simulateRouting({
      taskId: 'routing-simulation',
      task: 'rename an internal helper',
      strategy: 'balanced',
      policy: autoPolicy,
      registry,
      now: 1_700_000_000_000,
    });

    expect(simulation.status).toBe('selected');
    expect(simulation.mode).toBe('auto');
    expect(simulation.strategy).toBe('balanced');
    expect(simulation.decision).not.toBeNull();

    // The very same function over the very same inputs: the simulator's decision is the
    // router's decision, byte for byte.
    const direct = routeTask({
      taskId: 'routing-simulation',
      resolution: resolveRoutingPolicy({
        ...autoPolicy,
        task: { strategy: 'balanced' },
      }),
      classification: classifyTaskByRules({ task: 'rename an internal helper' }),
      candidates: registry.map((entry) => ({ backend: entry.backend, capabilities: entry })),
      now: 1_700_000_000_000,
    });
    expect(direct.status).toBe('selected');
    if (direct.status !== 'selected') throw new Error('the direct routing must select a backend');
    expect(simulation.decision).toEqual(direct.decision);
  });

  it('explains the choice — reasons, policy version and the candidate field', () => {
    const simulation = simulateRouting({
      taskId: 'routing-simulation',
      task: 'document the new endpoint',
      strategy: 'quality',
      policy: autoPolicy,
      registry,
      now: 1_700_000_000_000,
    });

    expect(simulation.routerVersion).toBe(1);
    expect(simulation.decision?.reasons.length ?? 0).toBeGreaterThanOrEqual(3);
    expect(simulation.decision?.version).toBe(1);
    // The candidate field is reported with the fact that made each backend (un)usable.
    expect(simulation.candidates.map((candidate) => candidate.backend)).toEqual([
      'claude',
      'codex',
      'opencode',
      'cursor',
      'pi',
      'junie',
      'copilot',
      'omp',
      'antigravity',
      'gemini',
      'kimi',
    ]);
    const opencode = simulation.candidates.find((candidate) => candidate.backend === 'opencode');
    expect(opencode?.available).toBe(false);
    expect(opencode?.hint).toContain('OpenCode');
  });

  it('reports a blocked field instead of inventing a winner', () => {
    const simulation = simulateRouting({
      taskId: 'routing-simulation',
      task: 'do the thing',
      strategy: 'balanced',
      policy: autoPolicy,
      registry: buildCapabilityRegistry([{ name: 'claude', available: false, hint: 'not installed' }]),
      now: 1_700_000_000_000,
    });

    expect(simulation.status).toBe('blocked');
    expect(simulation.decision?.choice).toBeNull();
    expect(simulation.decision?.blockedReason).toBe('NO_ELIGIBLE_AGENT');
  });

  it('keeps the pre-routing path when routing is disabled, and says why', () => {
    const simulation = simulateRouting({
      taskId: 'routing-simulation',
      task: 'do the thing',
      policy: { env: {} },
      registry,
      now: 1_700_000_000_000,
    });

    expect(simulation.status).toBe('passthrough');
    expect(simulation.mode).toBe('disabled');
    expect(simulation.decision).toBeNull();
    expect(simulation.reason).toContain('not enabled');
  });

  it('is deterministic — the same text and facts give the same answer', () => {
    const run = () =>
      simulateRouting({
        taskId: 'routing-simulation',
        task: 'fix the failing test',
        strategy: 'balanced',
        policy: autoPolicy,
        registry,
        now: 1_700_000_000_000,
      });
    expect(run()).toEqual(run());
  });

  it('reports a task\'s risk override as the classification it used', () => {
    const simulation = simulateRouting({
      taskId: 'routing-simulation',
      task: 'fix the failing test',
      strategy: 'balanced',
      metadata: { riskOverride: 'low' },
      policy: autoPolicy,
      registry,
      now: 1_700_000_000_000,
    });

    expect(simulation.classification.riskClass).toBe('low');
    expect(simulation.decision?.riskClass).toBe('low');
  });

  it('stands down for a workflow step that named its own backend', () => {
    const simulation = simulateRouting({
      taskId: 'routing-simulation',
      task: 'do the thing',
      strategy: 'balanced',
      workflow: { runner: 'codex' },
      policy: autoPolicy,
      registry,
      now: 1_700_000_000_000,
    });

    expect(simulation.status).toBe('selected');
    expect(simulation.decision?.choice?.backend).toBe('codex');
    expect(simulation.decision?.workflowOverride).toEqual({ runner: 'codex' });
  });
});
