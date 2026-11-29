import { execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { BackendCheck } from '../core/backend-detect.ts';
import { readRoutingDecisions } from '../routing/decision-journal.ts';
import { setRoutingModelCatalog } from '../routing/llm-router.ts';
import { RunStore } from '../runs/store.ts';
import { defaultAgentAccountStore } from '../workspace/agent-accounts.ts';
import { selectProfile } from '../workspace/agent-profiles.ts';
import { WorkspaceSemaphore, type WorkspaceResourceLimits } from '../workspace/semaphore.ts';
import { saveUsageWindows } from '../workspace/usage-windows.ts';
import { RunManager } from './run.ts';
import type { WorkflowDef } from './types.ts';

/**
 * ROUTE-206 — routing's admission into the existing queue: an Auto task is routed at
 * dequeue, the queued record's account IS its slot reservation, the per-account
 * concurrency cap holds under a concurrent start AND a restart, and a quota cooldown
 * defers the task until the reset, when the queue advances on its own.
 *
 * Same harness as `task-dependency-queue.test.ts`: the workspace cap is held at 0 while
 * the queue is arranged, so nothing starts behind the test's back. The CLI probe is
 * injected (`routingProbes`) and reports only `claude` — the candidate field is exactly
 * one account, which is what lets a cap of 1 and a cooldown be observed in isolation.
 */

const GIT_ID = ['-c', 'user.name=test', '-c', 'user.email=test@local'];
const settled = ['done', 'failed', 'cancelled', 'review'];

const HOLD: WorkflowDef = {
  name: 'hold',
  source: 'built-in',
  steps: [{ id: 'hold', command: 'node -e "setTimeout(()=>{},1200)"' }],
};
const QUICK: WorkflowDef = {
  name: 'quick',
  source: 'built-in',
  steps: [{ id: 'quick', command: 'node -e "process.exit(0)"' }],
};

const AUTO = { schemaVersion: 1 as const, strategy: 'balanced' as const };
const ONLY_CLAUDE: readonly BackendCheck[] = [{ name: 'claude', available: true, version: '9.9.9-test' }];
const decide = async (_runner: unknown, input: { candidates: readonly { runner: typeof ONLY_CLAUDE[number]['name']; models: readonly string[] }[] }) => ({
  runner: 'claude' as const,
  ...(input.candidates[0]?.models[0] ? { model: input.candidates[0].models[0] } : {}),
  riskClass: 'medium' as const,
  reason: 'Suitable for this task',
});

function fixtureRepo(roots: string[], caps?: Record<string, number>): string {
  const root = mkdtempSync(join(tmpdir(), 'cez-routing-queue-'));
  roots.push(root);
  execFileSync('git', ['init', '-q', '-b', 'main'], { cwd: root });
  execFileSync('git', [...GIT_ID, 'commit', '--allow-empty', '-q', '-m', 'base'], { cwd: root });
  if (caps) {
    const dataDir = join(root, '.ai/cezar');
    execFileSync('mkdir', ['-p', dataDir]);
    writeFileSync(join(dataDir, 'config.json'), JSON.stringify({ routing: { concurrency: caps } }));
  }
  return root;
}

async function waitFor(predicate: () => boolean, what: string, ms = 15_000): Promise<void> {
  const deadline = Date.now() + ms;
  while (Date.now() < deadline) {
    if (predicate()) return;
    await new Promise((resolve) => setTimeout(resolve, 25));
  }
  throw new Error(`timed out waiting for ${what}`);
}

/** A semaphore whose cap the test turns up with `open()`. */
function gatedSemaphore(): { semaphore: WorkspaceSemaphore; open: (cap: number) => Promise<void> } {
  let limits: WorkspaceResourceLimits = { maxParallel: 0, memoryLimitMb: null };
  const semaphore = new WorkspaceSemaphore({ initial: limits, load: async () => limits });
  return {
    semaphore,
    open: async (cap) => {
      limits = { ...limits, maxParallel: cap };
      await semaphore.refresh();
    },
  };
}

describe('RunManager — routing admission into the existing queue (ROUTE-206)', () => {
  const roots: string[] = [];
  const managers: RunManager[] = [];
  const stores: RunStore[] = [];
  let savedDryRun: string | undefined;

  function project(semaphore: WorkspaceSemaphore, root: string, routingDecide: typeof decide = decide) {
    const store = RunStore.open(join(root, '.ai/cezar'), { keepLive: true });
    const manager = new RunManager(store, root, { semaphore, routingProbes: async () => ONLY_CLAUDE, routingDecide });
    stores.push(store);
    managers.push(manager);
    return { store, manager, root };
  }

  beforeEach(() => {
    savedDryRun = process.env.CEZ_DRY_RUN;
    process.env.CEZ_DRY_RUN = '1';
    setRoutingModelCatalog({ get: async (runner) => ({ runner, models: [], source: 'unavailable', stale: false }) });
  });

  afterEach(async () => {
    setRoutingModelCatalog(undefined);
    for (const [index, store] of stores.entries()) {
      for (const run of store.listRuns()) {
        if (!settled.includes(run.status)) managers[index]?.cancel(run.id);
      }
      await waitFor(() => store.listRuns().every((r) => settled.includes(r.status)), 'runs to settle').catch(
        () => undefined,
      );
      store.flush();
    }
    for (const manager of managers.splice(0)) manager.dispose();
    stores.length = 0;
    for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
    if (savedDryRun === undefined) delete process.env.CEZ_DRY_RUN;
    else process.env.CEZ_DRY_RUN = savedDryRun;
  });

  it('routes an Auto task at dequeue, journals the decision and reserves the account on the record', async () => {
    const gate = gatedSemaphore();
    const { store, manager, root } = project(gate.semaphore, fixtureRepo(roots));
    const run = manager.startRun(QUICK, { task: 'fix the typo in the readme', taskMetadata: AUTO });

    await gate.open(1);
    await waitFor(() => store.getRun(run.id)?.status === 'done', 'the routed run to finish');

    const record = store.getRun(run.id);
    // The queued record carried the router's choice — the slot reservation a restart re-adopts.
    expect(record?.runner).toBe('claude');
    expect(record?.routingDecision?.backend).toBe('claude');
    expect(record?.routingDecision?.blockedReason).toBeUndefined();

    const journal = readRoutingDecisions(join(root, '.ai/cezar'), { taskId: run.id });
    expect(journal).toHaveLength(1);
    expect(journal[0]?.choice?.backend).toBe('claude');
  });

  it('persists the model selected from the live catalog for queue recovery', async () => {
    setRoutingModelCatalog({ get: async (runner) => ({ runner, source: 'live', stale: false, models: [{ id: 'model-a', label: 'Model A', description: '' }] }) });
    const gate = gatedSemaphore();
    const { store, manager } = project(gate.semaphore, fixtureRepo(roots));
    const run = manager.startRun(QUICK, { task: 'Исправить авторизацию', taskMetadata: AUTO });
    await gate.open(1);
    await waitFor(() => store.getRun(run.id)?.status === 'done', 'the routed run to finish');
    expect(store.getRun(run.id)?.model).toBe('model-a');
    expect(store.getRun(run.id)?.routingDecision?.model).toBe('model-a');
  });

  it('clears the previous model and effort when the router chooses the native default', async () => {
    setRoutingModelCatalog({ get: async (runner) => ({ runner, models: [], source: 'unavailable', stale: false }) });
    const gate = gatedSemaphore();
    const { store, manager } = project(gate.semaphore, fixtureRepo(roots));
    const run = manager.startRun(QUICK, { task: 'Use the native default', taskMetadata: AUTO, model: 'sonnet', reasoningEffort: 'high' });
    await gate.open(1);
    await waitFor(() => store.getRun(run.id)?.status === 'done', 'the routed run to finish');
    expect(store.getRun(run.id)?.model).toBeUndefined();
    expect(store.getRun(run.id)?.reasoningEffort).toBeUndefined();
  });

  it('passes the LLM-selected model to the actual agent process', async () => {
    setRoutingModelCatalog({ get: async (runner) => ({ runner, source: 'live', stale: false, models: [{ id: 'claude-opus-4-1', label: 'Opus', description: '' }] }) });
    const gate = gatedSemaphore();
    const root = fixtureRepo(roots);
    const previous = process.env.CEZ_MOCK_ARGS_FILE;
    const argsFile = join(root, 'agent-args.ndjson');
    process.env.CEZ_MOCK_ARGS_FILE = argsFile;
    try {
      const { store, manager } = project(gate.semaphore, root);
      const workflow: WorkflowDef = { name: 'agent-model', source: 'built-in', steps: [{ id: 'work', prompt: '{{task}}' }, { id: 'check', command: 'true' }] };
      const run = manager.startRun(workflow, { task: 'Проверить код', taskMetadata: AUTO, worktree: false });
      await gate.open(1);
      await waitFor(() => settled.includes(store.getRun(run.id)?.status ?? ''), 'the agent task to finish', 30_000);
      expect(store.getRun(run.id)?.status).toBe('done');
      const args = JSON.parse(readFileSync(argsFile, 'utf8').trim().split('\n')[0]!) as string[];
      expect(args[args.indexOf('--model') + 1]).toBe('claude-opus-4-1');
    } finally {
      if (previous === undefined) delete process.env.CEZ_MOCK_ARGS_FILE;
      else process.env.CEZ_MOCK_ARGS_FILE = previous;
    }
  }, 40_000);

  it('keeps a manual task on the pre-routing path — no decision, no journal entry', async () => {
    const gate = gatedSemaphore();
    const { store, manager, root } = project(gate.semaphore, fixtureRepo(roots));
    const run = manager.startRun(QUICK, { task: 'ordinary task' });

    await gate.open(1);
    await waitFor(() => store.getRun(run.id)?.status === 'done', 'the manual run to finish');

    expect(store.getRun(run.id)?.routingDecision).toBeUndefined();
    expect(readRoutingDecisions(join(root, '.ai/cezar'), { taskId: run.id })).toHaveLength(0);
  });

  it('fails clearly when the routing model fails instead of falling back to keyword rules', async () => {
    const gate = gatedSemaphore();
    const { store, manager } = project(gate.semaphore, fixtureRepo(roots), async () => { throw new Error('router unavailable'); });
    const run = manager.startRun(QUICK, { task: 'Исправить ошибку', taskMetadata: AUTO });
    await gate.open(1);
    await waitFor(() => store.getRun(run.id)?.status === 'failed', 'the routing failure');
    expect(store.getRun(run.id)?.error).toContain('router unavailable');
  });

  it('does not start a task cancelled while the routing model is answering', async () => {
    const gate = gatedSemaphore();
    let release: (() => void) | undefined;
    let called = false;
    const delayed: typeof decide = async (runner, input) => {
      called = true;
      await new Promise<void>((resolve) => { release = resolve; });
      return decide(runner, input);
    };
    const { store, manager } = project(gate.semaphore, fixtureRepo(roots), delayed);
    const run = manager.startRun(QUICK, { task: 'cancel this', taskMetadata: AUTO });
    await waitFor(() => called, 'the routing call to start');
    expect(manager.cancel(run.id)).toBe(true);
    release?.();
    await gate.open(1);
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(store.getRun(run.id)?.status).toBe('cancelled');
  });

  it('holds a second Auto task on the same account at its cap, and advances the queue when it frees', async () => {
    const gate = gatedSemaphore();
    const { store, manager, root } = project(gate.semaphore, fixtureRepo(roots, { claude: 1 }));
    const first = manager.startRun(HOLD, { task: 'first task', taskMetadata: AUTO });
    const second = manager.startRun(QUICK, { task: 'second task', taskMetadata: AUTO });

    await gate.open(2); // the workspace has room for both — only the account cap holds the second
    await waitFor(() => store.getRun(first.id)?.status === 'running', 'the first task to start');
    expect(store.getRun(second.id)?.status).toBe('queued');
    // The wait is explained, not silent.
    await waitFor(
      () => store.getRun(second.id)?.queueWaitReason?.kind === 'account-cap',
      'the account-cap wait reason',
    );

    await waitFor(() => store.getRun(first.id)?.status === 'done', 'the first task to settle');
    await waitFor(() => store.getRun(second.id)?.status === 'done', 'the second task to start and finish');
    expect(readRoutingDecisions(join(root, '.ai/cezar'))).toHaveLength(2);
  });

  it('a restart re-adopts the routed runs — one record, one decision each, cap still applied', async () => {
    const gate = gatedSemaphore();
    const root = fixtureRepo(roots, { claude: 1 });
    const { store, manager } = project(gate.semaphore, root);
    const first = manager.startRun(HOLD, { task: 'first task', taskMetadata: AUTO });
    const second = manager.startRun(QUICK, { task: 'second task', taskMetadata: AUTO });
    await waitFor(() => store.getRun(second.id)?.routingDecision !== undefined, 'both tasks to be routed');
    const before = readRoutingDecisions(join(root, '.ai/cezar')).length;
    manager.dispose();
    managers.pop();

    const restarted = new RunManager(store, root, { semaphore: gate.semaphore, routingProbes: async () => ONLY_CLAUDE, routingDecide: decide });
    managers.push(restarted);
    await restarted.recover();

    // One record each, the reservations survived, and routing did NOT decide twice.
    expect(store.listRuns().filter((run) => run.id === second.id)).toHaveLength(1);
    expect(store.getRun(second.id)?.status).toBe('queued');
    expect(store.getRun(second.id)?.routingDecision?.backend).toBe('claude');
    expect(readRoutingDecisions(join(root, '.ai/cezar'))).toHaveLength(before);

    await gate.open(2);
    await waitFor(() => store.getRun(first.id)?.status === 'running', 'the restarted first task to start');
    // The account cap survived the restart: the second task does not start beside the first.
    expect(store.getRun(second.id)?.status).toBe('queued');
    await waitFor(() => store.getRun(first.id)?.status === 'done', 'the restarted first task to settle');
    await waitFor(() => store.getRun(second.id)?.status === 'done', 'the restarted second task to run after it');
  });

  it('a quota cooldown defers the task and the queue advances when the window lifts', async () => {
    const gate = gatedSemaphore();
    const root = fixtureRepo(roots);
    const { store, manager } = project(gate.semaphore, root);

    // The stored provider reading: claude's window is blocked until shortly from now.
    const now = Date.now();
    const profile = selectProfile(defaultAgentAccountStore(), { provider: 'claude', repoRoot: root });
    const saved = await saveUsageWindows(
      { provider: 'claude', accountId: profile.id, profilePath: profile.path },
      {
        provider: 'claude',
        source: 'claude-stream',
        observedAt: now,
        windows: [
          {
            id: 'five-hour',
            kind: 'five-hour',
            applicability: 'all',
            models: [],
            resetsAt: now + 800,
            durationMinutes: 300,
            usedPercent: 100,
            status: 'blocked',
            observedAt: now,
          },
        ],
      },
    );
    expect(saved).toBe(true);

    const run = manager.startRun(QUICK, { task: 'wait out the cooldown', taskMetadata: AUTO });
    await gate.open(1);

    // Deferred, not failed and not started: the record carries the cooldown instant.
    await waitFor(() => store.getRun(run.id)?.routingDecision?.blockedUntil !== undefined, 'the cooldown deferral');
    expect(store.getRun(run.id)?.status).toBe('queued');
    expect(store.getRun(run.id)?.queueWaitReason?.kind).toBe('usage-reset');
    expect(store.getRun(run.id)?.routingDecision?.blockedReason).toBe('NO_ELIGIBLE_AGENT');

    // The window lifts; the queue advances on its own and the task runs.
    await waitFor(() => store.getRun(run.id)?.status === 'done', 'the deferred task to run after the reset');

    const record = store.getRun(run.id);
    expect(record?.runner).toBe('claude');
    expect(record?.routingDecision?.backend).toBe('claude');
    const journal = readRoutingDecisions(join(root, '.ai/cezar'), { taskId: run.id });
    // The history tells the truth: first the cooldown deferral, then the selection.
    expect(journal.map((entry) => entry.choice?.backend ?? entry.blockedReason)).toEqual(['NO_ELIGIBLE_AGENT', 'claude']);
  });

  it('fails loudly when no candidate can run at all (NO_ELIGIBLE_AGENT, not a silent queue-sitter)', async () => {
    const gate = gatedSemaphore();
    const { store, manager, root } = project(gate.semaphore, fixtureRepo(roots));
    manager.dispose();
    managers.pop();
    // No CLI is available at all — nothing can be cooling down, so the block is permanent.
    const noProbes = new RunManager(store, root, { semaphore: gate.semaphore, routingProbes: async () => [] });
    managers.push(noProbes);

    const run = noProbes.startRun(QUICK, { task: 'no backend exists', taskMetadata: AUTO });
    await gate.open(1);

    await waitFor(() => store.getRun(run.id)?.status === 'failed', 'the unroutable task to fail');
    const record = store.getRun(run.id);
    expect(record?.error).toContain('NO_ELIGIBLE_AGENT');
    expect(record?.routingDecision?.blockedReason).toBe('NO_ELIGIBLE_AGENT');
    expect(record?.routingDecision?.blockedUntil).toBeUndefined();
    expect(readRoutingDecisions(join(root, '.ai/cezar'), { taskId: run.id })).toHaveLength(1);
  });
});
