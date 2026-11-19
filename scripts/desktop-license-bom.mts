#!/usr/bin/env npx tsx
/** Generate packages/desktop/THIRD_PARTY_LICENSES.md from Cargo.lock (FORK-007). */
import { execFileSync } from 'node:child_process';
import { writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const manifest = join(root, 'packages/desktop/src-tauri/Cargo.toml');
const out = join(root, 'packages/desktop/THIRD_PARTY_LICENSES.md');

type Crate = { name: string; version: string; license?: string | null; id: string };

const raw = execFileSync(
  'cargo',
  ['metadata', '--manifest-path', manifest, '--format-version', '1', '--locked'],
  { encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 },
);
const meta = JSON.parse(raw) as { packages: Crate[] };
const pkgs = [...meta.packages].sort((a, b) => a.name.localeCompare(b.name) || a.version.localeCompare(b.version));

const byLicense = new Map<string, number>();
for (const p of pkgs) {
  const key = p.license?.trim() || '(missing license field)';
  byLicense.set(key, (byLicense.get(key) ?? 0) + 1);
}

const mpl = pkgs.filter((p) => (p.license ?? '').includes('MPL-2.0'));
const missing = pkgs.filter((p) => !p.license);

const lines: string[] = [
  '# Desktop third-party crate licenses',
  '',
  'Bill of materials for the Tauri desktop shell (`packages/desktop/src-tauri`),',
  'generated from `cargo metadata --locked` for FORK-007 redistribution.',
  '',
  `Generated: ${new Date().toISOString().slice(0, 10)}`,
  `Crates in graph: **${pkgs.length}**`,
  '',
  '## Summary by SPDX expression',
  '',
  '| License | Crates |',
  '| --- | ---: |',
];

for (const [license, count] of [...byLicense.entries()].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))) {
  lines.push(`| \`${license.replace(/\|/g, '\\|')}\` | ${count} |`);
}

lines.push(
  '',
  '## MPL-2.0 crates (attach full MPL text with binary redistributions)',
  '',
  'Mozilla Public License 2.0 requires providing the license text with the',
  'Corresponding Source offer when distributing binaries that include these crates.',
  'Upstream MPL text: https://www.mozilla.org/en-US/MPL/2.0/',
  '',
  '| Crate | Version |',
  '| --- | --- |',
);
for (const p of mpl) {
  lines.push(`| ${p.name} | ${p.version} |`);
}

lines.push(
  '',
  '## Missing license field',
  '',
);
if (missing.length === 0) {
  lines.push('_None._');
} else {
  lines.push('| Crate | Version | Note |', '| --- | --- | --- |');
  for (const p of missing) {
    const note =
      p.name === 'cezar-desktop'
        ? 'Local unpublished package (`publish = false`); covered by repo MIT + NOTICE'
        : 'Investigate before shipping';
    lines.push(`| ${p.name} | ${p.version} | ${note} |`);
  }
}

lines.push(
  '',
  '## Full crate list',
  '',
  '| Crate | Version | License |',
  '| --- | --- | --- |',
);
for (const p of pkgs) {
  lines.push(`| ${p.name} | ${p.version} | \`${(p.license ?? '(missing)').replace(/\|/g, '\\|')}\` |`);
}
lines.push('');

writeFileSync(out, lines.join('\n'));
console.log(`wrote ${out} (${pkgs.length} crates, ${mpl.length} MPL-2.0)`);
