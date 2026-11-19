/**
 * REL-505 / FR-505 — production deploy profiles.
 *
 * `fast_deploy` skips a full container rebuild when CI allows it;
 * `rebuild_deploy` forces a rebuild. Both are controller-only CI
 * workflow_dispatch configurations — never agent-executed shell.
 * Dispatch still requires the same REL-502 SHA approval gates.
 */

export const DEPLOY_PROFILES = ['fast_deploy', 'rebuild_deploy'] as const;
export type DeployProfile = (typeof DEPLOY_PROFILES)[number];

/** Fixed production workflow — never interpolated from task / issue text. */
export const DEFAULT_PRODUCTION_WORKFLOW = 'production.yml';

export interface DeployProfileConfig {
  id: DeployProfile;
  /** CI workflow file name — supplied by the controller, never task prose. */
  workflow: string;
  /** workflow_dispatch inputs the trusted CI reads. */
  inputs: Readonly<Record<string, string>>;
  /** Short human label for the dashboard. */
  label: string;
}

/** Safer default when the cockpit omits a profile (full rebuild). */
export const DEFAULT_DEPLOY_PROFILE: DeployProfile = 'rebuild_deploy';

const BUILTIN: Record<DeployProfile, DeployProfileConfig> = {
  fast_deploy: {
    id: 'fast_deploy',
    workflow: DEFAULT_PRODUCTION_WORKFLOW,
    inputs: {
      environment: 'production',
      deploy_mode: 'fast',
    },
    label: 'Fast deploy',
  },
  rebuild_deploy: {
    id: 'rebuild_deploy',
    workflow: DEFAULT_PRODUCTION_WORKFLOW,
    inputs: {
      environment: 'production',
      deploy_mode: 'rebuild',
    },
    label: 'Rebuild deploy',
  },
};

export function isDeployProfile(value: unknown): value is DeployProfile {
  return value === 'fast_deploy' || value === 'rebuild_deploy';
}

/**
 * Resolve a profile to CI workflow + inputs. Optional per-field overrides
 * let a project remap workflow names without inventing agent-side commands.
 */
export function resolveDeployProfile(
  profile: DeployProfile = DEFAULT_DEPLOY_PROFILE,
  overrides?: {
    workflow?: string;
    inputs?: Readonly<Record<string, string>>;
  },
): DeployProfileConfig {
  const base = BUILTIN[profile];
  const workflow = overrides?.workflow?.trim() || base.workflow;
  return {
    id: profile,
    workflow,
    inputs: {
      ...base.inputs,
      ...(overrides?.inputs ?? {}),
    },
    label: base.label,
  };
}

/** Built-in catalog the UI / API can list without reading project config. */
export function listDeployProfiles(): readonly DeployProfileConfig[] {
  return DEPLOY_PROFILES.map((id) => resolveDeployProfile(id));
}
