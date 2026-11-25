/**
 * SEC-701 / SEC-702 — permission model, credential isolation, safe argv,
 * protected refs, untrusted-content fencing, policy isolation and journal
 * redaction.
 *
 * Re-exports the pure helpers GIT-301+ / REL-503 call. OPS-801's audit journal
 * and side-effect ledger live in `../ops` and call `redactJournalRecord` here.
 * No HTTP surface yet: acceptance pins live in the security/*.test.ts suite.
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
  ORG_ROLES,
  securityRoleForOrgRole,
  canOrgRole,
  membershipForProject,
  canOrgMemberAct,
  type OrgRole,
  type OrgMembership,
} from './org-roles.ts';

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
  evaluatePrBase,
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
  buildControllerEnv,
  controllerHasDeployCredentials,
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

export {
  UNTRUSTED_SOURCES,
  untrustedFenceToken,
  fenceUntrustedContent,
  extractFencedUntrusted,
  type UntrustedSource,
  type FenceUntrustedOptions,
  type FencedUntrusted,
} from './untrusted-content.ts';

export {
  detectInjectionSignals,
  evaluateTrustedAction,
  denySecretLeakFromUntrusted,
  type InjectionSignalKind,
  type InjectionSignal,
  type TrustedActionRequest,
  type TrustedActionDecision,
} from './policy-isolation.ts';

export {
  journalSecretValues,
  redactJournalRecord,
  redactJournalText,
  type RedactJournalOptions,
} from './journal-redaction.ts';
