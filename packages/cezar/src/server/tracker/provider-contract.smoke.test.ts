/**
 * OPS-805 — shared TrackerProvider contract smoke for every compiled-in kind.
 * Uses dry-run fixtures so no vendor credentials or network are required.
 */

import { describe, expect, it } from 'vitest';
import { trackerKindSchema, type TrackerAssociation, type TrackerKind } from '@open-mercato/cezar-contract';
import { createDryTrackerClient } from './dry-run.ts';
import type { TrackerProvider } from './types.ts';

const kinds = trackerKindSchema.options;

function association(kind: TrackerKind): TrackerAssociation {
  const fixture =
    kind === 'jira'
      ? { webUrl: 'https://demo.atlassian.net', externalId: '1', externalName: 'Project 1' }
      : { webUrl: 'https://linear.app/demo', externalId: '1', externalName: 'Team 1' };
  return {
    kind,
    source: { id: `dry-${kind}`, webUrl: fixture.webUrl },
    externalId: fixture.externalId,
    externalName: fixture.externalName,
  };
}

describe.each(kinds)('TrackerProvider contract smoke — %s', (kind) => {
  const provider: TrackerProvider = createDryTrackerClient(kind);

  it('exposes the declared kind and clears cache without I/O', () => {
    expect(provider.kind).toBe(kind);
    expect(() => provider.clearCache()).not.toThrow();
  });

  it('lists candidates and resolves association in-scope', async () => {
    const page = await provider.listCandidates({ kind, limit: 5 });
    expect(page.available).toBe(true);
    if (!page.available) throw new Error(page.reason);
    expect(page.candidates.length).toBeGreaterThan(0);
    expect(page.source.webUrl.startsWith('https://')).toBe(true);

    const resolved = await provider.resolveAssociation({
      kind,
      sourceId: page.source.id,
      externalId: page.candidates[0]!.id,
    });
    expect(resolved.available).toBe(true);
  });

  it('rejects foreign source / missing scope', async () => {
    const wrong = await provider.resolveAssociation({
      kind,
      sourceId: 'other-cloud',
      externalId: '1',
    });
    expect(wrong.available).toBe(false);
  });

  it('driver lists / searches / gets items with project scope isolation shape', async () => {
    const assoc = association(kind);
    const driver = provider.driver(assoc);
    expect(driver.association).toEqual(assoc);

    const list = await driver.listIssues({ state: 'active', limit: 3 });
    expect(list.available).toBe(true);
    if (!list.available) throw new Error(list.reason);
    expect(list.items.length).toBeGreaterThan(0);
    for (const item of list.items) {
      expect(item.url.startsWith('https://')).toBe(true);
      expect(typeof item.bodyTruncated).toBe('boolean');
    }

    const search = await driver.searchItems({ state: 'all', limit: 3, q: 'Improve' });
    expect(search.available).toBe(true);

    const firstId = list.items[0]!.id;
    const detail = await driver.getItem(firstId);
    expect(detail.available).toBe(true);
    if (!detail.available) throw new Error(detail.reason);
    expect(detail.item.id).toBe(firstId);
    expect(detail.item.body.length).toBeGreaterThan(0);

    const missing = await driver.getItem('NOPE-99999');
    expect(missing.available).toBe(false);
  });
});

describe('tracker kind exhaustiveness (OPS-805)', () => {
  it('dry-run factories cover every TrackerKind', () => {
    for (const kind of kinds) {
      expect(createDryTrackerClient(kind).kind).toBe(kind);
    }
  });
});
