import { execFileSync } from 'node:child_process';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from '@e2e-dev/web';
import { expect } from 'e2e';

test('Editor creates, switches between and saves project files', async ({ app, browser, screen }) => {
  const root = await mkdtemp(join(tmpdir(), 'cezar-editor-e2e-'));
  let projectId: string | undefined;
  try {
    execFileSync('git', ['init', '-q'], { cwd: root });
    await writeFile(join(root, 'existing.ts'), 'export const existing = 1;\n');
    execFileSync('git', ['add', '--', 'existing.ts'], { cwd: root });
    execFileSync('git', ['-c', 'user.name=Editor test', '-c', 'user.email=editor@example.invalid',
      'commit', '-qm', 'Fixture', '--no-gpg-sign'], { cwd: root });
    await app.open('/');
    projectId = await browser.evaluate(async (path) => {
      const response = await fetch('/api/v1/projects', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ root: path }),
      });
      if (!response.ok) throw new Error(`Fixture registration returned ${response.status}: ${await response.text()}`);
      return ((await response.json()) as { project: { id: string } }).project.id;
    }, root);

    await app.open(`/p/${projectId}/editor`);
    await expect(screen.getByRole('heading', 'Editor', { exact: true })).toBeVisible();
    await screen.getByRole('button', 'New file', { exact: true }).tap();
    await screen.getByLabel('Path relative to the project').fill('new.ts');
    await screen.getByRole('button', 'Create', { exact: true }).tap();

    const code = screen.getByRole('textbox', 'new.ts', { exact: true });
    await expect(code).toBeVisible();
    await code.press('x');
    await expect(screen.getByRole('button', 'Save', { exact: true })).toBeEnabled();

    await screen.getByRole('treeitem', 'existing.ts', { exact: true }).tap();
    await expect(screen.getByRole('textbox', 'existing.ts', { exact: true })).toBeVisible();
    await screen.getByRole('button', 'new.ts', { exact: true }).tap();
    await expect(code).toContainText('x');
    await code.press('Control+s');
    await expect(screen.getByText('Saved', { exact: true })).toBeVisible();
    expect(await readFile(join(root, 'new.ts'), 'utf8')).toBe('x');

    await writeFile(join(root, 'new.ts'), 'external change');
    await code.press('End');
    await code.press('y');
    await screen.getByRole('button', 'Save', { exact: true }).tap();
    await expect(screen.getByRole('alert')).toContainText('File changed on disk');
    expect(await readFile(join(root, 'new.ts'), 'utf8')).toBe('external change');
  } finally {
    if (projectId) await browser.evaluate((id) => fetch(`/api/v1/projects/${id}`, { method: 'DELETE' }).then(() => null), projectId);
    await rm(root, { force: true, recursive: true });
  }
});
