/**
 * ROUTE-201 — the capability registry the router will pick backends from.
 *
 * It owns NO new vendor knowledge and invents NO models: every fact is read from the
 * mechanism that already decided it — availability from `detectEnvironment()`
 * (`core/backend-detect.ts`), multi-account support from the agent-profiles table
 * (`core/agent-profiles.ts`), read-only enforcement from `runner-factory.ts`, reasoning
 * effort from the contract's `REASONING_EFFORT_RUNNERS`, and the `allowedTools` caveat
 * from AGENT_PROTOCOL.md (#430). The registry only re-shapes those answers into one
 * catalog with EXPLICIT signals, including the unavailable ones: routing must see that
 * OpenCode and Cursor cannot carry a second account, not just that they exist.
 *
 * Pure over its input: pass the `BackendCheck[]` a caller already probed (or the mock
 * under `CEZ_DRY_RUN=1`) — nothing here shells out. Enumeration covers every
 * `RUNNER_IDS` entry exactly once, so a new runner cannot skip the decision.
 */

import { runnerSupportsReasoningEffort } from '@open-mercato/cezar-contract';
import { RUNNER_IDS, type RunnerId } from '../core/agent-runner.ts';
import { PROFILE_ENV_VAR, supportsProfiles } from '../core/agent-profiles.ts';
import { canEnforceReadOnly, readOnlyUnsupportedMessage } from '../core/runner-factory.ts';
import type { BackendCheck } from '../core/backend-detect.ts';

/** One capability the router asks about. Each maps to exactly one existing mechanism. */
export type CapabilityId =
  /** The CLI is installed and probeable — `detectEnvironment()`. */
  | 'available'
  /** The task's effort hint can reach the model — contract `REASONING_EFFORT_RUNNERS`. */
  | 'reasoningEffort'
  /** A second account can be carried — `PROFILE_ENV_VAR` (`core/agent-profiles.ts`). */
  | 'profiles'
  /** A read-only task stays read-only — `canEnforceReadOnly` (`runner-factory.ts`). */
  | 'readOnly'
  /** `allowedTools` narrows what the backend actually runs — AGENT_PROTOCOL.md #430. */
  | 'allowedTools';

export interface CapabilitySignal {
  capability: CapabilityId;
  supported: boolean;
  /** Where the fact comes from — the mechanism that already owns it, not a new claim. */
  source: 'detectEnvironment' | 'contract' | 'agent-profiles' | 'runner-factory' | 'AGENT_PROTOCOL.md';
  /** Why it is unsupported (or the probe's own hint). Unavailable signals are always stated. */
  reason?: string;
}

export interface BackendCapabilities {
  backend: RunnerId;
  available: boolean;
  version?: string;
  /** Signals for every capability with a known fact; unavailable ones included. */
  signals: CapabilitySignal[];
}

/**
 * Backends that honor `allowedTools` at all. Documented in AGENT_PROTOCOL.md (#430):
 * Codex and OpenCode ignore it entirely and Cursor's `--force`/`--trust` auto-approves
 * instead; Claude and Pi enforce it. A backend missing from the table has no verified
 * answer, so it gets NO signal rather than a guess.
 */
const ALLOWED_TOOLS_HONORED: Partial<Record<RunnerId, boolean>> = {
  claude: true,
  pi: true,
  codex: false,
  opencode: false,
  cursor: false,
};

function staticSignals(backend: RunnerId): CapabilitySignal[] {
  const signals: CapabilitySignal[] = [];
  if (runnerSupportsReasoningEffort(backend)) {
    signals.push({ capability: 'reasoningEffort', supported: true, source: 'contract' });
  }
  signals.push(
    supportsProfiles(backend)
      ? {
          capability: 'profiles',
          supported: true,
          source: 'agent-profiles',
          reason: `${PROFILE_ENV_VAR[backend]} relocates the agent's per-user home`,
        }
      : {
          capability: 'profiles',
          supported: false,
          source: 'agent-profiles',
          reason: `${backend} has no verified home-relocation env var, so a second account cannot be carried`,
        },
  );
  if (canEnforceReadOnly(backend)) {
    signals.push({ capability: 'readOnly', supported: true, source: 'runner-factory' });
  } else {
    signals.push({
      capability: 'readOnly',
      supported: false,
      source: 'runner-factory',
      reason: readOnlyUnsupportedMessage(backend),
    });
  }
  const honored = ALLOWED_TOOLS_HONORED[backend];
  if (honored === false) {
    signals.push({
      capability: 'allowedTools',
      supported: false,
      source: 'AGENT_PROTOCOL.md',
      reason: `${backend} does not honor allowedTools (#430); a restrictive task needs the backend's own native mode`,
    });
  } else if (honored === true) {
    signals.push({ capability: 'allowedTools', supported: true, source: 'AGENT_PROTOCOL.md' });
  }
  return signals;
}

/**
 * Build the catalog from already-probed checks. Every runner gets an entry — an
 * undetected CLI is a registry row whose `available` signal is explicitly false with
 * the probe's hint, never a missing row.
 */
export function buildCapabilityRegistry(checks: readonly BackendCheck[]): BackendCapabilities[] {
  const byName = new Map(checks.map((check) => [check.name, check]));
  return RUNNER_IDS.map((backend) => {
    const check = byName.get(backend);
    const signals = staticSignals(backend);
    if (check?.available) {
      signals.unshift({ capability: 'available', supported: true, source: 'detectEnvironment' });
      return {
        backend,
        available: true,
        ...(check.version ? { version: check.version } : {}),
        signals,
      };
    }
    signals.unshift({
      capability: 'available',
      supported: false,
      source: 'detectEnvironment',
      reason: check?.hint ?? `${backend} CLI was not detected on this host`,
    });
    return { backend, available: false, signals };
  });
}

/** Signal lookup for one backend — what the router (ROUTE-204) will filter on. */
export function capabilitySignal(
  registry: readonly BackendCapabilities[],
  backend: RunnerId,
  capability: CapabilityId,
): CapabilitySignal | undefined {
  return registry.find((entry) => entry.backend === backend)?.signals.find((signal) => signal.capability === capability);
}
