import { readdirSync } from 'node:fs';
import path from 'node:path';

import { expect, it } from 'vitest';

import { isAuthorMode, isRequireBaseline } from './helpers/mode';
import { assertRegistered, CASES, casesForPlatform, isPlatformSkipped } from './helpers/registry';
import { caseSnapshotDir, hasPlatformBaseline, platformDir, shouldSkip } from './helpers/snapshot';

// Guards the registry against the snapshot tree, in both directions:
// - a case without a snapshot means the platform baseline is incomplete (or a file was deleted);
// - a snapshot without a case is an orphan — either a renamed case or a copy-paste — and would
//   otherwise sit there forever, comparing nothing.
//
// Two separate gates, because the checks mean different things on an unrecorded platform:
// - orphans are always wrong, so that check runs wherever `skip` is false - including an author run,
//   where a renamed case must not leave a stale file behind;
// - a *missing* snapshot is expected while a platform is being authored, so that check additionally
//   requires `hasPlatformBaseline()`. Relying on "the directory walk yields nothing, so it vacuously
//   passes" would break the moment the first case file lands in the same run.
const skip = shouldSkip();

const listCaseIds = (): string[] => {
  const walk = (dir: string, prefix: string): string[] => {
    let ids: string[] = [];

    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      const absolute = path.join(dir, entry.name);

      if (entry.isDirectory()) {
        ids = [...ids, ...walk(absolute, `${prefix}${entry.name}/`)];
        continue;
      }

      if (path.extname(entry.name) === '.json') {
        ids = [...ids, `${prefix}${path.basename(entry.name, '.json')}`];
      }
    }

    return ids;
  };

  try {
    return walk(caseSnapshotDir(), '').sort();
  } catch {
    // No directory yet: nothing has been recorded for this platform.
    return [];
  }
};

it('registers case ids that are unique and well-formed', () => {
  for (const caseId of CASES) {
    expect(() => assertRegistered(caseId)).not.toThrow();
  }

  expect(new Set(CASES).size).toBe(CASES.length);
});

it('requires a baseline when the environment demands one', () => {
  // The temporary blind spot ("platform not recorded yet") must not survive into a job that is
  // supposed to enforce it, so this turns the skip into a failure on request.
  if (isRequireBaseline()) {
    expect(
      hasPlatformBaseline(),
      `no baseline recorded for ${platformDir()}; run \`npm run -w insomnia test:l2:author\` (or the author workflow) and commit __snapshots__/`,
    ).toBe(true);
  }
});

// Authoring is the one legitimate partial tree (a brand-new platform, or a case snapshot that was just
// deleted for re-recording), so both structural checks step aside for it. Shared so the two cannot
// drift apart.
const skipTreeChecks = isAuthorMode();

it.skipIf(skip)('has no orphan snapshots', () => {
  const orphans = listCaseIds().filter(caseId => !CASES.includes(caseId));

  expect(orphans, `snapshot files without a registered case: ${orphans.join(', ')}`).toEqual([]);
});

// `skip || !hasPlatformBaseline()`: a platform that was never recorded legitimately has no files yet.
// `skipTreeChecks`: an author run is allowed to be mid-recording, and this check would otherwise fail
// whenever `manifest.l2.ts` happens to run before the cases that write the missing files.
it.skipIf(skip || skipTreeChecks || !hasPlatformBaseline())('has a snapshot for every registered case', () => {
  const recorded = listCaseIds();
  // `casesForPlatform` drops the ids this platform cannot run (`PLATFORM_SKIPS`), and the cases skip
  // themselves through the same `isPlatformSkipped`, so "no snapshot here" is correct for them.
  const missing = casesForPlatform(platformDir()).filter(caseId => !recorded.includes(caseId));

  expect(missing, `registered cases without a snapshot: ${missing.join(', ')}`).toEqual([]);
});

it.skipIf(skip || skipTreeChecks)('does not keep snapshots for cases skipped on this platform', () => {
  // The mirror image: a case excluded for this platform must not leave a snapshot behind, otherwise the
  // tree claims behaviour was recorded where the case never runs.
  const stale = listCaseIds().filter(caseId => isPlatformSkipped(caseId, platformDir()));

  expect(stale, `snapshots for cases excluded on ${platformDir()}: ${stale.join(', ')}`).toEqual([]);
});

it.skipIf(skipTreeChecks)('does not have case snapshots without a platform baseline', () => {
  // A platform is "recorded" or it is not, and `meta/<platform>.json` is the flag. Case files without
  // that flag mean the tree is inconsistent — a bad merge, a stray `rm`, a partial artifact copy — and
  // must not quietly downgrade the run to "this platform was never recorded" (i.e. a silent skip).
  // Authoring is the one legitimate in-between state, so it is excluded above.
  const hasCaseSnapshots = listCaseIds().length > 0;

  expect(
    hasCaseSnapshots && !hasPlatformBaseline(),
    `case snapshots exist for ${platformDir()} but __snapshots__/meta/${platformDir()}.json is missing. ` +
      'Restore the meta file (or delete the whole platform and re-record it with ' +
      '`npm run -w insomnia test:l2:author`); do not leave a half-recorded platform behind.',
  ).toBe(false);
});
