/**
 * ROUTE-205 — the dry-run simulator: what routing WOULD decide, without deciding anything.
 *
 * It owns NO new decision logic. Every fact it consumes is one the live router already reads —
 * the capability registry (ROUTE-201), the classifier (ROUTE-202), the policy resolver
 * (ROUTE-203), the quota observations (ROUTE-207) — and the answer it returns is the router's own
 * `routeTask` output (ROUTE-204), so the simulator and the queue cannot disagree: the simulator
 * is the SAME function over the SAME inputs, minus the parts that touch the world.
 *
 * What it deliberately does NOT do, because the acceptance demands it:
 *  - it starts no run, no agent and no git operation (there is no runner, no worktree and no
 *    `gh` anywhere on this path — the only I/O is the caller's reading of the facts);
 *  - it writes no decision record. The journal (ROUTE-204) is the record of decisions that
 *    HAPPENED; a simulation that appended to it would make the history lie.
 *
 * Pure over its input: no clock of its own (`now` is injected, like the router's) and no I/O, so
 * the same text always yields the same answer.
 */

import type { RoutingSimulation } from '@open-mercato/cezar-contract';
import type { RunnerId } from '../core/agent-runner.ts';
import { capabilitySignal, type BackendCapabilities } from './capability-registry.ts';
import { resolveRoutingPolicy, type RoutingPolicyInput, type RoutingStrategy } from './policy.ts';
import {
  routeTask,
  ROUTER_POLICY_VERSION,
  type RouterCandidate,
  type RouterCandidateObservations,
} from './router.ts';
import { mergeCandidateObservations } from './live-facts.ts';
import { classifyTaskByRules, type TaskClassification } from './task-classifier.ts';
import type { QuotaObservation } from './quota-observations.ts';

export interface RoutingSimulationInput {
  /** Precomputed classification for LLM routing; legacy callers may omit it. */
  classification?: TaskClassification;
  /** The id the decision record carries. A simulation is not a run, so it is not a run id. */
  taskId: string;
  /** The task text — the only thing the simulator reads out of the request. */
  task: string;
  /** The task's own metadata (TASK-101): the risk override and the labels. */
  metadata?: { riskOverride?: TaskClassification['riskClass']; labels?: string[] };
  /**
   * The task's own strategy. An explicit Auto strategy is what ENABLES auto for that task
   * (ROUTE-203's layer 5), so asking for `balanced` simulates exactly what an Auto task with
   * that strategy resolves to. Absent means "whatever this workspace resolves to".
   */
  strategy?: RoutingStrategy;
  /** The task's manual selection — simulated as the task layer's manual choice. */
  manualRunner?: RunnerId;
  manualModel?: string;
  /** A workflow step's explicit choice, which outranks the router's pick. */
  workflow?: { runner?: RunnerId; model?: string };
  /**
   * The policy layers the resolver reads (env, global config, project config). The caller
   * loads them; the simulator never touches the filesystem.
   */
  policy: Omit<RoutingPolicyInput, 'task' | 'workflow'>;
  /** The candidate field (ROUTE-201's registry) the router picks from. */
  registry: readonly BackendCapabilities[];
  /** Quota readings per backend (ROUTE-207). Absent = no evidence at all, never a guess. */
  quota?: Partial<Record<RunnerId, QuotaObservation>>;
  /**
   * Outcome observations per backend (ROUTE-210). Absent = every cost/reliability/
   * latency factor stays neutral — never a guessed rank.
   */
  outcomes?: Partial<Record<RunnerId, RouterCandidateObservations>>;
  /**
   * ROUTE-211 — learned preference scores (0..1) per backend for the task's risk
   * class. Absent = no soft blend. Deny/allow still filter before scoring.
   */
  learned?: Partial<Record<RunnerId, number>>;
  /** Policy denylist — applied before any score, including learned. */
  deny?: readonly RunnerId[];
  /** Policy allowlist — when set, only these backends may be chosen. */
  allow?: readonly RunnerId[];
  /** Injected clock — the reset checks and the record's `decidedAt`. */
  now?: number;
}

/** The registry view of one backend, with the fact that made it (un)usable. */
function simulationCandidate(
  entry: BackendCapabilities,
  quota: QuotaObservation | undefined,
): RoutingSimulation['candidates'][number] {
  const unavailable = capabilitySignal([entry], entry.backend, 'available');
  return {
    backend: entry.backend,
    available: entry.available,
    ...(entry.version ? { version: entry.version } : {}),
    ...(entry.available ? {} : { hint: unavailable?.reason ?? `${entry.backend} CLI was not detected on this host` }),
    ...(quota
      ? { quota: { state: quota.state, source: quota.source, reliability: quota.reliability } }
      : {}),
  };
}

/**
 * Simulate one routing decision. Total over legal inputs: it never throws, and it always
 * answers — a policy that is disabled, manual or errored comes back as `passthrough` with the
 * reason, and a candidate field with nothing runnable in it comes back as `blocked`.
 */
export function simulateRouting(input: RoutingSimulationInput): RoutingSimulation {
  const now = input.now ?? Date.now();
  const resolution = resolveRoutingPolicy({
    ...input.policy,
    task: {
      ...(input.strategy ? { strategy: input.strategy } : {}),
      ...(input.manualRunner ? { manualRunner: input.manualRunner } : {}),
      ...(input.manualModel ? { manualModel: input.manualModel } : {}),
    },
    ...(input.workflow ? { workflow: input.workflow } : {}),
  });
  const classification = input.classification ?? classifyTaskByRules({
    task: input.task,
    metadata: {
      ...(input.metadata?.riskOverride ? { riskOverride: input.metadata.riskOverride } : {}),
      ...(input.metadata?.labels ? { labels: input.metadata.labels } : {}),
    },
  });

  const candidates: RouterCandidate[] = input.registry.map((entry) => {
    const observations = mergeCandidateObservations(
      input.outcomes?.[entry.backend],
      input.learned?.[entry.backend],
    );
    return {
      backend: entry.backend,
      capabilities: entry,
      ...(input.quota?.[entry.backend] ? { quota: input.quota[entry.backend] } : {}),
      ...(observations ? { observations } : {}),
    };
  });

  const outcome = routeTask({
    taskId: input.taskId,
    resolution,
    classification,
    candidates,
    ...(input.deny ? { deny: input.deny } : {}),
    ...(input.allow ? { allow: input.allow } : {}),
    now,
  });

  const decision = outcome.status === 'passthrough' ? null : outcome.decision;
  return {
    status: outcome.status,
    mode: resolution.mode,
    ...(resolution.mode === 'disabled' ? { reason: resolution.reason } : {}),
    ...(resolution.mode === 'error' ? { reason: resolution.error } : {}),
    ...(resolution.mode === 'manual'
      ? {
          reason: resolution.runner
            ? `the task selected ${resolution.runner} itself — routing stands down`
            : 'the task asked for manual routing — today’s backend choice stands',
        }
      : {}),
    ...(resolution.mode === 'auto' ? { strategy: resolution.strategy } : {}),
    classification,
    decision,
    candidates: input.registry.map((entry) => simulationCandidate(entry, input.quota?.[entry.backend])),
    routerVersion: ROUTER_POLICY_VERSION,
    simulatedAt: now,
  };
}
