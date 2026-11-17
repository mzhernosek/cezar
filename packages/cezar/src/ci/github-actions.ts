/**
 * CI-401 — GitHub Actions CI provider (mock-first; live wire-up lands with M3).
 *
 * Implements the full FR-501 surface. Tests and CEZ_DRY_RUN-style callers use
 * the in-memory store; production will swap the transport later without
 * changing the `CiProvider` read seam GIT-304 consumes.
 *
 * Bounded dispatch: `maxInFlight` concurrent builds + OPS-801 ledger replay
 * on the same `operationId` so a lost response never starts a second run.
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

const SHA_RE = /^[0-9a-f]{7,64}$/i;

export const GITHUB_ACTIONS_PROVIDER_ID = 'github-actions';

/** Default concurrent workflow runs the mock will admit. */
export const DEFAULT_CI_DISPATCH_BOUND = 2;

export interface MockBuildRecord {
  buildId: string;
  commitSha: string;
  workflow: string;
  ref?: string;
  state: CiCheckState;
  checks: CiCheck[];
  artifacts: { name: string; url?: string }[];
  operationId: string;
  cancelled?: boolean;
}

export interface MockDeploymentRecord {
  environment: string;
  commitSha: string;
  state: CiCheckState;
  url?: string;
}

export interface GithubActionsProviderOptions {
  /** Project data dir for OPS-801 ledger (required for dispatch). */
  dataDir?: string;
  /** Max concurrent non-terminal builds (default 2). */
  maxInFlight?: number;
  /** Simulate revoked / unusable forge credentials. */
  tokenRevoked?: boolean;
  /**
   * When true, omit write/deploy capabilities so reduced-set display is
   * exercised (Woodpecker-style stub). Read methods stay available.
   */
  readOnly?: boolean;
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

export class GithubActionsCiProvider implements CiProvider {
  readonly id = GITHUB_ACTIONS_PROVIDER_ID;
  private readonly builds = new Map<string, MockBuildRecord>();
  private readonly deployments = new Map<string, MockDeploymentRecord>();
  private readonly maxInFlight: number;
  private readonly dataDir: string | undefined;
  private tokenRevoked: boolean;
  private readonly readOnly: boolean;
  private readonly now: () => number;
  private readonly newBuildId: () => string;
  private seq = 0;

  constructor(opts: GithubActionsProviderOptions = {}) {
    this.dataDir = opts.dataDir;
    this.maxInFlight = opts.maxInFlight ?? DEFAULT_CI_DISPATCH_BOUND;
    this.tokenRevoked = opts.tokenRevoked ?? false;
    this.readOnly = opts.readOnly ?? false;
    this.now = opts.now ?? Date.now;
    this.newBuildId =
      opts.newBuildId ??
      (() => {
        this.seq += 1;
        return `gha-${this.seq}`;
      });
  }

  capabilities(): CiCapabilityReport {
    if (this.readOnly) {
      return reportCapabilities(
        GITHUB_ACTIONS_PROVIDER_ID,
        ['getBuildStatus', 'getCommitSha'],
        {
          dispatchBuild: 'read-only mock: workflow_dispatch disabled',
          getArtifacts: 'read-only mock: artifacts API disabled',
          getDeploymentStatus: 'read-only mock: deployments API disabled',
          cancelBuild: 'read-only mock: cancel API disabled',
        },
      );
    }
    return reportCapabilities(GITHUB_ACTIONS_PROVIDER_ID, [
      'dispatchBuild',
      'getBuildStatus',
      'getArtifacts',
      'getCommitSha',
      'getDeploymentStatus',
      'cancelBuild',
    ]);
  }

  setTokenRevoked(revoked: boolean): void {
    this.tokenRevoked = revoked;
  }

  /** Seed / update a build for tests (and webhook status handlers). */
  putBuild(record: MockBuildRecord): void {
    this.builds.set(record.buildId, {
      ...record,
      commitSha: normalizeCiSha(record.commitSha),
      checks: record.checks.map((c) => ({
        ...c,
        commitSha: normalizeCiSha(c.commitSha),
      })),
    });
  }

  putDeployment(record: MockDeploymentRecord): void {
    const key = `${record.environment}:${normalizeCiSha(record.commitSha)}`;
    this.deployments.set(key, {
      ...record,
      commitSha: normalizeCiSha(record.commitSha),
    });
  }

  listBuilds(): MockBuildRecord[] {
    return [...this.builds.values()];
  }

  private inFlightCount(): number {
    let n = 0;
    for (const b of this.builds.values()) {
      if (!isTerminal(b.state) && !b.cancelled) n += 1;
    }
    return n;
  }

  async getBuildStatus(input: GetBuildStatusInput): Promise<CiBuildStatus> {
    if (this.tokenRevoked) {
      return { available: false, reason: 'GitHub token revoked or unusable' };
    }
    const wantSha = normalizeCiSha(input.commitSha);
    if (input.buildId) {
      const hit = this.builds.get(input.buildId);
      if (!hit) return { available: false, reason: `build ${input.buildId} not found` };
      if (!SHA_RE.test(wantSha) || normalizeCiSha(hit.commitSha) !== wantSha) {
        // Wrong SHA against a known build id — refuse rather than leak another commit's checks.
        return {
          available: false,
          reason: `build ${input.buildId} is for ${hit.commitSha}, not ${wantSha}`,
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

    const matches = [...this.builds.values()].filter(
      (b) => normalizeCiSha(b.commitSha) === wantSha,
    );
    if (matches.length === 0) {
      return { available: false, reason: `no builds for SHA ${wantSha}` };
    }
    // Prefer the newest (highest build id sequence) for the SHA.
    const hit = matches[matches.length - 1]!;
    return {
      available: true,
      buildId: hit.buildId,
      commitSha: hit.commitSha,
      state: hit.state,
      checks: hit.checks,
    };
  }

  async getCommitSha(input: GetCommitShaInput): Promise<CiCommitShaResult> {
    if (this.tokenRevoked) {
      return { available: false, reason: 'GitHub token revoked or unusable' };
    }
    const hit = this.builds.get(input.buildId);
    if (!hit) return { available: false, reason: `build ${input.buildId} not found` };
    return { available: true, buildId: hit.buildId, commitSha: hit.commitSha };
  }

  async getArtifacts(input: GetArtifactsInput): Promise<CiArtifactsResult> {
    const caps = this.capabilities();
    if (!caps.available.includes('getArtifacts')) {
      return unavailableResult(caps, 'getArtifacts');
    }
    if (this.tokenRevoked) {
      return { available: false, reason: 'GitHub token revoked or unusable' };
    }
    const hit = this.builds.get(input.buildId);
    if (!hit) return { available: false, reason: `build ${input.buildId} not found` };
    return { available: true, buildId: hit.buildId, artifacts: hit.artifacts };
  }

  async getDeploymentStatus(
    input: GetDeploymentStatusInput,
  ): Promise<CiDeploymentStatus> {
    const caps = this.capabilities();
    if (!caps.available.includes('getDeploymentStatus')) {
      return unavailableResult(caps, 'getDeploymentStatus');
    }
    if (this.tokenRevoked) {
      return { available: false, reason: 'GitHub token revoked or unusable' };
    }
    const key = `${input.environment}:${normalizeCiSha(input.commitSha)}`;
    const hit = this.deployments.get(key);
    if (!hit) {
      return {
        available: false,
        reason: `no deployment for ${input.environment} @ ${normalizeCiSha(input.commitSha)}`,
      };
    }
    return {
      available: true,
      environment: hit.environment,
      commitSha: hit.commitSha,
      state: hit.state,
      ...(hit.url ? { url: hit.url } : {}),
    };
  }

  async cancelBuild(input: CancelBuildInput): Promise<CiCancelResult> {
    const caps = this.capabilities();
    if (!caps.available.includes('cancelBuild')) {
      return unavailableResult(caps, 'cancelBuild');
    }
    if (this.tokenRevoked) {
      return { available: false, reason: 'GitHub token revoked or unusable' };
    }
    const hit = this.builds.get(input.buildId);
    if (!hit) return { available: false, reason: `build ${input.buildId} not found` };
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
    const caps = this.capabilities();
    if (!caps.available.includes('dispatchBuild')) {
      return {
        status: 'rejected',
        reason: caps.unavailable.find((u) => u.capability === 'dispatchBuild')?.reason
          ?? 'dispatchBuild unavailable',
        code: 'capability_unavailable',
      };
    }
    if (this.tokenRevoked) {
      return {
        status: 'rejected',
        reason: 'GitHub token revoked or unusable',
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
      // Crash mid-dispatch: reconcile against in-memory store by operationId.
      const existing = [...this.builds.values()].find((b) => b.operationId === input.operationId);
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
      // No remote build — fall through and create once under the pending key.
    }

    if (this.inFlightCount() >= this.maxInFlight) {
      failSideEffect(this.dataDir, {
        operationId: input.operationId,
        actor: input.actor,
        detail: `in-flight builds at bound ${this.maxInFlight}`,
        now: this.now,
      });
      return {
        status: 'rejected',
        reason: `CI dispatch bound exceeded (max ${this.maxInFlight} in flight)`,
        code: 'bound_exceeded',
      };
    }

    const buildId = this.newBuildId();
    const workflow = input.workflow?.trim() || 'ci.yml';
    const checks: CiCheck[] = [
      {
        name: workflow,
        state: 'queued',
        commitSha: sha,
      },
    ];
    const record: MockBuildRecord = {
      buildId,
      commitSha: sha,
      workflow,
      ...(input.ref ? { ref: input.ref } : {}),
      state: 'queued',
      checks,
      artifacts: [],
      operationId: input.operationId,
    };
    this.builds.set(buildId, record);

    completeSideEffect(this.dataDir, {
      operationId: input.operationId,
      actor: input.actor,
      headSha: sha,
      result: { buildId, commitSha: sha, workflow },
      now: this.now,
    });

    return {
      status: 'dispatched',
      buildId,
      commitSha: sha,
      operationId: input.operationId,
    };
  }

  /** Advance a build's checks (webhook / test helper). Recomputes rollup state. */
  updateBuildChecks(buildId: string, checks: CiCheck[]): MockBuildRecord | undefined {
    const hit = this.builds.get(buildId);
    if (!hit) return undefined;
    hit.checks = checks.map((c) => ({ ...c, commitSha: normalizeCiSha(c.commitSha) }));
    hit.state = rollupCiCheckState(hit.checks);
    return hit;
  }
}

/** Factory used by tests and future dry-run wiring. */
export function createGithubActionsCiProvider(
  opts: GithubActionsProviderOptions = {},
): GithubActionsCiProvider {
  return new GithubActionsCiProvider(opts);
}
