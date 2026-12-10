import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { parse } from 'yaml';

// Contracts of the release-line workflows (docs/publishing.md § Release lines) that a YAML edit
// can break without any script test noticing.

const root = new URL('../../../../', import.meta.url);
const load = (rel: string) => parse(readFileSync(new URL(rel, root), 'utf8')) as Record<string, any>;
const text = (rel: string) => readFileSync(new URL(rel, root), 'utf8');
const RELEASE_WORKFLOWS = ['release.yml', 'release-cut.yml', 'release-publish.yml', 'backport.yml'];
const steps = (wf: Record<string, any>) => Object.values(wf.jobs as Record<string, any>).flatMap((j) => j.steps as any[]);

describe('release workflows', () => {
  it.each(RELEASE_WORKFLOWS)('%s writes only with the release App token, never a fallback', (file) => {
    const src = text(`.github/workflows/${file}`);
    expect(src).not.toMatch(/secrets\.RELEASE_TOKEN/);
    // A PR or tag made with GITHUB_TOKEN starts no workflow: a silent fallback ships PRs without CI.
    expect(src).not.toMatch(/github\.token|secrets\.GITHUB_TOKEN/);
  });

  it('publishes from the tag push, at the tagged commit, one run at a time', () => {
    const wf = load('.github/workflows/release-publish.yml');
    expect(wf.on.push.tags).toEqual(['v*']);
    expect(wf.concurrency.group).toBe('release-publish');
    const checkout = steps(wf).find((s) => String(s.uses).startsWith('actions/checkout@'));
    // npm provenance attests the run's own commit; checking anything else out would lie.
    expect(checkout.with?.ref).toBeUndefined();
    expect(wf.permissions['id-token']).toBe('write');
    expect(wf.jobs.publish.environment).toBe('production');
  });

  it('keeps publishing out of the Release workflow', () => {
    const wf = load('.github/workflows/release.yml');
    expect(wf.permissions['id-token']).toBeUndefined();
    expect(text('.github/workflows/release.yml')).not.toMatch(/scripts\/release\.mjs/);
    // "Re-run jobs" replays the dispatch SHA; the line's tip is what an earlier attempt bumped.
    const checkout = steps(wf).find((s) => String(s.uses).startsWith('actions/checkout@'));
    expect(checkout.with.ref).toBe('${{ github.ref_name }}');
  });

  it('backports from a scan in the repository context, so fork PRs are covered', () => {
    const wf = load('.github/workflows/backport.yml');
    // A fork's PR event carries no secrets: merges (push) and the schedule must reach it instead.
    expect(wf.on.push.branches).toEqual(['main']);
    expect(wf.on.schedule).toHaveLength(1);
    expect(wf.on.pull_request_target).toBeUndefined();
    expect(String(wf.jobs.queue.if)).toMatch(/head\.repo\.full_name == github\.repository/);
    expect(wf.concurrency['cancel-in-progress']).toBe(false);
    // Only runs that scan share the group: a no-op run must not displace a waiting scan.
    expect(String(wf.concurrency.group)).toMatch(/head\.repo\.full_name == github\.repository[\s\S]*'backport' \|\| format\('backport-noop-/);
    // A fork has no release App: its scheduled and push runs must skip, not fail (#1628 for nightly).
    expect(String(wf.jobs.queue.if)).toMatch(/^github\.repository == 'open-mercato\/cezar' &&/);
    expect(String(wf.concurrency.group)).toMatch(/github\.repository == 'open-mercato\/cezar' &&[\s\S]*'backport' \|\|/);
    const action = steps(wf).find((s) => String(s.uses).startsWith('korthout/backport-action@'));
    expect(action.with.source_pr_number).toBe('${{ matrix.pr }}');
    expect(action.with.target_branches).toBe('${{ matrix.target }}');
    expect(String(action.with.copy_labels_pattern)).not.toMatch(/qa-approved/);
  });
});

describe('.github/release.yml', () => {
  it('parses, and lists every exclusion and category label as a YAML list', () => {
    const config = load('.github/release.yml').changelog;
    expect(config.exclude.labels).toContain('skip-changelog');
    expect(Array.isArray(config.exclude.authors)).toBe(true);
    for (const category of config.categories) {
      expect(typeof category.title).toBe('string');
      expect(Array.isArray(category.labels)).toBe(true);
    }
    expect(config.categories.at(-1).labels).toEqual(['*']);
  });
});

describe('fork CI', () => {
  // FORK-005: feature push/PR keep the existing gates, add workflow lint + dependency
  // audit on this fork, and never publish an npm snapshot from a fork.
  it('verifies the routing branch with read-only permissions', () => {
    const wf = load('.github/workflows/ci.yml');
    expect(wf.on.push.branches).toContain('feature/ai-routing');
    expect(wf.on.pull_request.branches).toEqual(expect.arrayContaining(['main', 'develop']));
    expect(wf.permissions).toEqual({ contents: 'read' });
    const checks = wf.jobs['fork-checks'];
    expect(checks.if).toBe("github.repository == 'mzhernosek/cezar'");
    expect(checks.permissions).toBeUndefined();
  });

  it('runs existing test gates plus workflow lint and dependency audit', () => {
    const wf = load('.github/workflows/ci.yml');
    const stepRuns = (job: string) =>
      (wf.jobs[job].steps as Array<{ run?: string }>).map((s) => s.run ?? '').join('\n');

    expect(stepRuns('vitest')).toContain('npm test -- --shard=');
    expect(stepRuns('verify')).toMatch(/npm run typecheck/);
    expect(stepRuns('verify')).toMatch(/npm run test:unit/);
    expect(stepRuns('verify')).toMatch(/npm run build/);
    expect(stepRuns('verify')).toMatch(/npm run test:package/);

    const checks = stepRuns('fork-checks');
    expect(checks).toMatch(/actionlint/);
    expect(checks).toMatch(/npm audit --audit-level=high/);
    expect(checks).toMatch(/dependency-licenses\.tsv/);
  });

  it('keeps npm release publication in the upstream repository', () => {
    const publish = load('.github/workflows/release-publish.yml').jobs.publish;
    expect(publish.if).toBe("github.repository == 'open-mercato/cezar' && startsWith(github.ref, 'refs/tags/v')");
  });

  it('keeps npm preview mutations in the upstream repository', () => {
    const snapshot = load('.github/workflows/ci.yml').jobs['publish-snapshot'];
    const cleanup = load('.github/workflows/npm-preview-cleanup.yml').jobs['drop-dist-tag'];
    expect(snapshot.if).toMatch(/^github\.repository == 'open-mercato\/cezar' && \(\(/);
    expect(cleanup.if).toMatch(/^github\.repository == 'open-mercato\/cezar' &&/);
    // Snapshot never waits on fork-only checks — a fork audit finding must not gate upstream publish.
    expect(snapshot.needs).toEqual(['verify', 'vitest', 'webhooks-cross-platform']);
  });
});
