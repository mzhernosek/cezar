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
import {
  routingAutoStrategySchema,
  routingBudgetsSchema,
  routingConcurrencySchema,
  routingLearnedRecommenderSchema,
  routingPolicyConfigSchema,
  routingPolicyTraceEntrySchema,
  routingResolutionSchema,
  routingStrategySchema,
  type RoutingBudgets,
  type RoutingConcurrencyCaps,
  type RoutingLearnedRecommender,
  type RoutingPolicyConfig,
} from '@open-mercato/cezar-contract';
import type { RunnerId } from '../core/agent-runner.ts';
import { AGENT_MODELS_LOCKED_ERROR, agentModelsLocked } from '../core/agent-model-policy.ts';
import { workspaceConfigPath } from '../paths.ts';
import { atomicWriteJson, mergeWriteWorkspaceConfig, type WorkspaceConfig } from '../workspace/config.ts';
import { mergeRoutingBudgets } from './budget-policy.ts';

/**
 * The strategy set is the contract's own (TASK-101); the type is derived, never re-declared.
 *
 * The DEFINITION moved to the contract (`routingStrategySchema`) when the simulator's HTTP
 * surface arrived (ROUTE-205): the API, the router and the cockpit must agree on which
 * strategies exist, and one vocabulary is how they agree. It is re-exported here so every
 * existing caller keeps importing it from where it always did.
 */
export type RoutingStrategy = z.infer<typeof routingStrategySchema>;

/** The strategies routing may choose for; `manual` keeps the pre-routing path. */
export const AUTO_STRATEGIES = routingAutoStrategySchema.options;
export type AutoStrategy = z.infer<typeof routingAutoStrategySchema>;

export function isAutoStrategy(strategy: RoutingStrategy | undefined): strategy is AutoStrategy {
  return strategy !== undefined && (AUTO_STRATEGIES as readonly RoutingStrategy[]).includes(strategy);
}

/**
 * Per-account concurrency caps (ROUTE-206). Definition lives in the contract so the HTTP
 * policies surface (UX-601) and the queue cannot disagree; re-exported here for callers.
 */
export {
  routingBudgetsSchema,
  routingConcurrencySchema,
  routingLearnedRecommenderSchema,
  routingPolicyConfigSchema,
};
export type { RoutingBudgets, RoutingConcurrencyCaps, RoutingLearnedRecommender, RoutingPolicyConfig };

/** The process-wide switch. Only the exact values `1`/`0` mean anything, like `CEZ_AGENT_MODELS_LOCKED`. */
export const ROUTING_ENV = 'CEZ_ROUTING';

/**
 * ROUTE-211 — opt-in learned recommender. Exact `0` is the hard off (beats config);
 * exact `1` enables even without a config flag; unset leaves the decision to
 * `routing.recommender.enabled` (default off).
 */
export const ROUTING_LEARNED_ENV = 'CEZ_ROUTING_LEARNED';

/** Where a decision came from — the config file, env, the task, the workflow, or the built-in default. */
export type PolicyLayer = z.infer<typeof routingPolicyTraceEntrySchema>['layer'];

/** One trace entry — the contract's own shape (ROUTE-205 moved it there). */
export type PolicyTraceEntry = z.infer<typeof routingPolicyTraceEntrySchema>;

/**
 * What routing should do. `disabled` and `manual` BOTH mean "keep the existing
 * pre-routing path" — the distinction is only the reason, for the decision
 * history UX-601 will show. `auto` is the resolution ROUTE-204 consumes.
 *
 * The shape is the contract's (`routingResolutionSchema`), so the simulator's HTTP answer and
 * this resolver can never describe two different things.
 */
export type RoutingResolution = z.infer<typeof routingResolutionSchema>;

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

/**
 * The merged account concurrency caps the queue enforces (ROUTE-206): the project's
 * `routing.concurrency` entries override the global file's per key, and an absent map on
 * both layers is the zero-config default — no caps, no behavior change.
 */
export function loadRoutingConcurrency({ repoRoot, env = process.env }: LoadRoutingPolicyOptions = {}): RoutingConcurrencyCaps | undefined {
  const global = readRoutingConfig(workspaceConfigPath(env))?.concurrency;
  const project = repoRoot ? readRoutingConfig(join(repoRoot, '.ai', 'cezar', 'config.json'))?.concurrency : undefined;
  if (!global && !project) return undefined;
  return { ...global, ...project };
}

/**
 * The merged soft/hard spend ceilings the queue and task creation enforce (ROUTE-209).
 * Project caps replace global ones wholesale; `paidOverage` stays off unless a layer sets
 * an explicit `true`. Absent on both layers → uncapped (zero-config).
 */
export function loadRoutingBudgets({ repoRoot, env = process.env }: LoadRoutingPolicyOptions = {}): RoutingBudgets | undefined {
  const global = readRoutingConfig(workspaceConfigPath(env))?.budgets;
  const project = repoRoot ? readRoutingConfig(join(repoRoot, '.ai', 'cezar', 'config.json'))?.budgets : undefined;
  return mergeRoutingBudgets(global, project);
}

/**
 * Merge project-over-global learned-recommender settings (ROUTE-211). Nested fields
 * replace as a whole for `enabled`; `minSamples` prefers the project when set.
 * Absent on both layers → undefined (feature off).
 */
export function mergeRoutingRecommender(
  global: RoutingLearnedRecommender | undefined,
  project: RoutingLearnedRecommender | undefined,
): RoutingLearnedRecommender | undefined {
  if (!global && !project) return undefined;
  const enabled = project?.enabled ?? global?.enabled;
  const minSamples = project?.minSamples ?? global?.minSamples;
  if (enabled === undefined && minSamples === undefined) return undefined;
  return {
    ...(enabled !== undefined ? { enabled } : {}),
    ...(minSamples !== undefined ? { minSamples } : {}),
  };
}

/**
 * Effective recommender config after project-over-global merge. Does NOT decide
 * enablement against the env — use `isLearnedRecommenderEnabled` for that.
 */
export function loadRoutingRecommender({
  repoRoot,
  env = process.env,
}: LoadRoutingPolicyOptions = {}): RoutingLearnedRecommender | undefined {
  const global = readRoutingConfig(workspaceConfigPath(env))?.recommender;
  const project = repoRoot
    ? readRoutingConfig(join(repoRoot, '.ai', 'cezar', 'config.json'))?.recommender
    : undefined;
  return mergeRoutingRecommender(global, project);
}

/**
 * Is the learned recommender active for this workspace?
 * `CEZ_ROUTING_LEARNED=0` always wins (hard off); `=1` enables; otherwise
 * `routing.recommender.enabled === true` on the merged config.
 */
export function isLearnedRecommenderEnabled(input: {
  env?: NodeJS.ProcessEnv;
  recommender?: RoutingLearnedRecommender;
}): boolean {
  const env = input.env ?? process.env;
  if (env[ROUTING_LEARNED_ENV] === '0') return false;
  if (env[ROUTING_LEARNED_ENV] === '1') return true;
  return input.recommender?.enabled === true;
}

function projectRoutingConfigPath(repoRoot: string): string {
  return join(repoRoot, '.ai', 'cezar', 'config.json');
}

type WorkspaceConfigWithRouting = WorkspaceConfig & { routing?: RoutingPolicyConfig };

/**
 * Write (or clear) the global `routing` key in `~/.cezar/config.json` (UX-601).
 * Uses the same merge-write every other workspace key uses, so concurrent registry
 * updates converge. `null` deletes the key (back to "no global layer").
 */
export async function writeGlobalRoutingPolicy(value: RoutingPolicyConfig | null): Promise<void> {
  await mergeWriteWorkspaceConfig((config) => {
    const next = { ...config } as WorkspaceConfigWithRouting;
    if (value === null) delete next.routing;
    else next.routing = routingPolicyConfigSchema.parse(value);
    return next as WorkspaceConfig;
  });
}

/**
 * Write (or clear) the project `routing` key in `.ai/cezar/config.json` (UX-601).
 * Preserves every unrelated key; a missing file is created only when writing a value.
 * `null` removes the key (or leaves a missing file alone).
 */
export async function writeProjectRoutingPolicy(repoRoot: string, value: RoutingPolicyConfig | null): Promise<void> {
  const path = projectRoutingConfigPath(repoRoot);
  let raw: Record<string, unknown> = {};
  try {
    const existing: unknown = JSON.parse(readFileSync(path, 'utf8'));
    if (existing && typeof existing === 'object' && !Array.isArray(existing)) {
      raw = { ...(existing as Record<string, unknown>) };
    }
  } catch {
    // Missing or malformed — start fresh, the same way PUT /config does.
  }
  if (value === null) {
    if (!('routing' in raw) && Object.keys(raw).length === 0) return;
    delete raw.routing;
  } else {
    raw.routing = routingPolicyConfigSchema.parse(value);
  }
  await atomicWriteJson(path, raw);
}

/** Env spelling the policies response exposes — only exact `0`/`1` count. */
export function routingEnvFlag(env: NodeJS.ProcessEnv = process.env): '0' | '1' | undefined {
  const value = env[ROUTING_ENV];
  return value === '0' || value === '1' ? value : undefined;
}

/** ROUTE-211 env spelling — only exact `0`/`1` count. */
export function routingLearnedEnvFlag(env: NodeJS.ProcessEnv = process.env): '0' | '1' | undefined {
  const value = env[ROUTING_LEARNED_ENV];
  return value === '0' || value === '1' ? value : undefined;
}
