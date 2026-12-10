import { mkdtemp, realpath, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from '@e2e-dev/web';
import { expect } from 'e2e';

test('Cli runs an interactive shell in the selected project and reattaches to it', async ({ app, browser, screen }) => {
  const root = await realpath(await mkdtemp(join(tmpdir(), 'cezar-cli-e2e-')));
  let projectId: string | undefined;
  try {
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

    await app.open(`/p/${projectId}/cli`);
    await expect(screen.getByRole('heading', 'Cli', { exact: true })).toBeVisible();
    await screen.getByRole('button', 'New terminal', { exact: true }).tap();
    const terminal = browser.locator('[data-slot="terminal-screen"] .xterm-helper-textarea');
    await expect(terminal).toBeFocused();
    await browser.keyboard.type('pwd');
    await browser.keyboard.press('Enter');

    const state = browser.locator('[data-slot="terminal-screen"] .xterm-rows');
    await expect(state).toContainText(root);

    // In-app navigation unmounts the emulator; the shell and its scrollback stay on the server.
    await screen.getByRole('link', 'Editor', { exact: true }).tap();
    await expect(screen.getByRole('heading', 'Editor', { exact: true })).toBeVisible();
    await screen.getByRole('link', 'Cli', { exact: true }).tap();
    await expect(state).toContainText(root);
    await expect(browser.locator('[data-slot="terminal-screen"]')).toHaveCount(1);

    const removeDialog = await browser.onDialog('accept');
    try {
      await screen.getByRole('button', 'Close Terminal 1', { exact: true }).tap();
    } finally {
      await removeDialog();
    }
    await expect(screen.getByText('Open a terminal to run commands in this project.')).toBeVisible();
  } finally {
    if (projectId) {
      await browser.evaluate((id) => fetch(`/api/v1/projects/${id}`, { method: 'DELETE' }).then(() => null), projectId);
    }
    await rm(root, { force: true, recursive: true });
  }
});
