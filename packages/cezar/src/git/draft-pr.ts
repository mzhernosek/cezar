/**
 * GIT-302 — idempotent draft PR against the configured integration base (FR-304).
 *
 * One PR per repo+task+branch. Crash after create + retry returns the same
 * draft via the OPS-801 ledger. A foreign open PR on the same head branch name
 * is refused explicitly — never adopted.
 */

import {
  beginSideEffect,
  completeSideEffect,
  failSideEffect,
  type StructuredDiagnostic,
} from '../ops/index.ts';
import { canRole, type SecurityRole } from '../security/roles.ts';
import {
  DEFAULT_INTEGRATION_BRANCHES,
  evaluatePrBase,
  normalizeBranchRef,
  type ProtectedRefPolicy,
} from '../security/protected-refs.ts';

const PR_URL_RE = /https:\/\/[^/\s]+\/[^/\s]+\/[^/\s]+\/pull\/\d+/;

/** Stable ledger key — FR-304 idempotency by repo + task + branch. */
export function draftPrOperationId(parts: {
  projectId?: string;
  taskId: string;
  branch: string;
  /** Forge repo slug `host/owner/name` when known. */
  repo?: string;
}): string {
  const project = parts.projectId?.trim() || 'default';
  const repo = parts.repo?.trim().toLowerCase() || 'default';
  return `create_draft_pr:${project}:${repo}:${parts.taskId}:${parts.branch}`;
}

/**
 * Resolve the PR base: configured integration branch, else the policy default
 * (`dev`). Protected refs (`main` / production) are refused even when configured.
 */
export function resolveDraftPrBase(opts: {
  configuredBase?: string | null;
  policy?: ProtectedRefPolicy;
}): { ok: true; base: string } | { ok: false; reason: string } {
  const policy = opts.policy ?? {};
  const configured = opts.configuredBase?.trim();
  if (configured) {
    const decision = evaluatePrBase(configured, policy);
    if (!decision.ok) return decision;
    const base = normalizeBranchRef(configured);
    if (!base) return { ok: false, reason: 'PR base is empty after normalize' };
    return { ok: true, base };
  }
  const fallback = (policy.integrationBranches ?? DEFAULT_INTEGRATION_BRANCHES)[0] ?? 'dev';
  const decision = evaluatePrBase(fallback, policy);
  if (!decision.ok) return decision;
  return { ok: true, base: fallback };
}

export interface OpenHeadPr {
  url: string;
  number: number;
  /** Head repository owner login (fork owner when head is a fork). */
  headOwner?: string | null;
  state?: string;
}

export type ClassifiedHeadPr =
  | { status: 'ours'; url: string; number: number }
  | { status: 'foreign'; url: string; number: number; owner: string }
  | { status: 'none' };

/**
 * Classify open PRs whose head branch name matches ours.
 * Same branch name from another owner → foreign (explicit refusal).
 */
export function classifyOpenHeadPr(
  prs: readonly OpenHeadPr[],
  expectedOwner: string | undefined,
): ClassifiedHeadPr {
  const open = prs.filter((p) => !p.state || p.state.toUpperCase() === 'OPEN');
  if (open.length === 0) return { status: 'none' };

  if (expectedOwner) {
    const want = expectedOwner.toLowerCase();
    const ours = open.find((p) => p.headOwner?.toLowerCase() === want);
    if (ours && PR_URL_RE.test(ours.url)) {
      return { status: 'ours', url: ours.url, number: ours.number };
    }
    const foreign = open.find(
      (p) => p.headOwner != null && p.headOwner.toLowerCase() !== want && PR_URL_RE.test(p.url),
    );
    if (foreign && foreign.headOwner) {
      return {
        status: 'foreign',
        url: foreign.url,
        number: foreign.number,
        owner: foreign.headOwner,
      };
    }
    return { status: 'none' };
  }

  // No owner to compare — only adopt when a single open PR is unambiguous.
  if (open.length === 1 && PR_URL_RE.test(open[0]!.url)) {
    return { status: 'ours', url: open[0]!.url, number: open[0]!.number };
  }
  const foreignAmbiguous = open.find((p) => p.headOwner && PR_URL_RE.test(p.url));
  if (foreignAmbiguous && open.length > 1) {
    return {
      status: 'foreign',
      url: foreignAmbiguous.url,
      number: foreignAmbiguous.number,
      owner: foreignAmbiguous.headOwner ?? 'unknown',
    };
  }
  return { status: 'none' };
}

/** Injected forge surface — tests use an in-memory fake; production wires `gh`. */
export interface DraftPrForge {
  listOpenByHead(opts: {
    headBranch: string;
    base?: string;
    repo?: string;
  }): Promise<OpenHeadPr[]>;
  createDraft(opts: {
    title: string;
    body: string;
    head: string;
    base: string;
    repo?: string;
  }): Promise<{ ok: true; url: string; number?: number } | { ok: false; error: string }>;
}

export interface EnsureDraftPrInput {
  dataDir: string;
  actor: SecurityRole;
  taskId: string;
  branch: string;
  title: string;
  body: string;
  /** Expected head-repo owner (our fork or base-repo owner). */
  headOwner?: string;
  /** Forge repo `host/owner/name` for --repo. */
  repo?: string;
  /** Project config `baseBranch` / integration override. */
  configuredBase?: string | null;
  projectId?: string;
  headSha?: string;
  policy?: ProtectedRefPolicy;
  forge: DraftPrForge;
  /** Override operation id (tests). */
  operationId?: string;
  now?: () => number;
  newEventId?: () => string;
  env?: NodeJS.ProcessEnv;
}

export type EnsureDraftPrResult =
  | {
      ok: true;
      outcome: 'created' | 'updated' | 'replayed';
      url: string;
      number?: number;
      base: string;
      operationId: string;
      diagnostic: StructuredDiagnostic;
    }
  | {
      ok: false;
      reason: string;
      code:
        | 'role_denied'
        | 'base_denied'
        | 'foreign_pr'
        | 'create_failed'
        | 'ledger_refused';
      operationId?: string;
      foreignUrl?: string;
      foreignOwner?: string;
      diagnostic?: StructuredDiagnostic;
    };

function resultFromLedger(
  record: { result?: Record<string, unknown> },
  base: string,
  operationId: string,
  diagnostic: StructuredDiagnostic,
  outcome: 'created' | 'updated' | 'replayed',
): EnsureDraftPrResult {
  const url = typeof record.result?.url === 'string' ? record.result.url : '';
  const number =
    typeof record.result?.number === 'number' ? record.result.number : undefined;
  if (!url || !PR_URL_RE.test(url)) {
    return {
      ok: false,
      code: 'ledger_refused',
      reason: 'ledger replay is missing a PR URL',
      operationId,
      diagnostic,
    };
  }
  return {
    ok: true,
    outcome,
    url,
    ...(number !== undefined ? { number } : {}),
    base: typeof record.result?.base === 'string' ? record.result.base : base,
    operationId,
    diagnostic,
  };
}

async function reconcileExisting(opts: {
  forge: DraftPrForge;
  headBranch: string;
  base: string;
  repo?: string;
  headOwner?: string;
}): Promise<ClassifiedHeadPr> {
  const listed = await opts.forge.listOpenByHead({
    headBranch: opts.headBranch,
    base: opts.base,
    repo: opts.repo,
  });
  return classifyOpenHeadPr(listed, opts.headOwner);
}

/**
 * Create or adopt exactly one draft PR for this task branch against the
 * configured integration base. Idempotent under OPS-801; foreign same-name
 * heads are an explicit error.
 */
export async function ensureDraftPr(input: EnsureDraftPrInput): Promise<EnsureDraftPrResult> {
  const operationId =
    input.operationId ??
    draftPrOperationId({
      projectId: input.projectId,
      taskId: input.taskId,
      branch: input.branch,
      repo: input.repo,
    });

  if (!canRole(input.actor, 'create_draft_pr')) {
    return {
      ok: false,
      code: 'role_denied',
      reason: `role ${input.actor} is not allowed to create_draft_pr`,
      operationId,
    };
  }

  const baseResolved = resolveDraftPrBase({
    configuredBase: input.configuredBase,
    policy: input.policy,
  });
  if (!baseResolved.ok) {
    return {
      ok: false,
      code: 'base_denied',
      reason: baseResolved.reason,
      operationId,
    };
  }
  const base = baseResolved.base;

  const clock = {
    now: input.now,
    newEventId: input.newEventId,
    env: input.env ?? {},
  };

  const begin = beginSideEffect(input.dataDir, {
    operationId,
    kind: 'create_draft_pr',
    actor: input.actor,
    projectId: input.projectId,
    taskId: input.taskId,
    headSha: input.headSha,
    detail: `${base}←${input.branch}`,
    ...clock,
  });

  if (begin.status === 'replay') {
    return resultFromLedger(begin.record, base, operationId, begin.diagnostic, 'replayed');
  }

  const finishOurs = (
    match: Extract<ClassifiedHeadPr, { status: 'ours' }>,
    outcome: 'created' | 'updated',
  ): EnsureDraftPrResult => {
    completeSideEffect(input.dataDir, {
      operationId,
      actor: input.actor,
      headSha: input.headSha,
      result: {
        url: match.url,
        number: match.number,
        base,
        branch: input.branch,
        outcome,
      },
      detail: outcome === 'updated' ? 'adopted existing draft PR' : undefined,
      ...clock,
    });
    return {
      ok: true,
      outcome,
      url: match.url,
      number: match.number,
      base,
      operationId,
      diagnostic: begin.diagnostic,
    };
  };

  const refuseForeign = (match: Extract<ClassifiedHeadPr, { status: 'foreign' }>): EnsureDraftPrResult => {
    failSideEffect(input.dataDir, {
      operationId,
      actor: input.actor,
      headSha: input.headSha,
      detail: `foreign PR #${match.number} from ${match.owner}`,
      ...clock,
    });
    return {
      ok: false,
      code: 'foreign_pr',
      reason: `a pull request for branch "${input.branch}" already exists from ${match.owner} (#${match.number}); refusing to adopt a foreign PR`,
      operationId,
      foreignUrl: match.url,
      foreignOwner: match.owner,
      diagnostic: begin.diagnostic,
    };
  };

  if (begin.status === 'resume_pending') {
    const classified = await reconcileExisting({
      forge: input.forge,
      headBranch: input.branch,
      base,
      repo: input.repo,
      headOwner: input.headOwner,
    });
    if (classified.status === 'ours') {
      return finishOurs(classified, 'updated');
    }
    if (classified.status === 'foreign') {
      return refuseForeign(classified);
    }
    // Still missing on the forge — crash was before create landed; retry create below.
  }

  // Fresh proceed (or pending with no forge PR yet): look before create.
  const existing = await reconcileExisting({
    forge: input.forge,
    headBranch: input.branch,
    base,
    repo: input.repo,
    headOwner: input.headOwner,
  });
  if (existing.status === 'ours') {
    return finishOurs(existing, 'updated');
  }
  if (existing.status === 'foreign') {
    return refuseForeign(existing);
  }

  if (process.env.CEZ_DRY_RUN === '1') {
    const url = 'https://github.com/open-mercato/demo/pull/777';
    completeSideEffect(input.dataDir, {
      operationId,
      actor: input.actor,
      headSha: input.headSha,
      result: {
        url,
        number: 777,
        base,
        branch: input.branch,
        outcome: 'created',
        dryRun: true,
      },
      detail: 'CEZ_DRY_RUN',
      ...clock,
    });
    return {
      ok: true,
      outcome: 'created',
      url,
      number: 777,
      base,
      operationId,
      diagnostic: begin.diagnostic,
    };
  }

  const created = await input.forge.createDraft({
    title: input.title,
    body: input.body,
    head: input.branch,
    base,
    repo: input.repo,
  });

  if (!created.ok) {
    // Create may have committed on the forge before the response was lost —
    // reconcile once more so a retry still returns the same draft.
    const afterFail = await reconcileExisting({
      forge: input.forge,
      headBranch: input.branch,
      base,
      repo: input.repo,
      headOwner: input.headOwner,
    });
    if (afterFail.status === 'ours') {
      return finishOurs(afterFail, 'updated');
    }
    if (afterFail.status === 'foreign') {
      return refuseForeign(afterFail);
    }
    failSideEffect(input.dataDir, {
      operationId,
      actor: input.actor,
      headSha: input.headSha,
      detail: created.error,
      ...clock,
    });
    return {
      ok: false,
      code: 'create_failed',
      reason: created.error,
      operationId,
      diagnostic: begin.diagnostic,
    };
  }

  if (!PR_URL_RE.test(created.url)) {
    failSideEffect(input.dataDir, {
      operationId,
      actor: input.actor,
      headSha: input.headSha,
      detail: 'create returned no PR URL',
      ...clock,
    });
    return {
      ok: false,
      code: 'create_failed',
      reason: 'forge create returned no PR URL',
      operationId,
      diagnostic: begin.diagnostic,
    };
  }

  const fromUrl = Number((/\/pull\/(\d+)/.exec(created.url) ?? [])[1] ?? NaN);
  const number = created.number ?? (Number.isFinite(fromUrl) ? fromUrl : undefined);

  completeSideEffect(input.dataDir, {
    operationId,
    actor: input.actor,
    headSha: input.headSha,
    result: {
      url: created.url,
      ...(number !== undefined ? { number } : {}),
      base,
      branch: input.branch,
      outcome: 'created',
    },
    ...clock,
  });
  return {
    ok: true,
    outcome: 'created',
    url: created.url,
    ...(number !== undefined ? { number } : {}),
    base,
    operationId,
    diagnostic: begin.diagnostic,
  };
}
