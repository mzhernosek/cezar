import { z } from 'zod';

import { runnerSchema } from './health.ts';

/**
 * The routing contract (ROUTE-201..207, ROUTE-205).
 *
 * Every shape the router, the classifier, the policy resolver and the simulator speak lives HERE,
 * once: the service modules (`packages/cezar/src/routing/*`) import these schemas and re-export
 * them, so the HTTP surface, the decision journal and the cockpit all read the SAME definition.
 * A second copy of a decision shape is exactly the drift the contract package exists to remove —
 * and the simulator's answer has to be byte-comparable with the live router's decision, which is
 * only true if both are the same schema.
 *
 * The vocabularies are the ones the product already speaks: the risk classes are the task
 * metadata's `riskOverride` (TASK-101), the strategies are `taskMetadata.strategy`, and the
 * runner ids are the contract's own `runnerSchema`.
 */

/** The risk classes — the same closed set as `taskMetadata.riskOverride` (TASK-101). */
export const routingRiskClassSchema = z.enum(['low', 'medium', 'high']);
export type RoutingRiskClass = z.infer<typeof routingRiskClassSchema>;

/** One classification rule that fired (or was considered and did not). */
export const routingClassificationSignalSchema = z.object({
  rule: z.string().min(1),
  risk: routingRiskClassSchema,
  /** The exact input fragment that triggered the rule, when it fired. */
  matched: z.string().optional(),
});
export type RoutingClassificationSignal = z.infer<typeof routingClassificationSignalSchema>;

/** How a classification was reached — rules, a classifier answer, or rules after one failed. */
export const routingClassificationSourceSchema = z.enum(['rules', 'classifier', 'classifier-fallback', 'llm', 'unclassified']);

/** The classification the router reads the risk class from (ROUTE-202). */
export const routingClassificationSchema = z.object({
  riskClass: routingRiskClassSchema,
  source: routingClassificationSourceSchema,
  signals: z.array(routingClassificationSignalSchema),
  /** Why the classifier's answer was not used. Present only on `classifier-fallback`. */
  fallbackReason: z.string().optional(),
});
export type RoutingClassification = z.infer<typeof routingClassificationSchema>;

/** What the router may admit/defer on. `auth` is the account's state, not a quota one. */
export const routingQuotaStateSchema = z.enum(['available', 'throttled', 'exhausted', 'auth', 'unknown']);
export type RoutingQuotaState = z.infer<typeof routingQuotaStateSchema>;

/** Where a quota observation came from — never a source without a name. */
export const routingQuotaSourceSchema = z.enum(['agent-failure-classifier', 'usage-windows', 'none']);
export type RoutingQuotaSource = z.infer<typeof routingQuotaSourceSchema>;

/** How confirmed a reading is: a parsed marker beats prose, prose beats nothing. */
export const routingQuotaReliabilitySchema = z.enum(['confirmed', 'reported', 'unknown']);
export type RoutingQuotaReliability = z.infer<typeof routingQuotaReliabilitySchema>;

/** The strategies routing may choose for; `manual` keeps the pre-routing path. */
export const routingStrategySchema = z.enum(['manual', 'economy', 'balanced', 'quality', 'custom']);
export type RoutingStrategy = z.infer<typeof routingStrategySchema>;

/** The subset of strategies the router picks under (`manual` never reaches it). */
export const routingAutoStrategySchema = z.enum(['economy', 'balanced', 'quality', 'custom']);
export type RoutingAutoStrategy = z.infer<typeof routingAutoStrategySchema>;

/** One policy-trace entry — where a resolved field came from. */
export const routingPolicyTraceEntrySchema = z.object({
  field: z.enum(['enabled', 'strategy', 'model', 'workflow']),
  layer: z.enum(['env', 'task', 'workflow', 'project', 'global', 'builtin']),
  value: z.string(),
});
export type RoutingPolicyTraceEntry = z.infer<typeof routingPolicyTraceEntrySchema>;

/**
 * What routing should do for one task (ROUTE-203).
 *
 * `disabled` and `manual` BOTH mean "keep the existing pre-routing path" — the distinction is
 * only the reason, for the decision history UX-601 shows. `auto` is the resolution the router
 * consumes; `error` is a policy that cannot be honoured (a locked model), never a silent
 * substitution.
 */
export const routingResolutionSchema = z.discriminatedUnion('mode', [
  z.object({
    mode: z.literal('disabled'),
    reason: z.string(),
    trace: z.array(routingPolicyTraceEntrySchema),
  }),
  z.object({
    mode: z.literal('error'),
    error: z.string(),
    trace: z.array(routingPolicyTraceEntrySchema),
  }),
  z.object({
    mode: z.literal('manual'),
    /** The task's explicit selection when it made one; absent means today's backend choice stands. */
    runner: runnerSchema.optional(),
    model: z.string().optional(),
    trace: z.array(routingPolicyTraceEntrySchema),
  }),
  z.object({
    mode: z.literal('auto'),
    strategy: routingAutoStrategySchema,
    /** `agentModelsLocked` — routing picks a backend only; the model stays the backends' own. */
    modelLocked: z.boolean(),
    /** A workflow step's explicit runner/model outranks the router's pick. */
    workflowOverride: z
      .object({ runner: runnerSchema.optional(), model: z.string().optional() })
      .optional(),
    trace: z.array(routingPolicyTraceEntrySchema),
  }),
]);
export type RoutingResolution = z.infer<typeof routingResolutionSchema>;

/** One scored factor: `value` in 0..1 and whether it was measured at all. */
export const routingFactorValueSchema = z.object({ value: z.number(), neutral: z.boolean() });
export type RoutingFactorValue = z.infer<typeof routingFactorValueSchema>;

/** The quota reading behind a candidate's headroom factor. */
export const routingQuotaReadingSchema = z.object({
  state: routingQuotaStateSchema,
  source: routingQuotaSourceSchema,
  reliability: routingQuotaReliabilitySchema,
});
export type RoutingQuotaReading = z.infer<typeof routingQuotaReadingSchema>;

/** A candidate that survived filtering, ranked — the decision keeps the whole list. */
export const routingCandidateSchema = z.object({
  backend: runnerSchema,
  model: z.string().optional(),
  accountId: z.string().optional(),
  score: z.number(),
  factors: z.object({
    cost: routingFactorValueSchema,
    reliability: routingFactorValueSchema,
    latency: routingFactorValueSchema,
    quotaHeadroom: routingFactorValueSchema,
  }),
  quota: routingQuotaReadingSchema.optional(),
});
export type RoutingCandidate = z.infer<typeof routingCandidateSchema>;

/** A candidate that did NOT survive filtering, and why — never silently dropped. */
export const routingExcludedCandidateSchema = z.object({
  /** The raw id: an unknown backend string must still be diagnosable in the record. */
  backend: z.string(),
  model: z.string().optional(),
  accountId: z.string().optional(),
  reason: z.string().min(1),
});
export type RoutingExcludedCandidate = z.infer<typeof routingExcludedCandidateSchema>;

/**
 * The versioned decision record (ROUTE-204) — the journal's unit and the simulator's answer.
 * Deliberately carries NO task text and NO secret-bearing field: ids, versions, scores and
 * reasons only.
 */
export const routingDecisionSchema = z.object({
  version: z.number().int(),
  taskId: z.string().min(1),
  decidedAt: z.number(),
  strategy: routingAutoStrategySchema,
  riskClass: routingRiskClassSchema,
  classificationSource: routingClassificationSourceSchema,
  modelLocked: z.boolean(),
  workflowOverride: z
    .object({ runner: runnerSchema.optional(), model: z.string().optional() })
    .optional(),
  policyTrace: z.array(routingPolicyTraceEntrySchema).optional(),
  /** Ranked best-first; a suffix of the input order is never observable here. */
  eligible: z.array(routingCandidateSchema),
  excluded: z.array(routingExcludedCandidateSchema),
  choice: routingCandidateSchema.nullable(),
  reasons: z.array(z.string().min(1)),
  blockedReason: z.literal('NO_ELIGIBLE_AGENT').optional(),
});
export type RoutingDecision = z.infer<typeof routingDecisionSchema>;

/**
 * The outcome of a LIVE routing decision as the run record carries it (ROUTE-206) — the
 * queue's slot reservation: which account the run was routed to, or that it is waiting out
 * a cooldown (`blockedUntil`) or was blocked outright (`blockedReason`). The full decision
 * (eligible/excluded lists, factors, reasons) stays in the decision journal; the record
 * keeps only what admission and restart recovery read, so a restart re-adopts the SAME
 * account instead of re-deciding.
 */
export const runRoutingOutcomeSchema = z.object({
  /** The router policy version that produced the decision (`ROUTER_POLICY_VERSION`). */
  version: z.number().int(),
  /** ISO instant the decision was made. */
  decidedAt: z.string().datetime(),
  /** The chosen backend/account. Absent on a blocked decision. */
  backend: runnerSchema.optional(),
  accountId: z.string().optional(),
  model: z.string().optional(),
  /** No candidate could run at all (FR-203's markBlocked). */
  blockedReason: z.literal('NO_ELIGIBLE_AGENT').optional(),
  /** Transient block: every available account is in a quota cooldown until this instant. */
  blockedUntil: z.string().datetime().optional(),
});
export type RunRoutingOutcome = z.infer<typeof runRoutingOutcomeSchema>;

/**
 * The simulator's request (ROUTE-205): the task text plus the choices a task would carry.
 *
 * `strategy` is the TASK's own strategy (TASK-101's `taskMetadata.strategy`), so asking for
 * `balanced` simulates exactly what an Auto task with that strategy resolves to — including the
 * fact that an explicit task strategy is what ENABLES auto for that task.
 */
export const routingSimulateRequestSchema = z.object({
  task: z.string().trim().min(1).max(20_000),
  strategy: routingAutoStrategySchema.optional(),
  riskOverride: routingRiskClassSchema.optional(),
  labels: z.array(z.string().trim().min(1).max(100)).max(100).optional(),
  /** The task's manual selection — simulated as `manualRunner`/`manualModel`. */
  manualRunner: runnerSchema.optional(),
  manualModel: z.string().trim().min(1).max(200).optional(),
  /** The workflow step's explicit choice — it outranks the router's pick. */
  workflowRunner: runnerSchema.optional(),
  workflowModel: z.string().trim().min(1).max(200).optional(),
});
export type RoutingSimulateRequest = z.infer<typeof routingSimulateRequestSchema>;

/** One backend the simulator could have chosen, with the fact that made it (un)usable. */
export const routingSimulationCandidateSchema = z.object({
  backend: runnerSchema,
  available: z.boolean(),
  version: z.string().optional(),
  /** Why the CLI was not detected — the probe's own hint, never invented. */
  hint: z.string().optional(),
  quota: routingQuotaReadingSchema.optional(),
});
export type RoutingSimulationCandidate = z.infer<typeof routingSimulationCandidateSchema>;

/**
 * The simulator's answer (ROUTE-205): the SAME decision the router would make, plus the
 * classification it was made from and the candidate field it was made over.
 *
 * `decision` is null exactly when the resolution was not `auto` — a disabled, manual or
 * errored policy keeps today's path, and there is no decision to report.
 */
export const routingSimulationSchema = z.object({
  status: z.enum(['selected', 'blocked', 'passthrough']),
  mode: z.enum(['auto', 'manual', 'disabled', 'error']),
  /** Why routing did not run (disabled) or which manual choice stands. */
  reason: z.string().optional(),
  strategy: routingAutoStrategySchema.optional(),
  classification: routingClassificationSchema,
  decision: routingDecisionSchema.nullable(),
  /** The candidate field the answer was made over, in registry order. */
  candidates: z.array(routingSimulationCandidateSchema),
  /** The router's policy version — the number the decision record carries. */
  routerVersion: z.number().int(),
  simulatedAt: z.number(),
});
export type RoutingSimulation = z.infer<typeof routingSimulationSchema>;

/**
 * Per-account concurrency caps (ROUTE-206 / UX-601), keyed the way admission keys an account:
 * `<backend>` or `<backend>:<accountId>`. Absent = uncapped (zero-config).
 */
export const routingConcurrencySchema = z.record(z.string().min(1), z.number().int().min(1).max(1000));
export type RoutingConcurrencyCaps = z.infer<typeof routingConcurrencySchema>;

/**
 * One soft/hard USD ceiling (ROUTE-209). Soft warns / prefers other candidates; hard refuses
 * unless `paidOverage` is explicitly true. Absent soft or hard = that side is uncapped.
 */
export const routingBudgetCapSchema = z
  .object({
    soft: z.number().positive().max(100_000).optional(),
    hard: z.number().positive().max(100_000).optional(),
  })
  .refine(
    (value) => value.soft === undefined || value.hard === undefined || value.soft <= value.hard,
    { message: 'soft budget must be ≤ hard budget' },
  );
export type RoutingBudgetCap = z.infer<typeof routingBudgetCapSchema>;

/**
 * Spend ceilings the router and the queue enforce (ROUTE-209 / FR-205).
 * Omit the whole object — or any nested cap — for today's uncapped behavior.
 * `paidOverage` defaults OFF: a hard ceiling is absolute until the admin sets `true`.
 */
export const routingBudgetsSchema = z.object({
  taskUsd: routingBudgetCapSchema.optional(),
  accountUsd: routingBudgetCapSchema.optional(),
  projectUsd: routingBudgetCapSchema.optional(),
  /** Explicit opt-in to continue past a hard USD ceiling. Absent / false = refuse. */
  paidOverage: z.boolean().optional(),
});
export type RoutingBudgets = z.infer<typeof routingBudgetsSchema>;

/**
 * ROUTE-211 — optional learned recommender from collected outcomes.
 * Absent / `enabled` not true → off (zero-config). `minSamples` defaults in the service.
 */
export const routingLearnedRecommenderSchema = z.object({
  /** Explicit opt-in. Absent / false = never bias Auto from learned preferences. */
  enabled: z.boolean().optional(),
  /** Settled runs required per (riskClass, backend) before a preference is measured. */
  minSamples: z.number().int().min(1).max(100).optional(),
});
export type RoutingLearnedRecommender = z.infer<typeof routingLearnedRecommenderSchema>;

/**
 * The optional `routing` key of either config file (ROUTE-203 / UX-601).
 * Closed on the wire: unknown keys are ignored at the boundary (file readers only need the
 * known fields; a passthrough index signature would make the HTTP response "wider" than the
 * route and break contract-parity).
 */
export const routingPolicyConfigSchema = z.object({
  enabled: z.boolean().optional(),
  /** Agent and model used for the LLM routing decision. */
  router: z.object({ runner: runnerSchema, model: z.string().trim().min(1).optional() }).optional(),
  strategy: routingStrategySchema.optional(),
  concurrency: routingConcurrencySchema.optional(),
  /** ROUTE-209 — soft/hard spend caps and the paid-overage switch (default off). */
  budgets: routingBudgetsSchema.optional(),
  /** ROUTE-211 — opt-in learned preferences from accepted/failed outcomes (default off). */
  recommender: routingLearnedRecommenderSchema.optional(),
});
export type RoutingPolicyConfig = z.infer<typeof routingPolicyConfigSchema>;
/**
 * GET /routing/policies (UX-601) — the layers Settings edits, plus the env hard switch and the
 * effective resolution WITHOUT a task (so the page can say "on/off here" before a simulate).
 */
export const routingPoliciesResponseSchema = z.object({
  global: routingPolicyConfigSchema.optional(),
  project: routingPolicyConfigSchema.optional(),
  env: z.object({
    /** Exact `0`/`1` when set; absent means the env does not decide. */
    CEZ_ROUTING: z.enum(['0', '1']).optional(),
    /** ROUTE-211 — exact `0`/`1` when set; absent means config alone decides. */
    CEZ_ROUTING_LEARNED: z.enum(['0', '1']).optional(),
  }),
  effective: z.object({
    mode: z.enum(['disabled', 'auto']),
    strategy: routingAutoStrategySchema.optional(),
    reason: z.string().optional(),
  }),
});
export type RoutingPoliciesResponse = z.infer<typeof routingPoliciesResponseSchema>;

/**
 * PUT /routing/policies (UX-601) — write the global and/or project `routing` key.
 * `null` clears that layer's key; omitted leaves it alone. At least one side is required.
 */
export const setRoutingPoliciesInputSchema = z
  .object({
    global: routingPolicyConfigSchema.nullable().optional(),
    project: routingPolicyConfigSchema.nullable().optional(),
  })
  .refine((value) => value.global !== undefined || value.project !== undefined, {
    message: 'global or project is required',
  });
export type SetRoutingPoliciesInput = z.infer<typeof setRoutingPoliciesInputSchema>;

/** GET /routing/decisions/:taskId (UX-601) — the journal lines for one task, oldest first. */
export const routingDecisionsResponseSchema = z.object({
  decisions: z.array(routingDecisionSchema),
});
export type RoutingDecisionsResponse = z.infer<typeof routingDecisionsResponseSchema>;

export const routingDecisionsParamSchema = z.object({
  taskId: z.string().trim().min(1).max(200),
});
export type RoutingDecisionsParam = z.infer<typeof routingDecisionsParamSchema>;
