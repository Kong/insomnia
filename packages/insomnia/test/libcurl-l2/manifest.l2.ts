import { readdirSync } from 'node:fs';
import path from 'node:path';

import { expect, it } from 'vitest';

import { assertRegistered, CASES } from './helpers/registry';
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
  if (process.env.L2_REQUIRE_BASELINE === '1') {
    expect(
      hasPlatformBaseline(),
      `no baseline recorded for ${platformDir()}; run \`npm run -w insomnia test:l2\` with CI unset and commit __snapshots__/`,
    ).toBe(true);
  }
});

it.skipIf(skip)('has no orphan snapshots', () => {
  const orphans = listCaseIds().filter(caseId => !CASES.includes(caseId));

  expect(orphans, `snapshot files without a registered case: ${orphans.join(', ')}`).toEqual([]);
});

it.skipIf(skip || !hasPlatformBaseline())('has a snapshot for every registered case', () => {
  const recorded = listCaseIds();
  const missing = CASES.filter(caseId => !recorded.includes(caseId));

  expect(missing, `registered cases without a snapshot: ${missing.join(', ')}`).toEqual([]);
});
