import { afterEach, describe, expect, it } from 'vitest';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  CEZ_HOME_BACKUP_NAMES,
  HARDENING_CHECK_IDS,
  HARDENING_CHECKS,
  SUPPORTED_UBUNTU_VERSIONS,
  UBUNTU_CODENAMES,
  UBUNTU_VPS_APT_PACKAGES,
  UPGRADE_STEP_IDS,
  UPGRADE_STEPS,
  VULN_RESPONSE_STEP_IDS,
  VULN_RESPONSE_STEPS,
  createVpsBackup,
  isSupportedUbuntuVersion,
  parseUbuntuOsRelease,
  removeCleanEnvSandbox,
  restoreVpsBackup,
  runCleanEnvLifecycle,
  ubuntuInstallRecipe,
  ubuntuOsReleaseFixture,
  verifyRestoredLayout,
  type SupportedUbuntuVersion,
} from './vps-lifecycle.ts';

const sandboxes: string[] = [];

afterEach(() => {
  while (sandboxes.length > 0) {
    const root = sandboxes.pop()!;
    removeCleanEnvSandbox(root);
    if (existsSync(root) && root.includes('cez-ops804-')) {
      rmSync(root, { recursive: true, force: true });
    }
  }
});

describe('Ubuntu LTS matrix (OPS-804)', () => {
  it('pins exactly 22.04 and 24.04 with jammy/noble codenames', () => {
    expect([...SUPPORTED_UBUNTU_VERSIONS]).toEqual(['22.04', '24.04']);
    expect(UBUNTU_CODENAMES['22.04']).toBe('jammy');
    expect(UBUNTU_CODENAMES['24.04']).toBe('noble');
    expect(isSupportedUbuntuVersion('22.04')).toBe(true);
    expect(isSupportedUbuntuVersion('20.04')).toBe(false);
  });

  it.each(SUPPORTED_UBUNTU_VERSIONS)('parses os-release fixture for Ubuntu %s', (version) => {
    const parsed = parseUbuntuOsRelease(ubuntuOsReleaseFixture(version));
    expect(parsed).toEqual({
      versionId: version,
      codename: UBUNTU_CODENAMES[version],
      prettyName: `Ubuntu ${version}.0 LTS`,
    });
  });

  it('rejects non-Ubuntu and unsupported VERSION_ID', () => {
    expect(parseUbuntuOsRelease('ID=debian\nVERSION_ID="12"\n')).toEqual({
      error: 'unsupported OS id: debian',
    });
    expect(
      parseUbuntuOsRelease(['NAME="Ubuntu"', 'ID=ubuntu', 'VERSION_ID="21.10"', 'VERSION_CODENAME=impish', ''].join('\n')),
    ).toEqual({
      error: 'unsupported Ubuntu VERSION_ID: 21.10',
    });
  });

  it.each(SUPPORTED_UBUNTU_VERSIONS)('install recipe for %s reuses ubuntu-vps + server-deploy', (version) => {
    const recipe = ubuntuInstallRecipe(version);
    expect(recipe.platform).toBe('ubuntu-vps');
    expect(recipe.ubuntu).toBe(version);
    expect(recipe.nodeMajorMin).toBe(20);
    expect(recipe.aptPackages).toEqual([...UBUNTU_VPS_APT_PACKAGES]);
    expect(recipe.installCommand).toContain('server-install --platform ubuntu-vps');
    expect(recipe.deployCommand).toContain('server-deploy --platform ubuntu-vps');
  });
});

describe('hardening + vulnerability response checklists', () => {
  it('hardening checklist is closed and covers loopback / TLS / auth / secrets', () => {
    expect(HARDENING_CHECKS.map((c) => c.id)).toEqual([...HARDENING_CHECK_IDS]);
    const ids = new Set(HARDENING_CHECK_IDS);
    expect(ids.has('loopback_bind')).toBe(true);
    expect(ids.has('http_basic_auth')).toBe(true);
    expect(ids.has('cez_home_modes')).toBe(true);
    expect(ids.has('no_agent_production_creds')).toBe(true);
  });

  it('vuln response ends in SECURITY.md disclosure and uses server-deploy', () => {
    expect(VULN_RESPONSE_STEPS.map((s) => s.id)).toEqual([...VULN_RESPONSE_STEP_IDS]);
    const upgrade = VULN_RESPONSE_STEPS.find((s) => s.id === 'upgrade_host');
    const disclose = VULN_RESPONSE_STEPS.find((s) => s.id === 'disclose');
    expect(upgrade?.action).toContain('server-deploy');
    expect(disclose?.action).toMatch(/security@openmercato\.com|SECURITY\.md/i);
  });

  it('upgrade recipe is ordered and mentions server-deploy + health', () => {
    expect(UPGRADE_STEPS.map((s) => s.id)).toEqual([...UPGRADE_STEP_IDS]);
    expect(UPGRADE_STEPS.at(-2)?.command).toContain('server-deploy');
    expect(UPGRADE_STEPS.at(-1)?.command).toContain('/api/v1/health');
  });
});

describe('backup / restore round-trip', () => {
  it('copies allowlisted CEZ_HOME entries and project .ai/cezar', () => {
    const root = mkdtempSync(join(tmpdir(), 'cez-ops804-bak-'));
    sandboxes.push(root);
    const cezHome = join(root, 'home');
    const project = join(root, 'proj');
    mkdirSync(join(cezHome, 'secrets'), { recursive: true });
    writeFileSync(join(cezHome, 'config.json'), '{"ok":1}\n');
    writeFileSync(join(cezHome, 'secrets', '.key'), 'k\n');
    writeFileSync(join(cezHome, 'noise.txt'), 'skip-me\n');
    mkdirSync(join(project, '.ai', 'cezar'), { recursive: true });
    writeFileSync(join(project, '.ai', 'cezar', 'runs.json'), '{"runs":[1]}\n');

    const backup = createVpsBackup({
      destDir: join(root, 'bak'),
      cezHome,
      projectRoots: [project],
      ubuntu: '24.04',
      now: () => '2026-11-19T12:00:00.000Z',
    });

    expect(backup.manifest.cezHomeEntries).toEqual(expect.arrayContaining(['config.json', 'secrets']));
    expect(backup.manifest.cezHomeEntries).not.toContain('noise.txt');
    expect(CEZ_HOME_BACKUP_NAMES).toContain('secrets');
    expect(existsSync(join(backup.destDir, 'cez-home', 'noise.txt'))).toBe(false);

    const restoreHome = join(root, 'out-home');
    const restoreProj = join(root, 'out-proj');
    mkdirSync(restoreProj, { recursive: true });
    const restored = restoreVpsBackup({
      backupDir: backup.destDir,
      cezHome: restoreHome,
      projectRoots: { proj: restoreProj },
    });
    expect(restored.restoredHomeEntries).toEqual(expect.arrayContaining(['config.json', 'secrets']));
    expect(readFileSync(join(restoreHome, 'config.json'), 'utf8')).toBe('{"ok":1}\n');
    expect(readFileSync(join(restoreProj, '.ai', 'cezar', 'runs.json'), 'utf8')).toBe('{"runs":[1]}\n');
  });

  it('requires a restore target for every backed-up project', () => {
    const root = mkdtempSync(join(tmpdir(), 'cez-ops804-map-'));
    sandboxes.push(root);
    const cezHome = join(root, 'home');
    const project = join(root, 'app');
    mkdirSync(cezHome, { recursive: true });
    writeFileSync(join(cezHome, 'config.json'), '{}\n');
    mkdirSync(join(project, '.ai', 'cezar'), { recursive: true });
    writeFileSync(join(project, '.ai', 'cezar', 'runs.json'), '{}\n');
    const backup = createVpsBackup({
      destDir: join(root, 'bak'),
      cezHome,
      projectRoots: [project],
    });
    expect(() =>
      restoreVpsBackup({
        backupDir: backup.destDir,
        cezHome: join(root, 'out'),
        projectRoots: {},
      }),
    ).toThrow(/missing restore target for project app/);
  });
});

describe('clean-env lifecycle for Ubuntu 22.04 and 24.04', () => {
  it.each(SUPPORTED_UBUNTU_VERSIONS)(
    'install + backup + restore + upgrade checklist reproduce on Ubuntu %s',
    (version: SupportedUbuntuVersion) => {
      const base = mkdtempSync(join(tmpdir(), `cez-ops804-${version.replace('.', '')}-`));
      sandboxes.push(base);
      const result = runCleanEnvLifecycle(version, base);

      expect(result.ubuntu).toBe(version);
      expect(result.recipe.installCommand).toContain('ubuntu-vps');
      expect(result.backup.manifest.ubuntu).toBe(version);
      expect(result.backup.manifest.projects[0]?.hadAiCezar).toBe(true);
      expect(result.restore.restoredProjects).toEqual(['repo']);
      expect(result.verify).toEqual({ ok: true });
      expect(result.upgradeStepIds).toEqual([...UPGRADE_STEP_IDS]);
      expect(result.hardeningIds.length).toBeGreaterThanOrEqual(8);
      expect(result.vulnStepIds).toContain('disclose');

      // Live host was wiped; only the restore tree remains consistent.
      expect(existsSync(join(base, 'host'))).toBe(false);
      expect(existsSync(join(base, 'restore', 'cez-home', 'secrets', '.key'))).toBe(true);
      expect(
        verifyRestoredLayout({
          cezHome: join(base, 'restore', 'cez-home'),
          projectRoots: [join(base, 'restore', 'repo')],
          requiredHomeFiles: ['server.json'],
          requiredProjectFiles: ['.ai/cezar/runs/demo.ndjson'],
        }),
      ).toEqual({ ok: true });
    },
  );
});
