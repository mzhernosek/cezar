import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { MemoryRouter } from 'react-router'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import type { RunRecord } from '@open-mercato/cezar-api-client'
import { TasksOverview } from '@/routes/tasks-overview'

/**
 * The backlog views in the Tasks table (TASK-103): the View facet narrows the table to the
 * pipeline stage a task is in — the queue lands in Ready, a delivery phase lands in its own
 * view — and the task's own metadata is filterable next to it.
 */

const NOW = Date.parse('2026-11-15T12:00:00.000Z')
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

const noop = () => undefined

function overview(list: RunRecord[]) {
  return (
    <MemoryRouter>
      <TasksOverview
        runs={list}
        view="active"
        now={NOW}
        onViewChange={noop}
        onArchiveFinished={noop}
        onMarkAllRead={noop}
        onRename={noop}
      />
    </MemoryRouter>
  )
}

const rowIds = () =>
  [...document.querySelectorAll('[data-slot="task-table-row"]')].map((row) => (row as HTMLElement).dataset.runId)

beforeEach(() => {
  // virtua measures with a ResizeObserver; jsdom has none.
  vi.stubGlobal('ResizeObserver', class { observe() {} unobserve() {} disconnect() {} })
  // cmdk scrolls the active option into view; jsdom has no layout to scroll.
  Element.prototype.scrollIntoView = vi.fn()
})
afterEach(() => {
  cleanup()
  vi.unstubAllGlobals()
})

/** Open the View facet and tick one of its options. The popover stays open on a pick, so the
 *  trigger is only clicked when the list is not already on screen. */
async function pickView(label: string) {
  if (screen.queryAllByRole('option').length === 0) {
    fireEvent.click(screen.getByRole('button', { name: 'Filter by view' }))
  }
  const option = await screen.findByRole('option', { name: new RegExp(`^${label}`) })
  fireEvent.click(option)
}

/** The facet options currently on screen, by their label. */
async function facetOptions(slot: string): Promise<string[]> {
  const trigger = screen.getByRole('button', { name: `Filter by ${slot}` })
  fireEvent.click(trigger)
  const options = await waitFor(() => {
    const found = [...document.querySelectorAll('[data-slot="facet-option"]')]
    if (found.length === 0) throw new Error('the facet has not opened')
    return found.map((option) => (option.querySelector('span.min-w-0')?.textContent ?? ''))
  })
  return options
}

describe('the Tasks table — backlog views', () => {
  it('puts the queue, a live task and a delivered task in their own views', async () => {
    const runs = [
      run({ id: 'queued', title: 'Queued task', status: 'queued' }),
      run({ id: 'live', title: 'Live task', status: 'running' }),
      run({ id: 'dev', title: 'Delivered task', status: 'done', phase: 'merged_dev' }),
    ]
    render(overview(runs))

    await pickView('Ready')
    await waitFor(() => expect(rowIds()).toEqual(['queued']))

    // Two views are ORed inside the facet, so unticking Ready brings the whole list back.
    await pickView('Ready')
    await waitFor(() => expect(rowIds()).toEqual(['queued', 'live', 'dev']))

    await pickView('Dev')
    await waitFor(() => expect(rowIds()).toEqual(['dev']))
  })

  it('offers the views the list actually has, and nothing else', async () => {
    render(overview([run({ id: 'queued', status: 'queued' })]))

    const options = await facetOptions('view')
    expect(options).toContain('Ready')
    expect(options).not.toContain('Release')
  })

  it('filters by the task metadata next to it', async () => {
    const runs = [
      run({ id: 'a', title: 'Tagged task', taskMetadata: { schemaVersion: 1, labels: ['ui'], priority: 'P0' } }),
      run({ id: 'b', title: 'Plain task' }),
    ]
    render(overview(runs))

    fireEvent.click(screen.getByRole('button', { name: 'Filter by label' }))
    const option = await screen.findByRole('option', { name: /^ui/ })
    fireEvent.click(option)

    await waitFor(() => expect(rowIds()).toEqual(['a']))
  })
})
