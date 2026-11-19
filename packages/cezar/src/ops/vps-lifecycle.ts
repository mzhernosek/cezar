/**
 * OPS-804 — VPS hardening inventory, backup/restore, upgrade recipe and
 * vulnerability-response playbook. Pure helpers the ops guide and clean-env
 * tests share; they never talk to a live host, so a temp sandbox is enough to
 * reproduce Ubuntu 22.04/24.04 install → backup → restore → upgrade.
 */

import {
  cpSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, relative, resolve, sep } from 'node:path';

/** LTS releases the ubuntu-vps strategy and this guide target. */
export const SUPPORTED_UBUNTU_VERSIONS = ['22.04', '24.04'] as const;
export type SupportedUbuntuVersion = (typeof SUPPORTED_UBUNTU_VERSIONS)[number];

export const UBUNTU_CODENAMES: Readonly<Record<SupportedUbuntuVersion, string>> = {
  '22.04': 'jammy',
  '24.04': 'noble',
};

/** Node floor from engines; installers must meet this on every supported Ubuntu. */
export const VPS_NODE_FLOOR_MAJOR = 20;

/** Manifest schema written into every backup archive root. */
export const VPS_BACKUP_SCHEMA_VERSION = 1 as const;

export const HARDENING_CHECK_IDS = [
  'loopback_bind',
  'reverse_proxy_tls',
  'http_basic_auth',
  'firewall_80_443',
  'ssh_key_only',
  'unattended_security_updates',
  'cez_home_modes',
  'no_agent_production_creds',
  'deny_by_default_cors',
] as const;
export type HardeningCheckId = (typeof HARDENING_CHECK_IDS)[number];

export interface HardeningCheck {
  id: HardeningCheckId;
  title: string;
  /** What "done" looks like on an ubuntu-vps host. */
  verify: string;
}

/** Closed checklist the hardening guide and tests share. */
export const HARDENING_CHECKS: readonly HardeningCheck[] = [
  {
    id: 'loopback_bind',
    title: 'Cezar listens on loopback only',
    verify: 'ss -ltnp shows 127.0.0.1:4321 (or the instance port); no 0.0.0.0 bind unless --bind-host was deliberate',
  },
  {
    id: 'reverse_proxy_tls',
    title: 'Public surface is TLS-terminated nginx (or your proxy)',
    verify: 'curl -I https://<domain> answers; certbot renew --dry-run succeeds when Let\'s Encrypt is used',
  },
  {
    id: 'http_basic_auth',
    title: 'Anonymous requests are challenged',
    verify: 'curl -s -o /dev/null -w "%{http_code}" https://<domain>/ is 401; with htpasswd credentials it is 2xx/3xx',
  },
  {
    id: 'firewall_80_443',
    title: 'Host firewall admits only the proxy ports',
    verify: 'ufw status (or cloud SG) allows 22/80/443; cockpit port is not public',
  },
  {
    id: 'ssh_key_only',
    title: 'SSH rejects password logins',
    verify: 'PasswordAuthentication no in sshd_config; root login disabled or key-only',
  },
  {
    id: 'unattended_security_updates',
    title: 'Unattended security updates are on',
    verify: 'dpkg-query -W unattended-upgrades; /etc/apt/apt.conf.d/20auto-upgrades enables them',
  },
  {
    id: 'cez_home_modes',
    title: 'CEZ_HOME and secrets stay owner-only',
    verify: '~/.cezar is 0700; secrets/.key and tracker-connections are 0600',
  },
  {
    id: 'no_agent_production_creds',
    title: 'Agents never see production deploy credentials',
    verify: 'CEZ_DEPLOY_* / PRODUCTION_DEPLOY_* absent from agent env (SEC-701 strip)',
  },
  {
    id: 'deny_by_default_cors',
    title: 'Origin guard stays deny-by-default',
    verify: 'Cross-origin mutating /api requests 403; only the authenticated proxy Origin passes',
  },
];

export const VULN_RESPONSE_STEP_IDS = [
  'triage',
  'contain',
  'patch_deps',
  'upgrade_host',
  'verify',
  'disclose',
] as const;
export type VulnResponseStepId = (typeof VULN_RESPONSE_STEP_IDS)[number];

export interface VulnResponseStep {
  id: VulnResponseStepId;
  title: string;
  action: string;
}

/** Operator playbook after a CVE / npm audit finding / security@ report. */
export const VULN_RESPONSE_STEPS: readonly VulnResponseStep[] = [
  {
    id: 'triage',
    title: 'Triage severity and blast radius',
    action: 'Read the advisory; note whether the cockpit API, agent env, or only a transitive CLI is affected',
  },
  {
    id: 'contain',
    title: 'Contain exposure',
    action: 'If the public proxy is implicated, drop ufw 80/443 or revoke htpasswd; stop automations with CEZ_AUTOMATIONS=0',
  },
  {
    id: 'patch_deps',
    title: 'Patch dependencies',
    action: 'On a checkout: npm audit --audit-level=high; apply compatible lockfile updates; re-run fork-checks',
  },
  {
    id: 'upgrade_host',
    title: 'Upgrade the VPS install',
    action: 'git pull && npm run build && npx cezar-run server-deploy --platform ubuntu-vps (or npx cezar-run@<patched> server-deploy)',
  },
  {
    id: 'verify',
    title: 'Verify health and auth',
    action: 'curl loopback /api/v1/health; anonymous HTTPS → 401; authenticated → 2xx; spot-check a dry-run task',
  },
  {
    id: 'disclose',
    title: 'Disclose through SECURITY.md',
    action: 'Report novel issues to security@openmercato.com; never open a public issue with a working exploit',
  },
];

export const UPGRADE_STEP_IDS = [
  'stop_writes',
  'backup',
  'fetch_build',
  'server_deploy',
  'health_check',
] as const;
export type UpgradeStepId = (typeof UPGRADE_STEP_IDS)[number];

export interface UpgradeStep {
  id: UpgradeStepId;
  title: string;
  command: string;
}

/** Upgrade path that reuses upstream `server-deploy` (idempotent restart + e2e auth check). */
export const UPGRADE_STEPS: readonly UpgradeStep[] = [
  {
    id: 'stop_writes',
    title: 'Pause unattended work',
    command: 'Disable automations / managers briefly, or wait for active runs to settle',
  },
  {
    id: 'backup',
    title: 'Take a backup',
    command: 'Snapshot CEZ_HOME + each project .ai/cezar (see createVpsBackup / the hardening guide)',
  },
  {
    id: 'fetch_build',
    title: 'Fetch the new version',
    command: 'git pull && npm ci && npm run build   # or rely on npx cezar-run@<version>',
  },
  {
    id: 'server_deploy',
    title: 'Reload via server-deploy',
    command: 'npx cezar-run server-deploy --platform ubuntu-vps',
  },
  {
    id: 'health_check',
    title: 'Confirm the new process',
    command: 'curl --fail-with-body -sS http://127.0.0.1:4321/api/v1/health && systemctl status cezar',
  },
];

/** Paths under CEZ_HOME that a backup must always carry when present. */
export const CEZ_HOME_BACKUP_NAMES = [
  'config.json',
  'config.json.bak',
  'agent-accounts.json',
  'server.json',
  'server-instances',
  'secrets',
  'tracker-connections',
  'releases',
] as const;

export interface UbuntuRelease {
  versionId: SupportedUbuntuVersion;
  codename: string;
  prettyName: string;
}

export function isSupportedUbuntuVersion(value: string): value is SupportedUbuntuVersion {
  return (SUPPORTED_UBUNTU_VERSIONS as readonly string[]).includes(value);
}

/** Parse `/etc/os-release` text (or a fixture). Rejects non-Ubuntu / unsupported LTS. */
export function parseUbuntuOsRelease(text: string): UbuntuRelease | { error: string } {
  const map = new Map<string, string>();
  for (const line of text.split(/\r?\n/)) {
    const m = /^([A-Z_]+)=(.*)$/.exec(line.trim());
    if (!m) continue;
    map.set(m[1]!, m[2]!.replace(/^"(.*)"$/, '$1'));
  }
  const id = (map.get('ID') ?? '').toLowerCase();
  if (id !== 'ubuntu') return { error: `unsupported OS id: ${id || '(missing)'}` };
  const versionId = map.get('VERSION_ID') ?? '';
  if (!isSupportedUbuntuVersion(versionId)) {
    return { error: `unsupported Ubuntu VERSION_ID: ${versionId || '(missing)'}` };
  }
  return {
    versionId,
    codename: map.get('VERSION_CODENAME') || UBUNTU_CODENAMES[versionId],
    prettyName: map.get('PRETTY_NAME') || `Ubuntu ${versionId}`,
  };
}

export function ubuntuOsReleaseFixture(version: SupportedUbuntuVersion): string {
  const codename = UBUNTU_CODENAMES[version];
  return [
    'NAME="Ubuntu"',
    `VERSION="${version} LTS"`,
    'ID=ubuntu',
    'ID_LIKE=debian',
    `PRETTY_NAME="Ubuntu ${version}.0 LTS"`,
    `VERSION_ID="${version}"`,
    `VERSION_CODENAME=${codename}`,
    `UBUNTU_CODENAME=${codename}`,
    '',
  ].join('\n');
}

/** Packages the ubuntu-vps install expects apt to provide (names only — no install here). */
export const UBUNTU_VPS_APT_PACKAGES = [
  'nginx',
  'apache2-utils',
  'certbot',
  'python3-certbot-nginx',
  'curl',
  'ca-certificates',
] as const;

export interface InstallRecipe {
  platform: 'ubuntu-vps';
  ubuntu: SupportedUbuntuVersion;
  nodeMajorMin: number;
  aptPackages: readonly string[];
  installCommand: string;
  deployCommand: string;
}

export function ubuntuInstallRecipe(version: SupportedUbuntuVersion): InstallRecipe {
  return {
    platform: 'ubuntu-vps',
    ubuntu: version,
    nodeMajorMin: VPS_NODE_FLOOR_MAJOR,
    aptPackages: UBUNTU_VPS_APT_PACKAGES,
    installCommand: 'npx cezar-run server-install --platform ubuntu-vps',
    deployCommand: 'npx cezar-run server-deploy --platform ubuntu-vps',
  };
}

export interface VpsBackupPaths {
  /** Absolute path to CEZ_HOME on the live host (or sandbox). */
  cezHome: string;
  /** Absolute paths to project roots whose `.ai/cezar` trees should be snapshotted. */
  projectRoots: readonly string[];
}

export interface VpsBackupManifest {
  schemaVersion: typeof VPS_BACKUP_SCHEMA_VERSION;
  createdAt: string;
  ubuntu?: SupportedUbuntuVersion;
  cezHomeEntries: string[];
  projects: Array<{ rootName: string; hadAiCezar: boolean }>;
}

export interface CreateVpsBackupOptions extends VpsBackupPaths {
  /** Destination directory; created if missing. Receives `manifest.json`, `cez-home/`, `projects/`. */
  destDir: string;
  ubuntu?: SupportedUbuntuVersion;
  now?: () => string;
}

export interface CreateVpsBackupResult {
  destDir: string;
  manifest: VpsBackupManifest;
}

function assertInside(root: string, target: string): void {
  const resolvedRoot = resolve(root);
  const resolvedTarget = resolve(target);
  if (resolvedTarget !== resolvedRoot && !resolvedTarget.startsWith(resolvedRoot + sep)) {
    throw new Error(`refusing path outside root: ${target}`);
  }
}

function copyIfExists(from: string, to: string): boolean {
  if (!existsSync(from)) return false;
  mkdirSync(dirname(to), { recursive: true });
  cpSync(from, to, { recursive: true, force: true });
  return true;
}

/** Snapshot CEZ_HOME (allowlisted names) + each project's `.ai/cezar` into `destDir`. */
export function createVpsBackup(opts: CreateVpsBackupOptions): CreateVpsBackupResult {
  const dest = resolve(opts.destDir);
  mkdirSync(dest, { recursive: true });
  const homeDest = join(dest, 'cez-home');
  mkdirSync(homeDest, { recursive: true });
  const cezHome = resolve(opts.cezHome);
  const copied: string[] = [];
  for (const name of CEZ_HOME_BACKUP_NAMES) {
    const from = join(cezHome, name);
    if (!existsSync(from)) continue;
    assertInside(cezHome, from);
    copyIfExists(from, join(homeDest, name));
    copied.push(name);
  }

  const projectsDest = join(dest, 'projects');
  mkdirSync(projectsDest, { recursive: true });
  const projects: VpsBackupManifest['projects'] = [];
  for (const root of opts.projectRoots) {
    const abs = resolve(root);
    const rootName = abs.split(sep).filter(Boolean).at(-1) || 'project';
    const ai = join(abs, '.ai', 'cezar');
    const had = existsSync(ai);
    if (had) {
      assertInside(abs, ai);
      copyIfExists(ai, join(projectsDest, rootName, '.ai', 'cezar'));
    }
    projects.push({ rootName, hadAiCezar: had });
  }

  const manifest: VpsBackupManifest = {
    schemaVersion: VPS_BACKUP_SCHEMA_VERSION,
    createdAt: (opts.now ?? (() => new Date().toISOString()))(),
    ...(opts.ubuntu ? { ubuntu: opts.ubuntu } : {}),
    cezHomeEntries: copied,
    projects,
  };
  writeFileSync(join(dest, 'manifest.json'), `${JSON.stringify(manifest, null, 2)}\n`, 'utf8');
  return { destDir: dest, manifest };
}

export interface RestoreVpsBackupOptions {
  backupDir: string;
  cezHome: string;
  /** Map backup `rootName` → absolute project root to restore into. */
  projectRoots: Readonly<Record<string, string>>;
}

export interface RestoreVpsBackupResult {
  manifest: VpsBackupManifest;
  restoredHomeEntries: string[];
  restoredProjects: string[];
}

function readManifest(backupDir: string): VpsBackupManifest {
  const raw = JSON.parse(readFileSync(join(backupDir, 'manifest.json'), 'utf8')) as VpsBackupManifest;
  if (raw.schemaVersion !== VPS_BACKUP_SCHEMA_VERSION) {
    throw new Error(`unsupported backup schemaVersion: ${String(raw.schemaVersion)}`);
  }
  return raw;
}

/** Restore a backup created by `createVpsBackup` into a (usually empty) target layout. */
export function restoreVpsBackup(opts: RestoreVpsBackupOptions): RestoreVpsBackupResult {
  const backupDir = resolve(opts.backupDir);
  const manifest = readManifest(backupDir);
  const cezHome = resolve(opts.cezHome);
  mkdirSync(cezHome, { recursive: true });
  const restoredHomeEntries: string[] = [];
  for (const name of manifest.cezHomeEntries) {
    const from = join(backupDir, 'cez-home', name);
    if (!existsSync(from)) continue;
    assertInside(join(backupDir, 'cez-home'), from);
    const to = join(cezHome, name);
    assertInside(cezHome, to);
    copyIfExists(from, to);
    restoredHomeEntries.push(name);
  }

  const restoredProjects: string[] = [];
  for (const project of manifest.projects) {
    if (!project.hadAiCezar) continue;
    const targetRoot = opts.projectRoots[project.rootName];
    if (!targetRoot) {
      throw new Error(`missing restore target for project ${project.rootName}`);
    }
    const abs = resolve(targetRoot);
    const from = join(backupDir, 'projects', project.rootName, '.ai', 'cezar');
    const to = join(abs, '.ai', 'cezar');
    assertInside(abs, to);
    copyIfExists(from, to);
    restoredProjects.push(project.rootName);
  }

  return { manifest, restoredHomeEntries, restoredProjects };
}

export interface VerifyVpsBackupOptions {
  cezHome: string;
  projectRoots: readonly string[];
  /** Expected relative paths under CEZ_HOME that must exist after restore. */
  requiredHomeFiles?: readonly string[];
  /** Expected relative paths under each project root. */
  requiredProjectFiles?: readonly string[];
}

export function verifyRestoredLayout(opts: VerifyVpsBackupOptions): { ok: true } | { ok: false; missing: string[] } {
  const missing: string[] = [];
  for (const rel of opts.requiredHomeFiles ?? []) {
    const p = join(opts.cezHome, rel);
    if (!existsSync(p)) missing.push(`cezHome:${rel}`);
  }
  for (const root of opts.projectRoots) {
    for (const rel of opts.requiredProjectFiles ?? []) {
      const p = join(root, rel);
      if (!existsSync(p)) missing.push(`${relative(opts.cezHome, root) || root}:${rel}`);
    }
  }
  return missing.length === 0 ? { ok: true } : { ok: false, missing };
}

export interface CleanEnvLifecycleResult {
  ubuntu: SupportedUbuntuVersion;
  recipe: InstallRecipe;
  backup: CreateVpsBackupResult;
  restore: RestoreVpsBackupResult;
  verify: { ok: true } | { ok: false; missing: string[] };
  upgradeStepIds: readonly UpgradeStepId[];
  hardeningIds: readonly HardeningCheckId[];
  vulnStepIds: readonly VulnResponseStepId[];
  sandboxRoot: string;
}

/**
 * Reproduce install → backup → wipe → restore → upgrade-checklist in a temp
 * sandbox for one supported Ubuntu. No network, no systemd — only the file
 * layout and the closed ops checklists.
 */
export function runCleanEnvLifecycle(ubuntu: SupportedUbuntuVersion, baseDir?: string): CleanEnvLifecycleResult {
  if (!isSupportedUbuntuVersion(ubuntu)) {
    throw new Error(`unsupported Ubuntu: ${ubuntu}`);
  }
  const release = parseUbuntuOsRelease(ubuntuOsReleaseFixture(ubuntu));
  if ('error' in release) throw new Error(release.error);

  const sandboxRoot = baseDir
    ? (mkdirSync(baseDir, { recursive: true }), resolve(baseDir))
    : mkdtempSync(join(tmpdir(), `cez-ops804-${ubuntu.replace('.', '')}-`));

  const hostHome = join(sandboxRoot, 'host', 'cez-home');
  const projectRoot = join(sandboxRoot, 'host', 'repo');
  const backupDir = join(sandboxRoot, 'backup');
  const restoreHome = join(sandboxRoot, 'restore', 'cez-home');
  const restoreProject = join(sandboxRoot, 'restore', 'repo');

  mkdirSync(join(hostHome, 'secrets'), { recursive: true });
  writeFileSync(join(hostHome, 'config.json'), '{"projects":{}}\n', { mode: 0o600 });
  writeFileSync(join(hostHome, 'config.json.bak'), '{"projects":{}}\n', { mode: 0o600 });
  writeFileSync(join(hostHome, 'agent-accounts.json'), '{"accounts":[]}\n', { mode: 0o600 });
  writeFileSync(join(hostHome, 'server.json'), '{"schema":1,"installed":true,"platform":"ubuntu-vps"}\n', {
    mode: 0o600,
  });
  writeFileSync(join(hostHome, 'secrets', '.key'), 'test-key-material\n', { mode: 0o600 });
  writeFileSync(join(sandboxRoot, 'host', 'os-release'), ubuntuOsReleaseFixture(ubuntu), 'utf8');

  mkdirSync(join(projectRoot, '.ai', 'cezar', 'runs'), { recursive: true });
  writeFileSync(join(projectRoot, '.ai', 'cezar', 'runs.json'), '{"runs":[]}\n', 'utf8');
  writeFileSync(join(projectRoot, '.ai', 'cezar', 'runs', 'demo.ndjson'), '{"type":"meta"}\n', 'utf8');

  const recipe = ubuntuInstallRecipe(ubuntu);
  const backup = createVpsBackup({
    destDir: backupDir,
    cezHome: hostHome,
    projectRoots: [projectRoot],
    ubuntu,
    now: () => '2026-11-19T00:00:00.000Z',
  });

  // Simulate host loss: wipe live trees, then restore into a clean target.
  rmSync(join(sandboxRoot, 'host'), { recursive: true, force: true });
  mkdirSync(restoreProject, { recursive: true });
  const restore = restoreVpsBackup({
    backupDir,
    cezHome: restoreHome,
    projectRoots: { repo: restoreProject },
  });

  const verify = verifyRestoredLayout({
    cezHome: restoreHome,
    projectRoots: [restoreProject],
    requiredHomeFiles: ['config.json', 'server.json', 'secrets/.key', 'agent-accounts.json'],
    requiredProjectFiles: ['.ai/cezar/runs.json', '.ai/cezar/runs/demo.ndjson'],
  });

  return {
    ubuntu,
    recipe,
    backup,
    restore,
    verify,
    upgradeStepIds: UPGRADE_STEP_IDS,
    hardeningIds: HARDENING_CHECK_IDS,
    vulnStepIds: VULN_RESPONSE_STEP_IDS,
    sandboxRoot,
  };
}

/** Best-effort cleanup for tests that keep the sandbox on failure. */
export function removeCleanEnvSandbox(root: string): void {
  if (!existsSync(root)) return;
  const base = root.split(sep).filter(Boolean).at(-1) ?? '';
  // Only delete sandboxes we created (temp prefix or an explicit test dir name).
  if (!base.startsWith('cez-ops804-')) return;
  rmSync(root, { recursive: true, force: true });
}

export function listHardeningCheckIds(): readonly HardeningCheckId[] {
  return HARDENING_CHECK_IDS;
}

export function listDirectoryNames(dir: string): string[] {
  if (!existsSync(dir)) return [];
  return readdirSync(dir).sort();
}
