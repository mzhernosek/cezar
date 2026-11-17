import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { beginSideEffect, lookupSideEffect } from '../ops/side-effect-ledger.ts';
import {
  classifyOpenHeadPr,
  draftPrOperationId,
  ensureDraftPr,
  resolveDraftPrBase,
  type DraftPrForge,
  type OpenHeadPr,
} from './draft-pr.ts';

/**
 * GIT-302 acceptance:
 * 1. crash after create + retry returns the same draft PR,
 * 2. foreign PR on the same head branch name is refused explicitly,
 * 3. PR base is the configured integration branch (not main).
 */

const roots: string[] = [];

afterEach(() => {
  vi.unstubAllEnvs();
  for (const root of roots.splice(0)) {
    rmSync(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 });
  }
});

function tempDataDir(): string {
  const dir = mkdtempSync(join(tmpdir(), 'cez-draft-pr-'));
  roots.push(dir);
  return dir;
}

function memoryForge(seed: OpenHeadPr[] = []): DraftPrForge & {
  prs: OpenHeadPr[];
  creates: number;
} {
  const state = { prs: [...seed], creates: 0 };
  return {
    get prs() {
      return state.prs;
    },
    get creates() {
      return state.creates;
    },
    async listOpenByHead() {
      return state.prs.filter((p) => !p.state || p.state.toUpperCase() === 'OPEN');
    },
    async createDraft(opts) {
      state.creates += 1;
      const number = 100 + state.creates;
      const url = `https://github.com/acme/demo/pull/${number}`;
      state.prs.push({
        url,
        number,
        headOwner: 'acme',
        state: 'OPEN',
      });
      void opts;
      return { ok: true, url, number };
    },
  };
}

describe('resolveDraftPrBase', () => {
  it('defaults to dev and refuses main even when configured', () => {
    expect(resolveDraftPrBase({})).toEqual({ ok: true, base: 'dev' });
    expect(resolveDraftPrBase({ configuredBase: 'develop' })).toEqual({
      ok: true,
      base: 'develop',
    });
    expect(resolveDraftPrBase({ configuredBase: 'main' }).ok).toBe(false);
  });
});

describe('classifyOpenHeadPr', () => {
  it('marks a same-name PR from another owner as foreign', () => {
    expect(
      classifyOpenHeadPr(
        [
          {
            url: 'https://github.com/acme/demo/pull/9',
            number: 9,
            headOwner: 'intruder',
            state: 'OPEN',
          },
        ],
        'acme',
      ),
    ).toEqual({
      status: 'foreign',
      url: 'https://github.com/acme/demo/pull/9',
      number: 9,
      owner: 'intruder',
    });
  });

  it('adopts our open PR on the same head', () => {
    expect(
      classifyOpenHeadPr(
        [
          {
            url: 'https://github.com/acme/demo/pull/3',
            number: 3,
            headOwner: 'acme',
            state: 'OPEN',
          },
        ],
        'acme',
      ),
    ).toEqual({
      status: 'ours',
      url: 'https://github.com/acme/demo/pull/3',
      number: 3,
    });
  });
});

describe('ensureDraftPr — base and roles', () => {
  it('opens a draft against the configured develop base', async () => {
    const dataDir = tempDataDir();
    const forge = memoryForge();
    const result = await ensureDraftPr({
      dataDir,
      actor: 'developer',
      taskId: 'GIT-302',
      branch: 'ai/GIT-302-draft',
      title: 'GIT-302',
      body: 'body',
      headOwner: 'acme',
      repo: 'github.com/acme/demo',
      configuredBase: 'develop',
      projectId: 'demo',
      forge,
      env: {},
    });
    expect(result).toMatchObject({
      ok: true,
      outcome: 'created',
      base: 'develop',
      url: 'https://github.com/acme/demo/pull/101',
      number: 101,
    });
    expect(forge.creates).toBe(1);
  });

  it('refuses agent create_draft_pr and main as base', async () => {
    const dataDir = tempDataDir();
    const forge = memoryForge();
    const agent = await ensureDraftPr({
      dataDir,
      actor: 'agent',
      taskId: 'GIT-302',
      branch: 'ai/GIT-302-agent',
      title: 't',
      body: 'b',
      forge,
      env: {},
    });
    expect(agent).toMatchObject({ ok: false, code: 'role_denied' });
    expect(forge.creates).toBe(0);

    const mainBase = await ensureDraftPr({
      dataDir,
      actor: 'developer',
      taskId: 'GIT-302',
      branch: 'ai/GIT-302-main',
      title: 't',
      body: 'b',
      configuredBase: 'main',
      forge,
      env: {},
    });
    expect(mainBase).toMatchObject({ ok: false, code: 'base_denied' });
    expect(forge.creates).toBe(0);
  });
});

describe('ensureDraftPr — foreign same-name PR', () => {
  it('refuses explicitly and does not create a second PR', async () => {
    const dataDir = tempDataDir();
    const forge = memoryForge([
      {
        url: 'https://github.com/acme/demo/pull/44',
        number: 44,
        headOwner: 'someone-else',
        state: 'OPEN',
      },
    ]);
    const result = await ensureDraftPr({
      dataDir,
      actor: 'developer',
      taskId: 'GIT-302',
      branch: 'ai/GIT-302-collision',
      title: 't',
      body: 'b',
      headOwner: 'acme',
      repo: 'github.com/acme/demo',
      configuredBase: 'dev',
      forge,
      env: {},
    });
    expect(result.ok).toBe(false);
    if (result.ok) throw new Error('expected foreign refusal');
    expect(result.code).toBe('foreign_pr');
    expect(result.foreignOwner).toBe('someone-else');
    expect(result.foreignUrl).toBe('https://github.com/acme/demo/pull/44');
    expect(result.reason).toMatch(/foreign/i);
    expect(forge.creates).toBe(0);
  });
});

describe('ensureDraftPr — crash after create + retry', () => {
  it('returns the same draft PR without a second create', async () => {
    const dataDir = tempDataDir();
    const branch = 'ai/GIT-302-retry';
    const operationId = draftPrOperationId({
      projectId: 'demo',
      taskId: 'GIT-302',
      branch,
      repo: 'github.com/acme/demo',
    });
    const forge = memoryForge();

    // First attempt creates on the forge then "crashes" before completeSideEffect:
    // claim pending, mutate forge directly, leave the ledger stranded.
    expect(
      beginSideEffect(dataDir, {
        operationId,
        kind: 'create_draft_pr',
        actor: 'developer',
        projectId: 'demo',
        taskId: 'GIT-302',
        env: {},
      }).status,
    ).toBe('proceed');
    const created = await forge.createDraft({
      title: 'GIT-302',
      body: 'body',
      head: branch,
      base: 'dev',
      repo: 'github.com/acme/demo',
    });
    expect(created.ok).toBe(true);
    if (!created.ok) throw new Error('expected create');
    expect(lookupSideEffect(dataDir, operationId)?.status).toBe('pending');
    expect(forge.creates).toBe(1);

    const afterCrash = await ensureDraftPr({
      dataDir,
      actor: 'developer',
      taskId: 'GIT-302',
      branch,
      title: 'GIT-302',
      body: 'body',
      headOwner: 'acme',
      repo: 'github.com/acme/demo',
      configuredBase: 'dev',
      projectId: 'demo',
      operationId,
      forge,
      env: {},
    });
    expect(afterCrash.ok).toBe(true);
    if (!afterCrash.ok) throw new Error('expected reconcile');
    expect(afterCrash.outcome).toBe('updated');
    expect(afterCrash.url).toBe(created.url);
    expect(afterCrash.number).toBe(created.number);
    expect(forge.creates).toBe(1); // no second create
    expect(lookupSideEffect(dataDir, operationId)?.status).toBe('succeeded');

    const replay = await ensureDraftPr({
      dataDir,
      actor: 'developer',
      taskId: 'GIT-302',
      branch,
      title: 'GIT-302',
      body: 'body',
      headOwner: 'acme',
      repo: 'github.com/acme/demo',
      configuredBase: 'dev',
      projectId: 'demo',
      operationId,
      forge,
      env: {},
    });
    expect(replay).toMatchObject({
      ok: true,
      outcome: 'replayed',
      url: created.url,
      number: created.number,
    });
    expect(forge.creates).toBe(1);
  });

  it('adopts an already-open ours PR as update (idempotent)', async () => {
    const dataDir = tempDataDir();
    const forge = memoryForge([
      {
        url: 'https://github.com/acme/demo/pull/7',
        number: 7,
        headOwner: 'acme',
        state: 'OPEN',
      },
    ]);
    const first = await ensureDraftPr({
      dataDir,
      actor: 'owner',
      taskId: 'GIT-302',
      branch: 'ai/GIT-302-exist',
      title: 't',
      body: 'b',
      headOwner: 'acme',
      repo: 'github.com/acme/demo',
      configuredBase: 'develop',
      forge,
      env: {},
    });
    expect(first.ok).toBe(true);
    if (!first.ok) throw new Error('expected adopt');
    expect(first).toMatchObject({
      outcome: 'updated',
      url: 'https://github.com/acme/demo/pull/7',
      number: 7,
      base: 'develop',
    });
    expect(forge.creates).toBe(0);

    const second = await ensureDraftPr({
      dataDir,
      actor: 'owner',
      taskId: 'GIT-302',
      branch: 'ai/GIT-302-exist',
      title: 't',
      body: 'b',
      headOwner: 'acme',
      repo: 'github.com/acme/demo',
      configuredBase: 'develop',
      forge,
      env: {},
    });
    expect(second).toMatchObject({ ok: true, outcome: 'replayed', url: first.url });
  });
});
