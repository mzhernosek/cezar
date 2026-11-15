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

import type { RunnerId } from '../core/agent-runner.ts';
import type { BackendCheck } from '../core/backend-detect.ts';
import { buildCapabilityRegistry } from '../routing/capability-registry.ts';
import { loadRoutingPolicyInput } from '../routing/policy.ts';
import { observeQuotaFromWindows, type QuotaObservation } from '../routing/quota-observations.ts';
import { simulateRouting } from '../routing/simulator.ts';
import { defaultAgentAccountStore, loadAgentAccounts } from '../workspace/agent-accounts.ts';
import { selectProfile } from '../workspace/agent-profiles.ts';
import { latestUsageWindowsFor } from '../workspace/usage-windows.ts';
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

/** The providers whose usage windows this machine records (`usage-windows.ts` binds these two). */
const USAGE_PROVIDERS = ['claude', 'codex'] as const;

/**
 * The quota readings this machine already knows, per backend.
 *
 * Read-only and side-effect free: the stored windows are read as they are, and an account with
 * no stored window contributes NOTHING (the router treats an absent observation as neutral —
 * never as "no quota").
 */
async function readQuotaObservations(
  repoRoot: string,
  now: number,
): Promise<Partial<Record<RunnerId, QuotaObservation>>> {
  const out: Partial<Record<RunnerId, QuotaObservation>> = {};
  const store = await loadAgentAccounts().catch(() => defaultAgentAccountStore());
  for (const provider of USAGE_PROVIDERS) {
    const profile = selectProfile(store, { provider, repoRoot });
    const snapshot = latestUsageWindowsFor({
      provider,
      accountId: profile.id,
      profilePath: profile.path,
    });
    if (!snapshot) continue;
    out[provider] = observeQuotaFromWindows(snapshot, now);
  }
  return out;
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
      const quota = await readQuotaObservations(repoRoot, now);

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
