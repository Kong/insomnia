import { mkdtempSync, rmSync } from 'node:fs';
import http from 'node:http';
import { tmpdir } from 'node:os';
import path from 'node:path';

import { describe, expect, it } from 'vitest';

import { assertRegistered, isPlatformSkipped } from '../helpers/registry';
import { send } from '../helpers/request';
import { buildMeta } from '../helpers/runtime';
import { expectSnapshot, shouldSkip, snapshotPath, stableStringify } from '../helpers/snapshot';

// A request through a unix domain socket. Windows has no AF_UNIX file sockets (Node creates a named
// pipe instead), so the case is skipped there through the shared platform list rather than here.
const skip = shouldSkip();

describe('l2 socket cases', () => {
  it.skipIf(skip || isPlatformSkipped('socket/unix'))('socket/unix', async () => {
    // A build without unix-socket support cannot run this case at all; failing loudly beats a skip that
    // would leave the snapshot missing.
    expect(buildMeta().features).toContain('UnixSockets');

    const dir = mkdtempSync(path.join(tmpdir(), 'l2-s-'));
    const socketPath = path.join(dir, 's.sock');
    const seen: { method?: string; path?: string; host?: string }[] = [];

    const server = http.createServer((req, res) => {
      seen.push({ method: req.method, path: req.url, host: req.headers.host });
      res.writeHead(200, { 'content-length': '2', 'connection': 'close' });
      res.end('ok');
    });

    try {
      await new Promise<void>((resolve, reject) => {
        server.once('error', reject);
        server.listen(socketPath, () => {
          server.off('error', reject);
          resolve();
        });
      });

      const output = await send('http://localhost/unix', { socketPath });

      expect(output.patch.error).toBeUndefined();

      const facts = {
        case: assertRegistered('socket/unix'),
        facts: {
          client: { codes: output.headerResults.map(header => header.code), bytesContent: output.patch.bytesContent },
          server: { hits: seen.length, ...seen[0] },
        },
      };

      await expectSnapshot(stableStringify(facts), snapshotPath('socket/unix'));
    } finally {
      server.closeAllConnections();
      await new Promise<void>(resolve => server.close(() => resolve()));
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
