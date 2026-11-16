import type { RunRecord, TaskPhase } from '@open-mercato/cezar-api-client'
import { describe, expect, it } from 'vitest'

import {
  BACKLOG_VIEWS,
  BACKLOG_VIEW_LABELS,
  awaitsDecision,
  awaitsHuman,
  backlogViewCounts,
  backlogViewMessageKey,
  backlogViewOf,
  deliveryGateLabel,
  filterByBacklogViews,
  isInDelivery,
  taskAssignee,
  taskLabels,
  taskPriority,
  taskRisk,
} from './backlog-views'
import { automationIndex, filterTaskTable, NO_TASK_FILTERS, taskFacetCounts } from './task-filters'

let seq = 0
function run(over: Partial<RunRecord> = {}): RunRecord {
  seq += 1
  return {
    id: `r${seq}`,
    title: `Task ${seq}`,
    workflow: 'quick-task',
    task: `task ${seq}`,
    status: 'done',
    createdAt: '2026-11-15T00:00:00.000Z',
    tokensUsed: 0,
    archived: false,
    steps: [],
    ...over,
  }
}

describe('backlogViewOf — an ordinary run lands by its status', () => {
  it('puts the queue in Ready and a live task in Running', () => {
    expect(backlogViewOf(run({ status: 'queued' }))).toBe('ready')
    expect(backlogViewOf(run({ status: 'running' }))).toBe('running')
    expect(backlogViewOf(run({ status: 'review' }))).toBe('review')
  })

  it('keeps a paused, blocked or failed task in the Backlog', () => {
    expect(backlogViewOf(run({ status: 'waiting' }))).toBe('backlog')
    expect(backlogViewOf(run({ status: 'failed' }))).toBe('backlog')
    expect(backlogViewOf(run({ status: 'failed', autoResumeAt: '2026-11-15T01:00:00.000Z' }))).toBe('running')
  })

  it('leaves a finished or cancelled run in no view — history is not backlog work', () => {
    expect(backlogViewOf(run({ status: 'done' }))).toBeUndefined()
    expect(backlogViewOf(run({ status: 'cancelled' }))).toBeUndefined()
  })
})

describe('backlogViewOf — a delivery phase outranks the status', () => {
  it('reads the pipeline stage off the phase', () => {
    const cases: [TaskPhase, string | undefined][] = [
      ['draft', 'backlog'],
      ['ready', 'ready'],
      ['classified', 'ready'],
      ['queued', 'ready'],
      ['running', 'running'],
      ['verifying', 'running'],
      ['quota_wait', 'running'],
      ['review', 'review'],
      ['review_changes_requested', 'review'],
      ['pr_open', 'review'],
      ['merge_ready', 'review'],
      ['merge_blocked', 'review'],
      ['merged_dev', 'dev'],
      ['staging', 'release'],
      ['accepted', 'release'],
      ['released', 'release'],
      ['blocked', 'backlog'],
      ['needs_human', 'review'],
      ['failed', 'backlog'],
      ['cancelled', undefined],
    ]
    for (const [phase, expected] of cases) {
      // A `done` run whose phase says otherwise: the phase is the delivery truth.
      expect(backlogViewOf(run({ status: 'done', phase })), phase).toBe(expected)
    }
  })

  it('falls back to the status for a phase this cockpit does not know', () => {
    const unknown = { status: 'queued', phase: 'invented_later' } as unknown as RunRecord
    expect(backlogViewOf(unknown)).toBe('ready')
  })
})

describe('the delivery helpers', () => {
  it('knows which phases still move and which wait on a person', () => {
    expect(isInDelivery(run({ status: 'done', phase: 'pr_open' }))).toBe(true)
    expect(isInDelivery(run({ status: 'done', phase: 'released' }))).toBe(false)
    expect(isInDelivery(run({ status: 'done' }))).toBe(false)
    expect(awaitsHuman(run({ phase: 'pr_open' }))).toBe(true)
    expect(awaitsHuman(run({ phase: 'running' }))).toBe(false)
    expect(awaitsDecision(run({ phase: 'merge_blocked' }))).toBe(true)
    expect(awaitsDecision(run({ phase: 'pr_open' }))).toBe(false)
  })

  it('names what a gate waits for', () => {
    expect(deliveryGateLabel(run({ phase: 'pr_open' }))).toBe('Pull request open, waiting for review')
    expect(deliveryGateLabel(run({ phase: 'merge_blocked' }))).toBe('Merge blocked, needs your decision')
    expect(deliveryGateLabel(run({ phase: 'running' }))).toBeUndefined()
  })
})

describe('filtering by view', () => {
  const runs = [
    run({ id: 'q', status: 'queued' }),
    run({ id: 'live', status: 'running' }),
    run({ id: 'rv', status: 'review' }),
    run({ id: 'dev', status: 'done', phase: 'merged_dev' }),
    run({ id: 'rel', status: 'done', phase: 'released' }),
    run({ id: 'old', status: 'done' }),
  ]
  const ids = (list: readonly RunRecord[]) => list.map((r) => r.id)

  it('keeps every run while no view is picked', () => {
    expect(ids(filterByBacklogViews(runs, []))).toHaveLength(runs.length)
  })

  it('narrows to the picked views, and a finished run belongs to none of them', () => {
    expect(ids(filterByBacklogViews(runs, ['ready']))).toEqual(['q'])
    expect(ids(filterByBacklogViews(runs, ['running']))).toEqual(['live'])
    expect(ids(filterByBacklogViews(runs, ['review']))).toEqual(['rv'])
    expect(ids(filterByBacklogViews(runs, ['dev']))).toEqual(['dev'])
    expect(ids(filterByBacklogViews(runs, ['release']))).toEqual(['rel'])
    expect(ids(filterByBacklogViews(runs, ['ready', 'running']))).toEqual(['q', 'live'])
  })

  it('counts each view', () => {
    const counts = backlogViewCounts(runs)
    expect(counts.get('ready')).toBe(1)
    expect(counts.get('running')).toBe(1)
    expect(counts.get('review')).toBe(1)
    expect(counts.get('dev')).toBe(1)
    expect(counts.get('release')).toBe(1)
    expect(counts.get('backlog')).toBeUndefined()
  })

  it('names every view and keeps the pipeline order', () => {
    expect(BACKLOG_VIEWS).toEqual(['backlog', 'ready', 'running', 'review', 'dev', 'release'])
    expect(BACKLOG_VIEW_LABELS.dev).toBe('Dev')
    // OPS-802: i18n key for each view, so callers can `t(backlogViewMessageKey(view))`.
    expect(BACKLOG_VIEWS.map(backlogViewMessageKey)).toEqual([
      'backlog.view.backlog',
      'backlog.view.ready',
      'backlog.view.running',
      'backlog.view.review',
      'backlog.view.dev',
      'backlog.view.release',
    ])
  })
})

describe('the task metadata facets', () => {
  const labelled = run({
    taskMetadata: {
      schemaVersion: 1,
      labels: ['ui', 'bug'],
      priority: 'P0',
      riskOverride: 'high',
      requestedBy: 'max',
    },
  })
  const plain = run()

  it('reads the task fields, and reads nothing from a task without them', () => {
    expect(taskLabels(labelled)).toEqual(['ui', 'bug'])
    expect(taskPriority(labelled)).toBe('P0')
    expect(taskRisk(labelled)).toBe('high')
    expect(taskAssignee(labelled)).toBe('max')
    expect(taskLabels(plain)).toEqual([])
    expect(taskPriority(plain)).toBeUndefined()
    expect(taskRisk(plain)).toBeUndefined()
    expect(taskAssignee(plain)).toBeUndefined()
  })
})

describe('the table filters', () => {
  const runs = [
    run({ id: 'plain', status: 'running' }),
    run({
      id: 'tagged',
      status: 'queued',
      taskMetadata: { schemaVersion: 1, labels: ['ui', 'bug'], priority: 'P0', riskOverride: 'high', requestedBy: 'max' },
    }),
  ]
  const index = automationIndex(runs)
  const ids = (list: readonly RunRecord[]) => list.map((r) => r.id)

  it('filters by view', () => {
    expect(ids(filterTaskTable(runs, 'all', { ...NO_TASK_FILTERS, views: ['ready'] }, index))).toEqual(['tagged'])
    expect(ids(filterTaskTable(runs, 'all', { ...NO_TASK_FILTERS, views: ['running'] }, index))).toEqual(['plain'])
  })

  it('filters by the task fields, and a task without them never matches a picked value', () => {
    expect(ids(filterTaskTable(runs, 'all', { ...NO_TASK_FILTERS, labels: ['ui'] }, index))).toEqual(['tagged'])
    expect(ids(filterTaskTable(runs, 'all', { ...NO_TASK_FILTERS, labels: ['nope'] }, index))).toEqual([])
    expect(ids(filterTaskTable(runs, 'all', { ...NO_TASK_FILTERS, priority: ['P0'] }, index))).toEqual(['tagged'])
    expect(ids(filterTaskTable(runs, 'all', { ...NO_TASK_FILTERS, risk: ['high'] }, index))).toEqual(['tagged'])
    expect(ids(filterTaskTable(runs, 'all', { ...NO_TASK_FILTERS, assignee: ['max'] }, index))).toEqual(['tagged'])
  })

  it('counts a facet against the other facets, never its own ticks', () => {
    const counts = taskFacetCounts(runs, 'all', NO_TASK_FILTERS, index, 'views')
    expect(counts.get('running')).toBe(1)
    expect(counts.get('ready')).toBe(1)
    const labelCounts = taskFacetCounts(runs, 'all', NO_TASK_FILTERS, index, 'labels')
    expect(labelCounts.get('ui')).toBe(1)
    expect(labelCounts.get('bug')).toBe(1)
  })
})
