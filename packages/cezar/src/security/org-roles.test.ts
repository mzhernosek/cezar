import { describe, expect, it } from 'vitest';
import {
  ORG_ROLES,
  canOrgMemberAct,
  canOrgRole,
  membershipForProject,
  securityRoleForOrgRole,
  type OrgMembership,
} from './org-roles.ts';
import { SECURITY_ACTIONS, canRole } from './roles.ts';

describe('OPS-805 org roles', () => {
  it('maps every org role onto a SecurityRole', () => {
    expect(securityRoleForOrgRole('org_owner')).toBe('owner');
    expect(securityRoleForOrgRole('org_maintainer')).toBe('owner');
    expect(securityRoleForOrgRole('org_developer')).toBe('developer');
    expect(securityRoleForOrgRole('org_reporter')).toBe('agent');
    expect(securityRoleForOrgRole('org_guest')).toBe('agent');
    expect(ORG_ROLES).toHaveLength(5);
  });

  it('maintainer cannot approve production or edit the matrix', () => {
    expect(canOrgRole('org_maintainer', 'merge_integration')).toBe(true);
    expect(canOrgRole('org_maintainer', 'configure_git_protections')).toBe(true);
    expect(canOrgRole('org_maintainer', 'approve_production')).toBe(false);
    expect(canOrgRole('org_maintainer', 'edit_role_matrix')).toBe(false);
    expect(canOrgRole('org_maintainer', 'access_deploy_credentials')).toBe(false);
  });

  it('reporter/guest stay at agent grants (push feature only)', () => {
    for (const role of ['org_reporter', 'org_guest'] as const) {
      expect(canOrgRole(role, 'push_feature_branch')).toBe(true);
      expect(canOrgRole(role, 'create_draft_pr')).toBe(false);
      expect(canOrgRole(role, 'create_task')).toBe(false);
    }
  });

  it('developer org role mirrors SEC-701 developer', () => {
    for (const action of SECURITY_ACTIONS) {
      expect(canOrgRole('org_developer', action)).toBe(canRole('developer', action));
    }
  });

  it('isolates memberships by project id', () => {
    const memberships: OrgMembership[] = [
      { orgId: 'org-a', projectId: 'proj-a', role: 'org_owner' },
      { orgId: 'org-a', projectId: 'proj-b', role: 'org_guest' },
    ];
    expect(membershipForProject(memberships, 'proj-a')?.role).toBe('org_owner');
    expect(membershipForProject(memberships, 'proj-b')?.role).toBe('org_guest');
    expect(membershipForProject(memberships, 'proj-c')).toBeUndefined();
    expect(canOrgMemberAct(memberships, 'proj-a', 'approve_production')).toBe(true);
    expect(canOrgMemberAct(memberships, 'proj-b', 'approve_production')).toBe(false);
    expect(canOrgMemberAct(memberships, 'proj-c', 'create_task')).toBe(false);
    // Same org id on another project must not leak owner powers.
    expect(canOrgMemberAct(memberships, 'proj-b', 'approve_production', 'org-a')).toBe(false);
  });
});
