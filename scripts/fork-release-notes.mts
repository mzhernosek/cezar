#!/usr/bin/env npx tsx
/** Print GitHub Release markdown for a fork tag (FORK-007). */
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';
import {
  buildForkReleaseNotes,
  extractForkChangelogSection,
  parseUpstreamBaselineSha,
  validateForkReleaseNotesBody,
} from '../packages/cezar/src/release/fork-release.ts';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const { values } = parseArgs({
  options: {
    version: { type: 'string', short: 'v' },
    'nearest-tag': { type: 'string', default: 'v0.20.0' },
  },
  strict: true,
});

const version = values.version?.trim();
if (!version) {
  console.error('usage: npx tsx scripts/fork-release-notes.mts --version <semver>');
  process.exit(2);
}

const upstreamSha = parseUpstreamBaselineSha(readFileSync(join(root, 'UPSTREAM.md'), 'utf8'));
if (!upstreamSha) {
  console.error('could not parse upstream baseline SHA from UPSTREAM.md');
  process.exit(1);
}

const body = buildForkReleaseNotes({
  version,
  upstreamSha,
  forkChangelogSection: extractForkChangelogSection(readFileSync(join(root, 'CHANGELOG.fork.md'), 'utf8')),
  nearestUpstreamTag: values['nearest-tag'] ?? null,
});

const gaps = validateForkReleaseNotesBody(body, upstreamSha);
if (gaps.length > 0) {
  console.error('fork release notes incomplete:');
  for (const gap of gaps) console.error(`  - ${gap}`);
  process.exit(1);
}

process.stdout.write(body);
