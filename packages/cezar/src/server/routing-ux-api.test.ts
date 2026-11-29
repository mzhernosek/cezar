import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { appendRoutingDecision } from '../routing/decision-journal.ts';
import { ROUTER_POLICY_VERSION } from '../routing/router.ts';
import { RunStore } from '../runs/store.ts';
import type { RunManager } from '../workflows/run.ts';
import { apiRequest } from './loopback-request.testkit.ts';
import { createApp } from './server.ts';

/**
 * UX-601 — policies GET/PUT and decisions GET.
 *
 * Acceptance pieces covered here:
 *  - decision history survives a "reload" (re-read of the journal after write);
 *  - policies round-trip through the typed surface without stretching PUT /config;
 *  - a malformed PUT is refused; clearing a layer with `null` works.
 */

describe('UX-601 routing policies and decisions HTTP', () => {
  let root: string;
  let home: string;
  let store: RunStore;
  let previousHome: string | undefined;
  let app: ReturnType<typeof createApp>;

  beforeEach(() => {
    root = mkdtempSync(join(tmpdir(), 'cez-routing-ux-'));
    home = mkdtempSync(join(tmpdir(), 'cez-routing-ux-home-'));
    previousHome = process.env.CEZ_HOME;
    process.env.CEZ_HOME = home;
    store = RunStore.open(join(root, '.ai/cezar'));
    const manager = {
      startRun: () => {
        throw new Error('routing UX routes must not start a run');
      },
      isActive: () => false,
    } as unknown as RunManager;
    app = createApp({
      repoRoot: root,
      store,
      manager,
      version: 'test',
      backendProbes: async () => [{ name: 'claude', available: true, version: '1.0.0' }],
    });
  });

  it('persists the configured routing agent and model', async () => {
    const response = await apiRequest(app, '/api/v1/routing/policies', {
      method: 'PUT',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ project: { router: { runner: 'codex', model: 'model-a' } } }),
    });
    expect(response.status).toBe(200);
    expect((await response.json() as { project: unknown }).project).toMatchObject({ router: { runner: 'codex', model: 'model-a' } });
  });

  afterEach(() => {
    vi.restoreAllMocks();
    store.flush();
    if (previousHome === undefined) delete process.env.CEZ_HOME;
    else process.env.CEZ_HOME = previousHome;
    rmSync(root, { recursive: true, force: true });
    rmSync(home, { recursive: true, force: true });
  });

  it('serves routing models for the project-selected account', async () => {
    const profiles = await import('../workspace/agent-profiles.ts');
    const catalogs = await import('../core/codex-model-catalog.ts');
    vi.spyOn(profiles, 'resolveProfileEnvForRoot').mockResolvedValue({
      profile: { id: 'work', provider: 'codex', label: 'Work', configDir: '/work', path: '/work', isDefault: false },
      env: { CODEX_HOME: '/work' },
    });
    const discover = vi.spyOn(catalogs, 'discoverCodexModels').mockResolvedValue([{ id: 'work-model', label: 'Work model', description: '' }]);
    const response = await apiRequest(app, '/api/v1/routing/models?runner=codex');
    expect(response.status).toBe(200);
    expect(await response.json()).toMatchObject({ runner: 'codex', models: [{ id: 'work-model' }], source: 'live' });
    expect(discover).toHaveBeenCalledWith({ cwd: root, env: { CODEX_HOME: '/work' } });
    const bad = await apiRequest(app, '/api/v1/routing/models?runner=not-a-runner');
    expect(bad.status).toBe(400);
  });

  it('GET /routing/policies returns empty layers and a disabled effective mode by default', async () => {
    const response = await apiRequest(app, '/api/v1/routing/policies');
    expect(response.status).toBe(200);
    const body = await response.json();
    expect(body).toEqual({
      env: {},
      effective: { mode: 'disabled', reason: 'routing is not enabled in any layer' },
    });
  });

  it('PUT /routing/policies writes project and global layers and survives a re-GET', async () => {
    const put = await apiRequest(app, '/api/v1/routing/policies', {
      method: 'PUT',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        project: { enabled: true, strategy: 'economy', concurrency: { claude: 2 } },
        global: { strategy: 'balanced' },
      }),
    });
    expect(put.status).toBe(200);
    const afterPut = (await put.json()) as {
      project?: unknown;
      global?: unknown;
      effective?: unknown;
    };
    expect(afterPut.project).toEqual({ enabled: true, strategy: 'economy', concurrency: { claude: 2 } });
    expect(afterPut.global).toEqual({ strategy: 'balanced' });
    expect(afterPut.effective).toEqual({ mode: 'auto', strategy: 'economy' });

    const projectFile = JSON.parse(readFileSync(join(root, '.ai/cezar/config.json'), 'utf8')) as {
      routing?: unknown;
    };
    expect(projectFile.routing).toEqual({ enabled: true, strategy: 'economy', concurrency: { claude: 2 } });

    const reload = await apiRequest(app, '/api/v1/routing/policies');
    expect(reload.status).toBe(200);
    expect(await reload.json()).toEqual(afterPut);
  });

  it('PUT /routing/policies persists soft/hard budgets with paidOverage defaulting off (ROUTE-209)', async () => {
    const put = await apiRequest(app, '/api/v1/routing/policies', {
      method: 'PUT',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        project: {
          enabled: true,
          budgets: {
            taskUsd: { soft: 2, hard: 5 },
            accountUsd: { hard: 20 },
            paidOverage: true,
          },
        },
      }),
    });
    expect(put.status).toBe(200);
    const body = (await put.json()) as { project?: { budgets?: unknown } };
    expect(body.project?.budgets).toEqual({
      taskUsd: { soft: 2, hard: 5 },
      accountUsd: { hard: 20 },
      paidOverage: true,
    });

    const refused = await apiRequest(app, '/api/v1/routing/policies', {
      method: 'PUT',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        project: { budgets: { taskUsd: { soft: 10, hard: 5 } } },
      }),
    });
    expect(refused.status).toBe(400);
  });

  it('PUT refuses an empty body and preserves unrelated project config keys', async () => {
    writeFileSync(join(root, '.ai/cezar/config.json'), JSON.stringify({ baseBranch: 'develop', routing: { enabled: true } }), 'utf8');

    const empty = await apiRequest(app, '/api/v1/routing/policies', {
      method: 'PUT',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({}),
    });
    expect(empty.status).toBe(400);

    const clear = await apiRequest(app, '/api/v1/routing/policies', {
      method: 'PUT',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ project: null }),
    });
    expect(clear.status).toBe(200);
    const file = JSON.parse(readFileSync(join(root, '.ai/cezar/config.json'), 'utf8')) as Record<string, unknown>;
    expect(file.baseBranch).toBe('develop');
    expect(file.routing).toBeUndefined();
  });

  it('GET /routing/decisions/:taskId returns journal history after a reload-shaped re-read', async () => {
    const dataDir = join(root, '.ai/cezar');
    appendRoutingDecision(dataDir, {
      version: ROUTER_POLICY_VERSION,
      taskId: 'task-1',
      decidedAt: 1_700_000_000_000,
      strategy: 'balanced',
      riskClass: 'low',
      classificationSource: 'rules',
      modelLocked: false,
      eligible: [
        {
          backend: 'claude',
          score: 0.9,
          factors: {
            cost: { value: 0.5, neutral: false },
            reliability: { value: 0.8, neutral: false },
            latency: { value: 0.7, neutral: false },
            quotaHeadroom: { value: 1, neutral: false },
          },
        },
      ],
      excluded: [],
      choice: {
        backend: 'claude',
        score: 0.9,
        factors: {
          cost: { value: 0.5, neutral: false },
          reliability: { value: 0.8, neutral: false },
          latency: { value: 0.7, neutral: false },
          quotaHeadroom: { value: 1, neutral: false },
        },
      },
      reasons: ['strategy=balanced', 'risk=low', 'picked claude'],
    });

    const first = await apiRequest(app, '/api/v1/routing/decisions/task-1');
    expect(first.status).toBe(200);
    const body = (await first.json()) as { decisions: Array<{ taskId: string; reasons: string[] }> };
    expect(body.decisions).toHaveLength(1);
    expect(body.decisions[0]?.reasons).toEqual(['strategy=balanced', 'risk=low', 'picked claude']);

    // A second GET is the reload: the journal is the source of truth, not an in-memory cache.
    const second = await apiRequest(app, '/api/v1/routing/decisions/task-1');
    expect(await second.json()).toEqual(body);

    const empty = await apiRequest(app, '/api/v1/routing/decisions/other-task');
    expect(await empty.json()).toEqual({ decisions: [] });
  });
});
