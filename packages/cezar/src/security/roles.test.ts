import { describe, expect, it } from 'vitest';
import {
  SECURITY_ACTIONS,
  SECURITY_ROLES,
  canRole,
  roleDenial,
  rolePermissionMatrix,
} from './roles.ts';

describe('SEC-701 role permission matrix', () => {
  it('names exactly the three spec §5 actors', () => {
    expect([...SECURITY_ROLES]).toEqual(['owner', 'developer', 'agent']);
  });

  it('gives the owner every action and nobody else a privilege the owner lacks', () => {
    const matrix = rolePermissionMatrix();
    expect(matrix.owner).toEqual([...SECURITY_ACTIONS]);
    for (const action of matrix.developer) expect(canRole('owner', action)).toBe(true);
    for (const action of matrix.agent) expect(canRole('owner', action)).toBe(true);
  });

  it('keeps developer least-privilege: tasks, draft PR and review, never production or policy', () => {
    expect(canRole('developer', 'create_task')).toBe(true);
    expect(canRole('developer', 'run_agent')).toBe(true);
    expect(canRole('developer', 'recommend_merge')).toBe(true);
    expect(canRole('developer', 'push_feature_branch')).toBe(true);
    expect(canRole('developer', 'create_draft_pr')).toBe(true);
    expect(canRole('developer', 'approve_production')).toBe(false);
    expect(canRole('developer', 'access_deploy_credentials')).toBe(false);
    expect(canRole('developer', 'configure_policies')).toBe(false);
    expect(canRole('developer', 'configure_git_protections')).toBe(false);
    expect(canRole('developer', 'change_protected_refs')).toBe(false);
    expect(canRole('developer', 'merge_integration')).toBe(false);
    expect(canRole('developer', 'edit_role_matrix')).toBe(false);
  });

  it('limits the agent to feature-branch push only', () => {
    expect(canRole('agent', 'push_feature_branch')).toBe(true);
    expect(canRole('agent', 'create_draft_pr')).toBe(false);
    for (const action of SECURITY_ACTIONS) {
      if (action === 'push_feature_branch') continue;
      expect(canRole('agent', action)).toBe(false);
    }
  });

  it('formats a stable denial string', () => {
    expect(roleDenial('agent', 'approve_production')).toBe(
      'role agent is not allowed to approve_production',
    );
  });
});
