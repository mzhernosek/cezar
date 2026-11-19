import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

// FORK-002: compliance report must list LICENSE / fonts / assets / npm metadata
// and name each open gap with an artifact and a closing condition. Original MIT
// copyrights stay byte-stable with the upstream baseline files.

const root = fileURLToPath(new URL('../../../../', import.meta.url));
const text = (rel: string) => readFileSync(join(root, rel), 'utf8');
const readJson = <T>(rel: string): T => JSON.parse(text(rel)) as T;

type Lockfile = {
  packages: Record<string, { version?: string; license?: string; link?: boolean }>;
};

type CezarPackage = {
  dependencies?: Record<string, string>;
  optionalDependencies?: Record<string, string>;
};

function lockEntries(lock: Lockfile): [string, Lockfile['packages'][string]][] {
  return Object.entries(lock.packages).filter(
    ([path, meta]) => path.startsWith('node_modules/') && !meta.link,
  );
}

describe('third-party notices (FORK-002)', () => {
  const report = text('THIRD_PARTY_NOTICES.md');
  const rootLock = readJson<Lockfile>('package-lock.json');
  const docsLock = readJson<Lockfile>('docs/site/package-lock.json');
  const cezarPkg = readJson<CezarPackage>('packages/cezar/package.json');

  it('keeps both MIT LICENSE files with the upstream Patryk Lewczuk copyright', () => {
    const rootLicense = text('LICENSE');
    const pkgLicense = text('packages/cezar/LICENSE');
    expect(rootLicense).toBe(pkgLicense);
    expect(rootLicense).toMatch(/^MIT License/m);
    expect(rootLicense).toContain('Copyright (c) 2026 Patryk Lewczuk');
  });

  it('lists LICENSE, fonts, assets, npm metadata, and gaps with closing conditions', () => {
    expect(report).toMatch(/FORK-002/);
    expect(report).toMatch(/## 1\. Original LICENSE and NOTICE/);
    expect(report).toMatch(/## 2\. Fonts/);
    expect(report).toMatch(/## 3\. Images and brand assets/);
    expect(report).toMatch(/## 4\. npm metadata/);
    expect(report).toMatch(/## 7\. Distribution gaps/);
    expect(report).toContain('SIL Open Font License');
    expect(report).toContain('package-lock.json');
    expect(report).toContain('khroma@2.1.0');
    expect(report).toContain('Closing condition');
    expect(report).toContain('Copyright (c) 2019-present Fabio Spampinato');
    // Gap rows name a concrete artifact; FORK-007 closes the redistribution ones.
    const gapRows = [...report.matchAll(/^\| [^|]+ \| `[^`]+`[^|]* \| [^|]+ \|$/gm)];
    expect(gapRows.length).toBeGreaterThanOrEqual(4);
    expect(report).toMatch(/Closed \(FORK-007\)/);
    expect(report).toContain('web/dist/licenses/fonts');
    expect(report).toContain('packages/desktop/THIRD_PARTY_LICENSES.md');
  });

  it('ships full OFL texts beside every self-hosted cockpit and docs font face', () => {
    const files = [
      'packages/web/src/assets/fonts/inter-LICENSE.txt',
      'packages/web/src/assets/fonts/jetbrains-mono-LICENSE.txt',
      'packages/web/src/assets/fonts/chakra-petch-LICENSE.txt',
      'docs/site/app/fonts/Inter-LICENSE.txt',
      'docs/site/app/fonts/JetBrains-Mono-LICENSE.txt',
    ];
    for (const file of files) {
      expect(existsSync(join(root, file)), file).toBe(true);
      expect(text(file)).toContain('SIL Open Font License');
    }
  });

  it('records zero unknown SPDX in the root lock and the docs-site khroma gap', () => {
    const rootUnknown = lockEntries(rootLock).filter(([, meta]) => !meta.license);
    expect(rootUnknown).toEqual([]);

    const docsUnknown = lockEntries(docsLock)
      .filter(([, meta]) => !meta.license)
      .map(([path, meta]) => `${path}@${meta.version ?? '?'}`);
    expect(docsUnknown).toEqual(['node_modules/khroma@2.1.0']);
  });

  it('pins published CLI runtime dependency licenses to the permissive set in the report', () => {
    const names = [
      ...Object.keys(cezarPkg.dependencies ?? {}),
      ...Object.keys(cezarPkg.optionalDependencies ?? {}),
    ];
    expect(names.length).toBeGreaterThan(0);
    const allowed = new Set(['MIT', 'BSD-2-Clause', 'BSD-3-Clause', 'ISC']);
    for (const name of names) {
      const meta = rootLock.packages[`node_modules/${name}`];
      expect(meta?.license, name).toBeTruthy();
      expect(allowed.has(meta!.license!), `${name}: ${meta!.license}`).toBe(true);
    }
  });
});
