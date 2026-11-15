import type { RunRecord } from '@open-mercato/cezar-api-client'
import { describe, expect, it } from 'vitest'

import { finishedTodayRows, needsYouReason, needsYouRows, runningRows } from './now-model'

/**
 * The Now board's delivery-phase rules (TASK-103): a task in a delivery gate waits on a person
 * even when the agent's own run is done, and a task still moving through the pipeline has not
 * finished.
 */

const NOW = Date.parse('2026-11-15T14:00:00.000Z')
const ago = (ms: number) => new Date(NOW - ms).toISOString()

let seq = 0
function run(over: Partial<RunRecord> = {}): RunRecord {
  seq += 1
  return {
    id: `r${seq}`,
    title: `Task ${seq}`,
    workflow: 'quick-task',
    task: `task ${seq}`,
    status: 'done',
    createdAt: ago(3_600_000),
    tokensUsed: 0,
    archived: false,
    steps: [],
    ...over,
  }
}

describe('a delivery gate is something the person owes', () => {
  it('puts a task with an open PR or a pending merge under "Needs you"', () => {
    expect(needsYouReason(run({ status: 'done', phase: 'pr_open' }))).toBe('review')
    expect(needsYouReason(run({ status: 'done', phase: 'merge_ready' }))).toBe('review')
    expect(needsYouReason(run({ status: 'done', phase: 'review_changes_requested' }))).toBe('review')
  })

  it('asks for a DECISION — not a code review — when the task waits on a person or the merge is blocked', () => {
    expect(needsYouReason(run({ status: 'done', phase: 'needs_human' }))).toBe('gate')
    expect(needsYouReason(run({ status: 'done', phase: 'merge_blocked' }))).toBe('gate')
  })

  it('names the gate and gives it the one action that resolves it', () => {
    const rows = needsYouRows([run({ id: 'pr', status: 'done', phase: 'pr_open' })])
    expect(rows).toHaveLength(1)
    expect(rows[0]?.label).toBe('Pull request open, waiting for review')
    expect(rows[0]?.action).toBe('review')
    const gate = needsYouRows([run({ id: 'blocked', status: 'done', phase: 'merge_blocked' })])
    expect(gate[0]?.label).toBe('Merge blocked, needs your decision')
    expect(gate[0]?.action).toBe('open')
  })

  it('leaves a task that asks for nothing alone', () => {
    expect(needsYouReason(run({ status: 'done', phase: 'merged_dev' }))).toBeUndefined()
    expect(needsYouReason(run({ status: 'done', phase: 'staging' }))).toBeUndefined()
    expect(needsYouReason(run({ status: 'done', phase: 'released' }))).toBeUndefined()
    expect(needsYouReason(run({ status: 'running', phase: 'running' }))).toBeUndefined()
    expect(needsYouReason(run({ status: 'done', phase: 'pr_open', archived: true }))).toBeUndefined()
  })

  it('keeps the queue in the Running board, not among the gates', () => {
    const rows = runningRows([run({ id: 'q', status: 'queued', phase: 'queued' })])
    expect(rows.map((row) => [row.run.id, row.kind])).toEqual([['q', 'queued']])
  })
})

describe('a task in the pipeline has not finished', () => {
  it('keeps a delivered-but-open task out of "Finished today"', () => {
    const rows = finishedTodayRows(
      [
        run({ id: 'open-pr', status: 'done', phase: 'pr_open', finishedAt: ago(60_000) }),
        run({ id: 'in-dev', status: 'done', phase: 'merged_dev', finishedAt: ago(60_000) }),
        run({ id: 'staging', status: 'done', phase: 'staging', finishedAt: ago(60_000) }),
        run({ id: 'done', status: 'done', finishedAt: ago(60_000) }),
        run({ id: 'released', status: 'done', phase: 'released', finishedAt: ago(60_000) }),
      ],
      NOW,
    )
    expect(rows.map((row) => row.id)).toEqual(['done', 'released'])
  })

  it('leaves an ordinary finished task exactly where it was', () => {
    const rows = finishedTodayRows(
      [
        run({ id: 'done', status: 'done', finishedAt: ago(60_000) }),
        run({ id: 'cancelled', status: 'cancelled', finishedAt: ago(60_000) }),
      ],
      NOW,
    )
    expect(rows.map((row) => row.id)).toEqual(['done', 'cancelled'])
  })
})
