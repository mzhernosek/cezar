/**
 * ROUTE-204 — the deterministic router, its explanation and the decision record.
 *
 * It owns NO new mechanism and invents NO measurements: eligibility comes from
 * the capability registry (ROUTE-201), the risk class from the classifier
 * (ROUTE-202), enablement/strategy/overrides from the policy resolver
 * (ROUTE-203), and quota runnable-ness from the observations (ROUTE-207). What
 * is new here is the ONE decision those facts feed — the FR-203 shape:
 * filter the candidates, score the survivors under the strategy's weights,
 * pick the winner, and record WHY (version + reasons) so UX-601 can answer
 * «Почему выбран этот агент?» and ROUTE-205 can replay the same pick.
 *
 * Determinism is the acceptance: the same inputs always give the same decision,
 * and the candidates' array order is never read. Every tie is broken by the
 * candidate's OWN identity (backend/account/model key), so shuffling the input
 * reshuffles nothing in the record — «смена порядка кандидатов не меняет
 * победителя».
 *
 * Without a measurement a factor scores NEUTRAL (0.5), never an invented rank —
 * the spec's «нейтральные значения, а не выдуманные ранги». The per-strategy
 * WEIGHTS below are policy, not evidence; they are versioned by
 * `ROUTER_POLICY_VERSION` and overridable per call.
 *
 * Zero runnable candidates is a BLOCKED outcome (`NO_ELIGIBLE_AGENT`), never a
 * silent failure — the acceptance's «отсутствующий кандидат блокирует Auto».
 *
 * Pure over its input: no I/O, and the clock is injected (`now`), so the live
 * queue (ROUTE-206) and the simulator (ROUTE-205) cannot disagree.
 */

import { runnerSchema } from '@open-mercato/cezar-contract';
import { z } from 'zod';
import { isRunnerId, type RunnerId } from '../core/agent-runner.ts';
import { capabilitySignal, type BackendCapabilities } from './capability-registry.ts';
import { AUTO_STRATEGIES, type AutoStrategy, type RoutingResolution } from './policy.ts';
import {
  quotaReliabilitySchema,
  quotaSourceSchema,
  quotaStateSchema,
  quotaWindowReset,
  type QuotaObservation,
} from './quota-observations.ts';
import { riskClassSchema, type TaskClassification } from './task-classifier.ts';

/**
 * Bumped when the ranking semantics or the weight table change, so a journaled
 * decision (see `decision-journal.ts`) stays interpretable against the policy
 * that produced it — the spec's versioned `RoutingDecision`.
 */
export const ROUTER_POLICY_VERSION = 1;

/** The scored factors, in the FIXED order arithmetic runs in — float sums are order-sensitive. */
export const SCORE_FACTORS = ['cost', 'reliability', 'latency', 'quotaHeadroom'] as const;
export type ScoreFactor = (typeof SCORE_FACTORS)[number];

/** The score an UNMEASURED factor contributes — neutral, never a guess. */
export const NEUTRAL_FACTOR = 0.5;

/**
 * Weight table per strategy (policy defaults, not measurements): economy
 * chases cheap capacity, quality chases observed reliability, balanced mixes,
 * and `custom` starts flat for the user to override via `RouteTaskInput.weights`.
 */
export const STRATEGY_WEIGHTS: Record<AutoStrategy, Record<ScoreFactor, number>> = {
  economy: { cost: 0.6, reliability: 0.1, latency: 0.1, quotaHeadroom: 0.2 },
  balanced: { cost: 0.3, reliability: 0.25, latency: 0.15, quotaHeadroom: 0.3 },
  quality: { cost: 0.1, reliability: 0.5, latency: 0.1, quotaHeadroom: 0.3 },
  custom: { cost: 0.25, reliability: 0.25, latency: 0.25, quotaHeadroom: 0.25 },
};

const factorValueSchema = z.object({ value: z.number(), neutral: z.boolean() });
export type FactorValue = z.infer<typeof factorValueSchema>;

/** A candidate that survived filtering, ranked — the journal keeps the whole list. */
const routedCandidateSchema = z.object({
  backend: runnerSchema,
  model: z.string().optional(),
  accountId: z.string().optional(),
  score: z.number(),
  factors: z.object({
    cost: factorValueSchema,
    reliability: factorValueSchema,
    latency: factorValueSchema,
    quotaHeadroom: factorValueSchema,
  }),
  /** The quota reading behind `factors.quotaHeadroom`, for the decision record. */
  quota: z
    .object({ state: quotaStateSchema, source: quotaSourceSchema, reliability: quotaReliabilitySchema })
    .optional(),
});
export type RoutedCandidate = z.infer<typeof routedCandidateSchema>;

/** A candidate that did NOT survive filtering, and why — never silently dropped. */
const excludedCandidateSchema = z.object({
  /** The raw id: an unknown backend string must still be diagnosable in the record. */
  backend: z.string(),
  model: z.string().optional(),
  accountId: z.string().optional(),
  reason: z.string().min(1),
});
export type ExcludedCandidate = z.infer<typeof excludedCandidateSchema>;

/** One policy-trace entry — mirrors `PolicyTraceEntry` (ROUTE-203) for persistence. */
const policyTraceEntrySchema = z.object({
  field: z.enum(['enabled', 'strategy', 'model', 'workflow']),
  layer: z.enum(['env', 'task', 'workflow', 'project', 'global', 'builtin']),
  value: z.string(),
});

/**
 * The versioned decision record — the journal's unit. Deliberately carries NO
 * task text and NO secret-bearing field: ids, versions, scores and reasons only
 * (the classification's matched fragments stay out with it).
 */
export const routingDecisionSchema = z.object({
  version: z.number().int(),
  taskId: z.string().min(1),
  decidedAt: z.number(),
  strategy: z.enum(AUTO_STRATEGIES),
  riskClass: riskClassSchema,
  classificationSource: z.enum(['rules', 'classifier', 'classifier-fallback']),
  modelLocked: z.boolean(),
  workflowOverride: z
    .object({ runner: runnerSchema.optional(), model: z.string().optional() })
    .optional(),
  policyTrace: z.array(policyTraceEntrySchema).optional(),
  /** Ranked best-first; a suffix of the input order is never observable here. */
  eligible: z.array(routedCandidateSchema),
  excluded: z.array(excludedCandidateSchema),
  choice: routedCandidateSchema.nullable(),
  reasons: z.array(z.string().min(1)),
  blockedReason: z.literal('NO_ELIGIBLE_AGENT').optional(),
});
export type RoutingDecision = z.infer<typeof routingDecisionSchema>;

/** Optional measured factors: 0..1, higher is better; absent = neutral. */
export interface RouterCandidateObservations {
  cost?: number;
  reliability?: number;
  latency?: number;
}

export interface RouterCandidate {
  backend: RunnerId;
  model?: string;
  accountId?: string;
  /** The backend's registry entry (ROUTE-201) — availability lives here. */
  capabilities: BackendCapabilities;
  /** The account's quota reading (ROUTE-207); absent = no evidence at all. */
  quota?: QuotaObservation;
  observations?: RouterCandidateObservations;
}

export interface RouteTaskInput {
  taskId: string;
  /** The policy resolution (ROUTE-203); only `auto` reaches the router. */
  resolution: RoutingResolution;
  /** The classification (ROUTE-202); only the risk class and its source are recorded. */
  classification: TaskClassification;
  candidates: readonly RouterCandidate[];
  /** Per-factor weight overrides on top of the strategy's defaults — policy, not measurement. */
  weights?: Partial<Record<ScoreFactor, number>>;
  /** FR-202 custom-strategy backend lists: when set, only these backends may be chosen. */
  allow?: readonly RunnerId[];
  deny?: readonly RunnerId[];
  /** Injected clock, for the reset checks and the record's `decidedAt`. */
  now?: number;
}

export type RouteTaskOutcome =
  | { status: 'selected'; decision: RoutingDecision }
  | { status: 'blocked'; decision: RoutingDecision }
  /** Manual/disabled/error keep today's pre-routing path — the resolver owns the reason. */
  | { status: 'passthrough'; resolution: RoutingResolution };

interface ScoredCandidate {
  candidate: RouterCandidate;
  score: number;
  factors: Record<ScoreFactor, FactorValue>;
}

function clamp01(n: number): number {
  return Math.min(1, Math.max(0, n));
}

function round6(n: number): number {
  return Math.round(n * 1e6) / 1e6;
}

/** A measured factor: any finite number is clamped into 0..1, anything else is neutral. */
function factorFromObservation(observed: number | undefined): FactorValue {
  return typeof observed === 'number' && Number.isFinite(observed)
    ? { value: clamp01(observed), neutral: false }
    : { value: NEUTRAL_FACTOR, neutral: true };
}

/**
 * Quota headroom, from the ROUTE-207 reading only: a provider-reported
 * `usedPercent` becomes `1 - share` (20% used = 0.8 headroom); an explicit
 * `available` state is full headroom; anything else is neutral — no numbers are
 * computed that no provider reported.
 */
function quotaHeadroomFactor(quota: QuotaObservation | undefined): FactorValue {
  if (!quota) return { value: NEUTRAL_FACTOR, neutral: true };
  if (quota.usedPercent !== undefined) return { value: clamp01(1 - quota.usedPercent / 100), neutral: false };
  if (quota.state === 'available') return { value: 1, neutral: false };
  return { value: NEUTRAL_FACTOR, neutral: true };
}

function factorValue(candidate: RouterCandidate, factor: ScoreFactor): FactorValue {
  if (factor === 'quotaHeadroom') return quotaHeadroomFactor(candidate.quota);
  return factorFromObservation(candidate.observations?.[factor]);
}

function resolveWeights(strategy: AutoStrategy, overrides: RouteTaskInput['weights']): Record<ScoreFactor, number> {
  const weights = { ...STRATEGY_WEIGHTS[strategy] };
  for (const factor of SCORE_FACTORS) {
    const override = overrides?.[factor];
    if (typeof override === 'number' && Number.isFinite(override)) weights[factor] = Math.max(0, override);
  }
  return weights;
}

function scoreCandidate(candidate: RouterCandidate, weights: Record<ScoreFactor, number>): ScoredCandidate {
  const factors = {} as Record<ScoreFactor, FactorValue>;
  let weighted = 0;
  let total = 0;
  for (const factor of SCORE_FACTORS) {
    const value = factorValue(candidate, factor);
    factors[factor] = value;
    weighted += weights[factor] * value.value;
    total += weights[factor];
  }
  // A zero-weight policy scores everyone neutral — factors stay recorded, ranks do not pretend.
  return { candidate, score: round6(total > 0 ? weighted / total : NEUTRAL_FACTOR), factors };
}

/** The candidate's identity — the ONLY tie-break input, so array order never matters. */
function candidateKey(candidate: RouterCandidate): string {
  return `${candidate.backend}\u0000${candidate.accountId ?? ''}\u0000${candidate.model ?? ''}`;
}

function cmpStrings(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

/**
 * Why a candidate may not run NOW. Every exclusion names its reason — the
 * blocked record is a diagnosis, not a shrug.
 */
function exclusionReason(
  candidate: RouterCandidate,
  input: RouteTaskInput,
  overrideRunner: RunnerId | undefined,
  now: number,
): string | undefined {
  if (!isRunnerId(String(candidate.backend))) return 'unknown backend id — not a registered runner';
  if (input.deny?.includes(candidate.backend)) return 'excluded by the policy denylist';
  if (input.allow && !input.allow.includes(candidate.backend)) return 'not in the policy allowlist';
  // An explicit step choice outranks the router's pick (gap analysis): it NARROWS
  // the field instead of being second-guessed by a lower-ranked alternative.
  if (overrideRunner && candidate.backend !== overrideRunner) {
    return `the workflow step explicitly requested ${overrideRunner} — routing defers to it`;
  }
  if (!candidate.capabilities.available) {
    const signal = capabilitySignal([candidate.capabilities], candidate.backend, 'available');
    return signal?.reason ? `CLI not detected: ${signal.reason}` : 'CLI not detected';
  }
  const quota = candidate.quota;
  if (quota) {
    if (quota.state === 'auth') {
      return 'account authentication failed — the backend cannot run until it is re-authenticated';
    }
    if ((quota.state === 'exhausted' || quota.state === 'throttled') && !quotaWindowReset(quota, now)) {
      return `quota ${quota.state} — window not lifted yet${quota.resetAt ? ` (resets at ${new Date(quota.resetAt).toISOString()})` : ''}`;
    }
  }
  return undefined;
}

function toRoutedCandidate(scored: ScoredCandidate): RoutedCandidate {
  const candidate = scored.candidate;
  return {
    backend: candidate.backend,
    ...(candidate.model ? { model: candidate.model } : {}),
    ...(candidate.accountId ? { accountId: candidate.accountId } : {}),
    score: scored.score,
    factors: scored.factors,
    ...(candidate.quota
      ? {
          quota: {
            state: candidate.quota.state,
            source: candidate.quota.source,
            reliability: candidate.quota.reliability,
          },
        }
      : {}),
  };
}

function factorText(factor: ScoreFactor, value: FactorValue): string {
  return `${factor} ${value.value.toFixed(2)}${value.neutral ? ' (no measurement)' : ''}`;
}

/** The «Почему выбран этот агент?» record — every line is a real, sourced factor. */
function explainChoice(
  winner: ScoredCandidate,
  eligibleCount: number,
  input: RouteTaskInput,
  resolution: Extract<RoutingResolution, { mode: 'auto' }>,
  weights: Record<ScoreFactor, number>,
): string[] {
  const candidate = winner.candidate;
  const reasons: string[] = [];
  reasons.push(
    `available: ${candidate.backend} CLI detected${candidate.capabilities.version ? ` (${candidate.capabilities.version})` : ''} (detectEnvironment)`,
  );
  reasons.push(
    candidate.quota
      ? `quota: ${candidate.quota.state} (source ${candidate.quota.source}, reliability ${candidate.quota.reliability})`
      : 'quota: no observation — neutral, not a guess',
  );
  reasons.push(
    `score ${winner.score.toFixed(3)} under ${resolution.strategy} weights (router policy v${ROUTER_POLICY_VERSION}: ` +
      SCORE_FACTORS.map((f) => `${f}=${weights[f]}`).join(', ') +
      `): ${SCORE_FACTORS.map((f) => factorText(f, winner.factors[f])).join(', ')}`,
  );
  reasons.push(
    `ranked #1 of ${eligibleCount} eligible candidate(s); ties are broken by the backend/account/model key, never by input order`,
  );
  reasons.push(`risk class ${input.classification.riskClass} (classification: ${input.classification.source})`);
  if (resolution.modelLocked) {
    reasons.push('model selection stays with the backend (agentModelsLocked) — routing picks the runner only');
  }
  if (resolution.workflowOverride?.runner) {
    reasons.push(`the workflow step explicitly requested ${resolution.workflowOverride.runner} — routing deferred to it`);
  } else if (resolution.workflowOverride?.model) {
    reasons.push(`the workflow step pinned model ${resolution.workflowOverride.model}`);
  }
  return reasons;
}

function explainBlocked(input: RouteTaskInput, excluded: readonly ExcludedCandidate[]): string[] {
  if (input.candidates.length === 0) {
    return ['blocked: NO_ELIGIBLE_AGENT — no candidates were provided, so Auto cannot pick a backend'];
  }
  const detail = excluded.map((entry) => `${entry.backend}: ${entry.reason}`).join('; ');
  return [`blocked: NO_ELIGIBLE_AGENT — 0 of ${excluded.length} candidate(s) runnable: ${detail}`];
}

/**
 * Route one task. Total over legal inputs: it never throws and never returns
 * `undefined` — non-auto resolutions pass through untouched, and an empty
 * runnable field comes back as an explicit BLOCKED decision.
 */
export function routeTask(input: RouteTaskInput): RouteTaskOutcome {
  const { resolution } = input;
  if (resolution.mode !== 'auto') return { status: 'passthrough', resolution };

  const now = input.now ?? Date.now();
  const strategy = resolution.strategy;
  const weights = resolveWeights(strategy, input.weights);
  const overrideRunner = resolution.workflowOverride?.runner;

  const scored: ScoredCandidate[] = [];
  const excluded: ExcludedCandidate[] = [];
  for (const candidate of input.candidates) {
    const reason = exclusionReason(candidate, input, overrideRunner, now);
    if (reason) {
      excluded.push({
        backend: String(candidate.backend),
        ...(candidate.model ? { model: candidate.model } : {}),
        ...(candidate.accountId ? { accountId: candidate.accountId } : {}),
        reason,
      });
    } else {
      scored.push(scoreCandidate(candidate, weights));
    }
  }

  // Rank by CONTENT only: score desc, then the candidate's own identity key,
  // then its serialized form (only reachable for duplicate identities). The
  // candidates' array position is never compared.
  scored.sort(
    (a, b) =>
      b.score - a.score ||
      cmpStrings(candidateKey(a.candidate), candidateKey(b.candidate)) ||
      cmpStrings(JSON.stringify(a.candidate), JSON.stringify(b.candidate)),
  );
  excluded.sort(
    (a, b) => cmpStrings(a.backend, b.backend) || cmpStrings(a.reason, b.reason),
  );

  // Collapse duplicate identities to their best-scoring entry — the survivor is
  // the same regardless of which position the duplicate held in the input.
  const eligibleScored: ScoredCandidate[] = [];
  const seen = new Set<string>();
  for (const entry of scored) {
    const key = candidateKey(entry.candidate);
    if (seen.has(key)) continue;
    seen.add(key);
    eligibleScored.push(entry);
  }
  const eligible = eligibleScored.map(toRoutedCandidate);
  const choice = eligible[0] ?? null;

  const decision: RoutingDecision = {
    version: ROUTER_POLICY_VERSION,
    taskId: input.taskId,
    decidedAt: now,
    strategy,
    riskClass: input.classification.riskClass,
    classificationSource: input.classification.source,
    modelLocked: resolution.modelLocked,
    ...(resolution.workflowOverride ? { workflowOverride: resolution.workflowOverride } : {}),
    ...(resolution.trace.length > 0 ? { policyTrace: resolution.trace } : {}),
    eligible,
    excluded,
    choice,
    reasons: choice ? explainChoice(eligibleScored[0] as ScoredCandidate, eligible.length, input, resolution, weights) : explainBlocked(input, excluded),
    ...(choice ? {} : { blockedReason: 'NO_ELIGIBLE_AGENT' as const }),
  };
  return { status: choice ? 'selected' : 'blocked', decision };
}
