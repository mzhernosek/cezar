import { describe, expect, it } from 'vitest';
import {
  queuedTaskDependents,
  taskDependencyBlocker,
  taskDependencyCycle,
  taskDependencyIds,
  TaskDependencyCycleError,
  type TaskDependencyNode,
} from './task-dependencies.ts';

/** TASK-104 — the pure half of the queue's dependency/eligibility checks. */

const node = (id: string, status: TaskDependencyNode['status'] = 'queued', dependencies?: string[]): TaskDependencyNode => ({
  id,
  title: `task ${id}`,
  status,
  ...(dependencies ? { taskMetadata: { schemaVersion: 1 as const, dependencies } } : {}),
});

describe('taskDependencyIds', () => {
  it('answers an empty list for a task without metadata', () => {
    expect(taskDependencyIds({})).toEqual([]);
    expect(taskDependencyIds({ taskMetadata: undefined })).toEqual([]);
    expect(taskDependencyIds({ taskMetadata: { schemaVersion: 1 } })).toEqual([]);
  });

  it('answers the declared ids in order', () => {
    expect(taskDependencyIds(node('a', 'queued', ['b', 'c']))).toEqual(['b', 'c']);
  });
});

describe('taskDependencyBlocker', () => {
  it('passes a task with no declared dependencies', () => {
    expect(taskDependencyBlocker(node('a'), new Map([['b', node('b', 'queued')]]))).toBeUndefined();
  });

  it('blocks on a missing predecessor record', () => {
    expect(taskDependencyBlocker(node('a', 'queued', ['ghost']), new Map())).toMatch(/not found/);
  });

  it('blocks until every predecessor has settled, passes on `done`', () => {
    const byId = new Map([
      ['done-run', node('done-run', 'done')],
      ['running-run', node('running-run', 'running')],
      ['failed-run', node('failed-run', 'failed')],
      ['review-run', node('review-run', 'review')],
    ]);
    expect(taskDependencyBlocker(node('a', 'queued', ['done-run']), byId)).toBeUndefined();
    expect(taskDependencyBlocker(node('a', 'queued', ['done-run', 'running-run']), byId)).toMatch(/running-run/);
    expect(taskDependencyBlocker(node('a', 'queued', ['failed-run']), byId)).toMatch(/failed-run/);
    // A park at review is still one human decision away — not predecessor success.
    expect(taskDependencyBlocker(node('a', 'queued', ['review-run']), byId)).toMatch(/review-run/);
  });
});

describe('taskDependencyCycle', () => {
  it('finds a two-node cycle as the closed path', () => {
    expect(taskDependencyCycle([node('a', 'queued', ['b']), node('b', 'queued', ['a'])])).toEqual(['a', 'b', 'a']);
  });

  it('finds a self-dependency and a longer cycle', () => {
    expect(taskDependencyCycle([node('a', 'queued', ['a'])])).toEqual(['a', 'a']);
    expect(taskDependencyCycle([node('a', 'queued', ['b']), node('b', 'queued', ['c']), node('c', 'queued', ['a'])])).toEqual([
      'a',
      'b',
      'c',
      'a',
    ]);
  });

  it('walks only from the given roots, so an unrelated cycle never rejects a fresh task', () => {
    const runs = [node('x', 'queued', ['y']), node('y', 'queued', ['x']), node('fresh', 'queued', ['x'])];
    expect(taskDependencyCycle(runs, ['fresh'])).toEqual(['x', 'y', 'x']);
    const unrelated = [node('x', 'queued', ['y']), node('y', 'queued', ['x']), node('fresh', 'queued', ['done-run'])];
    expect(taskDependencyCycle(unrelated, ['fresh'])).toBeUndefined();
  });

  it('treats an unknown predecessor as a walk end, not a cycle', () => {
    expect(taskDependencyCycle([node('a', 'queued', ['ghost'])])).toBeUndefined();
  });

  it('survives a hand-crafted chain longer than the stack, iteratively', () => {
    const length = 20_000;
    const runs: TaskDependencyNode[] = [];
    for (let i = 0; i < length; i++) runs.push(node(`n${i}`, 'queued', i + 1 < length ? [`n${i + 1}`] : undefined));
    expect(taskDependencyCycle(runs)).toBeUndefined();
    runs[length - 1] = node(`n${length - 1}`, 'queued', ['n0']);
    expect(taskDependencyCycle(runs, ['n0'])?.[0]).toBe('n0');
  });
});

describe('TaskDependencyCycleError', () => {
  it('carries the cycle in the message for the caller to show', () => {
    const error = new TaskDependencyCycleError(['a', 'b', 'a']);
    expect(error.name).toBe('TaskDependencyCycleError');
    expect(error.message).toContain('a -> b -> a');
  });
});

describe('queuedTaskDependents', () => {
  it('answers only queued tasks that declare the run directly', () => {
    const runs = [
      node('a', 'queued', ['dep']),
      node('b', 'done', ['dep']),
      node('c', 'running', ['dep']),
      node('d', 'queued'),
    ];
    expect(queuedTaskDependents(runs, 'dep')).toEqual(['a']);
  });
});
