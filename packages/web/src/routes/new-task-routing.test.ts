import { describe, expect, it } from 'vitest'

import { buildCreateRunBody } from './new-task-form'
import {
  buildTaskMetadata,
  normalizeRoutingDraft,
  routingSimulateInput,
  withRoutingCreateFields,
} from './new-task-routing'

/**
 * TASK-102 — Auto/Manual create shapes against the published contract.
 *
 * The UI and the POST body share these helpers; if a desktop and a mobile submit disagree
 * about what Auto means, the bug is here, not in the viewport.
 */

describe('buildTaskMetadata (TASK-102)', () => {
  it('omits metadata when routing was never touched', () => {
    expect(
      buildTaskMetadata({
        routingMode: null,
        runner: 'claude',
        model: 'sonnet',
      }),
    ).toBeUndefined()
  })

  it('builds a Manual task with the chosen runner and model', () => {
    expect(
      buildTaskMetadata({
        routingMode: 'manual',
        riskOverride: 'high',
        acceptanceCriteria: ['tests pass', '  ', 'docs updated'],
        runner: 'codex',
        model: 'gpt-test',
      }),
    ).toEqual({
      schemaVersion: 1,
      strategy: 'manual',
      riskOverride: 'high',
      acceptanceCriteria: ['tests pass', 'docs updated'],
      manualRunner: 'codex',
      manualModel: 'gpt-test',
    })
  })

  it('builds an Auto task with the chosen strategy and no manual pick', () => {
    expect(
      buildTaskMetadata({
        routingMode: 'auto',
        routingStrategy: 'economy',
        runner: 'claude',
        model: 'sonnet',
      }),
    ).toEqual({
      schemaVersion: 1,
      strategy: 'economy',
    })
  })

  it('defaults Auto strategy to balanced', () => {
    expect(
      buildTaskMetadata({
        routingMode: 'auto',
        routingStrategy: null,
        runner: 'claude',
        model: '',
      })?.strategy,
    ).toBe('balanced')
  })
})

describe('buildCreateRunBody — TASK-102 routing wire', () => {
  const base = {
    task: 'Ship the routing create UI',
    source: null,
    model: 'sonnet',
    runner: 'claude' as const,
    defaultRunner: 'claude' as const,
    variants: 1,
    images: [],
  }

  const wire = (opts: Partial<Parameters<typeof buildCreateRunBody>[0]>) =>
    JSON.parse(JSON.stringify(buildCreateRunBody({ ...base, ...opts })))

  it('keeps the legacy create body when routing is untouched', () => {
    expect(wire({})).toEqual({
      task: 'Ship the routing create UI',
      workflow: 'quick-task',
      model: 'sonnet',
    })
  })

  it('sends an Auto task through the published contract', () => {
    expect(
      wire({
        routingMode: 'auto',
        routingStrategy: 'quality',
        riskOverride: 'medium',
        acceptanceCriteria: ['desktop and mobile create work'],
        taskBaseBranch: 'develop',
      }),
    ).toEqual({
      task: 'Ship the routing create UI',
      workflow: 'quick-task',
      model: 'sonnet',
      baseBranch: 'develop',
      taskMetadata: {
        schemaVersion: 1,
        strategy: 'quality',
        riskOverride: 'medium',
        acceptanceCriteria: ['desktop and mobile create work'],
      },
    })
  })

  it('sends a Manual task with manualRunner/manualModel', () => {
    expect(
      wire({
        routingMode: 'manual',
        runner: 'codex',
        defaultRunner: 'claude',
        model: 'gpt-test',
        acceptanceCriteria: ['manual path unchanged'],
      }),
    ).toEqual({
      task: 'Ship the routing create UI',
      workflow: 'quick-task',
      model: 'gpt-test',
      runner: 'codex',
      taskMetadata: {
        schemaVersion: 1,
        strategy: 'manual',
        acceptanceCriteria: ['manual path unchanged'],
        manualRunner: 'codex',
        manualModel: 'gpt-test',
      },
    })
  })

  it('sends per-run baseBranch without requiring routing mode', () => {
    expect(wire({ taskBaseBranch: 'release/v1.2.x' })).toEqual({
      task: 'Ship the routing create UI',
      workflow: 'quick-task',
      model: 'sonnet',
      baseBranch: 'release/v1.2.x',
    })
  })
})

describe('routingSimulateInput', () => {
  it('asks Auto with the task strategy', () => {
    expect(
      routingSimulateInput({
        task: 'preview me',
        routingMode: 'auto',
        routingStrategy: 'economy',
        riskOverride: 'low',
        runner: 'claude',
        model: 'sonnet',
      }),
    ).toEqual({
      task: 'preview me',
      strategy: 'economy',
      riskOverride: 'low',
    })
  })

  it('asks Manual with the current runner pick', () => {
    expect(
      routingSimulateInput({
        task: 'preview me',
        routingMode: 'manual',
        runner: 'codex',
        model: 'gpt-test',
      }),
    ).toEqual({
      task: 'preview me',
      manualRunner: 'codex',
      manualModel: 'gpt-test',
    })
  })
})

describe('normalizeRoutingDraft', () => {
  it('salvages a partial older draft', () => {
    expect(normalizeRoutingDraft({ routingMode: 'auto', routingStrategy: 'nope', acceptanceCriteria: ['ok', 1] })).toEqual({
      routingMode: 'auto',
      routingStrategy: null,
      riskOverride: null,
      acceptanceCriteria: ['ok'],
      taskBaseBranch: null,
    })
  })
})

describe('withRoutingCreateFields', () => {
  it('leaves an empty body alone', () => {
    const body = { task: 'x', workflow: 'quick-task' }
    expect(withRoutingCreateFields(body, { routingMode: null, runner: 'claude', model: '' })).toBe(body)
  })
})
