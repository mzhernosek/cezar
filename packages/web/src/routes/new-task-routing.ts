/**
 * TASK-102 — the new-task composer's routing fields as pure shapes.
 *
 * The published create contract already accepts `taskMetadata` + per-run `baseBranch`
 * (TASK-101). This module is the ONE place that turns the composer's Auto/Manual choices
 * into that wire shape, so the Options UI, the dry-run simulator and the POST body cannot
 * disagree about what Auto vs Manual means.
 *
 * Untouched drafts omit `taskMetadata` entirely — today's create path stays byte-identical.
 */

import type {
  CreateRunInput,
  RoutingAutoStrategy,
  RoutingRiskClass,
  RoutingStrategy,
  Runner,
  TaskMetadata,
} from '@open-mercato/cezar-api-client'

/** Routing mode the composer offers — Auto picks a strategy; Manual keeps today's runner. */
export type TaskRoutingMode = 'auto' | 'manual'

export const ROUTING_AUTO_STRATEGIES = ['economy', 'balanced', 'quality', 'custom'] as const
export type TaskRoutingAutoStrategy = (typeof ROUTING_AUTO_STRATEGIES)[number]

export const ROUTING_RISKS = ['low', 'medium', 'high'] as const

/** The draft fields TASK-102 adds. All optional so older localStorage drafts still normalize. */
export interface TaskRoutingDraft {
  /** `null` = never touched → no `taskMetadata` on the wire (legacy create). */
  routingMode: TaskRoutingMode | null
  /** Auto strategy; ignored in Manual. `null` → balanced when Auto is on. */
  routingStrategy: TaskRoutingAutoStrategy | null
  riskOverride: RoutingRiskClass | null
  acceptanceCriteria: string[]
  /** Per-run integration/base branch override. Empty → omit (project base stands). */
  taskBaseBranch: string | null
}

export const EMPTY_ROUTING_DRAFT: TaskRoutingDraft = {
  routingMode: null,
  routingStrategy: null,
  riskOverride: null,
  acceptanceCriteria: [],
  taskBaseBranch: null,
}

export function isRoutingAutoStrategy(value: unknown): value is TaskRoutingAutoStrategy {
  return typeof value === 'string' && (ROUTING_AUTO_STRATEGIES as readonly string[]).includes(value)
}

export function isRoutingRisk(value: unknown): value is RoutingRiskClass {
  return typeof value === 'string' && (ROUTING_RISKS as readonly string[]).includes(value)
}

export function isRoutingMode(value: unknown): value is TaskRoutingMode {
  return value === 'auto' || value === 'manual'
}

/** Coerce stored JSON into routing draft fields — malformed values drop to untouched. */
export function normalizeRoutingDraft(raw: Record<string, unknown>): TaskRoutingDraft {
  const criteria = Array.isArray(raw.acceptanceCriteria)
    ? raw.acceptanceCriteria
        .filter((entry): entry is string => typeof entry === 'string')
        .map((entry) => entry.trim())
        .filter((entry) => entry.length > 0)
        .slice(0, 100)
    : []
  return {
    routingMode: isRoutingMode(raw.routingMode) ? raw.routingMode : null,
    routingStrategy: isRoutingAutoStrategy(raw.routingStrategy) ? raw.routingStrategy : null,
    riskOverride: isRoutingRisk(raw.riskOverride) ? raw.riskOverride : null,
    acceptanceCriteria: criteria,
    taskBaseBranch:
      typeof raw.taskBaseBranch === 'string' && raw.taskBaseBranch.trim()
        ? raw.taskBaseBranch.trim()
        : null,
  }
}

/**
 * Build `taskMetadata` for POST /runs. Returns `undefined` when the draft never touched
 * routing — the wire stays free of the extension key (backward compatible).
 */
export function buildTaskMetadata(input: {
  routingMode: TaskRoutingMode | null
  routingStrategy?: TaskRoutingAutoStrategy | null
  riskOverride?: RoutingRiskClass | null
  acceptanceCriteria?: readonly string[]
  /** Resolved runner/model — stamped into Manual metadata. */
  runner: Runner
  model: string
}): TaskMetadata | undefined {
  const criteria = (input.acceptanceCriteria ?? [])
    .map((entry) => entry.trim())
    .filter((entry) => entry.length > 0)
    .slice(0, 100)
  const touched =
    input.routingMode !== null ||
    input.riskOverride != null ||
    criteria.length > 0
  if (!touched) return undefined

  const mode: TaskRoutingMode = input.routingMode ?? 'manual'
  const strategy: RoutingStrategy =
    mode === 'manual' ? 'manual' : (input.routingStrategy ?? 'balanced')

  const metadata: TaskMetadata = {
    schemaVersion: 1,
    strategy,
    ...(input.riskOverride ? { riskOverride: input.riskOverride } : {}),
    ...(criteria.length > 0 ? { acceptanceCriteria: [...criteria] } : {}),
  }
  if (mode === 'manual') {
    metadata.manualRunner = input.runner
    if (input.model) metadata.manualModel = input.model
  }
  return metadata
}

/** The create-body keys TASK-102 adds on top of today's `buildCreateRunBody` result. */
export function withRoutingCreateFields(
  body: CreateRunInput,
  opts: {
    routingMode: TaskRoutingMode | null
    routingStrategy?: TaskRoutingAutoStrategy | null
    riskOverride?: RoutingRiskClass | null
    acceptanceCriteria?: readonly string[]
    runner: Runner
    model: string
    taskBaseBranch?: string | null
  },
): CreateRunInput {
  const taskMetadata = buildTaskMetadata(opts)
  const baseBranch = opts.taskBaseBranch?.trim() || undefined
  if (!taskMetadata && !baseBranch) return body
  return {
    ...body,
    ...(baseBranch ? { baseBranch } : {}),
    ...(taskMetadata ? { taskMetadata } : {}),
  }
}

/** What the simulator should ask for — the same strategy/risk/manual the create body carries. */
export function routingSimulateInput(input: {
  task: string
  routingMode: TaskRoutingMode | null
  routingStrategy?: TaskRoutingAutoStrategy | null
  riskOverride?: RoutingRiskClass | null
  runner: Runner
  model: string
}): {
  task: string
  strategy?: RoutingAutoStrategy
  riskOverride?: RoutingRiskClass
  manualRunner?: Runner
  manualModel?: string
} {
  const mode = input.routingMode
  const riskOverride = input.riskOverride ?? undefined
  if (mode === 'auto') {
    return {
      task: input.task,
      strategy: input.routingStrategy ?? 'balanced',
      ...(riskOverride ? { riskOverride } : {}),
    }
  }
  // Manual / untouched: simulate with the composer's current runner so the preview matches
  // what Manual create would stamp into taskMetadata.
  return {
    task: input.task,
    ...(riskOverride ? { riskOverride } : {}),
    manualRunner: input.runner,
    ...(input.model ? { manualModel: input.model } : {}),
  }
}
