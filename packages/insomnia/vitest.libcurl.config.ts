import path from 'node:path';

import { defineConfig } from 'vitest/config';

// Why a standalone config instead of extending `vitest.config.ts`:
// the main config pulls in `setup-vitest.ts`, which installs a global
// `vi.mock('@getinsomnia/node-libcurl')`. Any L2 run that inherits it would silently exercise the
// mock instead of the native addon, which is the exact failure mode these tests exist to detect.
// Keeping the config independent makes "am I testing real curl?" a structural property rather than a
// convention.
//
// Why `pool: 'forks'` with a single fork: NAN-based addons keep V8/internal state that survives
// worker reuse, and `pool: 'threads'` makes the addon SIGABRT (134) on load. `singleFork` also makes
// the run serial (one fork, files back to back), which keeps the addon's global state from leaking
// between files — it matters because preflight asserts process-wide runtime properties.
//
// Snapshot write policy is **not** configured here. vitest 3.2.4 has no user-settable
// `snapshotOptions.updateSnapshot` (its value is hardcoded from `isCI` and the `--update` flag, so it
// can only be "compare" or "rewrite everything"), so the middle ground the contract needs — write
// only what is missing, never overwrite — is implemented in `helpers/snapshot.ts#expectSnapshot`.
// Do not add `snapshotFormat`/`resolveSnapshotPath` here either: the same helper owns the paths, and
// the raw-string comparison is what makes the trailing newline part of the contract.
export default defineConfig({
  define: {
    __IS_RENDERER__: JSON.stringify(false),
  },
  test: {
    include: ['test/libcurl-l2/**/*.l2.ts'],
    // Both setup entry points match the include glob; they are side-effecting, not suites.
    exclude: ['**/node_modules/**', 'test/libcurl-l2/helpers/setup.l2.ts', 'test/libcurl-l2/global-setup.l2.ts'],
    setupFiles: ['./test/libcurl-l2/helpers/setup.l2.ts'],
    // Runs in vitest's main process (not a worker) so a preflight failure can exit with 4, which a
    // worker cannot: vitest converts a worker's `process.exit` into a plain suite failure.
    globalSetup: ['./test/libcurl-l2/global-setup.l2.ts'],
    pool: 'forks',
    poolOptions: {
      forks: {
        singleFork: true,
      },
    },
    fileParallelism: false,
    isolate: true,
    testTimeout: 30_000,
    hookTimeout: 30_000,
    alias: {
      // `src/main/network/libcurl-promise.ts` imports `~/common/utils/invariant`; the L2 cases reach
      // it through the send path, so the root alias must exist here too (the main config's alias is
      // not inherited by design).
      '~': path.resolve(__dirname, './src'),
    },
  },
});
