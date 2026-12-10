import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { constants } from 'node:fs';
import { lstat, open, realpath, rename, rm } from 'node:fs/promises';
import { createHash } from 'node:crypto';
import { dirname, join } from 'node:path';
import { repoEditorMaxBytes, type RepoEditorSave } from '@open-mercato/cezar-contract';
import { atomicTmpPath } from '../workspace/config.ts';
import { repoIndexContains } from './git-changes.ts';

const runGit = promisify(execFile);
const saving = new Set<string>();
const revisionOf = (bytes: Uint8Array) => createHash('sha256').update(bytes).digest('hex');

function editorPathSegments(path: string) {
  const segments = path.split('/');
  if (/[\\:\0]/.test(path) || segments.some((segment) => ['', '.', '..', '.git'].includes(segment.toLowerCase()))) {
    throw new Error('Invalid repository path');
  }
  return segments;
}

async function resolveEditorFile(root: string, path: string) {
  const segments = editorPathSegments(path);
  const index = await repoIndexContains(root, path);
  if (!index.ok) throw new Error(index.error);
  if (!index.indexed) throw new Error('File is outside the repository file index');

  const target = join(await realpath(root), ...segments);
  if (await realpath(target) !== target) throw new Error('Symbolic links cannot be edited');
  return target;
}

async function readEditorFile(target: string) {
  const handle = await open(target, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
  try {
    const stat = await handle.stat();
    if (!stat.isFile() || stat.size > repoEditorMaxBytes) {
      throw new Error('Select a regular text file under 512 KB');
    }
    const buffer = Buffer.allocUnsafe(repoEditorMaxBytes + 1);
    let offset = 0;
    while (offset < buffer.length) {
      const { bytesRead } = await handle.read(buffer, offset, buffer.length - offset, offset);
      if (bytesRead === 0) break;
      offset += bytesRead;
    }
    const bytes = buffer.subarray(0, offset);
    if (offset > repoEditorMaxBytes || bytes.includes(0)) throw new Error('Select a UTF-8 text file under 512 KB');
    const content = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(bytes);
    return { content, revision: revisionOf(bytes), stat };
  } finally {
    await handle.close();
  }
}

export async function loadRepoEditorFile(root: string, path: string) {
  const { content, revision } = await readEditorFile(await resolveEditorFile(root, path));
  return { content, revision };
}

export async function saveRepoEditorFile(root: string, input: RepoEditorSave) {
  const bytes = Buffer.from(input.content, 'utf8');
  if (bytes.length > repoEditorMaxBytes) throw new Error('File exceeds the 512 KB editor limit');
  const target = await resolveEditorFile(root, input.path);
  if (saving.has(target)) throw new Error('A save is already in progress for this file');
  saving.add(target);
  const temporary = atomicTmpPath(target);
  let temporaryCreated = false;
  try {
    const original = await readEditorFile(target);
    if (input.revision !== original.revision) throw new Error('File changed on disk. Reload before saving again.');
    const handle = await open(temporary, 'wx', original.stat.mode & 0o777);
    temporaryCreated = true;
    try {
      await handle.writeFile(bytes);
      await handle.chmod(original.stat.mode & 0o777);
    } finally {
      await handle.close();
    }

    const current = await readEditorFile(target);
    const entry = await lstat(target);
    if (current.revision !== original.revision || entry.ino !== original.stat.ino ||
        entry.dev !== original.stat.dev || entry.ctimeMs !== original.stat.ctimeMs ||
        await realpath(target) !== target) {
      throw new Error('File changed on disk. Reload before saving again.');
    }
    await rename(temporary, target);
    temporaryCreated = false;
    return { revision: revisionOf(bytes) };
  } finally {
    try {
      if (temporaryCreated) await rm(temporary, { force: true });
    } finally {
      saving.delete(target);
    }
  }
}

export async function createRepoEditorFile(root: string, path: string) {
  const segments = editorPathSegments(path);
  const canonicalRoot = await realpath(root);
  const target = join(canonicalRoot, ...segments);
  const parent = dirname(target);
  if (await realpath(parent) !== parent) throw new Error('Symbolic links cannot be edited');
  const { stdout } = await runGit('git', ['rev-parse', '--show-toplevel'], { cwd: parent, timeout: 5000 });
  if (await realpath(stdout.replace(/\r?\n$/, '')) !== canonicalRoot) {
    throw new Error('Select a folder inside this repository');
  }
  try {
    await runGit('git', ['check-ignore', '--quiet', '--no-index', '--', path], { cwd: canonicalRoot, timeout: 5000 });
    throw new Error('Git ignores this path');
  } catch (error) {
    // Exit 1 means Git checked the path and found no matching ignore rule.
    if (!(error instanceof Error && 'code' in error && error.code === 1)) throw error;
  }
  if (await realpath(parent) !== parent) throw new Error('Symbolic links cannot be edited');
  const handle = await open(target, 'wx');
  await handle.close();
  return { content: '', revision: revisionOf(Buffer.alloc(0)) };
}
