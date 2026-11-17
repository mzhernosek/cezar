/**
 * SEC-701 — permission model, credential isolation, safe argv, protected refs.
 *
 * Re-exports the pure helpers GIT-301+ / REL-503 will call. No HTTP surface yet:
 * the acceptance pin is the role matrix + agent-environment tests.
 */

export {
  SECURITY_ROLES,
  SECURITY_ACTIONS,
  canRole,
  rolePermissionMatrix,
  roleDenial,
  type SecurityRole,
  type SecurityAction,
} from './roles.ts';

export {
  DEFAULT_PROTECTED_BRANCHES,
  DEFAULT_PROTECTED_PREFIXES,
  DEFAULT_INTEGRATION_BRANCHES,
  DEFAULT_FEATURE_BRANCH_PREFIXES,
  normalizeBranchRef,
  isProtectedRef,
  isAllowedIntegrationTarget,
  isAllowedFeaturePushTarget,
  evaluatePush,
  evaluateMergeTarget,
  type ProtectedRefPolicy,
  type RefDecision,
} from './protected-refs.ts';

export {
  FORGE_CONTENT_CREDENTIAL_NAMES,
  CONTROLLER_ONLY_CREDENTIAL_NAMES,
  CONTROLLER_ONLY_CREDENTIAL_PREFIXES,
  credentialAudience,
  isPrivilegedCredentialName,
  stripPrivilegedCredentials,
  type CredentialAudience,
} from './credentials.ts';

export {
  isSafeCommandArg,
  isSafeCommandRef,
  isSafeCommandPath,
  assertSafeArgv,
  gitArgvWithRef,
  type ArgvDecision,
} from './safe-command.ts';
