import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import {
  buildForkReleaseNotes,
  extractForkChangelogSection,
  findForkNoticePackGaps,
  FORK_RELEASE_PACK_FILES,
  FORK_RELEASE_REQUIRED_DOCS,
  parseUpstreamBaselineSha,
  validateForkReleaseNotesBody,
} from './fork-release.ts';

// FORK-007: community docs + tagged release body must name upstream SHA,
// changelog and notices; npm pack must carry notices and font OFL texts.

const root = fileURLToPath(new URL('../../../../', import.meta.url));
const text = (rel: string) => readFileSync(join(root, rel), 'utf8');
const BASELINE = '05adf75ac9400ce7a3a032217f1aadb030c8eb4f';

describe('fork release notes (FORK-007)', () => {
  it('parses the upstream baseline SHA from UPSTREAM.md', () => {
    expect(parseUpstreamBaselineSha(text('UPSTREAM.md'))).toBe(BASELINE);
  });

  it('builds release notes that pass the acceptance validators', () => {
    const section = extractForkChangelogSection(text('CHANGELOG.fork.md'));
    expect(section).toMatch(/^## /);
    const body = buildForkReleaseNotes({
      version: '0.20.0-fork.1',
      upstreamSha: BASELINE,
      forkChangelogSection: section,
      nearestUpstreamTag: 'v0.20.0',
    });
    expect(validateForkReleaseNotesBody(body, BASELINE)).toEqual([]);
    expect(body).toContain('CHANGELOG.md');
    expect(body).toContain('v0.20.0');
  });

  it('flags a release body that drops SHA, changelog or notices', () => {
    expect(validateForkReleaseNotesBody('# empty\n', BASELINE)).toEqual(
      expect.arrayContaining([
        'upstream SHA missing from release notes',
        'Changelog section missing',
        'Notices section missing',
      ]),
    );
  });

  it('requires notice and font-license paths in the pack list', () => {
    const empty = findForkNoticePackGaps([]);
    expect(empty).toHaveLength(FORK_RELEASE_PACK_FILES.length);
    for (const path of FORK_RELEASE_PACK_FILES) {
      expect(empty.some((g) => g.includes(path))).toBe(true);
    }
    expect(findForkNoticePackGaps([...FORK_RELEASE_PACK_FILES])).toEqual([]);
  });
});

describe('community docs (FORK-007)', () => {
  it('ships CONTRIBUTING, CODE_OF_CONDUCT, SECURITY disclosure and issue templates', () => {
    for (const file of [
      'CONTRIBUTING.md',
      'CODE_OF_CONDUCT.md',
      'SECURITY.md',
      'docs/fork-release.md',
      '.github/ISSUE_TEMPLATE/config.yml',
      '.github/ISSUE_TEMPLATE/bug.yml',
      '.github/ISSUE_TEMPLATE/feature.yml',
      ...FORK_RELEASE_REQUIRED_DOCS,
    ]) {
      expect(existsSync(join(root, file)), file).toBe(true);
    }

    const contributing = text('CONTRIBUTING.md');
    expect(contributing).toMatch(/MIT/i);
    expect(contributing).toMatch(/AI-generated|model output/i);
    expect(contributing).toContain('CODE_OF_CONDUCT.md');
    expect(contributing).toContain('SECURITY.md');

    const coc = text('CODE_OF_CONDUCT.md');
    expect(coc).toMatch(/Contributor Covenant/i);
    expect(coc).toContain('mzhernosek/cezar/security/advisories');

    const security = text('SECURITY.md');
    expect(security).toContain('mzhernosek/cezar/security/advisories');
    expect(security).toContain('security@openmercato.com');
    expect(security).toMatch(/### This fork/);
    expect(security).toMatch(/do not report security vulnerabilities through public GitHub issues/i);

    const templates = text('.github/ISSUE_TEMPLATE/config.yml');
    expect(templates).toContain('security/advisories');
    expect(text('.github/ISSUE_TEMPLATE/bug.yml')).toContain('Steps to reproduce');
    expect(text('.github/ISSUE_TEMPLATE/feature.yml')).toContain('Proposal');

    expect(text('docs/fork-release.md')).toContain('Upstream SHA');
    expect(text('docs/fork-release.md')).toContain('CHANGELOG.fork.md');
    expect(text('docs/fork-release.md')).toContain('THIRD_PARTY_NOTICES.md');
  });

  it('keeps font OFL sources and the desktop crate BOM for redistribution', () => {
    for (const file of [
      'packages/web/src/assets/fonts/inter-LICENSE.txt',
      'packages/web/src/assets/fonts/jetbrains-mono-LICENSE.txt',
      'packages/web/src/assets/fonts/chakra-petch-LICENSE.txt',
      'packages/desktop/THIRD_PARTY_LICENSES.md',
    ]) {
      expect(existsSync(join(root, file)), file).toBe(true);
    }
    const bom = text('packages/desktop/THIRD_PARTY_LICENSES.md');
    expect(bom).toMatch(/MPL-2\.0/);
    expect(bom).toMatch(/cssparser/);
  });
});
