/**
 * Routing HTTP surface (ROUTE-205 + UX-601).
 *
 * Routes, all project-scoped (and therefore mirrored under `/api/v1/p/:projectId/…`):
 *  - `GET /routing/models` — the selected project's account-specific model catalog;
 *  - `POST /routing/simulate` — dry-run decision, writes nothing (ROUTE-205);
 *  - `GET`/`PUT /routing/policies` — read/write the global + project `routing` layers (UX-601);
 *  - `GET /routing/decisions/:taskId` — the decision journal for one task (UX-601).
 *
 * The simulator calls the routing agent without starting a task. The policies
 * routes are the typed Settings surface for the same layers `loadRoutingPolicyInput` already
 * reads — they do not stretch `PUT /config` / `PUT /workspace/config`. The decisions route
 * is the reload-safe history: the run record keeps only the thin admission outcome; reasons
 * and candidates live in the journal.
 */

import { Hono } from 'hono';
import {
  routingDecisionsParamSchema,
  routingDecisionsResponseSchema,
  routingPoliciesResponseSchema,
  routingSimulateRequestSchema,
  routingSimulationSchema,
  setRoutingPoliciesInputSchema,
  routingModelsQuerySchema,
  runnerModelCatalogResponseSchema,
} from '@open-mercato/cezar-contract';

import type { BackendCheck } from '../core/backend-detect.ts';
import { canEnforceReadOnly, createRunner } from '../core/runner-factory.ts';
import { loadConfig } from '../config.ts';
import { resolveProfileEnvForRoot } from '../workspace/agent-profiles.ts';
import { loadWorkspaceConfig } from '../workspace/config.ts';
import { providerAuthChecksDisabled } from '../core/provider-auth.ts';
import { LLM_ROUTING_VERSION, routeWithLlm, routingAvailableChecks, routingModels } from '../routing/llm-router.ts';
import type { RunnerId } from '../core/agent-runner.ts';
import { readRoutingDecisions } from '../routing/decision-journal.ts';
import { buildCapabilityRegistry } from '../routing/capability-registry.ts';
import {
  readStoredQuotaObservations,
} from '../routing/live-facts.ts';
import {
  loadRoutingPolicyInput,
  resolveRoutingPolicy,
  routingEnvFlag,
  routingLearnedEnvFlag,
  writeGlobalRoutingPolicy,
  writeProjectRoutingPolicy,
} from '../routing/policy.ts';
import { simulateRouting } from '../routing/simulator.ts';
import type { ProjectContext } from './project-context.ts';
import { jsonZodValidator, paramZodValidator, queryZodValidator } from './validators.ts';

type RoutingApiEnv = { Variables: { project: ProjectContext } };

export interface RoutingRoutesDeps {
  /**
   * The environment probe (ROUTE-201's availability fact). The server passes the health cache's
   * checks, so a simulation reuses the warm snapshot instead of spawning every CLI again.
   */
  probes: () => Promise<readonly BackendCheck[]>;
  decide?: typeof routeWithLlm;
  disabledProviders?: () => Promise<readonly string[]>;
  providerRefusal?: (runner: RunnerId, root: string) => Promise<string | null>;
}

/** Build the policies GET body from the layers already on disk (and the env hard switch). */
function policiesAnswer(repoRoot: string, env: NodeJS.ProcessEnv = process.env) {
  const input = loadRoutingPolicyInput({ repoRoot, env });
  const resolution = resolveRoutingPolicy(input);
  const flag = routingEnvFlag(env);
  const learnedFlag = routingLearnedEnvFlag(env);
  const effective =
    resolution.mode === 'auto'
      ? { mode: 'auto' as const, strategy: resolution.strategy }
      : {
          mode: 'disabled' as const,
          reason: resolution.mode === 'disabled' ? resolution.reason : resolution.mode === 'error' ? resolution.error : 'manual',
        };
  return routingPoliciesResponseSchema.parse({
    ...(input.global ? { global: input.global } : {}),
    ...(input.project ? { project: input.project } : {}),
    env: {
      ...(flag ? { CEZ_ROUTING: flag } : {}),
      ...(learnedFlag ? { CEZ_ROUTING_LEARNED: learnedFlag } : {}),
    },
    effective,
  });
}

/**
 * The routing route family. `deps.probes` is the only injection point, so the simulator can be
 * exercised without touching the host's CLIs.
 */
export function routingRoutes(deps: RoutingRoutesDeps) {
  return new Hono<RoutingApiEnv>()
    .get('/routing/models', queryZodValidator(routingModelsQuerySchema), async (c) => {
      const { runner } = c.req.valid('query');
      const catalog = await routingModels(runner, 5_000, c.get('project').root);
      c.header('Cache-Control', 'no-store');
      return c.json(runnerModelCatalogResponseSchema.parse({ runner, ...catalog }));
    })
    .post('/routing/simulate', jsonZodValidator(routingSimulateRequestSchema), async (c) => {
      const body = c.req.valid('json');
      const { root: repoRoot } = c.get('project');
      const now = Date.now();

      // The same probe the health snapshot uses — the CLI availability facts, never invented.
      const checks = await deps.probes();
      const disabled = providerAuthChecksDisabled() ? [] : await (deps.disabledProviders?.() ?? loadWorkspaceConfig().then((config) => config.disabledProviders)).catch(() => [] as readonly string[]);
      const registry = buildCapabilityRegistry(await routingAvailableChecks(checks, disabled,
        deps.providerRefusal ? (runner) => deps.providerRefusal!(runner, repoRoot) : undefined));
      const quota = await readStoredQuotaObservations(repoRoot, now);
      const policy = loadRoutingPolicyInput({ repoRoot });
      const metadata = { ...(body.riskOverride ? { riskOverride: body.riskOverride } : {}) };

      const simulation = simulateRouting({
        // A simulation is not a task, so it borrows no run id and joins no journal.
        taskId: 'routing-simulation',
        task: body.task,
        classification: { riskClass: body.riskOverride ?? 'medium', source: 'unclassified', signals: [] },
        ...(Object.keys(metadata).length > 0 ? { metadata } : {}),
        ...(body.strategy ? { strategy: body.strategy } : {}),
        ...(body.manualRunner ? { manualRunner: body.manualRunner } : {}),
        ...(body.manualModel ? { manualModel: body.manualModel } : {}),
        ...(body.workflowRunner || body.workflowModel
          ? {
              workflow: {
                ...(body.workflowRunner ? { runner: body.workflowRunner } : {}),
                ...(body.workflowModel ? { model: body.workflowModel } : {}),
              },
            }
          : {}),
        policy,
        registry,
        quota,
        now,
      });

      simulation.routerVersion = LLM_ROUTING_VERSION;
      if (simulation.decision) simulation.decision.version = LLM_ROUTING_VERSION;

      if (simulation.status === 'selected' && simulation.decision) {
        try {
          const available = await Promise.all(simulation.decision.eligible.map(async (candidate) => {
            const catalog = process.env.CEZ_DRY_RUN === '1' && !deps.decide
              ? { models: [], source: 'unavailable' as const, stale: false }
              : await routingModels(candidate.backend, 5_000, repoRoot);
            return { runner: candidate.backend, models: catalog.models.map((model) => model.id), catalogSource: catalog.source, catalogStale: catalog.stale };
          }));
          const routerConfig = policy.project?.router ?? policy.global?.router;
          const defaultRunner = (await loadConfig(repoRoot)).defaultRunner;
          const router = routerConfig?.runner ?? (
            registry.find((entry) => entry.backend === defaultRunner && entry.available && canEnforceReadOnly(entry.backend))
            ?? registry.find((entry) => entry.available && canEnforceReadOnly(entry.backend))
          )?.backend;
          if (!router) throw new Error('No available routing agent supports read-only mode');
          if (disabled.includes(router)) throw new Error(`Routing agent ${router} is disabled in Settings`);
          if (!registry.find((entry) => entry.backend === router)?.available) throw new Error(`Routing agent ${router} is unavailable`);
          const { env } = await resolveProfileEnvForRoot(repoRoot, router);
          const choice = await (deps.decide ?? routeWithLlm)(createRunner(router), {
            cwd: repoRoot, task: body.task, strategy: simulation.strategy ?? 'balanced',
            candidates: available, env,
            ...(routerConfig?.model && !policy.modelsLocked ? { routerModel: routerConfig.model } : {}),
            modelLocked: policy.modelsLocked === true || Boolean(body.workflowModel),
          });
          const selected = simulation.decision.eligible.find((candidate) => candidate.backend === choice.runner);
          const offered = available.find((candidate) => candidate.runner === choice.runner);
          if (!selected || !offered || (choice.model && !offered.models.includes(choice.model))) throw new Error('Routing agent selected an unavailable agent or model');
          simulation.decision.choice = { ...selected, ...(choice.model ? { model: choice.model } : {}) };
          simulation.decision.riskClass = body.riskOverride ?? choice.riskClass;
          simulation.decision.classificationSource = 'llm';
          simulation.decision.reasons = [choice.reason];
          simulation.classification = { riskClass: body.riskOverride ?? choice.riskClass, source: 'llm', signals: [] };
        } catch (error) {
          return c.json({ error: `LLM routing failed: ${error instanceof Error ? error.message : String(error)}` }, 503);
        }
      }
      c.header('Cache-Control', 'no-store');
      return c.json(routingSimulationSchema.parse(simulation));
    })

    .get('/routing/policies', (c) => {
      const { root: repoRoot } = c.get('project');
      c.header('Cache-Control', 'no-store');
      return c.json(policiesAnswer(repoRoot));
    })

    .put('/routing/policies', jsonZodValidator(setRoutingPoliciesInputSchema), async (c) => {
      const body = c.req.valid('json');
      const { root: repoRoot } = c.get('project');
      if (body.global !== undefined) await writeGlobalRoutingPolicy(body.global);
      if (body.project !== undefined) await writeProjectRoutingPolicy(repoRoot, body.project);
      c.header('Cache-Control', 'no-store');
      return c.json(policiesAnswer(repoRoot));
    })

    .get(
      '/routing/decisions/:taskId',
      paramZodValidator(routingDecisionsParamSchema),
      (c) => {
        const { taskId } = c.req.valid('param');
        const { dataDir } = c.get('project');
        const decisions = readRoutingDecisions(dataDir, { taskId });
        c.header('Cache-Control', 'no-store');
        return c.json(routingDecisionsResponseSchema.parse({ decisions }));
      },
    );
}
