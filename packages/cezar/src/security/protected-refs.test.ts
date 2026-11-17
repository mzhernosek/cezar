import { describe, expect, it } from 'vitest';
import {
  evaluateMergeTarget,
  evaluatePrBase,
  evaluatePush,
  isAllowedFeaturePushTarget,
  isAllowedIntegrationTarget,
  isProtectedRef,
  normalizeBranchRef,
} from './protected-refs.ts';

describe('SEC-701 protected ref policy', () => {
  it('treats production-like names and release/hotfix prefixes as protected', () => {
    for (const ref of ['main', 'master', 'production', 'prod', 'MAIN', 'refs/heads/main', 'origin/main']) {
      expect(isProtectedRef(ref), ref).toBe(true);
    }
    expect(isProtectedRef('release/v1.2.x')).toBe(true);
    expect(isProtectedRef('hotfix/urgent')).toBe(true);
  });

  it('allows configured integration branches and refuses when they collide with the hard denylist', () => {
    expect(isAllowedIntegrationTarget('dev')).toBe(true);
    expect(isAllowedIntegrationTarget('develop')).toBe(true);
    expect(isAllowedIntegrationTarget('main')).toBe(false);
    expect(isAllowedIntegrationTarget('feature/x')).toBe(false);
    // A misconfigured integration name that is hard-protected stays refused.
    expect(isAllowedIntegrationTarget('main', { integrationBranches: ['main'] })).toBe(false);
  });

  it('limits agent feature pushes to ai/* and cez/*', () => {
    expect(isAllowedFeaturePushTarget('ai/SEC-701-slug')).toBe(true);
    expect(isAllowedFeaturePushTarget('cez/abcd1234')).toBe(true);
    expect(isAllowedFeaturePushTarget('feature/x')).toBe(false);
    expect(isAllowedFeaturePushTarget('main')).toBe(false);
    expect(isAllowedFeaturePushTarget('develop')).toBe(false);
  });

  it('evaluatePush refuses agent pushes to protected refs and non-feature names', () => {
    expect(evaluatePush({ branch: 'main', actor: 'agent' })).toEqual({
      ok: false,
      reason: 'agent push to protected ref main is refused',
    });
    expect(evaluatePush({ branch: 'develop', actor: 'agent' }).ok).toBe(false);
    expect(evaluatePush({ branch: 'ai/task-1', actor: 'agent' })).toEqual({ ok: true });
    expect(evaluatePush({ branch: 'ai/task-1', actor: 'agent', force: true })).toEqual({
      ok: false,
      reason: 'agent force push is refused',
    });
    expect(evaluatePush({ branch: 'main', actor: 'owner', force: true }).ok).toBe(false);
    expect(evaluatePush({ branch: 'main', actor: 'owner' })).toEqual({ ok: true });
  });

  it('evaluateMergeTarget only admits integration allowlist and never hard-protected refs', () => {
    expect(evaluateMergeTarget('develop')).toEqual({ ok: true });
    expect(evaluateMergeTarget('dev')).toEqual({ ok: true });
    expect(evaluateMergeTarget('main').ok).toBe(false);
    expect(evaluateMergeTarget('production').ok).toBe(false);
    expect(evaluateMergeTarget('feature/x').ok).toBe(false);
    expect(evaluateMergeTarget('--output=/tmp/x').ok).toBe(false);
  });

  it('evaluatePrBase mirrors integration allowlist and refuses main by default', () => {
    expect(evaluatePrBase('develop')).toEqual({ ok: true });
    expect(evaluatePrBase('dev')).toEqual({ ok: true });
    const main = evaluatePrBase('main');
    expect(main.ok).toBe(false);
    if (main.ok) throw new Error('expected refusal');
    expect(main.reason).toMatch(/protected ref/i);
    expect(evaluatePrBase('feature/x').ok).toBe(false);
  });

  it('normalizes refs and fails closed on option-like values', () => {
    expect(normalizeBranchRef('refs/heads/develop')).toBe('develop');
    expect(normalizeBranchRef('--upload-pack=evil')).toBeNull();
    expect(normalizeBranchRef('')).toBeNull();
  });
});
