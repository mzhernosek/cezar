#!/usr/bin/env node
// Full pre-PR validation gate (AGENTS.md / CONTRIBUTING.md), stop on first failure:
//   typecheck → vitest → test:unit → build → test:package
//
// Optional worker count is forwarded to the parallel test runners only
// (vitest --maxWorkers, node --test-concurrency). typecheck/build keep their own parallelism.
//
// Usage:
//   npm run test:all
//   npm run test:all -- --workers 4
//   npm run test:all -- -j 8

import { spawnSync } from 'node:child_process';
import path from 'node:path';
import { parseArgs } from 'node:util';
import { fileURLToPath } from 'node:url';

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const cezarPkg = path.join(repoRoot, 'packages', 'cezar');

const { values, positionals } = parseArgs({
  args: process.argv.slice(2),
  options: {
    workers: { type: 'string', short: 'j' },
    help: { type: 'boolean', short: 'h', default: false },
  },
  allowPositionals: true,
  strict: true,
});

if (values.help) {
  console.log(`Usage: npm run test:all [-- --workers N | -j N]

Runs typecheck, vitest, test:unit, build, and test:package in order.
Stops on the first failing step (and vitest bails on the first failing test).
Optional N sets vitest --maxWorkers and node --test-concurrency.
Each stage prints [i/N] so progress is visible while a step runs.`);
  process.exit(0);
}

const workersRaw = values.workers ?? positionals[0];
let workers;
if (workersRaw !== undefined) {
  workers = Number(workersRaw);
  if (!Number.isInteger(workers) || workers < 1) {
    console.error(`test:all: --workers must be a positive integer (got ${JSON.stringify(workersRaw)})`);
    process.exit(1);
  }
}

const STAGES = [
  'typecheck',
  'test (vitest)',
  'test:unit',
  'build',
  'test:package',
];
let stageIndex = 0;

const npmExecpath = process.env.npm_execpath;
const npmCli = process.platform === 'win32' ? 'npm.cmd' : 'npm';

/** @param {string} label @param {string} command @param {string[]} args @param {string} [cwd] */
function run(label, command, args, cwd = repoRoot) {
  stageIndex += 1;
  console.log(`\n==> [${stageIndex}/${STAGES.length}] ${label}\n`);
  const result = spawnSync(command, args, {
    cwd,
    stdio: 'inherit',
    env: process.env,
    shell: process.platform === 'win32' && command === npmCli,
  });
  if (result.error) {
    console.error(`test:all: failed to start ${label}: ${result.error.message}`);
    process.exit(1);
  }
  if (result.status !== 0) {
    console.error(`\ntest:all: stopped — [${stageIndex}/${STAGES.length}] ${label} exited with ${result.status ?? 'signal'}`);
    process.exit(result.status ?? 1);
  }
  console.log(`\n<== [${stageIndex}/${STAGES.length}] ${label} ok`);
}

/** @param {string} script @param {string[]} [extraArgs] */
function npmRun(script, extraArgs = []) {
  const args = ['run', script, ...(extraArgs.length ? ['--', ...extraArgs] : [])];
  if (npmExecpath) {
    run(script, process.execPath, [npmExecpath, ...args]);
  } else {
    run(script, npmCli, args);
  }
}

/** node --test suite under packages/cezar (workers flag must precede the file globs). */
function nodeTest(label, glob) {
  const args = ['--import', 'tsx', '--test', '--test-reporter=spec'];
  if (workers !== undefined) args.push(`--test-concurrency=${workers}`);
  args.push(glob);
  run(label, process.execPath, args, cezarPkg);
}

npmRun('typecheck');

// Force the default reporter: inside Cursor/other AI agents vitest otherwise
// picks the silent `agent` reporter, hiding completed/total while the suite runs.
const vitestArgs = ['--bail', '1', '--reporter=default'];
if (workers !== undefined) vitestArgs.push('--maxWorkers', String(workers));
npmRun('test', vitestArgs);

nodeTest('test:unit', 'test/unit/*.test.ts');

npmRun('build');

nodeTest('test:package', 'test/e2e/*.test.ts');

console.log(`\ntest:all: all ${STAGES.length} steps passed`);
