/**
 * OPS-805 — shared ForgeDriver contract assertions.
 *
 * Every forge adapter (GitHub live / GitLab mock / Gitea mock) must satisfy
 * these. Optional capabilities (merge, diff, recentCreated) may be absent.
 */

import { expect } from 'vitest';
import type { DraftPrInput, ForgeDriver, ForgeKind } from './types.ts';
import type { RunRecord } from '../../runs/store.ts';

const KINDS: readonly ForgeKind[] = ['github', 'gitlab', 'gitea'];

/** Capability partition: kind is known, detect answers, lists never throw. */
export async function assertForgeDetectAndLists(driver: ForgeDriver): Promise<void> {
  expect(KINDS).toContain(driver.kind);
  const avail = await driver.detect();
  expect(typeof avail.available).toBe('boolean');
  if (!avail.available) expect((avail.reason ?? '').length).toBeGreaterThan(0);

  const cached = driver.detectCached();
  expect(cached).not.toBeNull();
  expect(cached!.available).toBe(avail.available);

  await expect(driver.listIssues({ limit: 5 })).resolves.toBeInstanceOf(Array);
  await expect(driver.listPRs({ limit: 5 })).resolves.toBeInstanceOf(Array);
}

/** When available, lists / search / createPR / viewUrl stay shaped. */
export async function smokeForgeWhenAvailable(driver: ForgeDriver): Promise<void> {
  const avail = await driver.detect();
  if (!avail.available) return;

  const issues = await driver.listIssues({ limit: 10 });
  for (const item of issues) {
    expect(item.kind).toBe('issue');
    expect(item.number).toBeGreaterThan(0);
    expect(item.url.startsWith('https://')).toBe(true);
  }

  const prs = await driver.listPRs({ limit: 10 });
  for (const item of prs) {
    expect(item.kind).toBe('pr');
    expect(item.url.startsWith('https://')).toBe(true);
  }

  if (driver.searchItems) {
    const search = await driver.searchItems('issue', 'mock', { limit: 5 });
    expect(typeof search.available).toBe('boolean');
    expect(Array.isArray(search.items)).toBe(true);
  }

  const repoUrl = driver.viewUrl('repo', '');
  expect(repoUrl === null || repoUrl.startsWith('https://')).toBe(true);
  const issueUrl = driver.viewUrl('issue', 1);
  expect(issueUrl === null || /\/(issues|-\/issues)\//.test(issueUrl) || issueUrl.includes('/issues/')).toBe(
    true,
  );

  const run = {
    id: '00000000-0000-4000-8000-000000000001',
    title: 'OPS-805 contract',
    task: 'smoke',
    status: 'review',
    createdAt: new Date().toISOString(),
    branch: 'cez/ops805',
  } as unknown as RunRecord;
  const input: DraftPrInput = {
    repoRoot: '/tmp/cez-forge-contract',
    run,
    handoffText: 'contract smoke',
    draft: true,
  };
  const created = await driver.createPR(input);
  if (created.ok) {
    expect(created.url.startsWith('https://')).toBe(true);
  } else {
    expect(created.error.length).toBeGreaterThan(0);
  }

  const status = await driver.prStatus('cez/ops805');
  if (status) {
    expect(status.number).toBeGreaterThan(0);
    expect(status.url.startsWith('https://')).toBe(true);
  }
}

/** Unavailable forge still answers without throwing and leaves lists empty. */
export async function smokeForgeWhenUnavailable(driver: ForgeDriver): Promise<void> {
  const avail = await driver.detect();
  expect(avail.available).toBe(false);
  expect((avail.reason ?? '').length).toBeGreaterThan(0);
  expect(await driver.listIssues()).toEqual([]);
  expect(await driver.listPRs()).toEqual([]);
  expect(await driver.prStatus('any')).toBeNull();
  const created = await driver.createPR({
    repoRoot: '/tmp',
    run: { id: 'x', branch: 'b' } as unknown as RunRecord,
    handoffText: 'n/a',
  });
  expect(created.ok).toBe(false);
}
