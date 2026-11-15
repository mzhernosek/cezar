/**
 * ROUTE-203 — the strategy/policy layer the router (ROUTE-204) will read before
 * picking a backend.
 *
 * It owns no new mechanism: the strategy vocabulary is the contract's
 * `taskMetadataSchema.strategy` (TASK-101), the model lock is the existing
 * `agentModelsLocked` switch (`core/agent-model-policy.ts`), the layer configs
 * are the two config files the codebase already keeps — `~/.cezar/config.json`
 * globally and `.ai/cezar/config.json` per project — under an OPTIONAL
 * `routing` key that every default covers, and a workflow step's explicit
 * `runner`/`model` (`workflows/types.ts`) stays authoritative over anything
 * routing would pick — the gap-analysis rule "соблюдать шаговые overrides".
 *
 * Precedence follows the spec's FR-202 order — safety constraints > manual
 * admin restrictions > task manual selection > project policy > global
 * defaults > built-in defaults:
 *  1. `CEZ_ROUTING=0` is the hard off switch; the DEFAULT is off, so a
 *     workspace that never opted in keeps today's manual behavior exactly
 *     (spec: existing manual behavior is preserved until Auto is explicitly
 *     enabled).
 *  2. An explicit `enabled: false` in either config is the admin's off and
 *     cannot be weakened by a lower layer — the same shape `agentModelsLocked`
 *     already holds (a repo's `modelsLocked: false` never lifts a global lock).
 *  3. `agentModelsLocked` never substitutes silently: a task or workflow that
 *     requests a model under the lock is a CLEAR error (the existing
 *     `AGENT_MODELS_LOCKED_ERROR`), and auto mode reports `modelLocked` so the
 *     router never picks a model — the same guarantee every
 *     `agentModelsLocked ? undefined : …` site in `workflows/run.ts` holds.
 *     The high-risk manual gate itself is the chooser's (ROUTE-204) job, fed
 *     by the classifier (ROUTE-202).
 *  4. The task's own strategy outranks the project's, the project's the
 *     global's, and no layer set one → built-in `balanced`.
 *
 * Pure over its input: no clock, no randomness, no I/O in `resolveRoutingPolicy`
 * — the same layers always resolve the same way, so the simulator (ROUTE-205)
 * and the live queue (ROUTE-206) cannot disagree.
 */

import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { z } from 'zod';
import type { TaskMetadata } from '@open-mercato/cezar-contract';
import type { RunnerId } from '../core/agent-runner.ts';
import { AGENT_MODELS_LOCKED_ERROR, agentModelsLocked } from '../core/agent-model-policy.ts';
import { workspaceConfigPath } from '../paths.ts';

/** The strategy set is the contract's own (TASK-101); the type is derived, never re-declared. */
export type RoutingStrategy = NonNullable<TaskMetadata['strategy']>;

/** The strategies routing may choose for; `manual` keeps the pre-routing path. */
export const AUTO_STRATEGIES = ['economy', 'balanced', 'quality', 'custom'] as const;
export type AutoStrategy = Extract<RoutingStrategy, (typeof AUTO_STRATEGIES)[number]>;

export function isAutoStrategy(strategy: RoutingStrategy | undefined): strategy is AutoStrategy {
  return strategy !== undefined && (AUTO_STRATEGIES as readonly RoutingStrategy[]).includes(strategy);
}

/** The optional `routing` key of either config file. Every field defaulted; unknown keys preserved. */
export const routingPolicyConfigSchema = z
  .object({
    enabled: z.boolean().optional(),
    strategy: z.enum(['manual', 'economy', 'balanced', 'quality', 'custom']).optional(),
  })
  .passthrough();
export type RoutingPolicyConfig = z.infer<typeof routingPolicyConfigSchema>;

/** The process-wide switch. Only the exact values `1`/`0` mean anything, like `CEZ_AGENT_MODELS_LOCKED`. */
export const ROUTING_ENV = 'CEZ_ROUTING';

/** Where a decision came from — the config file, env, the task, the workflow, or the built-in default. */
export type PolicyLayer = 'env' | 'task' | 'workflow' | 'project' | 'global' | 'builtin';

export interface PolicyTraceEntry {
  field: 'enabled' | 'strategy' | 'model' | 'workflow';
  layer: PolicyLayer;
  value: string;
}

/**
 * What routing should do. `disabled` and `manual` BOTH mean "keep the existing
 * pre-routing path" — the distinction is only the reason, for the decision
 * history UX-601 will show. `auto` is the resolution ROUTE-204 consumes.
 */
export type RoutingResolution =
  | { mode: 'disabled'; reason: string; trace: PolicyTraceEntry[] }
  | { mode: 'error'; error: string; trace: PolicyTraceEntry[] }
  | {
      mode: 'manual';
      /** The task's explicit selection when it made one; absent means today's backend choice stands. */
      runner?: RunnerId;
      model?: string;
      trace: PolicyTraceEntry[];
    }
  | {
      mode: 'auto';
      strategy: AutoStrategy;
      /** `agentModelsLocked` — routing picks a backend only; the model stays the backends' own. */
      modelLocked: boolean;
      /** A workflow step's explicit runner/model outranks the router's pick (gap analysis). */
      workflowOverride?: { runner?: RunnerId; model?: string };
      trace: PolicyTraceEntry[];
    };

export interface RoutingPolicyInput {
  /** `CEZ_ROUTING`: exact `1` enables globally, exact `0` is the hard off. */
  env?: Record<string, string | undefined>;
  /** The `routing` key of `~/.cezar/config.json` — the global defaults layer. */
  global?: RoutingPolicyConfig;
  /** The `routing` key of `.ai/cezar/config.json` — the project policy layer. */
  project?: RoutingPolicyConfig;
  /** The task's own selection (TASK-101 metadata). */
  task?: Pick<TaskMetadata, 'strategy' | 'manualRunner' | 'manualModel'>;
  /** The workflow step's explicit choices, which outrank routing. */
  workflow?: { runner?: RunnerId; model?: string };
  /** `agentModelsLocked` — the manual admin restriction on model selection. */
  modelsLocked?: boolean;
}

/**
 * Resolve the routing policy for one task. Every rule above runs strongest
 * first; the trace records each decision so the explanation UI can show WHY.
 */
export function resolveRoutingPolicy(input: RoutingPolicyInput = {}): RoutingResolution {
  const env = input.env ?? {};
  const trace: PolicyTraceEntry[] = [];

  // 1. Safety: the hard off switch. Default is off.
  if (env[ROUTING_ENV] === '0') {
    trace.push({ field: 'enabled', layer: 'env', value: 'off' });
    return { mode: 'disabled', reason: `${ROUTING_ENV}=0`, trace };
  }

  // 2. Admin: an explicit off in either config; a lower layer cannot weaken it.
  if (input.project?.enabled === false) {
    trace.push({ field: 'enabled', layer: 'project', value: 'off' });
    return { mode: 'disabled', reason: 'project policy disables routing', trace };
  }
  if (input.global?.enabled === false) {
    trace.push({ field: 'enabled', layer: 'global', value: 'off' });
    return { mode: 'disabled', reason: 'global policy disables routing', trace };
  }

  // 3. Model lock: a requested model is a clear error, never a silent substitution.
  if (input.modelsLocked) {
    if (input.task?.manualModel) {
      trace.push({ field: 'model', layer: 'task', value: 'locked' });
      return { mode: 'error', error: AGENT_MODELS_LOCKED_ERROR, trace };
    }
    if (input.workflow?.model) {
      trace.push({ field: 'model', layer: 'workflow', value: 'locked' });
      return { mode: 'error', error: AGENT_MODELS_LOCKED_ERROR, trace };
    }
  }

  // 4. The task's own manual selection — the pre-routing path, as it works today.
  if (input.task?.strategy === 'manual') {
    trace.push({ field: 'strategy', layer: 'task', value: 'manual' });
    const runner = input.task.manualRunner;
    const model = input.task.manualModel;
    return {
      mode: 'manual',
      ...(runner ? { runner } : {}),
      ...(model ? { model } : {}),
      trace,
    };
  }

  // 5. Enablement — the first explicit on wins: env, project, global, or the
  //    task's own Auto choice. Nothing explicit keeps the manual behavior.
  const taskStrategy = input.task?.strategy;
  const taskAuto = isAutoStrategy(taskStrategy);
  const enabledLayer: PolicyLayer | undefined =
    env[ROUTING_ENV] === '1'
      ? 'env'
      : input.project?.enabled === true
        ? 'project'
        : input.global?.enabled === true
          ? 'global'
          : taskAuto
            ? 'task'
            : undefined;
  if (!enabledLayer) {
    trace.push({ field: 'enabled', layer: 'builtin', value: 'off' });
    return { mode: 'disabled', reason: 'routing is not enabled in any layer', trace };
  }
  trace.push({ field: 'enabled', layer: enabledLayer, value: 'on' });

  // 6. Strategy — task > project > global > built-in `balanced`. Note that a
  //    layer's strategy alone never ENABLES routing (step 5 owns that): it only
  //    narrows the default for tasks that run in auto mode.
  const projectStrategy = input.project?.strategy;
  const globalStrategy = input.global?.strategy;
  const strategy: AutoStrategy = taskAuto
    ? taskStrategy
    : isAutoStrategy(projectStrategy)
      ? projectStrategy
      : isAutoStrategy(globalStrategy)
        ? globalStrategy
        : 'balanced';
  const strategyLayer: PolicyLayer = taskAuto
    ? 'task'
    : isAutoStrategy(projectStrategy)
      ? 'project'
      : isAutoStrategy(globalStrategy)
        ? 'global'
        : 'builtin';
  trace.push({ field: 'strategy', layer: strategyLayer, value: strategy });

  // 7. Workflow override — an explicit step runner/model outranks the router.
  const runner = input.workflow?.runner;
  const model = input.workflow?.model;
  const workflowOverride = runner || model ? { ...(runner ? { runner } : {}), ...(model ? { model } : {}) } : undefined;
  if (workflowOverride) {
    trace.push({ field: 'workflow', layer: 'workflow', value: 'override' });
  }

  return {
    mode: 'auto',
    strategy,
    modelLocked: input.modelsLocked === true,
    ...(workflowOverride ? { workflowOverride } : {}),
    trace,
  };
}

/** One config file's optional `routing` key; a missing or malformed file degrades to absent. */
function readRoutingConfig(path: string): RoutingPolicyConfig | undefined {
  try {
    const file: unknown = JSON.parse(readFileSync(path, 'utf8'));
    const key = (file as { routing?: unknown } | null)?.routing;
    if (key === undefined || key === null) return undefined;
    const parsed = routingPolicyConfigSchema.safeParse(key);
    return parsed.success ? parsed.data : undefined;
  } catch {
    // Each source is optional and independently degradable, as `agentModelsLocked` does.
    return undefined;
  }
}

export interface LoadRoutingPolicyOptions {
  repoRoot?: string;
  env?: NodeJS.ProcessEnv;
}

/**
 * Read the config layers the resolver consumes. Defaults cover everything: a
 * missing file is an absent layer, a malformed one is absent too, and the
 * model lock is read by the ONE existing reader.
 */
export function loadRoutingPolicyInput({ repoRoot, env = process.env }: LoadRoutingPolicyOptions = {}): RoutingPolicyInput {
  return {
    env,
    global: readRoutingConfig(workspaceConfigPath(env)),
    ...(repoRoot ? { project: readRoutingConfig(join(repoRoot, '.ai', 'cezar', 'config.json')) } : {}),
    modelsLocked: agentModelsLocked(repoRoot, env),
  };
}

/** The one call ROUTE-206's queue hookup needs: read the layers, then resolve. */
export function resolveRoutingPolicyFor(
  options: LoadRoutingPolicyOptions & Pick<RoutingPolicyInput, 'task' | 'workflow'>,
): RoutingResolution {
  const { task, workflow, ...load } = options;
  return resolveRoutingPolicy({ ...loadRoutingPolicyInput(load), ...(task ? { task } : {}), ...(workflow ? { workflow } : {}) });
}
