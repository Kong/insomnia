import { existsSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

// Snapshot paths are the one place the on-disk layout is encoded.
//
// Why the paths are *relative strings* and not absolute ones: vitest resolves a relative
// `toMatchFileSnapshot()` target against the **directory of the test file that calls it**
// (`NodeSnapshotEnvironment.resolveRawPath`), not against `process.cwd()` and not against `--root`.
// Building absolute paths from a cwd would therefore write to a different place depending on
// whether the suite was started from the repo root, from `packages/insomnia`, or from an IDE.
//
// The suite tree is:
//   test/libcurl-l2/__snapshots__/…   <- what these paths point at
//   test/libcurl-l2/cases/*.l2.ts     <- the test files that use them (one level below the root)
// so the shared prefix is `../__snapshots__`. Keeping that in one constant is the point: a test
// file that moves must not silently start reading somebody else's snapshots.
const SNAPSHOT_ROOT_FROM_CASE_FILE = '../__snapshots__';

// Absolute suite root, used only for existence/inventory checks (never handed to vitest, so the
// "relative to the test file" rule above does not apply). Deriving it from this helper's location
// is safe because the helper lives inside the suite; the paths *vitest* receives stay relative.
const SUITE_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

// Two platform, not one: the addon binary is downloaded per architecture, so darwin-arm64 and
// darwin-x64 may link a different OpenSSL/zlib and legitimately differ.
export const platformDir = (): string => `${process.platform}-${process.arch}`;

// One file per case, grouped by `group/name`, e.g. `cases/darwin-arm64/core/get-echo.json`.
export const snapshotPath = (caseId: string): string =>
  `${SNAPSHOT_ROOT_FROM_CASE_FILE}/cases/${platformDir()}/${caseId}.json`;

// The metadata baseline doubles as the "this platform has been recorded" flag, which is why it is a
// separate file: a curl upgrade then shows up as one line in one file instead of in every case.
export const metaSnapshotPath = (): string => `${SNAPSHOT_ROOT_FROM_CASE_FILE}/meta/${platformDir()}.json`;

export const hasPlatformBaseline = (): boolean =>
  existsSync(path.join(SUITE_ROOT, '__snapshots__', 'meta', `${platformDir()}.json`));

const warnOnce = (message: string): void => {
  const state = globalThis as { __l2BaselineWarned?: boolean };

  if (state.__l2BaselineWarned) {
    return;
  }

  state.__l2BaselineWarned = true;
  console.warn(`[L2] ${message}`);
};

// Whether to compare, author, or skip — decided by "has this platform been recorded".
//
// - recorded            -> compare (both locally and in CI).
// - not recorded + CI   -> skip. `CI=true` makes vitest use `updateSnapshot: 'none'`, so running the
//   cases would fail on the missing files; skipping keeps "not recorded yet" from becoming either a
//   false red or a silent write.
// - not recorded, no CI -> author. vitest's default `new` mode writes the snapshot files, which is
//   the first run on a new platform/architecture; the files appear as untracked and are committed
//   after review.
// `L2_REQUIRE_BASELINE=1` turns the CI skip into a failure (see `manifest.l2.ts`), so the blind spot
// is temporary and cannot be forgotten by accident.
export const shouldSkip = (): boolean => {
  if (hasPlatformBaseline()) {
    return false;
  }

  const hint =
    `no L2 baseline recorded for ${platformDir()}; ` +
    `run \`npm run -w insomnia test:l2\` with CI unset and commit __snapshots__/`;

  if (process.env.CI) {
    warnOnce(`skipping l2 cases: ${hint}`);
    return true;
  }

  warnOnce(`authoring l2 snapshots: ${hint}`);
  return false;
};

export const caseSnapshotDir = (): string => path.join(SUITE_ROOT, '__snapshots__', 'cases', platformDir());

const sortKeys = (value: unknown): unknown => {
  if (Array.isArray(value)) {
    return value.map(sortKeys);
  }

  if (value && typeof value === 'object' && !Buffer.isBuffer(value)) {
    const source = value as Record<string, unknown>;

    return Object.fromEntries(
      Object.keys(source)
        .sort()
        .map(key => [key, sortKeys(source[key])]),
    );
  }

  return value;
};

// Sorted keys + 2 spaces + exactly one trailing newline.
//
// Why a custom stringifier: raw snapshots are compared without trimming, so the exact bytes are the
// contract — a missing final newline or a key order that depends on insertion order would make the
// baseline depend on the code path that built it instead of on curl's behaviour.
export const stableStringify = (value: unknown): string => `${JSON.stringify(sortKeys(value), null, 2)}\n`;
