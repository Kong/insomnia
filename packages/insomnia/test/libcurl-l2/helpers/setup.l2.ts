import { beforeAll } from 'vitest';

// `preflight()` pins INSOMNIA_DATA_PATH: `electron.app.getPath` is unavailable under
// ELECTRON_RUN_AS_NODE, and `curlRequest` writes response bodies under that directory.
import { preflight } from './runtime';

// Setup file for the L2 suite. Deliberately does *not* import `setup-vitest.ts`: that file installs
// `vi.mock('@getinsomnia/node-libcurl')`, which would make every assertion a test of the mock.
// `vitest.libcurl.config.ts` never extends the main config for the same reason.

// 4 means "this runtime cannot run L2 at all", as opposed to a failing case.
const abortPreflight = (message: string): never => {
  console.error(`[L2 preflight] ${message}`);
  process.exit(4);
};

try {
  preflight();
} catch (error) {
  abortPreflight(error instanceof Error ? error.message : String(error));
}

// Clearing `NO_PROXY` is required today: `applyManualProxy` sets no NOPROXY when a request's `noProxy` is
// empty, so curl would honour an inherited NO_PROXY and bypass the proxy a case just configured.
// The rest is defensive: Insomnia always sets `PROXY` explicitly, so those variables cannot leak into a
// request today - but a refactor that stops doing so would silently turn "direct connection" cases into
// "through whatever HTTP_PROXY says".
for (const name of [
  'HTTP_PROXY',
  'HTTPS_PROXY',
  'ALL_PROXY',
  'NO_PROXY',
  'http_proxy',
  'https_proxy',
  'all_proxy',
  'no_proxy',
]) {
  delete process.env[name];
}

// Anti-mock self-proof, part two — the one that actually covers the tests.
//
// `runtime.preflight` loads the addon with `createRequire`, which bypasses vite entirely: it proves
// the *binary* is real, not that the modules under test resolve to it. `vi.mock` only rewrites the
// module graph, so a file that calls `vi.mock('@getinsomnia/node-libcurl')` would be invisible to
// that require and every case in the file would still be talking to the mock.
//
// This runs in `beforeAll`, not at setup top level: setup files are evaluated *before* the test
// file, so a top-level import would resolve before that file's hoisted `vi.mock` takes effect and
// would happily report a real addon while the test body runs against a mock. A per-file hook runs
// inside that file's own module graph. The dynamic import is the subject of the test here.
beforeAll(async () => {
  let instance: { close?: () => void } | undefined;

  try {
    const addonModule = await import('@getinsomnia/node-libcurl');
    instance = new addonModule.Curl();
  } catch (error) {
    abortPreflight(
      `loading @getinsomnia/node-libcurl through the module graph failed: ${error instanceof Error ? error.message : String(error)}`,
    );
  }

  // The assertion lives outside the try above on purpose: `abortPreflight` exits the process, which
  // vitest turns into a thrown "process.exit unexpectedly called". Inside a catch block that throw
  // would be caught again and would overwrite the real diagnosis with a generic load failure.
  try {
    if (instance && '_options' in instance) {
      abortPreflight(
        '@getinsomnia/node-libcurl resolved to the mock inside the module graph: its instances carry ' +
          'the mock-only `_options` field. No `vi.mock` may appear in L2 test files or their helpers.',
      );
    }
  } finally {
    instance?.close?.();
  }
});
