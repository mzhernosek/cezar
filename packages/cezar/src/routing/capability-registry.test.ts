import { afterAll, describe, expect, it } from 'vitest';
import { detectEnvironment, type BackendCheck } from '../core/backend-detect.ts';
import { RUNNER_IDS } from '../core/agent-runner.ts';
import {
  buildCapabilityRegistry,
  capabilitySignal,
} from './capability-registry.ts';

/** ROUTE-201 — the capability registry reads only existing mechanisms' answers. */

const check = (name: BackendCheck['name'], available: boolean, extra?: Partial<BackendCheck>): BackendCheck => ({
  name,
  available,
  ...extra,
});

/** The mock environment's shape: the four runner CLIs CEZ_DRY_RUN stands up are present. */
const MOCK_CHECKS: BackendCheck[] = [
  check('claude', true, { version: 'mock (CEZ_DRY_RUN=1)' }),
  check('codex', true, { version: 'mock (CEZ_DRY_RUN=1)' }),
  check('opencode', true, { version: 'mock (CEZ_DRY_RUN=1)' }),
  check('cursor', true, { version: 'mock (CEZ_DRY_RUN=1)' }),
  check('gh', false, { hint: 'install the GitHub CLI' }),
  check('git', true, { version: 'git version 2.0' }),
];

describe('buildCapabilityRegistry', () => {
  it('covers every runner exactly once', () => {
    const registry = buildCapabilityRegistry(MOCK_CHECKS);
    expect(registry.map((entry) => entry.backend)).toEqual(RUNNER_IDS);
  });

  it('the mock confirms codex, cursor and opencode as available', () => {
    const registry = buildCapabilityRegistry(MOCK_CHECKS);
    for (const backend of ['codex', 'cursor', 'opencode'] as const) {
      expect(registry.find((entry) => entry.backend === backend)?.available).toBe(true);
    }
  });

  it('states unavailable availability explicitly, with the probe hint as the reason', () => {
    const registry = buildCapabilityRegistry(MOCK_CHECKS);
    const signal = capabilitySignal(registry, 'kimi', 'available');
    expect(signal).toMatchObject({ supported: false, source: 'detectEnvironment' });
    expect(signal?.reason).toMatch(/not detected/);
  });

  it('keeps the probe version for an available backend', () => {
    const registry = buildCapabilityRegistry(MOCK_CHECKS);
    expect(registry.find((entry) => entry.backend === 'codex')?.version).toBe('mock (CEZ_DRY_RUN=1)');
  });

  it('shows the unavailable profile signals for opencode and cursor, supported ones for claude and codex', () => {
    const registry = buildCapabilityRegistry(MOCK_CHECKS);
    for (const backend of ['opencode', 'cursor'] as const) {
      const signal = capabilitySignal(registry, backend, 'profiles');
      expect(signal).toMatchObject({ supported: false, source: 'agent-profiles' });
      expect(signal?.reason).toMatch(/home-relocation/);
    }
    for (const backend of ['claude', 'codex'] as const) {
      expect(capabilitySignal(registry, backend, 'profiles')).toMatchObject({ supported: true });
    }
  });

  it('flags read-only support exactly where runner-factory does', () => {
    const registry = buildCapabilityRegistry(MOCK_CHECKS);
    expect(capabilitySignal(registry, 'claude', 'readOnly')).toMatchObject({ supported: true });
    for (const backend of ['kimi', 'omp', 'antigravity'] as const) {
      const signal = capabilitySignal(registry, backend, 'readOnly');
      expect(signal).toMatchObject({ supported: false, source: 'runner-factory' });
      expect(signal?.reason).toMatch(/read-only task/);
    }
  });

  it('carries the #430 allowedTools caveat for codex, opencode and cursor only', () => {
    const registry = buildCapabilityRegistry(MOCK_CHECKS);
    for (const backend of ['codex', 'opencode', 'cursor'] as const) {
      const signal = capabilitySignal(registry, backend, 'allowedTools');
      expect(signal).toMatchObject({ supported: false, source: 'AGENT_PROTOCOL.md' });
      expect(signal?.reason).toMatch(/#430/);
    }
    expect(capabilitySignal(registry, 'claude', 'allowedTools')).toMatchObject({ supported: true });
    // No verified fact → no invented signal.
    expect(capabilitySignal(registry, 'gemini', 'allowedTools')).toBeUndefined();
  });

  it('answers reasoning effort from the contract set', () => {
    const registry = buildCapabilityRegistry(MOCK_CHECKS);
    expect(capabilitySignal(registry, 'codex', 'reasoningEffort')).toMatchObject({
      supported: true,
      source: 'contract',
    });
    expect(capabilitySignal(registry, 'cursor', 'reasoningEffort')).toBeUndefined();
  });

  it('accepts a check list with runners missing entirely', () => {
    const registry = buildCapabilityRegistry([check('claude', true)]);
    expect(registry).toHaveLength(RUNNER_IDS.length);
    expect(registry.find((entry) => entry.backend === 'claude')?.available).toBe(true);
    expect(registry.find((entry) => entry.backend === 'opencode')?.available).toBe(false);
  });
});

describe('buildCapabilityRegistry over detectEnvironment', () => {
  const previousDryRun = process.env.CEZ_DRY_RUN;
  afterAll(() => {
    if (previousDryRun === undefined) delete process.env.CEZ_DRY_RUN;
    else process.env.CEZ_DRY_RUN = previousDryRun;
  });

  it('the CEZ_DRY_RUN mock environment confirms codex, cursor and opencode', async () => {
    process.env.CEZ_DRY_RUN = '1';
    const registry = buildCapabilityRegistry(await detectEnvironment());
    for (const backend of ['codex', 'cursor', 'opencode'] as const) {
      expect(registry.find((entry) => entry.backend === backend)).toMatchObject({ available: true });
    }
  }, 30_000);
});
