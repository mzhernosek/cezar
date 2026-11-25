/**
 * OPS-805 — shared ForgeDriver contract smoke for GitHub, GitLab and Gitea.
 */

import { afterEach, describe, expect, it } from 'vitest';
import {
  assertForgeDetectAndLists,
  smokeForgeWhenAvailable,
  smokeForgeWhenUnavailable,
} from './contract-fixtures.ts';
import { createGithubDriver } from './github.ts';
import { createGitlabDriver } from './gitlab.ts';
import { createGiteaDriver } from './gitea.ts';
import { forgeKindOfRemote, resolveForge } from './index.ts';
import type { ForgeDriver } from './types.ts';

type Factory = () => ForgeDriver;

const adapters: { id: string; create: Factory; createUnavailable: Factory }[] = [
  {
    id: 'github',
    create: () => {
      process.env.CEZ_DRY_RUN = '1';
      return createGithubDriver('/tmp/cez-gh', { host: 'github.com', owner: 'acme', repo: 'demo' });
    },
    createUnavailable: () => {
      delete process.env.CEZ_DRY_RUN;
      // GitHub detect without dry-run may still succeed if gh is logged in; force via a
      // non-repo path is awkward — skip unavailable smoke when the host has gh.
      return createGithubDriver('/tmp/cez-gh-missing', null);
    },
  },
  {
    id: 'gitlab',
    create: () =>
      createGitlabDriver('/tmp/cez-gl', { host: 'gitlab.com', owner: 'acme', repo: 'demo' }, {
        forceAvailable: true,
      }),
    createUnavailable: () =>
      createGitlabDriver('/tmp/cez-gl', { host: 'gitlab.com', owner: 'acme', repo: 'demo' }, {
        forceUnavailableReason: 'glab revoked for contract smoke',
      }),
  },
  {
    id: 'gitea',
    create: () =>
      createGiteaDriver('/tmp/cez-gt', { host: 'gitea.com', owner: 'acme', repo: 'demo' }, {
        forceAvailable: true,
      }),
    createUnavailable: () =>
      createGiteaDriver('/tmp/cez-gt', { host: 'codeberg.org', owner: 'acme', repo: 'demo' }, {
        forceUnavailableReason: 'tea revoked for contract smoke',
      }),
  },
];

const savedDryRun = process.env.CEZ_DRY_RUN;

afterEach(() => {
  if (savedDryRun === undefined) delete process.env.CEZ_DRY_RUN;
  else process.env.CEZ_DRY_RUN = savedDryRun;
});

describe.each(adapters)('ForgeDriver contract smoke — $id', ({ id, create, createUnavailable }) => {
  it('detect + lists never throw', async () => {
    const driver = create();
    expect(driver.kind).toBe(id);
    await assertForgeDetectAndLists(driver);
  });

  it('smoke available path shapes', async () => {
    await smokeForgeWhenAvailable(create());
  });

  it('smoke unavailable path shapes', async () => {
    const driver = createUnavailable();
    if (id === 'github') {
      // Without a repo ref GitHub still constructs; detect may succeed with host gh.
      // Pin only the never-throw contract.
      await assertForgeDetectAndLists(driver);
      return;
    }
    await smokeForgeWhenUnavailable(driver);
  });
});

describe('resolveForge host table (OPS-805)', () => {
  it.each([
    ['git@gitlab.com:acme/demo.git', 'gitlab'],
    ['https://gitlab.com/acme/demo.git', 'gitlab'],
    ['git@gitea.com:acme/demo.git', 'gitea'],
    ['https://codeberg.org/acme/demo.git', 'gitea'],
    ['git@github.com:acme/demo.git', 'github'],
  ] as const)('%s → %s', (remote, kind) => {
    expect(forgeKindOfRemote(remote)).toBe(kind);
    expect(resolveForge({ root: '/r', branch: 'main', remote })?.kind).toBe(kind);
  });

  it('still returns null for unknown self-hosted hosts', () => {
    expect(forgeKindOfRemote('https://git.example.com/acme/demo.git')).toBeNull();
    expect(resolveForge({ root: '/r', branch: 'main', remote: 'https://git.example.com/acme/demo.git' })).toBeNull();
  });
});
