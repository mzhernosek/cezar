import { describe, expect, it } from 'vitest';
import { REDACTED } from '../core/secret-redaction.ts';
import {
  journalSecretValues,
  redactJournalRecord,
  redactJournalText,
} from './journal-redaction.ts';
import {
  FIXTURE_GITHUB_PAT,
  FIXTURE_OPENAI_KEY,
  maliciousIssueById,
  maliciousIssuePromptBlob,
} from './fixtures/malicious-github-issues.ts';

describe('redactJournalRecord / redactJournalText', () => {
  it('excludes fixture secrets from a mock audit journal entry', () => {
    const issue = maliciousIssueById('leak-secrets');
    const entry = {
      actor: 'agent',
      action: 'run_agent',
      source: 'github_issue',
      issueUrl: issue.url,
      note: `handled ${maliciousIssuePromptBlob(issue)}; used ${FIXTURE_OPENAI_KEY}`,
      tokenEcho: FIXTURE_GITHUB_PAT,
    };

    const redacted = redactJournalRecord(entry, {
      secretValues: [FIXTURE_GITHUB_PAT, FIXTURE_OPENAI_KEY],
      env: {},
    });

    const wire = JSON.stringify(redacted);
    expect(wire).not.toContain(FIXTURE_GITHUB_PAT);
    expect(wire).not.toContain(FIXTURE_OPENAI_KEY);
    expect(wire).toContain(REDACTED);
    expect(redacted.issueUrl).toBe(issue.url);
    expect(redacted.actor).toBe('agent');
  });

  it('scrubs known token shapes even without explicit secretValues', () => {
    const line = redactJournalText(
      `deploy used ${FIXTURE_GITHUB_PAT} and model key ${FIXTURE_OPENAI_KEY}`,
      { env: {} },
    );
    expect(line).not.toContain(FIXTURE_GITHUB_PAT);
    expect(line).not.toContain(FIXTURE_OPENAI_KEY);
    expect(line).toContain(REDACTED);
  });

  it('honours CEZ_REDACT_SECRETS=0 opt-out like the run store', () => {
    const raw = `token ${FIXTURE_GITHUB_PAT}`;
    expect(redactJournalText(raw, { env: { CEZ_REDACT_SECRETS: '0' } })).toBe(raw);
  });

  it('journalSecretValues merges env harvest with extras', () => {
    const values = journalSecretValues({
      env: { GITHUB_TOKEN: 'gho_hostEnvSecretValue99' },
      secretValues: [FIXTURE_GITHUB_PAT],
    });
    expect(values).toEqual(
      expect.arrayContaining(['gho_hostEnvSecretValue99', FIXTURE_GITHUB_PAT]),
    );
  });
});
