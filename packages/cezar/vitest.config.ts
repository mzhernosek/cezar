import { defineConfig } from 'vitest/config'

// The service + CLI suite: Node ESM, no DOM, no bundler. `test/` is deliberately NOT included
// — those are the node:test suites (`npm run test:unit`, `npm run test:package`), which pack
// and install the real tarball and must not run inside the fast unit gate.
export default defineConfig({
  test: {
    name: 'server',
    environment: 'node',
    include: ['src/**/*.test.ts'],
    // Vitest's 5s default flakes under a saturated `npm test` / `test:all` worker pool
    // (createApp probes, real-git lifecycle fixtures). Per-test overrides still win for
    // deliberately longer cases.
    testTimeout: 15_000,
    // Pins CEZ_HOME to a per-worker sandbox so no case can write the developer's
    // real ~/.cezar — see the file for the failure it prevents.
    setupFiles: ['./vitest.setup.ts'],
  },
})
