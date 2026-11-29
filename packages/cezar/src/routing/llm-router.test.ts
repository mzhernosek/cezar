import { afterEach, describe, expect, it, vi } from 'vitest';
import type { AgentRunner } from '../core/agent-runner.ts';
import { routeWithLlm, routingAvailableChecks, routingChecks, routingModels, setRoutingModelCatalog } from './llm-router.ts';

afterEach(() => { setRoutingModelCatalog(undefined); vi.restoreAllMocks(); });

const request = {
  task: 'Исправить ошибки авторизации', strategy: 'balanced', cwd: '/tmp',
  candidates: [{ runner: 'codex' as const, models: ['model-a', 'model-b'] }, { runner: 'claude' as const, models: [] }],
};

function fake(text: string) {
  const run = vi.fn().mockResolvedValue({ text, toolCalls: [], tokensUsed: 0 });
  return { run, runner: { run } as unknown as AgentRunner };
}

describe('LLM routing', () => {
  it('excludes disabled agents even when their CLI is installed', () => {
    expect(routingChecks([{ name: 'codex', available: true }, { name: 'claude', available: true }], ['codex']))
      .toEqual([{ name: 'codex', available: false, hint: 'disabled in Settings' }, { name: 'claude', available: true }]);
  });

  it('excludes agents refused by the active account gate', async () => {
    expect(await routingAvailableChecks([{ name: 'codex', available: true }], [], async () => 'not signed in'))
      .toEqual([{ name: 'codex', available: false, hint: 'not signed in' }]);
  });

  it('keeps Auto usable in dry-run without launching a model', async () => {
    const previous = process.env.CEZ_DRY_RUN;
    process.env.CEZ_DRY_RUN = '1';
    try {
      const { runner, run } = fake('');
      expect(await routeWithLlm(runner, request)).toMatchObject({ runner: 'codex', model: 'model-a', reason: 'Dry-run mock routing decision' });
      expect(run).not.toHaveBeenCalled();
    } finally {
      if (previous === undefined) delete process.env.CEZ_DRY_RUN;
      else process.env.CEZ_DRY_RUN = previous;
    }
  });
  it('sends the task and discovered catalog and validates the selected model', async () => {
    const { runner, run } = fake('{"runner":"codex","model":"model-b","riskClass":"medium","reason":"Suitable for the task"}');
    expect(await routeWithLlm(runner, request)).toEqual({ runner: 'codex', model: 'model-b', riskClass: 'medium', reason: 'Suitable for the task' });
    expect(JSON.parse(run.mock.calls[0]![0].userPrompt)).toMatchObject({ task: request.task, candidates: request.candidates });
    expect(run.mock.calls[0]![0]).toMatchObject({ enforceReadOnly: true, allowedTools: [] });
  });

  it.each([
    ['unknown agent', '{"runner":"opencode","riskClass":"medium","reason":"x"}'],
    ['unknown model', '{"runner":"codex","model":"invented","riskClass":"medium","reason":"x"}'],
    ['missing model', '{"runner":"codex","riskClass":"medium","reason":"x"}'],
    ['malformed answer', 'not JSON'],
  ])('rejects %s', async (_name, text) => {
    await expect(routeWithLlm(fake(text).runner, request)).rejects.toThrow();
  });

  it('accepts the native default when discovery has no models', async () => {
    expect(await routeWithLlm(fake('{"runner":"claude","model":null,"riskClass":"medium","reason":"x"}').runner, request)).toEqual({ runner: 'claude', riskClass: 'medium', reason: 'x' });
  });

  it('reads models from the host catalog and preserves discovery failures', async () => {
    setRoutingModelCatalog({ get: async (runner) => ({ runner, models: [{ id: 'live-model', label: 'Live', description: '' }], source: 'live', stale: false }) });
    expect((await routingModels('codex')).models[0]?.id).toBe('live-model');
    setRoutingModelCatalog({ get: async () => { throw new Error('offline'); } });
    expect(await routingModels('codex')).toMatchObject({ source: 'unavailable', reason: 'offline' });
  });

  it('bounds a stalled model discovery', async () => {
    setRoutingModelCatalog({ get: () => new Promise(() => {}) });
    expect(await routingModels('codex', 5)).toMatchObject({ source: 'unavailable', reason: 'Model discovery timed out' });
  });

  it('interrupts a routing agent that exceeds the deadline', async () => {
    vi.useFakeTimers();
    const interrupt = vi.fn(async () => {});
    const runner = { run: () => new Promise(() => {}), interrupt } as unknown as AgentRunner;
    try {
      const result = expect(routeWithLlm(runner, request)).rejects.toThrow('Routing agent timed out');
      await vi.advanceTimersByTimeAsync(30_000);
      await result;
      expect(interrupt).toHaveBeenCalledOnce();
    } finally {
      vi.useRealTimers();
    }
  });

  it('discovers models in the current project instead of reusing the boot project catalog', async () => {
    const discovery = vi.spyOn(await import('../core/codex-model-catalog.ts'), 'discoverCodexModels')
      .mockResolvedValue([{ id: 'project-model', label: 'Project model', description: '' }]);
    setRoutingModelCatalog({ get: async (runner) => ({ runner, models: [{ id: 'boot-model', label: 'Boot', description: '' }], source: 'live', stale: false }) }, '/boot');
    expect((await routingModels('codex', 1_000, '/other')).models[0]?.id).toBe('project-model');
    expect(discovery).toHaveBeenCalledWith({ cwd: '/other' });
    expect((await routingModels('codex', 1_000, '/boot')).models[0]?.id).toBe('boot-model');
  });

  it.each([
    { runner: 'claude' as const, envKey: 'CLAUDE_CONFIG_DIR', module: '../core/claude-model-catalog.ts', method: 'discoverClaudeModels' as const },
    { runner: 'codex' as const, envKey: 'CODEX_HOME', module: '../core/codex-model-catalog.ts', method: 'discoverCodexModels' as const },
  ])('discovers and caches $runner models under the selected account', async ({ runner, envKey, module, method }) => {
    const profiles = await import('../workspace/agent-profiles.ts');
    const profile = vi.spyOn(profiles, 'resolveProfileEnvForRoot');
    for (const id of ['work', 'personal', 'work']) {
      profile.mockResolvedValueOnce({
        profile: { id, provider: runner, label: id, configDir: `/accounts/${id}`, path: `/accounts/${id}`, isDefault: false },
        env: { [envKey]: `/accounts/${id}` },
      });
    }
    const catalogModule = await import(module);
    const discover = vi.spyOn(catalogModule, method).mockImplementation(async (...args: unknown[]) => {
      const options = args[0] as { env?: Record<string, string> };
      return [{ id: options.env?.[envKey] ?? 'wrong', label: '', description: '' }];
    });
    setRoutingModelCatalog({ get: async (id) => ({ runner: id, models: [{ id: 'default', label: '', description: '' }], source: 'live', stale: false }) }, '/repo');
    expect((await routingModels(runner, 1_000, '/repo')).models[0]?.id).toBe('/accounts/work');
    expect((await routingModels(runner, 1_000, '/repo')).models[0]?.id).toBe('/accounts/personal');
    expect((await routingModels(runner, 1_000, '/repo')).models[0]?.id).toBe('/accounts/work');
    expect(discover).toHaveBeenCalledTimes(2);
  });

  it('reads the selected Kimi account catalog from its own home', async () => {
    const profiles = await import('../workspace/agent-profiles.ts');
    const catalogs = await import('../core/kimi-model-catalog.ts');
    vi.spyOn(profiles, 'resolveProfileEnvForRoot').mockResolvedValue({
      profile: { id: 'work', provider: 'kimi', label: 'Work', configDir: '/kimi-work', path: '/kimi-work', isDefault: false },
      env: { KIMI_CODE_HOME: '/kimi-work' },
    });
    const discover = vi.spyOn(catalogs, 'discoverKimiModels').mockResolvedValue([{ id: 'kimi-work', label: '', description: '' }]);
    setRoutingModelCatalog({ get: async (runner) => ({ runner, models: [], source: 'unavailable', stale: false }) }, '/repo');
    expect((await routingModels('kimi', 1_000, '/repo')).models[0]?.id).toBe('kimi-work');
    expect(discover).toHaveBeenCalledWith({ env: expect.objectContaining({ KIMI_CODE_HOME: '/kimi-work' }) });
  });
});
