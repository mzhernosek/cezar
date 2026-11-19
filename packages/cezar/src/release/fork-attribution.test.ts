import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

// FORK-003: README / NOTICE / fork changelog must keep upstream authorship and
// not present this fork as an official Cezar release.

const root = new URL('../../../../', import.meta.url);
const text = (rel: string) => readFileSync(new URL(rel, root), 'utf8');

describe('fork attribution (FORK-003)', () => {
  it('keeps Patryk Lewczuk copyright in both MIT LICENSE files', () => {
    for (const file of ['LICENSE', 'packages/cezar/LICENSE']) {
      const body = text(file);
      expect(body).toContain('Copyright (c) 2026 Patryk Lewczuk');
      expect(body).toMatch(/^MIT License/m);
    }
  });

  it('names upstream authorship, differences, and the non-official disclaimer', () => {
    const readme = text('README.md');
    expect(readme).toMatch(/## Based on Cezar/);
    expect(readme).toContain('Patryk Lewczuk');
    expect(readme).toContain('https://github.com/open-mercato/cezar');
    expect(readme).toMatch(/not an official release/i);
    expect(readme).toContain('CHANGELOG.fork.md');
    expect(readme).toContain('NOTICE.md');
    expect(readme).toMatch(/Contributing|#contributing/);
    expect(readme).toContain('CONTRIBUTING.md');

    const notice = text('NOTICE.md');
    expect(notice).toContain('Patryk Lewczuk');
    expect(notice).toContain('open-mercato/cezar');
    expect(notice).toMatch(/not an official release/i);
    expect(notice).toMatch(/Modifications Copyright \(c\) 2026 mzhernosek/);

    const forkLog = text('CHANGELOG.fork.md');
    expect(forkLog).toMatch(/# Fork changelog/);
    expect(forkLog).toMatch(/Intelligent routing|Based on Cezar/);
    expect(forkLog).toContain('CHANGELOG.md');
  });
});
