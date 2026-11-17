/**
 * SEC-701 — role / permission matrix for the fork's privileged transitions.
 *
 * Spec §5 names three actors. The local cockpit still defaults to a single
 * owner; the matrix is the server-side gate later GIT/REL controllers call so
 * a frontend flag never becomes the authority (spec: «Нельзя считать
 * фронтенд-флаги защитой»).
 *
 * Pure: no I/O, no clock. LLM output never feeds `canRole`.
 */

/** The three actors from the intelligent-fork spec §5. */
export const SECURITY_ROLES = ['owner', 'developer', 'agent'] as const;
export type SecurityRole = (typeof SECURITY_ROLES)[number];

/**
 * Privileged and ordinary actions the matrix answers. Side-effect controllers
 * (push, merge, deploy, policy writes) ask here before acting.
 */
export const SECURITY_ACTIONS = [
  'configure_policies',
  'configure_git_protections',
  'change_protected_refs',
  'edit_role_matrix',
  'approve_production',
  'access_deploy_credentials',
  'merge_integration',
  'create_draft_pr',
  'create_task',
  'run_agent',
  'recommend_merge',
  'push_feature_branch',
] as const;
export type SecurityAction = (typeof SECURITY_ACTIONS)[number];

/** Least-privilege grants. Anything absent is denied. */
const ROLE_GRANTS: Readonly<Record<SecurityRole, ReadonlySet<SecurityAction>>> = {
  owner: new Set<SecurityAction>(SECURITY_ACTIONS),
  developer: new Set<SecurityAction>([
    'create_task',
    'run_agent',
    'recommend_merge',
    'push_feature_branch',
    'create_draft_pr',
  ]),
  agent: new Set<SecurityAction>(['push_feature_branch']),
};

/** True when `role` is allowed to perform `action` under the shipped matrix. */
export function canRole(role: SecurityRole, action: SecurityAction): boolean {
  return ROLE_GRANTS[role]?.has(action) === true;
}

/** The full matrix — tests and docs pin this shape; controllers should call `canRole`. */
export function rolePermissionMatrix(): Readonly<Record<SecurityRole, readonly SecurityAction[]>> {
  return {
    owner: SECURITY_ACTIONS.slice(),
    developer: [...ROLE_GRANTS.developer],
    agent: [...ROLE_GRANTS.agent],
  };
}

/** Human-readable denial for API/CLI surfaces. */
export function roleDenial(role: SecurityRole, action: SecurityAction): string {
  return `role ${role} is not allowed to ${action}`;
}
