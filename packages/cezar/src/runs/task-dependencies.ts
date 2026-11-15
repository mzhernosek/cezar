import type { RunRecord } from './store.ts';

/**
 * TASK-104 — dependency/eligibility checks for the automatic queue.
 *
 * A task declares its predecessors as run ids in `taskMetadata.dependencies`
 * (TASK-101). These functions are the pure half of the enforcement; the engine
 * half lives in `RunManager`: the queue gate in `pump()` refuses to admit a task
 * whose predecessors have not settled, `startRun()` rejects a dependency cycle,
 * and a cancel cascades the terminal transition to the tasks still waiting.
 *
 * Dependencies are project-local by construction: they resolve against the one
 * store that owns the declaring run, and nothing else has to change for a task
 * without `taskMetadata` — the legacy quick-task path never enters this code.
 */

/** The record surface the checks read; everything else stays out of the walk. */
export type TaskDependencyNode = Pick<RunRecord, 'id' | 'status' | 'title' | 'taskMetadata'>;

/** The dependency ids a task declared; absent/empty means no gate at all. */
export function taskDependencyIds(run: Pick<RunRecord, 'taskMetadata'>): string[] {
  return run.taskMetadata?.dependencies ?? [];
}

/**
 * Why this task may not start yet, or undefined when every declared predecessor
 * is settled. `done` is the only predecessor success — a park at `review` is
 * still one human decision away, and a `failed` predecessor keeps the task
 * queued so a retry (which keeps the same run) can still reach `done` and wake it.
 */
export function taskDependencyBlocker(
  run: TaskDependencyNode,
  byId: ReadonlyMap<string, TaskDependencyNode>,
): string | undefined {
  for (const id of taskDependencyIds(run)) {
    const dep = byId.get(id);
    if (!dep) return `dependency "${id}" not found`;
    if (dep.status !== 'done') return `waiting for dependency "${dep.title}" (${dep.status})`;
  }
  return undefined;
}

/**
 * The first dependency cycle a depth-first walk meets, as the ids along it
 * (`[a, b, a]`), or undefined. `roots` restricts the walk to what is reachable
 * from those ids — `startRun` walks only from the run it is admitting, so a
 * cycle among records this one never references cannot reject it.
 */
export function taskDependencyCycle(
  runs: readonly TaskDependencyNode[],
  roots?: readonly string[],
): string[] | undefined {
  const depsOf = new Map<string, string[]>();
  for (const run of runs) if (!depsOf.has(run.id)) depsOf.set(run.id, taskDependencyIds(run));
  // An unknown id ends a walk: its record is gone or not created yet, so no cycle
  // can close through it. Iterative DFS on purpose — a hand-crafted chain can be
  // as long as runs.json, and this runs on the creation path of every task.
  const OPEN = 1;
  const CLOSED = 2;
  const state = new Map<string, number>();
  const path: string[] = [];
  const walk = (root: string): string[] | undefined => {
    if (state.get(root) === CLOSED) return undefined;
    const frames: Array<{ deps: readonly string[]; next: number }> = [];
    state.set(root, OPEN);
    path.push(root);
    frames.push({ deps: depsOf.get(root) ?? [], next: 0 });
    while (frames.length > 0) {
      const frame = frames[frames.length - 1]!;
      if (frame.next >= frame.deps.length) {
        frames.pop();
        state.set(path[path.length - 1]!, CLOSED);
        path.pop();
        continue;
      }
      const dep = frame.deps[frame.next++]!;
      const seen = state.get(dep);
      if (seen === OPEN) return [...path.slice(path.indexOf(dep)), dep];
      if (seen === CLOSED) continue;
      const deps = depsOf.get(dep);
      if (!deps) continue;
      state.set(dep, OPEN);
      path.push(dep);
      frames.push({ deps, next: 0 });
    }
    return undefined;
  };
  for (const root of roots ?? depsOf.keys()) {
    const found = walk(root);
    if (found) return found;
  }
  return undefined;
}

/**
 * Rejected before the run could enter the queue — the record is already gone.
 * `POST /runs` maps this to 409; CLI callers surface the message directly.
 */
export class TaskDependencyCycleError extends Error {
  constructor(readonly cycle: string[]) {
    super(`dependency cycle rejected: ${cycle.join(' -> ')}`);
    this.name = 'TaskDependencyCycleError';
  }
}

/** Queued tasks that declare `dependencyId` directly — the cancel cascade's frontier. */
export function queuedTaskDependents(runs: readonly TaskDependencyNode[], dependencyId: string): string[] {
  return runs
    .filter((run) => run.status === 'queued' && taskDependencyIds(run).includes(dependencyId))
    .map((run) => run.id);
}
