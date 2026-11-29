import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { RunStore } from '../runs/store.ts';
import { RunnerModelCatalog } from '../core/runner-model-catalog.ts';
import type { RunManager } from '../workflows/run.ts';
import { apiRequest } from './loopback-request.testkit.ts';
import { createApp } from './server.ts';

/**
 * ROUTE-205 — the simulator's HTTP surface.
 *
 * The acceptance has three parts, and each is checked here:
 *  - the endpoint VALIDATES the body (a malformed one is refused with `{error}`, never guessed at);
 *  - it explains the SAME decision the router makes (the record carries its version and reasons);
 *  - it starts NOTHING — no run, no agent, no git operation.
 *
 * The last one is checked the only honest way: the run manager is a stub that FAILS the test if
 * it is ever called, and the store is asked afterwards whether it holds a single run.
 */

describe('POST /api/v1/routing/simulate', () => {
  let root: string;
  let store: RunStore;
  let started: string[];
  let simulate: (body: unknown) => Promise<Response>;

  beforeEach(() => {
    root = mkdtempSync(join(tmpdir(), 'cez-routing-simulate-'));
    store = RunStore.open(join(root, '.ai/cezar'));
    started = [];
    const manager = {
      // A simulation must never reach the manager. If it does, the test fails loudly.
      startRun: () => {
        started.push('startRun');
        throw new Error('the simulator must not start a run');
      },
      isActive: () => false,
    } as unknown as RunManager;
    const app = createApp({
      repoRoot: root,
      store,
      manager,
      version: 'test',
      routingProviderRefusal: async () => null,
      modelCatalog: new RunnerModelCatalog({ adapters: { claude: { discover: async () => [{ id: 'claude-model', label: 'Claude model', description: '' }] } } }),
      routingDecide: async (_runner, input) => {
        expect(input.task).toBe('write documentation for the new endpoint');
        expect(input.candidates).toEqual([{ runner: 'claude', models: ['claude-model'], catalogSource: 'live', catalogStale: false }]);
        return { runner: 'claude', model: 'claude-model', riskClass: 'low', reason: 'Documentation task' };
      },
      // The availability facts the router filters on — injected, so the test never probes
      // the host's CLIs.
      backendProbes: async () => [
        { name: 'claude', available: true, version: '1.2.3' },
        { name: 'codex', available: false, hint: 'optional: install the Codex CLI' },
      ],
    });

    simulate = (body: unknown) =>
      apiRequest(app, '/api/v1/routing/simulate', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify(body),
      });
  });

  afterEach(() => {
    store.flush();
    rmSync(root, { recursive: true, force: true });
  });

  it('validates the body and refuses a malformed one', async () => {
    const empty = await simulate({});
    expect(empty.status).toBe(400);
    expect(await empty.json()).toEqual({ error: expect.stringContaining('task') });

    const badStrategy = await simulate({ task: 'do it', strategy: 'fastest' });
    expect(badStrategy.status).toBe(400);
    expect(await badStrategy.json()).toEqual({ error: expect.stringContaining('strategy') });

    const badRunner = await simulate({ task: 'do it', manualRunner: 'not-a-runner' });
    expect(badRunner.status).toBe(400);
  });

  it('explains the decision without starting anything', async () => {
    const response = await simulate({ task: 'write documentation for the new endpoint', strategy: 'balanced' });

    expect(response.status).toBe(200);
    const body = (await response.json()) as {
      status: string;
      mode: string;
      strategy: string;
      classification: { riskClass: string };
      decision: { version: number; reasons: string[]; choice: { backend: string; model?: string } | null } | null;
      candidates: Array<{ backend: string; available: boolean }>;
    };

    expect(body.status).toBe('selected');
    expect(body.mode).toBe('auto');
    expect(body.strategy).toBe('balanced');
    expect(body.classification.riskClass).toBe('low');
    expect(body.decision?.version).toBe(2);
    expect(body.decision?.reasons).toEqual(['Documentation task']);
    expect(body.decision?.choice?.backend).toBe('claude');
    expect(body.decision?.choice?.model).toBe('claude-model');
    // The unavailable backend is reported with the probe's own reason, not dropped.
    expect(body.candidates.find((candidate) => candidate.backend === 'codex')?.available).toBe(false);

    // Nothing ran: no run was created and the manager was never called.
    expect(store.listRuns()).toEqual([]);
    expect(started).toEqual([]);
  });

  it('keeps the pre-routing path when routing is disabled, and says why', async () => {
    const response = await simulate({ task: 'do the thing' });

    expect(response.status).toBe(200);
    const body = (await response.json()) as { status: string; mode: string; reason?: string; decision: unknown };
    expect(body.status).toBe('passthrough');
    expect(body.mode).toBe('disabled');
    expect(body.reason).toBeTruthy();
    expect(body.decision).toBeNull();
    expect(store.listRuns()).toEqual([]);
  });
});
