#!/usr/bin/env node
/**
 * Safe upstream sync for the public fork (FORK-006 / UPSTREAM.md).
 *
 *   prepare  — fetch upstream, open a trial sync/* branch, merge --no-ff.
 *              Conflicts stay unresolved for a human; history is kept.
 *   promote  — print the merge command only when --tests-passed is set after
 *              running the Verification gates on the sync branch.
 *
 * Never force-pushes, never merges into main, never skips the tests gate.
 *
 * Usage:
 *   npx tsx scripts/upstream-sync.mts prepare [--base develop] [--upstream upstream/main] [--no-fetch]
 *   npx tsx scripts/upstream-sync.mts promote --branch sync/upstream-… --tests-passed [--target develop]
 */

import { parseArgs } from 'node:util';
import {
  DEFAULT_INTEGRATION_BRANCH,
  DEFAULT_UPSTREAM_REF,
  DEFAULT_UPSTREAM_REMOTE,
  DEFAULT_VERIFY_COMMANDS,
  defaultGitRunner,
  evaluatePromoteToIntegration,
  prepareUpstreamSync,
} from '../packages/cezar/src/release/upstream-sync.ts';

const { values, positionals } = parseArgs({
  allowPositionals: true,
  options: {
    base: { type: 'string', default: DEFAULT_INTEGRATION_BRANCH },
    upstream: { type: 'string', default: DEFAULT_UPSTREAM_REF },
    branch: { type: 'string' },
    target: { type: 'string', default: DEFAULT_INTEGRATION_BRANCH },
    'tests-passed': { type: 'boolean', default: false },
    'no-fetch': { type: 'boolean', default: false },
    help: { type: 'boolean', short: 'h', default: false },
  },
});

const command = positionals[0] ?? 'prepare';

if (values.help) {
  console.log(`Usage:
  npx tsx scripts/upstream-sync.mts prepare [--base develop] [--upstream upstream/main] [--no-fetch]
  npx tsx scripts/upstream-sync.mts promote --branch <sync-branch> --tests-passed [--target develop]`);
  process.exit(0);
}

const cwd = process.cwd();
const git = defaultGitRunner;

if (command === 'prepare') {
  if (!values['no-fetch']) {
    const remote = values.upstream.startsWith(`${DEFAULT_UPSTREAM_REMOTE}/`)
      ? DEFAULT_UPSTREAM_REMOTE
      : values.upstream.includes('/')
        ? values.upstream.split('/')[0]!
        : DEFAULT_UPSTREAM_REMOTE;
    const fetch = git(['fetch', '--tags', remote], cwd);
    if (!fetch.ok) {
      console.error(`upstream-sync: fetch ${remote} failed: ${fetch.stderr.trim() || fetch.stdout.trim()}`);
      process.exit(1);
    }
  }

  const result = prepareUpstreamSync({
    cwd,
    baseRef: values.base,
    upstreamRef: values.upstream,
    branchName: values.branch,
  });

  if (result.status === 'up_to_date') {
    console.log(
      `upstream-sync: ${values.base} already contains ${values.upstream} (${result.upstreamSha.slice(0, 8)}); nothing to sync`,
    );
    process.exit(0);
  }

  if (result.status === 'conflict') {
    console.error(`upstream-sync: ${result.reason}`);
    if (result.plan.branchName) {
      console.error(`upstream-sync: trial branch ${result.plan.branchName} (history preserved=${result.historyPreserved})`);
    }
    if (result.conflictedFiles.length > 0) {
      console.error('upstream-sync: conflicted files:');
      for (const file of result.conflictedFiles) console.error(`  - ${file}`);
      console.error('upstream-sync: resolve manually, commit the merge, then run Verification and promote');
    }
    process.exit(2);
  }

  if (!result.ok) {
    console.error(`upstream-sync: ${result.reason ?? result.code ?? 'prepare failed'}`);
    process.exit(1);
  }

  console.log(`upstream-sync: prepared ${result.plan.branchName}`);
  console.log(`upstream-sync: base ${result.baseSha.slice(0, 8)} + upstream ${result.upstreamSha.slice(0, 8)} → ${result.headSha.slice(0, 8)}`);
  console.log('upstream-sync: history preserved (merge --no-ff); do not squash this branch');
  console.log('upstream-sync: run Verification on this branch before promote:');
  for (const cmd of DEFAULT_VERIFY_COMMANDS) console.log(`  ${cmd}`);
  console.log(
    `upstream-sync: then: npx tsx scripts/upstream-sync.mts promote --branch ${result.plan.branchName} --tests-passed`,
  );
  process.exit(0);
}

if (command === 'promote') {
  if (!values.branch) {
    console.error('upstream-sync: promote requires --branch <sync/upstream-…>');
    process.exit(1);
  }

  const head = git(['rev-parse', '--verify', values.branch], cwd);
  if (!head.ok) {
    console.error(`upstream-sync: unknown branch ${values.branch}`);
    process.exit(1);
  }

  const mergeHead = git(['rev-parse', '-q', '--verify', 'MERGE_HEAD'], cwd);
  const unmerged = git(['diff', '--name-only', '--diff-filter=U'], cwd);
  const conflictedFiles = unmerged.ok
    ? unmerged.stdout.split('\n').map((l) => l.trim()).filter(Boolean)
    : [];

  const gate = evaluatePromoteToIntegration({
    testsPassed: Boolean(values['tests-passed']),
    targetBranch: values.target,
    prepare: {
      ok: !mergeHead.ok && conflictedFiles.length === 0,
      status: conflictedFiles.length > 0 || mergeHead.ok ? 'conflict' : 'merged',
      historyPreserved: true,
      conflictedFiles,
    },
  });

  if (!gate.ok) {
    console.error(`upstream-sync: ${gate.reason}`);
    process.exit(1);
  }

  // Print the merge recipe — do not execute it. Landing on develop stays a human/CI step.
  console.log(`upstream-sync: promote gate ok → ${gate.targetBranch}`);
  console.log(`upstream-sync: open a PR or merge locally (no auto-merge):`);
  console.log(`  git checkout ${gate.targetBranch}`);
  console.log(`  git merge --no-ff ${values.branch}`);
  console.log('upstream-sync: then update UPSTREAM.md with the new upstream SHA and open the fork PR');
  process.exit(0);
}

console.error(`upstream-sync: unknown command ${command} (expected prepare|promote)`);
process.exit(1);
