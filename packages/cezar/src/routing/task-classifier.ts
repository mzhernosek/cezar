/**
 * ROUTE-202 — the task classifier the router (ROUTE-204) will read the risk
 * class from.
 *
 * Two layers, one contract:
 *  - the RULE-BASED layer (`classifyTaskByRules`) is a pure function of the
 *    input: no clock, no randomness, no I/O — the same task text and metadata
 *    always produce the same classification. Its vocabulary is the one the
 *    product already speaks: the risk classes are `taskMetadataSchema`'s
 *    `riskOverride` (TASK-101), and the destructive/irreversible keywords are
 *    the ones AGENT_PROTOCOL.md and SDLC.md treat as requiring care.
 *  - the OPTIONAL classifier (a model turn, wired by ROUTE-203/206) may refine
 *    the answer, but it can only ever REPLACE the shape, not the guarantee: a
 *    timeout, a malformed response or a failed parse falls back to the same
 *    rule-based result, with the failure reason recorded. Routing never blocks
 *    on the classifier.
 */

import { z } from 'zod';
import type { TaskMetadata } from '@open-mercato/cezar-contract';

/** The risk classes — the same closed set as `taskMetadata.riskOverride` (TASK-101). */
export const riskClassSchema = z.enum(['low', 'medium', 'high']);
export type RiskClass = z.infer<typeof riskClassSchema>;

/** One rule that fired (or was considered and did not), for the decision trace. */
export const classificationSignalSchema = z.object({
  rule: z.string().min(1),
  risk: riskClassSchema,
  /** The exact input fragment that triggered the rule, when it fired. */
  matched: z.string().optional(),
});
export type ClassificationSignal = z.infer<typeof classificationSignalSchema>;

export const taskClassificationSchema = z.object({
  riskClass: riskClassSchema,
  /** How the answer was reached — rules, a classifier answer, or rules after one failed. */
  source: z.enum(['rules', 'classifier', 'classifier-fallback']),
  signals: z.array(classificationSignalSchema),
  /** Why the classifier's answer was not used. Present only on `classifier-fallback`. */
  fallbackReason: z.string().optional(),
});
export type TaskClassification = z.infer<typeof taskClassificationSchema>;

/** What a classifier turn is handed. Kept to text the run already owns. */
export interface ClassificationInput {
  task: string;
  metadata?: Pick<TaskMetadata, 'riskOverride' | 'labels'>;
}

/**
 * The explicit user override wins outright (TASK-101 owns its semantics); the
 * rules still run so the trace shows what they would have said.
 */
function overrideRisk(
  input: ClassificationInput,
  signals: ClassificationSignal[],
): TaskClassification | undefined {
  const riskOverride = input.metadata?.riskOverride;
  if (!riskOverride) return undefined;
  return {
    riskClass: riskOverride,
    source: 'rules',
    signals: [
      ...signals,
      { rule: 'riskOverride', risk: riskOverride, matched: riskOverride },
    ],
  };
}

/**
 * Rules are listed high-risk first: the highest class that fires wins, and an
 * equal-class tie resolves by this array's order — both fixed, so the answer
 * is a pure function of the input.
 */
const RULES: ReadonlyArray<{ name: string; risk: RiskClass; patterns: RegExp[] }> = [
  {
    // Irreversible or privilege-bearing actions — the phrases SDLC.md and
    // BACKWARD_COMPATIBILITY.md treat as never-automatic.
    name: 'irreversible-or-protected',
    risk: 'high',
    patterns: [
      /\bdeploy|release to (prod|production)|production\b/i,
      /\bpush|force[- ]?push\b/i,
      /\bdelete|remove|drop|truncate|purge\b/i,
      /\bsecret|credential|api[- ]?key|token|password\b/i,
      /\bmigrate(ion)?\b/i,
      /\bdisable|bypass|override (the )?(guard|check|permission)/i,
    ],
  },
  {
    // Cross-cutting changes a review must actually read.
    name: 'broad-change',
    risk: 'medium',
    patterns: [
      /\brefactor\b/i,
      /\bupgrade|bump (the )?dependenc/i,
      /\bapi|contract|schema|migration-less break/i,
      /\ball (the )?(tests|screens|routes)\b/i,
      /\bsecurity|permissions?|auth\b/i,
    ],
  },
  {
    // Read-shaped work that cannot break a running system.
    name: 'read-only-or-docs',
    risk: 'low',
    patterns: [
      /\b(docs?|documentation|readme|comment|changelog)\b/i,
      /\bexplain|analyze|audit|investigate|review\b/i,
      /\bread[- ]only|summar/i,
      /\btypo|spell(ing)?\b/i,
    ],
  },
];

/** Match one rule set against the task text; returns the first literal fragment hit. */
function matchRule(text: string, rule: (typeof RULES)[number]): ClassificationSignal {
  for (const pattern of rule.patterns) {
    const match = pattern.exec(text);
    if (match) {
      return { rule: rule.name, risk: rule.risk, matched: match[0] };
    }
  }
  return { rule: rule.name, risk: rule.risk };
}

/**
 * The deterministic rule-based classification. Same input → same output, byte
 * for byte: rules run in a fixed order, the highest firing class wins, and an
 * untouched task with no signals lands on `medium` (routing's conservative
 * default — an unknown task is not assumed safe).
 */
export function classifyTaskByRules(input: ClassificationInput): TaskClassification {
  const text = input.task ?? '';
  const signals = RULES.map((rule) => matchRule(text, rule));
  const overridden = overrideRisk(input, signals);
  if (overridden) return overridden;
  const fired = signals.filter((signal) => signal.matched !== undefined);
  const riskClass = fired.some((s) => s.risk === 'high')
    ? 'high'
    : fired.some((s) => s.risk === 'medium')
      ? 'medium'
      : fired.some((s) => s.risk === 'low')
        ? 'low'
        : 'medium';
  return { riskClass, source: 'rules', signals };
}

/**
 * An optional classifier turn: given the same input, may return anything — it
 * is parsed, never trusted. Returning `undefined`/throwing is also allowed.
 */
export type OptionalTaskClassifier = (input: ClassificationInput) => Promise<unknown>;

export interface ClassifyOptions {
  /** Wall-clock budget for the classifier turn; 0 disables the classifier entirely. */
  timeoutMs?: number;
}

function parseClassifierAnswer(answer: unknown):
  | { ok: true; classification: TaskClassification }
  | { ok: false; reason: string } {
  const parsed = taskClassificationSchema.safeParse(answer);
  if (!parsed.success) {
    return { ok: false, reason: 'malformed response' };
  }
  if (parsed.data.source === 'rules' || parsed.data.source === 'classifier-fallback') {
    return { ok: false, reason: 'malformed response' };
  }
  return { ok: true, classification: parsed.data };
}

function withTimeout(promise: Promise<unknown>, timeoutMs: number): Promise<unknown> {
  return Promise.race([
    promise,
    new Promise((_, reject) => {
      const timer = setTimeout(() => reject(new Error('timeout')), timeoutMs);
      if (typeof timer.unref === 'function') timer.unref();
    }),
  ]);
}

/**
 * Classify with the optional classifier; ANY failure — timeout, throw, or a
 * response that does not parse as a valid classifier answer — falls back to the
 * deterministic rule-based result, with the reason carried in
 * `fallbackReason`. The fallback path is synchronous in value: it IS
 * `classifyTaskByRules(input)`, so a caller can never observe a different
 * answer because a classifier happened to run.
 */
export async function classifyTask(
  input: ClassificationInput,
  classifier?: OptionalTaskClassifier,
  options: ClassifyOptions = {},
): Promise<TaskClassification> {
  if (!classifier) return classifyTaskByRules(input);
  const timeoutMs = options.timeoutMs ?? 0;
  if (timeoutMs <= 0) return classifyTaskByRules(input);
  try {
    const answer = await withTimeout(Promise.resolve(classifier(input)), timeoutMs);
    const parsed = parseClassifierAnswer(answer);
    if (parsed.ok) return parsed.classification;
    return { ...classifyTaskByRules(input), source: 'classifier-fallback', fallbackReason: parsed.reason };
  } catch (error) {
    const reason = error instanceof Error && error.message === 'timeout' ? 'timeout' : 'malformed response';
    return { ...classifyTaskByRules(input), source: 'classifier-fallback', fallbackReason: reason };
  }
}
