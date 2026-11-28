import { defineConfig, mergeConfig } from 'vitest/config'

import viteConfig from './vite.config'

// Reuse the build config verbatim (root, React plugin, `@` → packages/web/src) and only add the
// test layer, so a component under test resolves its imports exactly like the shipped bundle.
export default mergeConfig(
  viteConfig,
  defineConfig({
    test: {
      name: 'web',
      environment: 'jsdom',
      setupFiles: ['./src/test-setup.ts'],
      include: ['src/**/*.test.{ts,tsx}'],
      // Vitest's 5s default flakes under a saturated `npm test` / `test:all` worker pool
      // (multi-step picker flows, lazy Diff chunks). Per-test overrides still win for
      // deliberately longer cases.
      testTimeout: 15_000,
    },
  }),
)
