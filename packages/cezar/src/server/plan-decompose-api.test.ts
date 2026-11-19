import { randomUUID } from 'node:crypto';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { Hono } from 'hono';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { planIdFor } from '../planner-decompose.ts';
import { RunStore } from '../runs/store.ts';
import type { RunManager } from '../workflows/run.ts';
import { createApp } from './server.ts';
import { apiRequest } from './loopback-request.testkit.ts';
import { connectedProviderAuth } from './provider-auth.testkit.ts';

/**
 * TASK-106 route wiring: decompose never dispatches; approve is gated like dispatch and
 * forwards the validated body to `approveDecomposedPlan`.
 */
describe('plan decompose / approve routes (TASK-106)', () => {
  let repoRoot: string;
  let store: RunStore;
  let app: Hono;
  let approveCalls: unknown[];
  let approveOutcome: { planId: string; children: { id: string; runId: string }[]; capped: boolean } | { refused: string };
  const savedFlag = process.env.CEZ_DISPATCH;

  beforeEach(() => {
    repoRoot = mkdtempSync(join(tmpdir(), 'cez-plan-api-'));
    store = RunStore.open(join(repoRoot, '.ai/cezar'));
    approveCalls = [];
    approveOutcome = {
      planId: 'abc',
      children: [{ id: 'c1', runId: 'run-1' }],
      capped: false,
    };
    process.env.CEZ_DISPATCH = '1';
    process.env.CEZ_DRY_RUN = '1';
    const manager = {
      approveDecomposedPlan: (runId: string, body: unknown) => {
        approveCalls.push({ runId, body });
        return approveOutcome;
      },
    } as unknown as RunManager;
    app = createApp({
      repoRoot,
      store,
      manager,
      version: '0.0.0-test',
      providerAuth: connectedProviderAuth(),
    });
  });

  afterEach(() => {
    if (savedFlag === undefined) delete process.env.CEZ_DISPATCH;
    else process.env.CEZ_DISPATCH = savedFlag;
    store.flush();
    rmSync(repoRoot, { recursive: true, force: true });
  });

  const json = (body: unknown) => ({
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(body),
  });

  it('POST /plan/decompose returns children + planId without creating runs', async () => {
    const res = await apiRequest(app, '/api/v1/plan/decompose', json({ task: 'fix login' }));
    expect(res.status).toBe(200);
    const body = (await res.json()) as {
      planId: string;
      children: { id: string; title: string; objective: string; dependsOn: string[] }[];
      steps: unknown[];
      fallback: boolean;
    };
    expect(body.planId).toBe(planIdFor(body.children));
    expect(body.children.length).toBeGreaterThan(0);
    expect(store.listRuns()).toEqual([]);
  });

  it('POST /runs/:id/plan/approve forwards the body and answers 201', async () => {
    const children = [{ id: 'c1', title: 'One', objective: 'do one', dependsOn: [] }];
    const body = { planId: planIdFor(children), children, idempotencyKey: randomUUID() };
    const res = await apiRequest(app, '/api/v1/runs/parent-1/plan/approve', json(body));
    expect(res.status).toBe(201);
    expect(await res.json()).toEqual(approveOutcome);
    expect(approveCalls).toEqual([{ runId: 'parent-1', body }]);
  });

  it('answers 409 on approve while CEZ_DISPATCH=0', async () => {
    process.env.CEZ_DISPATCH = '0';
    app = createApp({
      repoRoot,
      store,
      manager: {} as RunManager,
      version: '0.0.0-test',
      providerAuth: connectedProviderAuth(),
    });
    const children = [{ id: 'c1', title: 'One', objective: 'do one', dependsOn: [] }];
    const res = await apiRequest(
      app,
      '/api/v1/runs/p/plan/approve',
      json({ planId: planIdFor(children), children, idempotencyKey: randomUUID() }),
    );
    expect(res.status).toBe(409);
    expect(((await res.json()) as { error: string }).error).toMatch(/CEZ_DISPATCH=0/);
    expect(approveCalls).toEqual([]);
  });
});
