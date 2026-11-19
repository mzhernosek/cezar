import { execFile } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { promisify } from 'node:util';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { discoverSkills } from '../skills.ts';
import { RunStore } from '../runs/store.ts';
import { loadWorkflows } from './load.ts';
import { RunManager } from './run.ts';
import {
  STACK_TEMPLATES,
  STACK_WORKFLOW_NAMES,
  STACK_WORKFLOWS,
  stackVerifyCommand,
  type StackTemplate,
} from './stack-templates.ts';
import { stepsIssue, workflowStepSchema, type WorkflowDef } from './types.ts';

const run = promisify(execFile);
const GIT_ID = ['-c', 'user.name=test', '-c', 'user.email=test@local'];

describe('stack templates (TASK-105)', () => {
  let repoRoot: string;

  beforeEach(() => {
    repoRoot = mkdtempSync(join(tmpdir(), 'cez-stack-tpl-'));
  });

  afterEach(() => rmSync(repoRoot, { recursive: true, force: true }));

  it('ships Laravel/Python/Go/Frontend/Docs/DevOps as valid skill+check workflows', () => {
    expect(STACK_WORKFLOW_NAMES).toEqual([
      'stack-laravel',
      'stack-python',
      'stack-go',
      'stack-frontend',
      'stack-docs',
      'stack-devops',
    ]);
    for (const workflow of STACK_WORKFLOWS) {
      expect(stepsIssue(workflow.steps)).toBeNull();
      expect(workflow.steps).toHaveLength(2);
      const [implement, verify] = workflow.steps;
      expect(workflowStepSchema.safeParse(implement).success).toBe(true);
      expect(workflowStepSchema.safeParse(verify).success).toBe(true);
      expect(implement).toMatchObject({ skill: workflow.name, prompt: '{{task}}' });
      expect(verify?.command).toContain('Missing tool:');
      expect(verify?.command).toContain('CEZ_DRY_RUN');
      expect(verify?.onFail).toMatchObject({ retry: 'implement', retryOn: [1] });
    }
  });

  it('lists each stack as a built-in; a same-named repo file wins and delete restores the built-in', async () => {
    const loaded = await loadWorkflows(repoRoot);
    for (const name of STACK_WORKFLOW_NAMES) {
      expect(loaded.workflows.find((w) => w.name === name)?.source).toBe('built-in');
    }
    const dir = join(repoRoot, '.ai/cezar/workflows');
    mkdirSync(dir, { recursive: true });
    writeFileSync(join(dir, 'stack-docs.yaml'), 'name: stack-docs\nsteps:\n  - { id: mine, prompt: "{{task}}" }\n');
    const overridden = (await loadWorkflows(repoRoot)).workflows.filter((w) => w.name === 'stack-docs');
    expect(overridden).toHaveLength(1);
    expect(overridden[0]).toMatchObject({ source: 'file' });
    rmSync(join(dir, 'stack-docs.yaml'));
    expect((await loadWorkflows(repoRoot)).workflows.find((w) => w.name === 'stack-docs')?.source).toBe('built-in');
  });

  it('discovers the matching bundled stack-* skills', async () => {
    mkdirSync(join(repoRoot, '.ai/cezar'), { recursive: true });
    writeFileSync(join(repoRoot, '.ai/cezar/config.json'), '{"skillsRepos": []}');
    const skills = await discoverSkills(repoRoot);
    for (const name of STACK_WORKFLOW_NAMES) {
      const skill = skills.find((s) => s.name === name);
      expect(skill, name).toMatchObject({ source: 'builtin', name });
      expect(skill?.body.length).toBeGreaterThan(40);
    }
  });
});

describe('stack templates mock launch and missing tool', () => {
  let repoRoot: string;
  let store: RunStore;
  let manager: RunManager;
  const savedEnv: Record<string, string | undefined> = {};

  beforeEach(async () => {
    repoRoot = mkdtempSync(join(tmpdir(), 'cez-stack-run-'));
    savedEnv.CEZ_DRY_RUN = process.env.CEZ_DRY_RUN;
    process.env.CEZ_DRY_RUN = '1';
    await run('git', ['init', '-q', '-b', 'main'], { cwd: repoRoot });
    writeFileSync(join(repoRoot, 'README.md'), '# demo\n');
    await run('git', ['add', '-A'], { cwd: repoRoot });
    await run('git', [...GIT_ID, 'commit', '-q', '-m', 'base'], { cwd: repoRoot });
    mkdirSync(join(repoRoot, '.ai/cezar'), { recursive: true });
    writeFileSync(join(repoRoot, '.ai/cezar/config.json'), '{"skillsRepos": []}');
    store = RunStore.open(join(repoRoot, '.ai/cezar'));
    manager = new RunManager(store, repoRoot);
  });

  afterEach(() => {
    manager.dispose();
    for (const [key, value] of Object.entries(savedEnv)) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
    store.flush();
    rmSync(repoRoot, { recursive: true, force: true });
  });

  const settle = async (id: string): Promise<void> => {
    const terminal = new Set(['done', 'review', 'failed', 'cancelled']);
    const deadline = Date.now() + 30_000;
    while (!terminal.has(store.getRun(id)?.status ?? '')) {
      if (Date.now() > deadline) throw new Error(`run ${id} did not finish in time (status=${store.getRun(id)?.status})`);
      await new Promise((r) => setTimeout(r, 100));
    }
  };

  it('runs stack-docs under CEZ_DRY_RUN after the skill step and tool probes', async () => {
    const docs = STACK_WORKFLOWS.find((w) => w.name === 'stack-docs');
    expect(docs).toBeDefined();
    const record = manager.startRun(docs!, {
      task: 'mock:done document the health endpoint',
      worktree: false,
    });
    await settle(record.id);
    const finished = store.getRun(record.id);
    // Compiled v1 chains end at a success node → `done` (quick-task alone parks on `review`).
    expect(finished?.status).toBe('done');
    expect(finished?.steps.map((s) => ({ id: s.id, status: s.status }))).toEqual([
      { id: 'implement', status: 'done' },
      { id: 'verify', status: 'done' },
    ]);
  }, 40_000);

  it('fails with a clear Missing tool message and does not retry the agent', async () => {
    const probe: StackTemplate = {
      id: 'laravel',
      name: 'stack-laravel',
      description: 'probe',
      tools: ['cezar-task-105-missing-bin'],
      gates: 'true',
    };
    const workflow: WorkflowDef = {
      name: 'stack-laravel-missing-tool',
      source: 'built-in',
      steps: [
        { id: 'implement', name: 'Implement', skill: 'stack-laravel', prompt: '{{task}}' },
        {
          id: 'verify',
          name: 'Verify',
          command: stackVerifyCommand(probe),
          onFail: { retry: 'implement', max: 2, retryOn: [1] },
        },
      ],
    };
    expect(stackVerifyCommand(probe)).toContain("need 'cezar-task-105-missing-bin'");

    const record = manager.startRun(workflow, {
      task: 'mock:done add a route',
      worktree: false,
    });
    await settle(record.id);

    const finished = store.getRun(record.id);
    expect(finished?.status).toBe('failed');
    expect(finished?.error).toContain('exited 127');
    expect(finished?.error).toContain('retryOn');
    const checkOut = readFileSync(join(repoRoot, '.ai/cezar/runs', `${record.id}.ndjson`), 'utf8')
      .trim()
      .split('\n')
      .map((line) => JSON.parse(line) as { type: string; text?: string })
      .filter((event) => event.type === 'check-output')
      .map((event) => event.text ?? '')
      .join('\n');
    expect(checkOut).toContain('Missing tool: cezar-task-105-missing-bin');
    expect(checkOut).toContain('laravel stack template');
    expect(finished?.steps.map((s) => ({ id: s.id, status: s.status, iterations: s.iterations }))).toEqual([
      { id: 'implement', status: 'done', iterations: 1 },
      { id: 'verify', status: 'failed', iterations: 1 },
    ]);
  }, 40_000);

  it('embeds every declared tool probe in the shipped verify commands', () => {
    for (const stack of STACK_TEMPLATES) {
      const command = stackVerifyCommand(stack);
      for (const tool of stack.tools) {
        expect(command).toContain(`need '${tool}'`);
      }
    }
  });
});
