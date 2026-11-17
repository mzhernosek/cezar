import { describe, expect, it } from 'vitest';
import {
  CONTROLLER_ONLY_CREDENTIAL_NAMES,
  FORGE_CONTENT_CREDENTIAL_NAMES,
  credentialAudience,
  isPrivilegedCredentialName,
  stripPrivilegedCredentials,
} from './credentials.ts';

describe('SEC-701 credential audiences', () => {
  it('keeps forge-content tokens on the agent audience', () => {
    for (const name of FORGE_CONTENT_CREDENTIAL_NAMES) {
      expect(credentialAudience(name)).toBe('agent');
      expect(isPrivilegedCredentialName(name)).toBe(false);
    }
  });

  it('marks deploy / merge / release names controller-only', () => {
    for (const name of CONTROLLER_ONLY_CREDENTIAL_NAMES) {
      expect(credentialAudience(name)).toBe('controller');
      expect(isPrivilegedCredentialName(name)).toBe(true);
    }
    expect(isPrivilegedCredentialName('CEZ_DEPLOY_TOKEN_STAGING')).toBe(true);
    expect(isPrivilegedCredentialName('cez_production_api')).toBe(true);
    expect(isPrivilegedCredentialName('PRODUCTION_DEPLOY_HOOK')).toBe(true);
    // A bare DEPLOY_* name that is not on the exact list is not controller-scoped
    // (agents may need DEPLOY_ENV=staging); exact DEPLOY_TOKEN still is.
    expect(isPrivilegedCredentialName('DEPLOY_ENV')).toBe(false);
    expect(isPrivilegedCredentialName('DEPLOY_TOKEN')).toBe(true);
  });

  it('strips controller credentials without touching forge-content or ordinary CEZ_*', () => {
    const cleaned = stripPrivilegedCredentials({
      PATH: '/usr/bin',
      GITHUB_TOKEN: 'gho_ok',
      CEZ_DRY_RUN: '1',
      CEZ_DEPLOY_TOKEN: 'deploy-secret',
      PRODUCTION_DEPLOY_TOKEN: 'prod-secret',
      CEZ_MERGE_TOKEN: 'merge-secret',
    });
    expect(cleaned.PATH).toBe('/usr/bin');
    expect(cleaned.GITHUB_TOKEN).toBe('gho_ok');
    expect(cleaned.CEZ_DRY_RUN).toBe('1');
    expect(cleaned.CEZ_DEPLOY_TOKEN).toBeUndefined();
    expect(cleaned.PRODUCTION_DEPLOY_TOKEN).toBeUndefined();
    expect(cleaned.CEZ_MERGE_TOKEN).toBeUndefined();
  });
});
