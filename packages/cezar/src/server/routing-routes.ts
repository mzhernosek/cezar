/**
 * Routing HTTP surface (ROUTE-205 + UX-601).
 *
 * Three routes, all project-scoped (and therefore mirrored under `/api/v1/p/:projectId/…`):
 *  - `POST /routing/simulate` — dry-run decision, writes nothing (ROUTE-205);
 *  - `GET`/`PUT /routing/policies` — read/write the global + project `routing` layers (UX-601);
 *  - `GET /routing/decisions/:taskId` — the decision journal for one task (UX-601).
 *
 * The simulator answers "what WOULD routing do?" without starting anything. The policies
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
} from '@open-mercato/cezar-contract';

import type { BackendCheck } from '../core/backend-detect.ts';
import { projectAnalyticsTaskRow } from '../ops/analytics.ts';
import { readRoutingDecisions } from '../routing/decision-journal.ts';
import { buildCapabilityRegistry } from '../routing/capability-registry.ts';
import { classifyTaskByRules } from '../routing/task-classifier.ts';
import { projectLearnedOutcomeRow } from '../routing/learned-recommender.ts';
import {
  readLearnedPreferences,
  readOutcomeObservations,
  readStoredQuotaObservations,
} from '../routing/live-facts.ts';
import {
  isLearnedRecommenderEnabled,
  loadRoutingPolicyInput,
  loadRoutingRecommender,
  resolveRoutingPolicy,
  routingEnvFlag,
  routingLearnedEnvFlag,
  writeGlobalRoutingPolicy,
  writeProjectRoutingPolicy,
} from '../routing/policy.ts';
import { simulateRouting } from '../routing/simulator.ts';
import type { ProjectContext } from './project-context.ts';
import { jsonZodValidator, paramZodValidator } from './validators.ts';

type RoutingApiEnv = { Variables: { project: ProjectContext } };

export interface RoutingRoutesDeps {
  /**
   * The environment probe (ROUTE-201's availability fact). The server passes the health cache's
   * checks, so a simulation reuses the warm snapshot instead of spawning every CLI again.
   */
  probes: () => Promise<readonly BackendCheck[]>;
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
    .post('/routing/simulate', jsonZodValidator(routingSimulateRequestSchema), async (c) => {
      const body = c.req.valid('json');
      const { root: repoRoot } = c.get('project');
      const now = Date.now();

      // The same probe the health snapshot uses — the CLI availability facts, never invented.
      const checks = await deps.probes();
      const registry = buildCapabilityRegistry(checks);
      const quota = await readStoredQuotaObservations(repoRoot, now);
      // ROUTE-210 / ROUTE-211 — same outcomes + optional learned prefs the live queue reads.
      const project = c.get('project');
      const settledRuns = project.store.listRuns();
      const { byBackend: outcomes } = readOutcomeObservations(
        settledRuns.map((r) => projectAnalyticsTaskRow(project.id, r)),
      );

      const metadata = {
        ...(body.riskOverride ? { riskOverride: body.riskOverride } : {}),
        ...(body.labels ? { labels: body.labels } : {}),
      };

      const recommender = loadRoutingRecommender({ repoRoot });
      const learnedOn = isLearnedRecommenderEnabled({ recommender });
      const classificationPreview = classifyTaskByRules({
        task: body.task,
        metadata: Object.keys(metadata).length > 0 ? metadata : undefined,
      });
      const learned = learnedOn
        ? readLearnedPreferences(
            settledRuns.map((r) => projectLearnedOutcomeRow(project.id, r)),
            {
              riskClass: classificationPreview.riskClass,
              ...(recommender?.minSamples !== undefined
                ? { minSamples: recommender.minSamples }
                : {}),
            },
          ).byBackend
        : undefined;

      const simulation = simulateRouting({
        // A simulation is not a task, so it borrows no run id and joins no journal.
        taskId: 'routing-simulation',
        task: body.task,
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
        policy: loadRoutingPolicyInput({ repoRoot }),
        registry,
        quota,
        outcomes,
        ...(learned ? { learned } : {}),
        now,
      });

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
