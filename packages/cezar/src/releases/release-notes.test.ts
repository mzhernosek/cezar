import { describe, expect, it } from 'vitest';
import { buildReleaseNotes, buildReleaseNotesForCandidate } from './release-notes.ts';
import { createReleaseCandidate } from './release-candidate.ts';
import { buildStagingEvidence } from '../ci/staging.ts';

const SHA = 'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa';
const PREV = 'cccccccccccccccccccccccccccccccccccccccc';

describe('REL-505 — release notes', () => {
  it('renders PR titles, risk and since/until SHAs as Markdown', () => {
    const notes = buildReleaseNotes({
      id: 'rc-notes-1',
      commitSha: SHA,
      previousReleaseSha: PREV,
      pullRequests: [
        {
          number: 42,
          title: 'Add deploy profiles',
          author: 'alice',
          url: 'https://example.test/pull/42',
        },
      ],
      prDiff: {
        untilSha: SHA,
        sinceSha: PREV,
        filesChanged: 2,
        additions: 20,
        deletions: 3,
        summary: 'Fast and rebuild profiles.',
      },
      risk: {
        level: 'medium',
        reasons: ['1 PR since last release'],
        prCount: 1,
        migrationCount: 0,
        hasBreakingMigrations: false,
      },
      generatedAt: '2026-11-19T12:00:00.000Z',
    });

    expect(notes).toContain('# Release rc-notes-1');
    expect(notes).toContain('aaaaaaaaaaaa');
    expect(notes).toContain('cccccccccccc');
    expect(notes).toContain('#42 Add deploy profiles (@alice)');
    expect(notes).toContain('https://example.test/pull/42');
    expect(notes).toContain('## Summary');
    expect(notes).toContain('Fast and rebuild profiles.');
    expect(notes).toContain('Risk: medium');
  });

  it('createReleaseCandidate attaches notes by default', () => {
    const created = createReleaseCandidate({
      projectId: 'demo',
      commitSha: SHA,
      refs: { sourceBranch: 'dev', previousReleaseSha: PREV },
      stagingEvidence: buildStagingEvidence({
        commitSha: SHA,
        environment: 'staging',
        deployState: 'success',
        suites: [
          { name: 'smoke', state: 'success', commitSha: SHA },
          { name: 'e2e', state: 'success', commitSha: SHA },
        ],
      }),
      pullRequests: [{ number: 7, title: 'docs' }],
      prDiff: { untilSha: SHA, filesChanged: 1, additions: 1, deletions: 0 },
      id: 'rc-auto-notes',
      now: () => Date.parse('2026-11-19T00:00:00.000Z'),
    });
    expect(created.ok).toBe(true);
    if (!created.ok) throw new Error(created.reason);
    expect(created.candidate.releaseNotes).toBe(
      buildReleaseNotesForCandidate(created.candidate),
    );
    expect(created.candidate.releaseNotes).toContain('#7 docs');
  });
});
