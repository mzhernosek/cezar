import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

// FORK-008: pin the compatible audit remediations and the deliberate deferrals
// (hono node-server 2.x major, e2e major) so a lockfile refresh cannot silently
// drop the Zod override or widen the Node floor.

const root = fileURLToPath(new URL('../../../../', import.meta.url));
const readJson = <T>(rel: string): T => JSON.parse(readFileSync(join(root, rel), 'utf8')) as T;

type PackageJson = {
  engines?: { node?: string };
  overrides?: { e2e?: { zod?: string } };
  devDependencies?: { e2e?: string };
  dependencies?: { '@hono/node-server'?: string };
};

type Lockfile = {
  packages: Record<string, { version?: string }>;
};

function listTsFiles(dir: string): string[] {
  const out: string[] = [];
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const path = join(dir, entry.name);
    if (entry.isDirectory()) out.push(...listTsFiles(path));
    else if (entry.isFile() && entry.name.endsWith('.ts') && !entry.name.endsWith('.test.ts')) {
      out.push(path);
    }
  }
  return out;
}

describe('dependency audit remediations (FORK-008)', () => {
  const rootPkg = readJson<PackageJson>('package.json');
  const cezarPkg = readJson<PackageJson>('packages/cezar/package.json');
  const lock = readJson<Lockfile>('package-lock.json');

  it('keeps the app Node floor and the e2e Zod override that cleared the high finding', () => {
    expect(rootPkg.engines?.node).toBe('>=20');
    expect(rootPkg.devDependencies?.e2e).toBe('^0.19.0');
    expect(rootPkg.overrides?.e2e?.zod).toBe('4.6.7');
    expect(lock.packages['node_modules/zod']?.version).toBe('4.6.7');
    expect(lock.packages['node_modules/e2e']?.version).toBe('0.19.0');
    // Override must collapse e2e's nested Zod — a nested 4.6.1 would revive the advisory.
    expect(lock.packages['node_modules/e2e/node_modules/zod']).toBeUndefined();
  });

  it('stays on @hono/node-server 1.x and never imports the vulnerable serveStatic path', () => {
    // GHSA-rmxm-3fg6-px4f is fixed only in 2.1.3+; 1.x has no patch. Cezar only uses serve().
    expect(cezarPkg.dependencies?.['@hono/node-server']).toMatch(/^\^1\./);
    expect(lock.packages['node_modules/@hono/node-server']?.version).toMatch(/^1\./);

    const serverSrc = join(root, 'packages/cezar/src');
    const hits: string[] = [];
    for (const file of listTsFiles(serverSrc)) {
      const text = readFileSync(file, 'utf8');
      if (/serveStatic/.test(text) && /@hono\/node-server/.test(text)) hits.push(file);
    }
    expect(hits).toEqual([]);
  });

  it('keeps the fork CI audit gate at high so moderate deferrals stay explicit', () => {
    const ci = readFileSync(join(root, '.github/workflows/ci.yml'), 'utf8');
    expect(ci).toMatch(/npm audit --audit-level=high/);
  });
});
