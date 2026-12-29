import { existsSync, mkdirSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { expect } from 'vitest';

import { decide, isAuthorMode, type L2Mode } from './mode';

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

// Which behaviour this run is under. The decision itself lives in `mode.ts` (pure, unit-tested);
// this wrapper only supplies the two facts it needs.
//
// - recorded                          -> compare.
// - not recorded, `L2_AUTHOR=1`       -> author (missing files are written by `expectSnapshot`, and
//   every existing file is still compared).
// - not recorded, no `L2_AUTHOR`      -> skip, with a warning naming the authoring command.
//   `L2_REQUIRE_BASELINE=1` upgrades this from "temporary blind spot" to a failure
//   (`manifest.l2.ts`), which is what CI sets.
export const currentMode = (): L2Mode => decide({ hasBaseline: hasPlatformBaseline(), author: isAuthorMode() });

export const shouldSkip = (): boolean => {
  const mode = currentMode();

  if (mode === 'compare') {
    return false;
  }

  const hint =
    `no L2 baseline recorded for ${platformDir()}; ` +
    'run `npm run -w insomnia test:l2:author` (or the author workflow) and commit __snapshots__/';

  warnOnce(mode === 'author' ? `authoring l2 snapshots: ${hint}` : `skipping l2 cases: ${hint}`);

  return mode === 'skip';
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

// `expect(...).toMatchFileSnapshot()` with an explicit write policy.
//
// The write policy lives here, enforced by this wrapper, and does not depend on vitest's
// `updateSnapshot` at all: in vitest 3.2.4 that value is not user-configurable (it is hardcoded to
// `isCI && !UPDATE_SNAPSHOT ? 'none' : UPDATE_SNAPSHOT ? 'all' : 'new'` in
// `vitest/dist/chunks/coverage.*.js`, and under GitHub Actions `isCI` is always true), so relying on
// it would give us only "compare" or "rewrite everything". The middle ground — write what is
// missing, never touch what exists — is what follows.
//
// The policy is keyed on the `L2_AUTHOR` flag, not on the derived mode: authoring is a property of
// the *run* ("fill in what is missing"), while `decide()` only answers whether the cases may run at
// all when the platform has no baseline yet. Keying it on the mode would make a single deleted case
// file unrecoverable on a recorded platform, which is precisely the upgrade-day workflow.
//
// - file missing + `L2_AUTHOR=1` -> write it, then compare (which now trivially passes);
// - file missing + gate          -> fail here, with the recording command, and write nothing;
// - file present                 -> compare only. That is what makes an author run unable to launder
//   a regression, and a gate run unable to rewrite a baseline.
export const expectSnapshot = async (value: string, relativePath: string): Promise<void> => {
  const testFile = expect.getState().testPath;

  if (!testFile) {
    throw new Error('expectSnapshot() must be called from inside a test');
  }

  // Same rule vitest uses for `toMatchFileSnapshot`: relative to the test file, not the cwd.
  const absolutePath = path.resolve(path.dirname(testFile), relativePath);
  const exists = existsSync(absolutePath);

  if (!exists && isAuthorMode()) {
    mkdirSync(path.dirname(absolutePath), { recursive: true });
    writeFileSync(absolutePath, value);
  }

  if (!exists && !isAuthorMode()) {
    throw new Error(
      `missing snapshot: ${relativePath}\n` +
        'Record it with `npm run -w insomnia test:l2:author` (or the author workflow) and commit it.',
    );
  }

  await expect(value).toMatchFileSnapshot(relativePath);
};

// Sorted keys + 2 spaces + exactly one trailing newline.
//
// Why a custom stringifier: raw snapshots are compared without trimming, so the exact bytes are the
// contract — a missing final newline or a key order that depends on insertion order would make the
// baseline depend on the code path that built it instead of on curl's behaviour.
export const stableStringify = (value: unknown): string => `${JSON.stringify(sortKeys(value), null, 2)}\n`;
