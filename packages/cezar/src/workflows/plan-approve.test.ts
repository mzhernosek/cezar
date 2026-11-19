import { execFileSync } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { randomUUID } from 'node:crypto';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { MAX_CHILDREN_IN_FLIGHT } from '../dispatch/engine.ts';
import { childrenFromPlanChain, planIdFor } from '../planner-decompose.ts';
import { RunStore } from '../runs/store.ts';
import { WorkspaceSemaphore } from '../workspace/semaphore.ts';
import { RunManager } from './run.ts';
import type { WorkflowDef } from './types.ts';

/**
 * TASK-106 — planChain decomposition requires approve; re-approve does not duplicate
 * dispatch; the existing in-flight child cap still refuses anything past it.
 */

const GIT_ID = ['-c', 'user.name=test', '-c', 'user.email=test@local'];
const SINGLE: WorkflowDef = {
  name: '(planned)',
  source: 'built-in',
  steps: [{ id: 'task', name: 'Task', prompt: '{{task}}' }],
};

describe('RunManager.approveDecomposedPlan (TASK-106)', () => {
  let repoRoot: string;
  let store: RunStore;
  let manager: RunManager;
  const saved: Record<string, string | undefined> = {};

  beforeEach(() => {
    for (const key of ['CEZ_DRY_RUN', 'CEZ_DISPATCH']) saved[key] = process.env[key];
    process.env.CEZ_DRY_RUN = '1';
    process.env.CEZ_DISPATCH = '1';
    repoRoot = mkdtempSync(join(tmpdir(), 'cez-plan-approve-'));
    execFileSync('git', ['init', '-q', '-b', 'main'], { cwd: repoRoot });
    execFileSync('git', [...GIT_ID, 'commit', '--allow-empty', '-q', '-m', 'base'], { cwd: repoRoot });
    store = RunStore.open(join(repoRoot, '.ai/cezar'), { keepLive: true });
    // Cap parallel at 0 so approved children stay queued (still count as in-flight).
    manager = new RunManager(store, repoRoot, {
      semaphore: new WorkspaceSemaphore({ initial: { maxParallel: 0, memoryLimitMb: null } }),
    });
  });

  afterEach(() => {
    for (const run of store.listRuns()) {
      if (!['done', 'failed', 'cancelled', 'review'].includes(run.status)) manager.cancel(run.id);
    }
    manager.dispose();
    store.flush();
    for (const [key, value] of Object.entries(saved)) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
    rmSync(repoRoot, { recursive: true, force: true });
  });

  function parentRun() {
    return manager.startRun(SINGLE, { task: 'split this work', dispatchIntent: {} });
  }

  function proposal(count: number) {
    const children = Array.from({ length: count }, (_, i) => ({
      id: `c${i + 1}`,
      title: `Child ${i + 1}`,
      objective: `do part ${i + 1}`,
      dependsOn: i === 0 ? [] : [`c${i}`],
    }));
    return { planId: planIdFor(children), children };
  }

  it('does not dispatch from planChain alone — approve is required', () => {
    const fromPlan = childrenFromPlanChain(
      {
        steps: [{ id: 'a', name: 'A', prompt: '{{task}}' }],
        rationale: 'r',
        fallback: false,
      },
      'task',
    );
    expect(fromPlan.length).toBe(1);
    expect(store.listRuns()).toEqual([]);
  });

  it('approve dispatches children; a second confirm reuses the same run ids', () => {
    const parent = parentRun();
    const { planId, children } = proposal(2);
    const key = randomUUID();
    const first = manager.approveDecomposedPlan(parent.id, { planId, children, idempotencyKey: key });
    if ('refused' in first) throw new Error(first.refused);
    expect(first.children).toHaveLength(2);
    expect(first.capped).toBe(false);
    const ids = first.children.map((c) => c.runId);

    const second = manager.approveDecomposedPlan(parent.id, {
      planId,
      children,
      idempotencyKey: key,
    });
    if ('refused' in second) throw new Error(second.refused);
    expect(second.children.map((c) => c.runId)).toEqual(ids);
    expect(store.listRuns().filter((r) => r.dispatch?.parentRunId === parent.id)).toHaveLength(2);

    // A new idempotency key for the same planId still must not duplicate.
    const third = manager.approveDecomposedPlan(parent.id, {
      planId,
      children,
      idempotencyKey: randomUUID(),
    });
    if ('refused' in third) throw new Error(third.refused);
    expect(third.children.map((c) => c.runId)).toEqual(ids);
    expect(store.listRuns().filter((r) => r.dispatch?.parentRunId === parent.id)).toHaveLength(2);
  });

  it('respects the in-flight child cap and sets capped without inventing a parallel path', () => {
    const parent = parentRun();
    const { planId, children } = proposal(MAX_CHILDREN_IN_FLIGHT + 2);
    const first = manager.approveDecomposedPlan(parent.id, {
      planId,
      children,
      idempotencyKey: randomUUID(),
    });
    if ('refused' in first) throw new Error(first.refused);
    expect(first.children.length).toBe(MAX_CHILDREN_IN_FLIGHT);
    expect(first.capped).toBe(true);
    expect(store.listRuns().filter((r) => r.dispatch?.parentRunId === parent.id)).toHaveLength(
      MAX_CHILDREN_IN_FLIGHT,
    );

    // Re-approve does not create duplicates for the already-dispatched set.
    const again = manager.approveDecomposedPlan(parent.id, {
      planId,
      children,
      idempotencyKey: randomUUID(),
    });
    if ('refused' in again) throw new Error(again.refused);
    expect(again.children.map((c) => c.runId)).toEqual(first.children.map((c) => c.runId));
    expect(again.capped).toBe(true);
    expect(store.listRuns().filter((r) => r.dispatch?.parentRunId === parent.id)).toHaveLength(
      MAX_CHILDREN_IN_FLIGHT,
    );
  });

  it('wires sibling dependencies onto child taskMetadata', () => {
    const parent = parentRun();
    const { planId, children } = proposal(2);
    const outcome = manager.approveDecomposedPlan(parent.id, {
      planId,
      children,
      idempotencyKey: randomUUID(),
    });
    if ('refused' in outcome) throw new Error(outcome.refused);
    const second = store.getRun(outcome.children[1]!.runId);
    expect(second?.taskMetadata?.dependencies).toEqual([outcome.children[0]!.runId]);
  });

  it('refuses a mismatched planId and a dependency cycle', () => {
    const parent = parentRun();
    const { children } = proposal(1);
    expect(
      manager.approveDecomposedPlan(parent.id, {
        planId: 'not-the-hash',
        children,
        idempotencyKey: randomUUID(),
      }),
    ).toMatchObject({ refused: expect.stringMatching(/planId/) });

    const cyclic = [
      { id: 'a', title: 'A', objective: 'a', dependsOn: ['b'] },
      { id: 'b', title: 'B', objective: 'b', dependsOn: ['a'] },
    ];
    expect(
      manager.approveDecomposedPlan(parent.id, {
        planId: planIdFor(cyclic),
        children: cyclic,
        idempotencyKey: randomUUID(),
      }),
    ).toMatchObject({ refused: expect.stringMatching(/cycle/i) });
  });
});
