import { execFileSync } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { RunStore } from '../runs/store.ts';
import { TaskDependencyCycleError } from '../runs/task-dependencies.ts';
import { WorkspaceSemaphore, type WorkspaceResourceLimits } from '../workspace/semaphore.ts';
import { RunManager } from './run.ts';
import type { WorkflowDef } from './types.ts';

/**
 * TASK-104 — dependency/eligibility in the automatic queue (the engine half of
 * `runs/task-dependencies.ts`): a task that declares predecessors stays queued
 * until each has settled `done`; a cancel is terminal and cascades to what still
 * waits; a cycle is rejected before the task enters the queue; a restart re-adopts
 * the same runs without duplicating them.
 *
 * Same harness as `run-next.test.ts`: the cap is held at 0 while the queue is
 * arranged, so nothing starts behind the test's back.
 */

const GIT_ID = ['-c', 'user.name=test', '-c', 'user.email=test@local'];
const settled = ['done', 'failed', 'cancelled', 'review'];

const HOLD: WorkflowDef = {
  name: 'hold',
  source: 'built-in',
  steps: [{ id: 'hold', command: 'node -e "setTimeout(()=>{},1200)"' }],
};
const QUICK: WorkflowDef = {
  name: 'quick',
  source: 'built-in',
  steps: [{ id: 'quick', command: 'node -e "process.exit(0)"' }],
};

const deps = (...ids: string[]) => ({ schemaVersion: 1 as const, dependencies: ids });

function fixtureRepo(roots: string[]): string {
  const root = mkdtempSync(join(tmpdir(), 'cez-task-deps-'));
  roots.push(root);
  execFileSync('git', ['init', '-q', '-b', 'main'], { cwd: root });
  execFileSync('git', [...GIT_ID, 'commit', '--allow-empty', '-q', '-m', 'base'], { cwd: root });
  return root;
}

async function waitFor(predicate: () => boolean, what: string, ms = 15_000): Promise<void> {
  const deadline = Date.now() + ms;
  while (Date.now() < deadline) {
    if (predicate()) return;
    await new Promise((resolve) => setTimeout(resolve, 25));
  }
  throw new Error(`timed out waiting for ${what}`);
}

/** A semaphore whose cap the test turns up with `open()`. */
function gatedSemaphore(): { semaphore: WorkspaceSemaphore; open: (cap: number) => Promise<void> } {
  let limits: WorkspaceResourceLimits = { maxParallel: 0, memoryLimitMb: null };
  const semaphore = new WorkspaceSemaphore({ initial: limits, load: async () => limits });
  return {
    semaphore,
    open: async (cap) => {
      limits = { ...limits, maxParallel: cap };
      await semaphore.refresh();
    },
  };
}

describe('RunManager — task dependencies in the automatic queue (TASK-104)', () => {
  const roots: string[] = [];
  const managers: RunManager[] = [];
  const stores: RunStore[] = [];
  let savedDryRun: string | undefined;

  function project(semaphore: WorkspaceSemaphore, root = fixtureRepo(roots)) {
    const store = RunStore.open(join(root, '.ai/cezar'), { keepLive: true });
    const manager = new RunManager(store, root, { semaphore });
    stores.push(store);
    managers.push(manager);
    return { store, manager, root };
  }

  beforeEach(() => {
    savedDryRun = process.env.CEZ_DRY_RUN;
    process.env.CEZ_DRY_RUN = '1';
  });

  afterEach(async () => {
    for (const [index, store] of stores.entries()) {
      for (const run of store.listRuns()) {
        if (!settled.includes(run.status)) managers[index]?.cancel(run.id);
      }
      await waitFor(() => store.listRuns().every((r) => settled.includes(r.status)), 'runs to settle').catch(
        () => undefined,
      );
      store.flush();
    }
    for (const manager of managers.splice(0)) manager.dispose();
    stores.length = 0;
    for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
    if (savedDryRun === undefined) delete process.env.CEZ_DRY_RUN;
    else process.env.CEZ_DRY_RUN = savedDryRun;
  });

  it('holds a task with an unsettled dependency out of a free slot, and the completion wakes it', async () => {
    const gate = gatedSemaphore();
    const { store, manager } = project(gate.semaphore);
    const dependency = manager.startRun(HOLD, { task: 'dependency' });
    const waiter = manager.startRun(QUICK, { task: 'waiter', taskMetadata: deps(dependency.id) });

    await gate.open(2);
    await waitFor(() => store.getRun(dependency.id)?.status === 'running', 'the dependency to start');
    // A slot is free (cap 2, one busy) — only the dependency gate keeps the waiter queued.
    expect(store.getRun(waiter.id)?.status).toBe('queued');
    // Repeated sweeps neither start it early nor duplicate it: retrying the sweep keeps one run.
    expect(store.listRuns().filter((run) => run.id === waiter.id)).toHaveLength(1);

    await waitFor(() => store.getRun(dependency.id)?.status === 'done', 'the dependency to settle');
    await waitFor(() => store.getRun(waiter.id)?.status === 'done', 'the waiter to be woken and finish');
  });

  it('cancelling a dependency gives the queued dependents the terminal transition', () => {
    const { store, manager } = project(gatedSemaphore().semaphore);
    const dependency = manager.startRun(QUICK, { task: 'dependency' });
    const waiter = manager.startRun(QUICK, { task: 'waiter', taskMetadata: deps(dependency.id) });
    const second = manager.startRun(QUICK, { task: 'second', taskMetadata: deps(waiter.id) });

    expect(manager.cancel(dependency.id)).toBe(true);
    expect(store.getRun(waiter.id)?.status).toBe('cancelled');
    expect(store.getRun(second.id)?.status).toBe('cancelled');
    const reasons = store
      .readEvents(waiter.id)
      .filter((event) => (event as { message?: string }).message?.includes('dependency') ?? false);
    expect(reasons.length).toBeGreaterThan(0);
  });

  it('rejects a dependency cycle at the manager boundary and leaves no record behind', () => {
    const { store, manager } = project(gatedSemaphore().semaphore);
    const scheduledId = 'task-b-predetermined';
    const first = manager.startRun(QUICK, { task: 'a', taskMetadata: deps(scheduledId) });
    expect(store.getRun(scheduledId)).toBeUndefined(); // a dangling id is a blocker, not a cycle

    expect(() =>
      manager.startRun(QUICK, {
        task: 'b',
        taskMetadata: deps(first.id),
        scheduledLaunch: {
          id: scheduledId,
          provenance: {
            automationId: 'automation',
            automationRevision: 1,
            receiptId: 'receipt',
            trigger: 'schedule' as const,
            occurrenceAt: new Date().toISOString(),
          },
          binding: {
            revision: '1',
            runner: 'claude' as const,
            accounts: [{ runner: 'claude' as const, id: 'default', path: '/tmp/claude' }],
          },
        },
      }),
    ).toThrow(TaskDependencyCycleError);
    // The rejected task left nothing behind; the first task still waits on the id it named.
    expect(store.getRun(scheduledId)).toBeUndefined();
    expect(store.getRun(first.id)?.status).toBe('queued');
  });

  it('a restart re-adopts the same runs — one record each, gate still applied', async () => {
    const gate = gatedSemaphore();
    const { store, manager, root } = project(gate.semaphore);
    const dependency = manager.startRun(QUICK, { task: 'dependency' });
    const waiter = manager.startRun(QUICK, { task: 'waiter', taskMetadata: deps(dependency.id) });
    manager.dispose();
    managers.pop();

    const restarted = new RunManager(store, root, { semaphore: gate.semaphore });
    managers.push(restarted);
    await restarted.recover();

    expect(store.listRuns().filter((run) => run.id === waiter.id)).toHaveLength(1);
    expect(store.getRun(waiter.id)?.status).toBe('queued');

    await gate.open(2);
    await waitFor(() => store.getRun(dependency.id)?.status === 'running', 'the restarted dependency to start');
    // The gate survived the restart: the waiter does not start beside its dependency.
    expect(store.getRun(waiter.id)?.status).toBe('queued');
    await waitFor(() => store.getRun(dependency.id)?.status === 'done', 'the restarted dependency to settle');
    await waitFor(() => store.getRun(waiter.id)?.status === 'done', 'the restarted waiter to run after it');
  });

  it('re-adopting a lost queued run (the retry path) keeps one run and the gate', async () => {
    const { store, manager } = project(gatedSemaphore().semaphore);
    const dependency = manager.startRun(QUICK, { task: 'dependency' });
    const waiter = manager.startRun(QUICK, { task: 'waiter', taskMetadata: deps(dependency.id) });
    // Simulate the worst lost shape the watchdog exists for: no queue entry and no job.
    const engine = manager as unknown as { queue: string[]; pendingJobs: Map<string, unknown> };
    const at = engine.queue.indexOf(waiter.id);
    if (at >= 0) engine.queue.splice(at, 1);
    engine.pendingJobs.delete(waiter.id);

    await manager.rescueStalledQueue();

    expect(engine.queue).toContain(waiter.id);
    expect(store.listRuns().filter((run) => run.id === waiter.id)).toHaveLength(1);
    expect(store.getRun(waiter.id)?.status).toBe('queued');
    expect(store.getRun(dependency.id)?.status).toBe('queued');
  });
});
