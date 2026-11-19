import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

// FORK-004: pin upstream baseline SHA/tag notes, ADR seams, sync and verify
// commands so the fork docs cannot silently lose the acceptance surface.

const BASELINE = '05adf75ac9400ce7a3a032217f1aadb030c8eb4f';
const NEAREST_TAG_SHA = '2e6b2fd53c779f03d99cb81ffe0c579a53102ae3';

const root = new URL('../../../../', import.meta.url);
const text = (rel: string) => readFileSync(new URL(rel, root), 'utf8');

function git(...args: string[]): string {
  return execFileSync('git', args, {
    cwd: new URL('.', root),
    encoding: 'utf8',
  }).trim();
}

function isAncestor(ancestor: string, descendant: string): boolean {
  try {
    git('merge-base', '--is-ancestor', ancestor, descendant);
    return true;
  } catch {
    return false;
  }
}

describe('upstream baseline (FORK-004)', () => {
  it('records SHA, nearest tag, ADR seams, sync and verify in UPSTREAM.md', () => {
    const body = text('UPSTREAM.md');
    expect(body).toContain(BASELINE);
    expect(body).toContain('0.20.0');
    expect(body).toContain('v0.20.0');
    expect(body).toContain(NEAREST_TAG_SHA);
    expect(body).toMatch(/## ADR · Extend the upstream run lifecycle/);
    expect(body).toContain('createRunInputSchema');
    expect(body).toContain('RunManager.startRun');
    expect(body).toContain('runs/store.ts');
    expect(body).toContain('runner-model-catalog.ts');
    expect(body).toContain('quick-task');
    expect(body).toMatch(/## Updating from upstream/);
    expect(body).toContain('scripts/upstream-sync.mts');
    expect(body).toMatch(/## Verification/);
    expect(body).toContain('npm run typecheck');
    expect(body).toContain('npm run test:package');
    expect(body).toContain('upstream-sync.test.ts');
    expect(body).toContain('open-mercato/cezar');
    expect(body).toContain('tasks/gap-analysis.md');
  });

  it('keeps gap-analysis versions and extension seams for the same cut', () => {
    const body = text('tasks/gap-analysis.md');
    expect(body).toContain(BASELINE);
    expect(body).toContain('0.20.0');
    expect(body).toContain('Node 22.23.4');
    expect(body).toContain('Hono 4.12.29');
    expect(body).toContain('Zod 4.6.1');
    expect(body).toContain('## Точки расширения');
    expect(body).toContain('createRunInputSchema');
    expect(body).toContain('workflows/run.ts');
    expect(body).toContain('runs/store.ts');
    expect(body).toContain('UPSTREAM.md');
  });

  it('keeps the baseline commit reachable and untagged as the fork start', () => {
    expect(git('cat-file', '-t', BASELINE)).toBe('commit');
    expect(isAncestor(BASELINE, 'HEAD')).toBe(true);
    expect(git('tag', '--points-at', BASELINE)).toBe('');

    // Nearest release tag may be absent until `git fetch upstream --tags`.
    let tagCommit: string | null = null;
    try {
      tagCommit = git('rev-parse', `v0.20.0^{commit}`);
    } catch {
      tagCommit = null;
    }
    if (tagCommit === null) {
      expect(text('UPSTREAM.md')).toContain(NEAREST_TAG_SHA);
      return;
    }
    expect(tagCommit).toBe(NEAREST_TAG_SHA);
    expect(isAncestor(BASELINE, NEAREST_TAG_SHA)).toBe(true);
  });
});
