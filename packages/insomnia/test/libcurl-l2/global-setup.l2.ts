import { hasModeConflict } from './helpers/mode';
import { cleanupDataPath, preflight } from './helpers/runtime';

// Runs once in vitest's main process, before any worker starts.
//
// Why a global setup at all, when `setup.l2.ts` already runs preflight: a worker's `process.exit(4)`
// is intercepted by vitest and surfaces as a generic "suite failed" with exit code 1, so a bare
// `node .../vitest.mjs run --config vitest.libcurl.config.ts` could not honour the 4 = "cannot run
// L2 here" contract. The main process is not sandboxed, so exiting here is the only way to make
// that exit code observable by the shell and by CI.
export default function setup(): (() => void) | void {
  // Fail before doing any work: one mode writes missing baselines, the other fails when a platform
  // has none. A run that asks for both has no correct behaviour.
  if (hasModeConflict()) {
    console.error(
      '[L2 preflight] L2_AUTHOR=1 and L2_REQUIRE_BASELINE=1 are mutually exclusive: ' +
        'authoring records missing baselines, enforcement fails when they are missing. Pick one.',
    );
    process.exit(4);
  }

  try {
    preflight();
  } catch (error) {
    console.error(`[L2 preflight] ${error instanceof Error ? error.message : String(error)}`);
    process.exit(4);
  }

  // Teardown: workers inherit the data path this process pinned, so the response bodies written during
  // the run are all under one directory — remove it, otherwise every run leaks one into /tmp.
  return cleanupDataPath;
}
