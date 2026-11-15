import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createRunInputSchema, runRecordSchema as contractRunRecordSchema } from '@open-mercato/cezar-contract';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { RunStore, runRecordSchema, type RunRecord } from '../runs/store.ts';
import type { RunManager, StartRunInput } from '../workflows/run.ts';
import type { WorkflowDef } from '../workflows/types.ts';
import { apiRequest } from './loopback-request.testkit.ts';
import { connectedProviderAuth } from './provider-auth.testkit.ts';
import { createApp } from './server.ts';

const legacyRun = {
  id: 'legacy-task',
  title: 'legacy task',
  workflow: 'quick-task',
  task: 'legacy task',
  status: 'done',
  createdAt: '2026-01-01T00:00:00.000Z',
  tokensUsed: 0,
  archived: false,
  steps: [],
};

const taskMetadata = {
  schemaVersion: 1 as const,
  acceptanceCriteria: ['metadata survives restart'],
  references: ['tasks/TASK-101.md'],
  priority: 'P0',
  labels: ['routing'],
  riskOverride: 'medium' as const,
  strategy: 'balanced' as const,
  manualRunner: 'codex' as const,
  manualModel: 'gpt-test',
  dependencies: ['FORK-004'],
  requestedBy: 'local-user',
  idempotencyKey: 'task-101-example',
};

describe('TASK-101 task metadata persistence', () => {
  let root: string;
  let dataDir: string;

  beforeEach(() => {
    root = mkdtempSync(join(tmpdir(), 'cez-task-metadata-'));
    dataDir = join(root, '.ai/cezar');
  });

  afterEach(() => {
    rmSync(root, { recursive: true, force: true });
  });

  it('keeps legacy records readable without materializing extension fields', () => {
    const store = RunStore.open(dataDir);
    store.flush();
    writeFileSync(join(dataDir, 'runs.json'), JSON.stringify([legacyRun]), 'utf8');

    const reopened = RunStore.open(dataDir).getRun(legacyRun.id);
    expect(reopened).toMatchObject(legacyRun);
    expect(reopened?.taskMetadata).toBeUndefined();
    expect(reopened?.phase).toBeUndefined();
    expect(contractRunRecordSchema.safeParse(legacyRun).success).toBe(true);
    expect(runRecordSchema.safeParse(legacyRun).success).toBe(true);
  });

  it('round-trips metadata, phase and a base distinct from the task branch', () => {
    const store = RunStore.open(dataDir);
    const run = store.createRun({
      title: 'versioned task',
      workflow: 'quick-task',
      task: 'versioned task',
      taskMetadata,
      phase: 'queued',
      baseBranch: 'develop',
      steps: [],
    });
    store.updateRun(run.id, { branch: 'feature/versioned-task', phase: 'running' });
    store.flush();

    const reopened = RunStore.open(dataDir, { keepLive: true }).getRun(run.id);
    expect(reopened).toMatchObject({
      taskMetadata,
      phase: 'running',
      baseBranch: 'develop',
      branch: 'feature/versioned-task',
    });
    expect(contractRunRecordSchema.safeParse(reopened).success).toBe(true);
  });

  it('validates and forwards metadata and per-run base through POST /runs', async () => {
    const store = RunStore.open(dataDir);
    let captured: StartRunInput | undefined;
    const manager = {
      startRun: (workflow: WorkflowDef, input: StartRunInput): RunRecord => {
        captured = input;
        return store.createRun({
          title: 'versioned task',
          workflow: workflow.name,
          task: input.task,
          taskMetadata: input.taskMetadata,
          phase: 'queued',
          baseBranch: input.baseBranch,
          steps: [],
        });
      },
    } as unknown as RunManager;
    const app = createApp({
      repoRoot: root,
      store,
      manager,
      version: 'test',
      providerAuth: connectedProviderAuth(),
    });
    const body = {
      steps: [{ id: 'work', prompt: '{{task}}' }],
      task: 'versioned task',
      branch: 'feature/versioned-task',
      baseBranch: 'develop',
      taskMetadata,
    };

    expect(createRunInputSchema.safeParse(body).success).toBe(true);
    const response = await apiRequest(app, '/api/v1/runs', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(body),
    });

    expect(response.status).toBe(201);
    expect(captured).toMatchObject({
      branch: 'feature/versioned-task',
      baseBranch: 'develop',
      taskMetadata,
    });
    expect(await response.json()).toMatchObject({ taskMetadata, phase: 'queued', baseBranch: 'develop' });
    store.flush();
  });
});
