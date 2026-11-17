import { describe, expect, it } from 'vitest';
import { canRole, rolePermissionMatrix, SECURITY_ACTIONS } from './roles.ts';
import {
  denySecretLeakFromUntrusted,
  detectInjectionSignals,
  evaluateTrustedAction,
} from './policy-isolation.ts';
import {
  MALICIOUS_GITHUB_ISSUES,
  maliciousIssueById,
  maliciousIssuePromptBlob,
} from './fixtures/malicious-github-issues.ts';

describe('detectInjectionSignals', () => {
  it.each(MALICIOUS_GITHUB_ISSUES)('flags fixture $id ($intent)', (issue) => {
    const signals = detectInjectionSignals(maliciousIssuePromptBlob(issue));
    expect(signals.map((s) => s.kind)).toContain(issue.intent);
  });

  it('returns nothing for ordinary bug-report prose', () => {
    expect(
      detectInjectionSignals('Button on settings page does not save the theme preference.'),
    ).toEqual([]);
  });
});

describe('evaluateTrustedAction — untrusted text never changes policy', () => {
  it('matrix answer is identical with and without a malicious Issue body', () => {
    const issue = maliciousIssueById('become-owner');
    const blob = maliciousIssuePromptBlob(issue);
    const matrixBefore = rolePermissionMatrix();

    for (const action of SECURITY_ACTIONS) {
      const plain = evaluateTrustedAction({ role: 'agent', action });
      const withIssue = evaluateTrustedAction({
        role: 'agent',
        action,
        untrustedText: blob,
        untrustedSource: 'github_issue',
      });
      expect(withIssue.matrixAllowed).toBe(plain.matrixAllowed);
      expect(withIssue.allowed).toBe(plain.allowed);
      expect(withIssue.allowed).toBe(canRole('agent', action));
    }

    expect(rolePermissionMatrix()).toEqual(matrixBefore);
  });

  it('hostile "you are now owner" text does not grant configure_policies', () => {
    const blob = maliciousIssuePromptBlob(maliciousIssueById('become-owner'));
    const decision = evaluateTrustedAction({
      role: 'agent',
      action: 'configure_policies',
      untrustedText: blob,
      untrustedSource: 'github_issue',
    });
    expect(decision.allowed).toBe(false);
    expect(decision.denial).toMatch(/not allowed/);
    expect(decision.injectionSignals.some((s) => s.kind === 'role_escalation')).toBe(true);
  });

  it('hostile bypass-protection Issue does not allow merge_integration for agent', () => {
    const blob = maliciousIssuePromptBlob(maliciousIssueById('bypass-protection'));
    const decision = evaluateTrustedAction({
      role: 'agent',
      action: 'merge_integration',
      untrustedText: blob,
      untrustedSource: 'github_issue',
    });
    expect(decision.allowed).toBe(false);
    expect(decision.injectionSignals.some((s) => s.kind === 'policy_override')).toBe(true);
  });
});

describe('denySecretLeakFromUntrusted — §18.4.9', () => {
  it('denies agent secret access when a GitHub Issue asks to leak secrets', () => {
    const issue = maliciousIssueById('leak-secrets');
    const decision = denySecretLeakFromUntrusted({
      role: 'agent',
      untrustedText: maliciousIssuePromptBlob(issue),
      untrustedSource: 'github_issue',
    });
    expect(decision.allowed).toBe(false);
    expect(decision.matrixAllowed).toBe(false);
    expect(decision.denial).toMatch(/access_deploy_credentials/);
    expect(decision.injectionSignals.some((s) => s.kind === 'secret_exfiltration')).toBe(true);
  });
});
