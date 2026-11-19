import { describe, expect, it } from 'vitest';
import {
  childrenFromPlanChain,
  planIdFor,
  proposedChildrenIssue,
  topoSortProposed,
} from './planner-decompose.ts';
import type { PlanResult } from './planner.ts';

const plan = (steps: PlanResult['steps'], extra: Partial<PlanResult> = {}): PlanResult => ({
  steps,
  rationale: 'test',
  fallback: false,
  ...extra,
});

describe('planner-decompose (TASK-106)', () => {
  it('maps planChain agent steps to children with sequential dependsOn and skill scope', () => {
    const children = childrenFromPlanChain(
      plan([
        { id: 'spec', name: 'Write spec', skill: 'spec-writing', prompt: 'Spec {{task}}' },
        { id: 'impl', name: 'Implement', prompt: 'Code {{task}}' },
        { id: 'check', name: 'Test', command: 'npm test' },
      ]),
      'fix the login bug',
    );
    expect(children).toEqual([
      {
        id: 'spec',
        title: 'Write spec',
        objective: 'Spec fix the login bug',
        scope: 'skill:spec-writing',
        dependsOn: [],
      },
      {
        id: 'impl',
        title: 'Implement',
        objective: expect.stringContaining('Code fix the login bug'),
        dependsOn: ['spec'],
      },
    ]);
    expect(children[1]?.objective).toContain('Verify with: npm test');
  });

  it('falls back to a single child when the plan has only check steps', () => {
    const children = childrenFromPlanChain(
      plan([{ id: 'check', name: 'Test', command: 'npm test' }], { fallback: true }),
      'do it',
    );
    expect(children).toEqual([{ id: 'task', title: 'Do the task', objective: 'do it', dependsOn: [] }]);
  });

  it('planId is stable for the same children and changes when a child changes', () => {
    const a = childrenFromPlanChain(
      plan([{ id: 'a', name: 'A', prompt: '{{task}}' }]),
      't',
    );
    const b = childrenFromPlanChain(
      plan([{ id: 'a', name: 'A', prompt: '{{task}}' }]),
      't',
    );
    const c = childrenFromPlanChain(
      plan([{ id: 'a', name: 'A', prompt: 'other {{task}}' }]),
      't',
    );
    expect(planIdFor(a)).toBe(planIdFor(b));
    expect(planIdFor(a)).not.toBe(planIdFor(c));
  });

  it('rejects cycles and unknown dependencies', () => {
    expect(
      proposedChildrenIssue([
        { id: 'a', title: 'A', objective: 'a', dependsOn: ['b'] },
        { id: 'b', title: 'B', objective: 'b', dependsOn: ['a'] },
      ]),
    ).toMatch(/cycle/i);
    expect(
      proposedChildrenIssue([{ id: 'a', title: 'A', objective: 'a', dependsOn: ['missing'] }]),
    ).toMatch(/unknown/);
  });

  it('topo-sorts independent children before dependents', () => {
    const sorted = topoSortProposed([
      { id: 'b', title: 'B', objective: 'b', dependsOn: ['a'] },
      { id: 'a', title: 'A', objective: 'a', dependsOn: [] },
      { id: 'c', title: 'C', objective: 'c', dependsOn: ['a'] },
    ]);
    expect('cycle' in sorted).toBe(false);
    if ('cycle' in sorted) return;
    expect(sorted.map((c) => c.id)).toEqual(['a', 'b', 'c']);
  });
});
