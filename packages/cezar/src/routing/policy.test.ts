import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { AGENT_MODELS_LOCKED_ERROR } from '../core/agent-model-policy.ts';
import {
  AUTO_STRATEGIES,
  ROUTING_ENV,
  loadRoutingBudgets,
  loadRoutingPolicyInput,
  resolveRoutingPolicy,
  resolveRoutingPolicyFor,
} from './policy.ts';
import type { AutoStrategy, PolicyLayer, RoutingPolicyConfig, RoutingStrategy } from './policy.ts';
import type { RunnerId } from '../core/agent-runner.ts';

describe('resolveRoutingPolicy — determinism', () => {
  it('gives the byte-identical resolution for the same layers, every time', () => {
    const input = {
      env: { [ROUTING_ENV]: '1' },
      global: { strategy: 'quality' },
      project: { strategy: 'economy' },
      task: { strategy: 'balanced' },
      workflow: { runner: 'codex' },
      modelsLocked: true,
    } as const;
    const a = resolveRoutingPolicy(input);
    const b = resolveRoutingPolicy(input);
    expect(b).toEqual(a);
    expect(JSON.stringify(b)).toBe(JSON.stringify(a));
  });
});

describe('resolveRoutingPolicy — global/project/task precedence (table)', () => {
  // One row per combination the acceptance names: task outranks project
  // outranks global outranks the built-in default, and an explicit off above
  // the task cannot be weakened.
  const cases: Array<{
    name: string;
    global?: RoutingPolicyConfig;
    project?: RoutingPolicyConfig;
    task?: { strategy?: RoutingStrategy };
    expectMode: 'disabled' | 'error' | 'manual' | 'auto';
    expectStrategy?: AutoStrategy;
    expectStrategyLayer?: PolicyLayer;
  }> = [
    { name: 'task wins over project and global', global: { strategy: 'quality' }, project: { strategy: 'economy' }, task: { strategy: 'balanced' }, expectMode: 'auto', expectStrategy: 'balanced', expectStrategyLayer: 'task' },
    { name: 'project wins over global', global: { strategy: 'quality' }, project: { strategy: 'economy' }, expectMode: 'auto', expectStrategy: 'economy', expectStrategyLayer: 'project' },
    { name: 'global is the last configured layer', global: { strategy: 'quality' }, expectMode: 'auto', expectStrategy: 'quality', expectStrategyLayer: 'global' },
    { name: 'no layer set a strategy — built-in balanced', expectMode: 'auto', expectStrategy: 'balanced', expectStrategyLayer: 'builtin' },
    { name: 'task manual selection outranks project policy', project: { enabled: true, strategy: 'economy' }, task: { strategy: 'manual' }, expectMode: 'manual' },
    { name: 'an admin off above the task cannot be weakened', project: { enabled: false }, task: { strategy: 'economy' }, expectMode: 'disabled' },
    { name: 'a project cannot weaken a global admin off', global: { enabled: false }, project: { enabled: true }, task: { strategy: 'economy' }, expectMode: 'disabled' },
  ];

  it.each(cases)('$name', (c) => {
    const result = resolveRoutingPolicy({
      env: { [ROUTING_ENV]: '1' },
      ...(c.global ? { global: c.global } : {}),
      ...(c.project ? { project: c.project } : {}),
      ...(c.task ? { task: c.task } : {}),
    });
    expect(result.mode).toBe(c.expectMode);
    if (result.mode === 'auto') {
      expect(result.strategy).toBe(c.expectStrategy);
      expect(result.trace.at(-1)).toMatchObject({ field: 'strategy', layer: c.expectStrategyLayer, value: c.expectStrategy });
    }
  });

  it('the auto set is exactly the contract strategies minus manual', () => {
    expect(AUTO_STRATEGIES).toEqual(['economy', 'balanced', 'quality', 'custom']);
  });

  it('a layer strategy alone never enables routing — the manual path is preserved', () => {
    const result = resolveRoutingPolicy({ global: { strategy: 'quality' }, project: { strategy: 'economy' } });
    expect(result.mode).toBe('disabled');
  });
});

describe('resolveRoutingPolicy — enablement sources (table)', () => {
  const cases: Array<{
    name: string;
    env?: Record<string, string>;
    global?: RoutingPolicyConfig;
    project?: RoutingPolicyConfig;
    task?: { strategy?: RoutingStrategy };
    expectMode: 'disabled' | 'error' | 'manual' | 'auto';
    expectReason?: string;
    expectEnabledLayer?: PolicyLayer;
  }> = [
    { name: 'nothing explicit — the manual path is preserved', expectMode: 'disabled', expectReason: 'routing is not enabled in any layer', expectEnabledLayer: 'builtin' },
    { name: 'env enables globally', env: { [ROUTING_ENV]: '1' }, expectMode: 'auto', expectEnabledLayer: 'env' },
    { name: 'project enables', project: { enabled: true }, expectMode: 'auto', expectEnabledLayer: 'project' },
    { name: 'global enables', global: { enabled: true }, expectMode: 'auto', expectEnabledLayer: 'global' },
    { name: 'the task’s own Auto choice enables', task: { strategy: 'economy' }, expectMode: 'auto', expectEnabledLayer: 'task' },
    { name: 'the hard off switch beats every on', env: { [ROUTING_ENV]: '0' }, project: { enabled: true }, task: { strategy: 'economy' }, expectMode: 'disabled', expectReason: 'CEZ_ROUTING=0' },
    { name: 'an admin off beats the env on', env: { [ROUTING_ENV]: '1' }, project: { enabled: false }, expectMode: 'disabled', expectReason: 'project policy disables routing' },
    { name: 'non-exact env values change nothing', env: { [ROUTING_ENV]: 'true' }, expectMode: 'disabled' },
  ];

  it.each(cases)('$name', (c) => {
    const result = resolveRoutingPolicy({
      ...(c.env ? { env: c.env } : {}),
      ...(c.global ? { global: c.global } : {}),
      ...(c.project ? { project: c.project } : {}),
      ...(c.task ? { task: c.task } : {}),
    });
    expect(result.mode).toBe(c.expectMode);
    if (result.mode === 'disabled' && c.expectReason) expect(result.reason).toBe(c.expectReason);
    if (result.mode === 'auto') {
      expect(result.trace.find((entry) => entry.field === 'enabled')).toMatchObject({ layer: c.expectEnabledLayer, value: 'on' });
    }
  });
});

describe('resolveRoutingPolicy — workflow override (table)', () => {
  const cases: Array<{
    name: string;
    workflow?: { runner?: RunnerId; model?: string };
    expectOverride?: { runner?: RunnerId; model?: string };
  }> = [
    { name: 'a pinned step runner and model outrank the router', workflow: { runner: 'codex', model: 'gpt-5.3' }, expectOverride: { runner: 'codex', model: 'gpt-5.3' } },
    { name: 'a pinned step runner alone is carried', workflow: { runner: 'codex' }, expectOverride: { runner: 'codex' } },
    { name: 'a pinned step model alone is carried', workflow: { model: 'gpt-5.3' }, expectOverride: { model: 'gpt-5.3' } },
    { name: 'no step override — the router decides freely', expectOverride: undefined },
  ];

  it.each(cases)('$name', (c) => {
    const result = resolveRoutingPolicy({ env: { [ROUTING_ENV]: '1' }, ...(c.workflow ? { workflow: c.workflow } : {}) });
    expect(result.mode).toBe('auto');
    if (result.mode !== 'auto') return;
    if (c.expectOverride) expect(result.workflowOverride).toEqual(c.expectOverride);
    else expect(result.workflowOverride).toBeUndefined();
  });

  it('a workflow override changes nothing while routing is off', () => {
    const result = resolveRoutingPolicy({ workflow: { runner: 'codex', model: 'gpt-5.3' } });
    expect(result.mode).toBe('disabled');
  });
});

describe('resolveRoutingPolicy — model lock (table)', () => {
  const cases: Array<{
    name: string;
    modelsLocked?: boolean;
    task?: { strategy?: RoutingStrategy; manualModel?: string };
    workflow?: { model?: string };
    expectMode: 'disabled' | 'error' | 'manual' | 'auto';
  }> = [
    { name: 'a task model under the lock is a clear error, not a silent substitution', modelsLocked: true, task: { strategy: 'manual', manualModel: 'gpt-5.3' }, expectMode: 'error' },
    { name: 'a workflow model under the lock is the same clear error', modelsLocked: true, workflow: { model: 'gpt-5.3' }, expectMode: 'error' },
    { name: 'auto mode under the lock carries modelLocked so no model is picked', modelsLocked: true, task: { strategy: 'economy' }, expectMode: 'auto' },
    { name: 'without the lock, a manual task reports its explicit selection', task: { strategy: 'manual', manualModel: 'gpt-5.3' }, expectMode: 'manual' },
  ];

  it.each(cases)('$name', (c) => {
    const result = resolveRoutingPolicy({
      env: { [ROUTING_ENV]: '1' },
      modelsLocked: c.modelsLocked,
      ...(c.task ? { task: c.task } : {}),
      ...(c.workflow ? { workflow: c.workflow } : {}),
    });
    expect(result.mode).toBe(c.expectMode);
    if (result.mode === 'error') expect(result.error).toBe(AGENT_MODELS_LOCKED_ERROR);
    if (result.mode === 'auto' && c.modelsLocked) expect(result.modelLocked).toBe(true);
    if (result.mode === 'manual') expect(result.model).toBe('gpt-5.3');
  });

  it('a manual task without an explicit runner keeps today’s backend choice', () => {
    const result = resolveRoutingPolicy({ task: { strategy: 'manual' } });
    expect(result.mode).toBe('manual');
    if (result.mode !== 'manual') return;
    expect(result.runner).toBeUndefined();
    expect(result.model).toBeUndefined();
  });
});

describe('loadRoutingPolicyInput — reads the two config files', () => {
  const roots: string[] = [];

  afterEach(() => {
    for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
  });

  function makeHome(withConfig?: string): { home: string; env: Record<string, string> } {
    const home = mkdtempSync(join(tmpdir(), 'cez-routing-home-'));
    roots.push(home);
    if (withConfig !== undefined) writeFileSync(join(home, 'config.json'), withConfig);
    return { home, env: { CEZ_HOME: home } };
  }

  function makeRepo(withConfig?: string): string {
    const repoRoot = mkdtempSync(join(tmpdir(), 'cez-routing-repo-'));
    roots.push(repoRoot);
    mkdirSync(join(repoRoot, '.ai', 'cezar'), { recursive: true });
    if (withConfig !== undefined) writeFileSync(join(repoRoot, '.ai', 'cezar', 'config.json'), withConfig);
    return repoRoot;
  }

  it('reads the global routing key', () => {
    const { env } = makeHome('{"routing":{"enabled":true,"strategy":"quality"}}');
    const input = loadRoutingPolicyInput({ env });
    expect(input.global).toEqual({ enabled: true, strategy: 'quality' });
  });

  it('reads the project routing key and the existing model lock', () => {
    const repoRoot = makeRepo('{"routing":{"enabled":false},"modelsLocked":true}');
    const { env } = makeHome();
    const input = loadRoutingPolicyInput({ repoRoot, env });
    expect(input.project).toEqual({ enabled: false });
    expect(input.modelsLocked).toBe(true);
  });

  it('degrades a missing or malformed config to an absent layer', () => {
    const repoRoot = makeRepo('{broken');
    const { env } = makeHome();
    const input = loadRoutingPolicyInput({ repoRoot, env });
    expect(input.global).toBeUndefined();
    expect(input.project).toBeUndefined();
    const result = resolveRoutingPolicy({ ...input, task: { strategy: 'economy' } });
    expect(result.mode).toBe('auto');
  });

  it('a routing key that is not an object is ignored', () => {
    const { env } = makeHome('{"routing":"yes"}');
    expect(loadRoutingPolicyInput({ env }).global).toBeUndefined();
  });
});

describe('resolveRoutingPolicyFor — the one queue call', () => {
  const roots: string[] = [];

  afterEach(() => {
    for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
  });

  it('reads the project layer and resolves the task against it', () => {
    const home = mkdtempSync(join(tmpdir(), 'cez-routing-home-'));
    roots.push(home);
    const repoRoot = mkdtempSync(join(tmpdir(), 'cez-routing-repo-'));
    roots.push(repoRoot);
    mkdirSync(join(repoRoot, '.ai', 'cezar'), { recursive: true });
    writeFileSync(join(repoRoot, '.ai', 'cezar', 'config.json'), '{"routing":{"enabled":true,"strategy":"economy"}}');
    const result = resolveRoutingPolicyFor({ repoRoot, env: { CEZ_HOME: home }, task: { strategy: 'quality' } });
    expect(result.mode).toBe('auto');
    if (result.mode !== 'auto') return;
    expect(result.strategy).toBe('quality');
  });

  it('stays disabled with nothing configured', () => {
    const home = mkdtempSync(join(tmpdir(), 'cez-routing-home-'));
    roots.push(home);
    const result = resolveRoutingPolicyFor({ repoRoot: undefined, env: { CEZ_HOME: home } });
    expect(result.mode).toBe('disabled');
  });
});

describe('loadRoutingBudgets — ROUTE-209 merge', () => {
  const roots: string[] = [];

  afterEach(() => {
    for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
  });

  it('merges project over global and leaves paidOverage off when unset', () => {
    const home = mkdtempSync(join(tmpdir(), 'cez-routing-budgets-home-'));
    roots.push(home);
    writeFileSync(
      join(home, 'config.json'),
      JSON.stringify({
        routing: { budgets: { taskUsd: { soft: 1, hard: 10 }, paidOverage: false } },
      }),
    );
    const repoRoot = mkdtempSync(join(tmpdir(), 'cez-routing-budgets-repo-'));
    roots.push(repoRoot);
    mkdirSync(join(repoRoot, '.ai', 'cezar'), { recursive: true });
    writeFileSync(
      join(repoRoot, '.ai', 'cezar', 'config.json'),
      JSON.stringify({ routing: { budgets: { accountUsd: { hard: 50 } } } }),
    );
    expect(loadRoutingBudgets({ repoRoot, env: { CEZ_HOME: home } })).toEqual({
      taskUsd: { soft: 1, hard: 10 },
      accountUsd: { hard: 50 },
      paidOverage: false,
    });
  });

  it('is undefined when neither layer sets budgets — zero-config uncapped', () => {
    const home = mkdtempSync(join(tmpdir(), 'cez-routing-budgets-empty-'));
    roots.push(home);
    writeFileSync(join(home, 'config.json'), '{}');
    expect(loadRoutingBudgets({ env: { CEZ_HOME: home } })).toBeUndefined();
  });
});
