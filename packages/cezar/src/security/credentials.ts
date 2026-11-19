/**
 * SEC-701 — credential audiences and privileged-name isolation.
 *
 * Spec §15 / §16 and REL-503: production deploy credentials live only in a
 * separate privileged controller process. Agent child envs (`buildChildEnv`)
 * must never receive them — including via `CEZ_*` passthrough or
 * `CEZ_ENV_PASSTHROUGH`. Draft-PR `GITHUB_TOKEN` / `GH_*` stay on the agent
 * forge-content audience (existing #427 handoff); merge-only and deploy-only
 * names are controller-scoped.
 */

/** Where a credential may appear. */
export type CredentialAudience = 'agent' | 'controller' | 'never';

/**
 * Exact names that are forge content (draft PR / `gh` handoff) — agent-allowed.
 * Kept aligned with `GH_ALLOW_NAMES` in `core/agent-env.ts`.
 */
export const FORGE_CONTENT_CREDENTIAL_NAMES: ReadonlySet<string> = new Set([
  'GITHUB_TOKEN',
  'GH_TOKEN',
  'GH_HOST',
  'GH_ENTERPRISE_TOKEN',
  'GH_CONFIG_DIR',
]);

/**
 * Exact names that belong only to a privileged controller (merge / deploy /
 * release approval). Never forwarded into an agent child env.
 */
export const CONTROLLER_ONLY_CREDENTIAL_NAMES: ReadonlySet<string> = new Set([
  'CEZ_DEPLOY_TOKEN',
  'CEZ_DEPLOY_CREDENTIAL',
  'CEZ_PRODUCTION_TOKEN',
  'CEZ_PRODUCTION_CREDENTIAL',
  'CEZ_MERGE_TOKEN',
  'CEZ_RELEASE_TOKEN',
  'CEZ_RELEASE_APPROVAL_SECRET',
  'DEPLOY_TOKEN',
  'DEPLOY_CREDENTIAL',
  'PRODUCTION_DEPLOY_TOKEN',
  'PRODUCTION_DEPLOY_CREDENTIAL',
  'RELEASE_DEPLOY_TOKEN',
  'WOODPECKER_AGENT_SECRET',
]);

/**
 * Prefixes (uppercase) that mark controller-only credentials. A `CEZ_DEPLOY_*`
 * name would otherwise ride the blanket `CEZ_*` agent allowlist.
 */
export const CONTROLLER_ONLY_CREDENTIAL_PREFIXES: readonly string[] = [
  'CEZ_DEPLOY_',
  'CEZ_PRODUCTION_',
  'CEZ_RELEASE_',
  'CEZ_MERGE_',
  'PRODUCTION_DEPLOY_',
  'RELEASE_DEPLOY_',
];

/** Classify an env var name for audience checks. Unknown non-privileged names are agent-ok. */
export function credentialAudience(name: string): CredentialAudience {
  const key = name.toUpperCase();
  if (CONTROLLER_ONLY_CREDENTIAL_NAMES.has(key)) return 'controller';
  if (CONTROLLER_ONLY_CREDENTIAL_PREFIXES.some((p) => key.startsWith(p))) return 'controller';
  if (FORGE_CONTENT_CREDENTIAL_NAMES.has(key)) return 'agent';
  return 'agent';
}

/** True when the name must never appear in an agent / automation child environment. */
export function isPrivilegedCredentialName(name: string): boolean {
  return credentialAudience(name) === 'controller';
}

/**
 * Drop controller-only credentials from an env map. Used by `buildChildEnv` so
 * passthrough / `CEZ_*` / `extraEnv` cannot smuggle deploy secrets into a run.
 */
export function stripPrivilegedCredentials(
  env: NodeJS.ProcessEnv,
): NodeJS.ProcessEnv {
  const out: NodeJS.ProcessEnv = {};
  for (const [name, value] of Object.entries(env)) {
    if (value === undefined) continue;
    if (isPrivilegedCredentialName(name)) continue;
    out[name] = value;
  }
  return out;
}

/**
 * Safe process names a privileged controller may keep alongside deploy secrets.
 * Never includes agent forge tokens or arbitrary host secrets.
 */
const CONTROLLER_BASE_ENV_NAMES: ReadonlySet<string> = new Set([
  'PATH',
  'HOME',
  'TMPDIR',
  'TEMP',
  'TMP',
  'LANG',
  'LC_ALL',
  'TZ',
  'USER',
  'LOGNAME',
  'SHELL',
  'CEZ_HOME',
  'CEZ_DRY_RUN',
]);

/**
 * REL-503 — env for the separate privileged deploy controller. Keeps only
 * controller-only credentials plus a tiny process base. Agent children use
 * `buildChildEnv` / `stripPrivilegedCredentials` instead and never see these.
 */
export function buildControllerEnv(
  source: NodeJS.ProcessEnv = process.env,
  extra: NodeJS.ProcessEnv = {},
): NodeJS.ProcessEnv {
  const out: NodeJS.ProcessEnv = {};
  for (const [name, value] of Object.entries(source)) {
    if (value === undefined) continue;
    const key = name.toUpperCase();
    if (CONTROLLER_BASE_ENV_NAMES.has(key) || isPrivilegedCredentialName(name)) {
      out[name] = value;
    }
  }
  for (const [name, value] of Object.entries(extra)) {
    if (value === undefined) continue;
    const key = name.toUpperCase();
    if (CONTROLLER_BASE_ENV_NAMES.has(key) || isPrivilegedCredentialName(name)) {
      out[name] = value;
    }
  }
  return out;
}

/** True when the controller env carries at least one deploy/production secret. */
export function controllerHasDeployCredentials(env: NodeJS.ProcessEnv): boolean {
  for (const name of Object.keys(env)) {
    if (!isPrivilegedCredentialName(name)) continue;
    const value = env[name];
    if (typeof value === 'string' && value.length > 0) return true;
  }
  return false;
}
