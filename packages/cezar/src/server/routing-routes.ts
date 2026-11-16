/**
 * ROUTE-205 — the routing simulator's HTTP surface.
 *
 * One route: `POST /api/v1/routing/simulate` (and its project-scoped mirror). It answers "what
 * would routing do with this task?" and NOTHING else — it starts no run, no agent and no git
 * operation, and it writes no decision record (the journal is the history of decisions that
 * happened; a simulation that appended to it would make the history lie).
 *
 * The answer is the router's OWN decision (ROUTE-204) over the router's OWN facts: the capability
 * registry built from the environment probe (ROUTE-201), the quota observations already stored on
 * this machine (ROUTE-207), the policy layers this project resolves under (ROUTE-203) and the
 * rule-based classification of the text (ROUTE-202). The simulator adds no rule of its own, so
 * the simulator and the queue cannot disagree.
 *
 * Project-scoped: the project owns its policy layer (`.ai/cezar/config.json`) and its account
 * selection, so the answer belongs to the project the request names. The family is mounted in the
 * project table, which gives it the `/api/v1/routing/simulate` and `/api/v1/p/:projectId/…`
 * spellings the route-parity guard keeps identical.
 */

import { Hono } from 'hono';
import { routingSimulateRequestSchema, routingSimulationSchema } from '@open-mercato/cezar-contract';

import type { BackendCheck } from '../core/backend-detect.ts';
import { buildCapabilityRegistry } from '../routing/capability-registry.ts';
import { readStoredQuotaObservations } from '../routing/live-facts.ts';
import { loadRoutingPolicyInput } from '../routing/policy.ts';
import { simulateRouting } from '../routing/simulator.ts';
import type { ProjectContext } from './project-context.ts';
import { jsonZodValidator } from './validators.ts';

type RoutingApiEnv = { Variables: { project: ProjectContext } };

export interface RoutingRoutesDeps {
  /**
   * The environment probe (ROUTE-201's availability fact). The server passes the health cache's
   * checks, so a simulation reuses the warm snapshot instead of spawning every CLI again.
   */
  probes: () => Promise<readonly BackendCheck[]>;
}

/**
 * The simulator route family. `deps.probes` is the only injection point, so the route can be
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

      const metadata = {
        ...(body.riskOverride ? { riskOverride: body.riskOverride } : {}),
        ...(body.labels ? { labels: body.labels } : {}),
      };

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
        now,
      });

      c.header('Cache-Control', 'no-store');
      return c.json(routingSimulationSchema.parse(simulation));
    });
}
