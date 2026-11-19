/**
 * CI-403 — Woodpecker CI provider (mock-first; live HTTP lands with project
 * config selection).
 *
 * Implements the documented reduced FR-501 set from
 * `woodpecker-capabilities.ts`: everything except `getArtifacts`. Dispatch is
 * bounded and OPS-801 ledger-replayed the same way as GitHub Actions so
 * GIT-304 / staging / release callers stay provider-agnostic.
 */

import {
  beginSideEffect,
  completeSideEffect,
  failSideEffect,
} from '../ops/index.ts';
import { reportCapabilities } from './capabilities.ts';
import {
  unavailableResult,
  type CancelBuildInput,
  type CiProvider,
  type GetArtifactsInput,
  type GetBuildStatusInput,
  type GetCommitShaInput,
  type GetDeploymentStatusInput,
} from './provider.ts';
import { normalizeCiSha, rollupCiCheckState } from './read-checks.ts';
import type {
  CiArtifactsResult,
  CiBuildStatus,
  CiCancelResult,
  CiCapabilityReport,
  CiCheck,
  CiCheckState,
  CiCommitShaResult,
  CiDeploymentStatus,
  DispatchBuildInput,
  DispatchBuildResult,
} from './types.ts';
import {
  WOODPECKER_AVAILABLE_CAPABILITIES,
  WOODPECKER_PROVIDER_ID,
  WOODPECKER_UNAVAILABLE_REASONS,
} from './woodpecker-capabilities.ts';

const SHA_RE = /^[0-9a-f]{7,64}$/i;

export { WOODPECKER_PROVIDER_ID };

/** Default concurrent pipelines the mock will admit. */
export const DEFAULT_WOODPECKER_DISPATCH_BOUND = 2;

export interface WoodpeckerPipelineRecord {
  buildId: string;
  commitSha: string;
  /** Pipeline / workflow name (maps to a check name). */
  workflow: string;
  ref?: string;
  state: CiCheckState;
  checks: CiCheck[];
  operationId: string;
  cancelled?: boolean;
  /** When set, this pipeline is a deployment to `environment`. */
  environment?: string;
}

export interface WoodpeckerProviderOptions {
  /** Project data dir for OPS-801 ledger (required for dispatch). */
  dataDir?: string;
  /** Max concurrent non-terminal pipelines (default 2). */
  maxInFlight?: number;
  /** Simulate revoked / unusable Woodpecker token. */
  tokenRevoked?: boolean;
  now?: () => number;
  newBuildId?: () => string;
}

function isTerminal(state: CiCheckState): boolean {
  return (
    state === 'success' ||
    state === 'failure' ||
    state === 'cancelled' ||
    state === 'skipped' ||
    state === 'neutral'
  );
}

export class WoodpeckerCiProvider implements CiProvider {
  readonly id = WOODPECKER_PROVIDER_ID;
  private readonly pipelines = new Map<string, WoodpeckerPipelineRecord>();
  private readonly maxInFlight: number;
  private readonly dataDir: string | undefined;
  private tokenRevoked: boolean;
  private readonly now: () => number;
  private readonly newBuildId: () => string;
  private seq = 0;

  constructor(opts: WoodpeckerProviderOptions = {}) {
    this.dataDir = opts.dataDir;
    this.maxInFlight = opts.maxInFlight ?? DEFAULT_WOODPECKER_DISPATCH_BOUND;
    this.tokenRevoked = opts.tokenRevoked ?? false;
    this.now = opts.now ?? Date.now;
    this.newBuildId =
      opts.newBuildId ??
      (() => {
        this.seq += 1;
        return `wp-${this.seq}`;
      });
  }

  capabilities(): CiCapabilityReport {
    return reportCapabilities(
      WOODPECKER_PROVIDER_ID,
      WOODPECKER_AVAILABLE_CAPABILITIES,
      WOODPECKER_UNAVAILABLE_REASONS,
    );
  }

  setTokenRevoked(revoked: boolean): void {
    this.tokenRevoked = revoked;
  }

  /** Seed / update a pipeline for tests (and webhook status handlers). */
  putPipeline(record: WoodpeckerPipelineRecord): void {
    this.pipelines.set(record.buildId, {
      ...record,
      commitSha: normalizeCiSha(record.commitSha),
      checks: record.checks.map((c) => ({
        ...c,
        commitSha: normalizeCiSha(c.commitSha),
      })),
    });
  }

  listPipelines(): WoodpeckerPipelineRecord[] {
    return [...this.pipelines.values()];
  }

  private inFlightCount(): number {
    let n = 0;
    for (const p of this.pipelines.values()) {
      if (!isTerminal(p.state) && !p.cancelled) n += 1;
    }
    return n;
  }

  private authFailed(): { available: false; reason: string } {
    return { available: false, reason: 'Woodpecker token revoked or unusable' };
  }

  async getBuildStatus(input: GetBuildStatusInput): Promise<CiBuildStatus> {
    if (this.tokenRevoked) return this.authFailed();
    const wantSha = normalizeCiSha(input.commitSha);
    if (input.buildId) {
      const hit = this.pipelines.get(input.buildId);
      if (!hit) return { available: false, reason: `pipeline ${input.buildId} not found` };
      if (!SHA_RE.test(wantSha) || normalizeCiSha(hit.commitSha) !== wantSha) {
        return {
          available: false,
          reason: `pipeline ${input.buildId} is for ${hit.commitSha}, not ${wantSha}`,
        };
      }
      return {
        available: true,
        buildId: hit.buildId,
        commitSha: hit.commitSha,
        state: hit.state,
        checks: hit.checks,
      };
    }

    // Prefer non-deployment pipelines for generic status; fall back to any.
    const matches = [...this.pipelines.values()].filter(
      (p) => normalizeCiSha(p.commitSha) === wantSha,
    );
    if (matches.length === 0) {
      return { available: false, reason: `no pipelines for SHA ${wantSha}` };
    }
    const preferred = matches.filter((p) => !p.environment);
    const pool = preferred.length > 0 ? preferred : matches;
    const hit = pool[pool.length - 1]!;
    return {
      available: true,
      buildId: hit.buildId,
      commitSha: hit.commitSha,
      state: hit.state,
      checks: hit.checks,
    };
  }

  async getCommitSha(input: GetCommitShaInput): Promise<CiCommitShaResult> {
    if (this.tokenRevoked) return this.authFailed();
    const hit = this.pipelines.get(input.buildId);
    if (!hit) return { available: false, reason: `pipeline ${input.buildId} not found` };
    return { available: true, buildId: hit.buildId, commitSha: hit.commitSha };
  }

  async getArtifacts(input: GetArtifactsInput): Promise<CiArtifactsResult> {
    void input;
    return unavailableResult(this.capabilities(), 'getArtifacts');
  }

  async getDeploymentStatus(
    input: GetDeploymentStatusInput,
  ): Promise<CiDeploymentStatus> {
    if (this.tokenRevoked) return this.authFailed();
    const sha = normalizeCiSha(input.commitSha);
    const matches = [...this.pipelines.values()].filter(
      (p) =>
        p.environment === input.environment && normalizeCiSha(p.commitSha) === sha,
    );
    if (matches.length === 0) {
      return {
        available: false,
        reason: `no deployment for ${input.environment} @ ${sha}`,
      };
    }
    const hit = matches[matches.length - 1]!;
    return {
      available: true,
      environment: input.environment,
      commitSha: hit.commitSha,
      state: hit.state,
    };
  }

  async cancelBuild(input: CancelBuildInput): Promise<CiCancelResult> {
    if (this.tokenRevoked) return this.authFailed();
    const hit = this.pipelines.get(input.buildId);
    if (!hit) return { available: false, reason: `pipeline ${input.buildId} not found` };
    if (isTerminal(hit.state)) {
      return { available: true, buildId: hit.buildId, cancelled: false };
    }
    hit.cancelled = true;
    hit.state = 'cancelled';
    hit.checks = hit.checks.map((c) =>
      isTerminal(c.state) ? c : { ...c, state: 'cancelled' as const },
    );
    return { available: true, buildId: hit.buildId, cancelled: true };
  }

  async dispatchBuild(input: DispatchBuildInput): Promise<DispatchBuildResult> {
    if (this.tokenRevoked) {
      return {
        status: 'rejected',
        reason: 'Woodpecker token revoked or unusable',
        code: 'token_revoked',
      };
    }

    const sha = normalizeCiSha(input.commitSha);
    if (!SHA_RE.test(sha)) {
      return { status: 'rejected', reason: 'commit SHA is invalid', code: 'invalid_sha' };
    }

    if (!this.dataDir) {
      return {
        status: 'rejected',
        reason: 'dataDir is required for bounded dispatch ledger',
        code: 'rejected',
      };
    }

    const begin = beginSideEffect(this.dataDir, {
      operationId: input.operationId,
      kind: 'ci_dispatch',
      actor: input.actor,
      projectId: input.projectId,
      taskId: input.taskId,
      headSha: sha,
      now: this.now,
    });

    if (begin.status === 'replay') {
      const buildId =
        typeof begin.record.result?.buildId === 'string'
          ? begin.record.result.buildId
          : undefined;
      const commitSha =
        typeof begin.record.result?.commitSha === 'string'
          ? begin.record.result.commitSha
          : sha;
      if (!buildId) {
        return {
          status: 'rejected',
          reason: 'replayed dispatch is missing buildId',
          code: 'rejected',
        };
      }
      return { status: 'replay', buildId, commitSha, operationId: input.operationId };
    }

    if (begin.status === 'resume_pending') {
      const existing = [...this.pipelines.values()].find(
        (p) => p.operationId === input.operationId,
      );
      if (existing) {
        completeSideEffect(this.dataDir, {
          operationId: input.operationId,
          actor: input.actor,
          result: { buildId: existing.buildId, commitSha: existing.commitSha },
          now: this.now,
        });
        return {
          status: 'replay',
          buildId: existing.buildId,
          commitSha: existing.commitSha,
          operationId: input.operationId,
        };
      }
    }

    if (this.inFlightCount() >= this.maxInFlight) {
      failSideEffect(this.dataDir, {
        operationId: input.operationId,
        actor: input.actor,
        detail: `in-flight pipelines at bound ${this.maxInFlight}`,
        now: this.now,
      });
      return {
        status: 'rejected',
        reason: `CI dispatch bound exceeded (max ${this.maxInFlight} in flight)`,
        code: 'bound_exceeded',
      };
    }

    const buildId = this.newBuildId();
    const workflow = input.workflow?.trim() || '.woodpecker.yml';
    const environment = input.inputs?.environment?.trim() || undefined;
    const checkName = environment ? `deploy:${environment}` : workflow;
    const checks: CiCheck[] = [
      {
        name: checkName,
        state: 'queued',
        commitSha: sha,
      },
    ];
    const record: WoodpeckerPipelineRecord = {
      buildId,
      commitSha: sha,
      workflow,
      ...(input.ref ? { ref: input.ref } : {}),
      ...(environment ? { environment } : {}),
      state: 'queued',
      checks,
      operationId: input.operationId,
    };
    this.pipelines.set(buildId, record);

    completeSideEffect(this.dataDir, {
      operationId: input.operationId,
      actor: input.actor,
      headSha: sha,
      result: { buildId, commitSha: sha, workflow, ...(environment ? { environment } : {}) },
      now: this.now,
    });

    return {
      status: 'dispatched',
      buildId,
      commitSha: sha,
      operationId: input.operationId,
    };
  }

  /** Advance pipeline checks (webhook / test helper). Recomputes rollup state. */
  updatePipelineChecks(
    buildId: string,
    checks: CiCheck[],
  ): WoodpeckerPipelineRecord | undefined {
    const hit = this.pipelines.get(buildId);
    if (!hit) return undefined;
    hit.checks = checks.map((c) => ({ ...c, commitSha: normalizeCiSha(c.commitSha) }));
    hit.state = rollupCiCheckState(hit.checks);
    return hit;
  }
}

/** Factory used by tests and future dry-run / project-config wiring. */
export function createWoodpeckerCiProvider(
  opts: WoodpeckerProviderOptions = {},
): WoodpeckerCiProvider {
  return new WoodpeckerCiProvider(opts);
}
