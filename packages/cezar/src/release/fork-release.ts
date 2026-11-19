/** Fork release notes — FORK-007.
 *
 *  Pure helpers so a tagged fork release always names the upstream SHA, includes
 *  changelog text, and points at license notices. Side-effectful packing lives
 *  in sync-readme / copy-font-licenses / check:pack.
 */

export const FORK_RELEASE_REQUIRED_DOCS = [
  'NOTICE.md',
  'THIRD_PARTY_NOTICES.md',
  'CHANGELOG.fork.md',
  'LICENSE',
  'UPSTREAM.md',
] as const;

export const FORK_RELEASE_PACK_FILES = [
  'NOTICE.md',
  'THIRD_PARTY_NOTICES.md',
  'CHANGELOG.fork.md',
  'web/dist/licenses/fonts/inter-LICENSE.txt',
  'web/dist/licenses/fonts/jetbrains-mono-LICENSE.txt',
  'web/dist/licenses/fonts/chakra-petch-LICENSE.txt',
] as const;

const UPSTREAM_SHA_RE =
  /(?:Starting revision|upstream SHA|Baseline[^\n]*SHA)\D{0,40}([0-9a-f]{40})/i;

/** First 40-char SHA mentioned as the fork upstream baseline in UPSTREAM.md. */
export function parseUpstreamBaselineSha(upstreamMd: string): string | null {
  const m = UPSTREAM_SHA_RE.exec(upstreamMd);
  return m?.[1]?.toLowerCase() ?? null;
}

/** Unreleased (or first) section body from CHANGELOG.fork.md. */
export function extractForkChangelogSection(forkChangelog: string): string {
  const lines = forkChangelog.replace(/\r\n/g, '\n').split('\n');
  const start = lines.findIndex((l) => /^##\s+/.test(l));
  if (start < 0) return forkChangelog.trim();
  let end = lines.length;
  for (let i = start + 1; i < lines.length; i += 1) {
    if (/^##\s+/.test(lines[i]!)) {
      end = i;
      break;
    }
  }
  return lines.slice(start, end).join('\n').trim();
}

export type ForkReleaseNotesInput = {
  version: string;
  upstreamSha: string;
  forkChangelogSection: string;
  nearestUpstreamTag?: string | null;
};

/** Markdown body for a GitHub Release / annotated tag (FORK-007 acceptance). */
export function buildForkReleaseNotes(input: ForkReleaseNotesInput): string {
  const tag = input.nearestUpstreamTag?.trim();
  const upstreamLine = tag
    ? `- Upstream baseline: \`${input.upstreamSha}\` (nearest upstream tag note: ${tag})`
    : `- Upstream baseline: \`${input.upstreamSha}\``;

  return [
    `# ${input.version}`,
    '',
    'Independent fork release — not an official upstream Cezar release.',
    '',
    '## Provenance',
    upstreamLine,
    '- Upstream project: https://github.com/open-mercato/cezar',
    '- Fork: https://github.com/mzhernosek/cezar',
    '',
    '## Changelog',
    '',
    input.forkChangelogSection,
    '',
    'See also upstream history in `CHANGELOG.md`.',
    '',
    '## Notices',
    '',
    '- `LICENSE` — original MIT, Copyright (c) 2026 Patryk Lewczuk',
    '- `NOTICE.md` — fork attribution and Modifications Copyright',
    '- `THIRD_PARTY_NOTICES.md` — dependency / font / asset inventory',
    '- `packages/desktop/THIRD_PARTY_LICENSES.md` — when shipping desktop binaries',
    '',
  ].join('\n');
}

/** Human-readable gaps for a would-be npm pack list; empty = notices present. */
export function findForkNoticePackGaps(packedFiles: readonly string[]): string[] {
  const gaps: string[] = [];
  for (const path of FORK_RELEASE_PACK_FILES) {
    if (!packedFiles.includes(path)) {
      gaps.push(`${path} is missing — fork release notices would not ship in the tarball`);
    }
  }
  return gaps;
}

/** Validate that release-note markdown carries SHA, changelog, and notices. */
export function validateForkReleaseNotesBody(
  body: string,
  expectedSha: string,
): string[] {
  const gaps: string[] = [];
  if (!body.includes(expectedSha)) gaps.push('upstream SHA missing from release notes');
  if (!/##\s+Changelog/i.test(body)) gaps.push('Changelog section missing');
  if (!/##\s+Notices/i.test(body)) gaps.push('Notices section missing');
  if (!/NOTICE\.md/i.test(body)) gaps.push('NOTICE.md not referenced');
  if (!/THIRD_PARTY_NOTICES\.md/i.test(body)) gaps.push('THIRD_PARTY_NOTICES.md not referenced');
  if (!/not an official/i.test(body)) gaps.push('non-official disclaimer missing');
  return gaps;
}
