/**
 * SEC-701 acceptance: the role matrix plus an agent-environment test confirm
 * least privilege, protected refs and credential isolation.
 */
import { describe, expect, it } from 'vitest';
import { buildChildEnv } from '../core/agent-env.ts';
import { canRole, rolePermissionMatrix } from './roles.ts';
import {
  evaluateMergeTarget,
  evaluatePush,
  isProtectedRef,
} from './protected-refs.ts';
import { isPrivilegedCredentialName } from './credentials.ts';
import { gitArgvWithRef } from './safe-command.ts';

describe('SEC-701 acceptance — role matrix + agent environment', () => {
  const HOST: NodeJS.ProcessEnv = {
    PATH: '/usr/bin:/bin',
    HOME: '/home/dev',
    // Agent-legitimate forge content (draft PR handoff):
    GITHUB_TOKEN: 'gho_forge_content',
    GH_TOKEN: 'gho_forge_content_alt',
    // Backend auth the runner needs:
    ANTHROPIC_API_KEY: 'sk-ant-agent-auth',
    // Ordinary CEZ plumbing:
    CEZ_DRY_RUN: '1',
    // Controller-only — must never reach the agent, including via CEZ_* / passthrough:
    CEZ_DEPLOY_TOKEN: 'deploy-should-never-leak',
    CEZ_PRODUCTION_TOKEN: 'prod-should-never-leak',
    CEZ_MERGE_TOKEN: 'merge-should-never-leak',
    PRODUCTION_DEPLOY_TOKEN: 'prod-deploy-should-never-leak',
    DEPLOY_TOKEN: 'deploy-token-should-never-leak',
    // Arbitrary host secret (existing #427 least privilege):
    STRIPE_SECRET_KEY: 'sk_live_should_never_leak',
    AWS_SECRET_ACCESS_KEY: 'aws-should-never-leak',
  };

  it('role matrix is least-privilege: agent cannot approve, deploy, or rewrite policy', () => {
    const matrix = rolePermissionMatrix();
    expect(matrix.agent).toEqual(['push_feature_branch']);
    expect(canRole('agent', 'access_deploy_credentials')).toBe(false);
    expect(canRole('agent', 'approve_production')).toBe(false);
    expect(canRole('agent', 'change_protected_refs')).toBe(false);
    expect(canRole('agent', 'configure_policies')).toBe(false);
    expect(canRole('developer', 'approve_production')).toBe(false);
    expect(canRole('owner', 'approve_production')).toBe(true);
  });

  it('buildChildEnv keeps least privilege and isolates controller credentials', () => {
    const env = buildChildEnv({ backend: 'claude', source: HOST });

    // Least privilege: safe base + backend auth + forge content + CEZ plumbing.
    expect(env.PATH).toBe('/usr/bin:/bin');
    expect(env.ANTHROPIC_API_KEY).toBe('sk-ant-agent-auth');
    expect(env.GITHUB_TOKEN).toBe('gho_forge_content');
    expect(env.CEZ_DRY_RUN).toBe('1');

    // Arbitrary host secrets stay dropped (#427).
    expect(env.STRIPE_SECRET_KEY).toBeUndefined();
    expect(env.AWS_SECRET_ACCESS_KEY).toBeUndefined();

    // SEC-701: privileged deploy/merge names never appear, even under CEZ_*.
    expect(env.CEZ_DEPLOY_TOKEN).toBeUndefined();
    expect(env.CEZ_PRODUCTION_TOKEN).toBeUndefined();
    expect(env.CEZ_MERGE_TOKEN).toBeUndefined();
    expect(env.PRODUCTION_DEPLOY_TOKEN).toBeUndefined();
    expect(env.DEPLOY_TOKEN).toBeUndefined();
    for (const name of Object.keys(env)) {
      expect(isPrivilegedCredentialName(name), name).toBe(false);
    }
  });

  it('passthrough and extraEnv cannot smuggle deploy credentials into the agent', () => {
    const viaPassthrough = buildChildEnv({
      backend: 'claude',
      source: {
        ...HOST,
        CEZ_ENV_PASSTHROUGH: 'CEZ_DEPLOY_TOKEN,PRODUCTION_DEPLOY_TOKEN,STRIPE_SECRET_KEY',
      },
    });
    expect(viaPassthrough.CEZ_DEPLOY_TOKEN).toBeUndefined();
    expect(viaPassthrough.PRODUCTION_DEPLOY_TOKEN).toBeUndefined();
    // Non-privileged passthrough of a secret-shaped name still follows #427 looksSecret
    // for prefix families; an exact passthrough name is allowed unless privileged.
    // STRIPE is not controller-scoped — passthrough may forward it, which is the
    // existing escape hatch. Privileged names above must still be gone.
    expect(viaPassthrough.CEZ_DEPLOY_TOKEN).toBeUndefined();

    const viaExtra = buildChildEnv({
      backend: 'claude',
      source: { PATH: '/usr/bin' },
      extraEnv: {
        CEZ_HANDOFF_FILE: '/tmp/handoff.md',
        CEZ_DEPLOY_TOKEN: 'smuggled',
        PRODUCTION_DEPLOY_TOKEN: 'smuggled-prod',
      },
    });
    expect(viaExtra.CEZ_HANDOFF_FILE).toBe('/tmp/handoff.md');
    expect(viaExtra.CEZ_DEPLOY_TOKEN).toBeUndefined();
    expect(viaExtra.PRODUCTION_DEPLOY_TOKEN).toBeUndefined();
  });

  it('CEZ_AGENT_ENV_FULL still strips controller-only deploy credentials', () => {
    const env = buildChildEnv({
      backend: 'claude',
      source: { ...HOST, CEZ_AGENT_ENV_FULL: '1' },
    });
    // Full mode restores ordinary host secrets (the pre-#427 escape hatch)…
    expect(env.STRIPE_SECRET_KEY).toBe('sk_live_should_never_leak');
    // …but SEC-701 still refuses controller-only deploy/merge credentials.
    expect(env.CEZ_DEPLOY_TOKEN).toBeUndefined();
    expect(env.PRODUCTION_DEPLOY_TOKEN).toBeUndefined();
    expect(env.CEZ_MERGE_TOKEN).toBeUndefined();
  });

  it('protected refs refuse agent push and production merge targets', () => {
    expect(isProtectedRef('main')).toBe(true);
    expect(isProtectedRef('production')).toBe(true);
    expect(isProtectedRef('release/v1.0.x')).toBe(true);
    expect(evaluatePush({ branch: 'main', actor: 'agent' }).ok).toBe(false);
    expect(evaluatePush({ branch: 'ai/SEC-701', actor: 'agent' }).ok).toBe(true);
    expect(evaluateMergeTarget('main').ok).toBe(false);
    expect(evaluateMergeTarget('develop').ok).toBe(true);
  });

  it('safe command paths refuse option-injection refs an agent might echo', () => {
    expect(gitArgvWithRef(['push', 'origin'], 'ai/SEC-701').ok).toBe(true);
    expect(gitArgvWithRef(['push', 'origin'], '--force').ok).toBe(false);
    expect(gitArgvWithRef(['diff'], '--output=/tmp/x').ok).toBe(false);
  });
});
