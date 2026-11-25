/**
 * OPS-805 — richer org/role support on top of SEC-701.
 *
 * Forge/org membership roles (GitLab/Gitea/GitHub-style) map onto the existing
 * SecurityRole grants. The matrix itself stays closed; this module only
 * translates an org membership into the least-privilege SecurityRole the
 * controllers already understand. LLM text never feeds these helpers.
 */

import { canRole, type SecurityAction, type SecurityRole } from './roles.ts';

/** Org membership roles observed from forge/org APIs (closed set). */
export const ORG_ROLES = [
  'org_owner',
  'org_maintainer',
  'org_developer',
  'org_reporter',
  'org_guest',
] as const;
export type OrgRole = (typeof ORG_ROLES)[number];

/** One project's binding to an external org — credentials stay elsewhere. */
export interface OrgMembership {
  /** Stable org id from the forge (never a display name alone). */
  orgId: string;
  /** Human label for UI; not used for authorization. */
  orgName?: string;
  role: OrgRole;
  /** Project root / id this membership applies to — isolation key. */
  projectId: string;
}

/**
 * Map an org role onto the SEC-701 SecurityRole.
 * Guests and reporters stay below developer — they cannot push or open draft PRs
 * through the privileged controllers.
 */
export function securityRoleForOrgRole(role: OrgRole): SecurityRole {
  switch (role) {
    case 'org_owner':
      return 'owner';
    case 'org_maintainer':
      // Maintainer can merge integration and configure git protections, but not
      // rewrite the role matrix or hold deploy credentials — still owner-only.
      return 'owner';
    case 'org_developer':
      return 'developer';
    case 'org_reporter':
    case 'org_guest':
      return 'agent';
  }
}

/** Actions a maintainer must NOT inherit from the full owner grant. */
const MAINTAINER_DENY = new Set<SecurityAction>([
  'edit_role_matrix',
  'approve_production',
  'access_deploy_credentials',
]);

/**
 * Org-aware permission check. Maintainer maps to owner then subtracts
 * deploy/matrix powers; everyone else uses the SEC-701 matrix as-is.
 */
export function canOrgRole(role: OrgRole, action: SecurityAction): boolean {
  if (role === 'org_maintainer') {
    if (MAINTAINER_DENY.has(action)) return false;
    return canRole('owner', action);
  }
  return canRole(securityRoleForOrgRole(role), action);
}

/**
 * Pick the membership for a project. Foreign project ids never match — this is
 * the project-isolation guarantee for org roles.
 */
export function membershipForProject(
  memberships: readonly OrgMembership[],
  projectId: string,
  orgId?: string,
): OrgMembership | undefined {
  return memberships.find(
    (m) => m.projectId === projectId && (orgId === undefined || m.orgId === orgId),
  );
}

export function canOrgMemberAct(
  memberships: readonly OrgMembership[],
  projectId: string,
  action: SecurityAction,
  orgId?: string,
): boolean {
  const membership = membershipForProject(memberships, projectId, orgId);
  if (!membership) return false;
  return canOrgRole(membership.role, action);
}
