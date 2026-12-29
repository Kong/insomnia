import { describe, expect, it } from 'vitest';

import { buildMeta, preflight } from '../helpers/runtime';
import { expectSnapshot, metaSnapshotPath, shouldSkip, stableStringify } from '../helpers/snapshot';

// The metadata baseline is a separate file on purpose: when curl is upgraded, this is the one file
// whose diff states "the runtime moved", instead of every case file repeating the same version line.
// It is also the file whose existence marks the platform as recorded (see `shouldSkip`).
describe('l2 metadata', () => {
  it.skipIf(shouldSkip())('meta', async () => {
    preflight();

    const meta = buildMeta();

    // Recorded, but never *silently*: the snapshot is only meaningful under the app's ABI.
    expect(meta.abi).toBe('electron');

    await expectSnapshot(stableStringify(meta), metaSnapshotPath());
  });
});
