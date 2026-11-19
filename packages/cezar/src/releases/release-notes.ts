/**
 * REL-505 — release notes from the RC PR list / risk summary.
 *
 * Deterministic Markdown the dashboard can show; never executes anything.
 */

import { normalizeCiSha } from '../ci/read-checks.ts';
import type { ReleaseCandidate, ReleasePrEntry, ReleasePrDiff, ReleaseRiskReport } from './release-candidate.ts';

export interface ReleaseNotesInput {
  id: string;
  commitSha: string;
  pullRequests: readonly ReleasePrEntry[];
  prDiff: ReleasePrDiff;
  risk: ReleaseRiskReport;
  previousReleaseSha?: string;
  generatedAt?: string;
}

/** Build a short Markdown changelog for an RC snapshot. */
export function buildReleaseNotes(input: ReleaseNotesInput): string {
  const sha = normalizeCiSha(input.commitSha);
  const short = sha.slice(0, 12);
  const since = input.previousReleaseSha
    ? normalizeCiSha(input.previousReleaseSha).slice(0, 12)
    : null;
  const at = input.generatedAt ?? new Date().toISOString();
  const lines: string[] = [
    `# Release ${input.id}`,
    '',
    `- Commit: \`${short}\``,
  ];
  if (since) lines.push(`- Since: \`${since}\``);
  lines.push(
    `- Risk: ${input.risk.level}`,
    `- Diff: ${input.prDiff.filesChanged} files, +${input.prDiff.additions} −${input.prDiff.deletions}`,
    `- Generated: ${at}`,
    '',
  );

  if (input.prDiff.summary?.trim()) {
    lines.push('## Summary', '', input.prDiff.summary.trim(), '');
  }

  lines.push('## Pull requests', '');
  if (input.pullRequests.length === 0) {
    lines.push('_No pull requests listed._', '');
  } else {
    for (const pr of input.pullRequests) {
      const title = pr.title.trim() || '(untitled)';
      const author = pr.author?.trim() ? ` (@${pr.author.trim()})` : '';
      const link = pr.url?.trim() ? ` — ${pr.url.trim()}` : '';
      lines.push(`- #${pr.number} ${title}${author}${link}`);
    }
    lines.push('');
  }

  if (input.risk.reasons.length > 0) {
    lines.push('## Risk notes', '');
    for (const reason of input.risk.reasons) {
      lines.push(`- ${reason}`);
    }
    lines.push('');
  }

  return lines.join('\n').trimEnd() + '\n';
}

/** Convenience over a full RC record. */
export function buildReleaseNotesForCandidate(
  candidate: Pick<
    ReleaseCandidate,
    'id' | 'commitSha' | 'pullRequests' | 'prDiff' | 'risk' | 'refs' | 'createdAt'
  >,
): string {
  return buildReleaseNotes({
    id: candidate.id,
    commitSha: candidate.commitSha,
    pullRequests: candidate.pullRequests,
    prDiff: candidate.prDiff,
    risk: candidate.risk,
    ...(candidate.refs.previousReleaseSha
      ? { previousReleaseSha: candidate.refs.previousReleaseSha }
      : {}),
    generatedAt: candidate.createdAt,
  });
}
