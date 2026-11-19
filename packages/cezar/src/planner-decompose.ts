/**
 * TASK-106 / FR-103 — turn a `planChain` result into proposed child tasks (pure).
 *
 * The planner itself never dispatches: approve (`RunManager.approveDecomposedPlan`) is the only
 * path that creates children, and it reuses the existing `dispatch()` cap and worktree fork.
 */
import { createHash } from 'node:crypto';
import type { ProposedChild } from '@open-mercato/cezar-contract';
import type { PlanResult } from './planner.ts';
import type { WorkflowStepDef } from './workflows/types.ts';

/** Map planChain agent steps to proposed children. Check steps become success criteria on the
 *  preceding agent child (they are verification, not parallel work). Sequential `dependsOn` by
 *  default — the user may edit before approve. */
export function childrenFromPlanChain(plan: PlanResult, task: string): ProposedChild[] {
  const children: ProposedChild[] = [];
  let lastAgentId: string | undefined;
  for (const step of plan.steps) {
    if (isCheckStep(step)) {
      const prev = children[children.length - 1];
      if (prev && step.command) {
        const line = `Verify with: ${step.command}`;
        prev.objective = prev.objective.includes(line) ? prev.objective : `${prev.objective}\n\n${line}`;
      }
      continue;
    }
    const id = step.id || `child-${children.length + 1}`;
    const title = (step.name ?? id).slice(0, 120);
    const prompt = (step.prompt ?? '{{task}}').replaceAll('{{task}}', task);
    const child: ProposedChild = {
      id,
      title,
      objective: prompt.slice(0, 4000),
      dependsOn: lastAgentId ? [lastAgentId] : [],
      ...(step.skill ? { scope: `skill:${step.skill}` } : {}),
    };
    children.push(child);
    lastAgentId = id;
  }
  if (children.length === 0) {
    return [
      {
        id: 'task',
        title: 'Do the task',
        objective: task.slice(0, 4000),
        dependsOn: [],
      },
    ];
  }
  return children;
}

/** Stable proposal id — approve must send the same hash for the children it was shown. */
export function planIdFor(children: readonly ProposedChild[]): string {
  const canonical = children.map((c) => ({
    id: c.id,
    title: c.title,
    objective: c.objective,
    ...(c.scope ? { scope: c.scope } : {}),
    dependsOn: [...(c.dependsOn ?? [])],
  }));
  return createHash('sha256').update(JSON.stringify(canonical)).digest('hex').slice(0, 24);
}

/** Reject unknown deps and cycles before any dispatch runs. */
export function proposedChildrenIssue(children: readonly ProposedChild[]): string | null {
  const ids = new Set(children.map((c) => c.id));
  if (ids.size !== children.length) return 'proposed children must have unique ids';
  for (const child of children) {
    for (const dep of child.dependsOn ?? []) {
      if (!ids.has(dep)) return `child "${child.id}" depends on unknown "${dep}"`;
      if (dep === child.id) return `child "${child.id}" depends on itself`;
    }
  }
  const sorted = topoSortProposed(children);
  if ('cycle' in sorted) return sorted.cycle;
  return null;
}

/** Kahn topo-sort. Cycle → `{ cycle }` with a stable message. */
export function topoSortProposed(
  children: readonly ProposedChild[],
): ProposedChild[] | { cycle: string } {
  const byId = new Map(children.map((c) => [c.id, c]));
  const remaining = new Map<string, Set<string>>();
  for (const child of children) {
    remaining.set(child.id, new Set(child.dependsOn ?? []));
  }
  const ready = [...remaining.entries()]
    .filter(([, deps]) => deps.size === 0)
    .map(([id]) => id)
    .sort();
  const out: ProposedChild[] = [];
  while (ready.length) {
    const id = ready.shift()!;
    const child = byId.get(id);
    if (child) out.push(child);
    for (const [otherId, deps] of remaining) {
      if (!deps.delete(id)) continue;
      if (deps.size === 0) {
        ready.push(otherId);
        ready.sort();
      }
    }
    remaining.delete(id);
  }
  if (remaining.size > 0) {
    return { cycle: `dependency cycle among: ${[...remaining.keys()].sort().join(', ')}` };
  }
  return out;
}

function isCheckStep(step: WorkflowStepDef): boolean {
  return Boolean(step.command) && !step.prompt && !step.skill;
}
