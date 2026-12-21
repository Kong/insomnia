import { describe, expect, it } from 'vitest';

import { startLoopback } from '../helpers/loopback';
import { normalizeError } from '../helpers/normalize';
import { assertRegistered } from '../helpers/registry';
import { send } from '../helpers/request';
import { expectSnapshot, shouldSkip, snapshotPath, stableStringify } from '../helpers/snapshot';

// Two failure paths that are cheap to trigger locally and expensive to get wrong across a curl upgrade:
// the redirect limit and the maximum size of a single response header. Both facts are recorded from the
// error text, which is a libcurl constant — no version strings, no platform paths.
const skip = shouldSkip();

const timelineNames = (timeline: { name: string }[]) =>
  timeline.map(entry => entry.name).filter((name, index, all) => name !== all[index - 1]);

describe('l2 error cases', () => {
  it.skipIf(skip)('error/max-redirects', async () => {
    const server = await startLoopback((_req, res) => {
      res.writeHead(302, { location: '/loop', connection: 'close' });
      res.end();
    });

    try {
      const output = await send(server.url('/loop'), {
        settings: { maxRedirects: 1, followRedirects: true },
      });

      expect(output.patch.error).toContain('Number of redirects hit maximum amount');
      expect(output.patch.statusMessage).toBe('Error');

      const facts = {
        case: assertRegistered('error/max-redirects'),
        facts: {
          error: normalizeError(output.patch.error ?? ''),
          statusMessage: output.patch.statusMessage,
          hits: server.hits,
          // On the error path curlRequest falls back to a single synthetic header result.
          codes: output.headerResults.map(header => header.code),
          timeline: { names: timelineNames(output.debugTimeline) },
        },
      };

      await expectSnapshot(stableStringify(facts), snapshotPath('error/max-redirects'));
    } finally {
      await server.close();
    }
  });

  it.skipIf(skip)('error/oversized-response-header', async () => {
    // One 200 KB response header exceeds libcurl's per-header limit, so the transfer fails instead of
    // returning headers. The exact error is version-specific, which is why it is recorded verbatim.
    const server = await startLoopback((_req, res) => {
      res.writeHead(200, { 'x-big': 'a'.repeat(200_000), 'content-length': '0', 'connection': 'close' });
      res.end();
    });

    try {
      const output = await send(server.url('/big'));

      expect(output.patch.error).toBeTruthy();

      const facts = {
        case: assertRegistered('error/oversized-response-header'),
        facts: {
          error: normalizeError(output.patch.error ?? ''),
          statusMessage: output.patch.statusMessage,
          hits: server.hits,
          codes: output.headerResults.map(header => header.code),
        },
      };

      await expectSnapshot(stableStringify(facts), snapshotPath('error/oversized-response-header'));
    } finally {
      await server.close();
    }
  });
});
