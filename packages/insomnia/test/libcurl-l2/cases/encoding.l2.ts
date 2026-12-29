import { describe, expect, it } from 'vitest';

import { startLoopback } from '../helpers/loopback';
import { sha256 } from '../helpers/normalize';
import { assertRegistered } from '../helpers/registry';
import { readBody, send } from '../helpers/request';
import { buildMeta } from '../helpers/runtime';
import { expectSnapshot, shouldSkip, snapshotPath, stableStringify } from '../helpers/snapshot';

// Decompression paths: one zlib codec, one brotli codec, and a chain that must be decoded in reverse
// declaration order. The compressed bytes are embedded for the same reason as in `core.l2.ts`: the
// output of a zlib/brotli build changes with Node, which would churn the snapshot for a reason that
// has nothing to do with curl.
const skip = shouldSkip();

const PAYLOAD = JSON.stringify({ ok: true, payload: 'z'.repeat(600) });

const ENCODINGS = [
  {
    id: 'encoding/deflate',
    encoding: 'deflate',
    base64: 'eJyrVsrPVrIqKSpN1VEqSKzMyU9MUbJSqhoFo4AGQKkWAHCCJeg=',
    needsBrotli: false,
  },
  {
    id: 'encoding/br',
    encoding: 'br',
    base64: 'G28C+B0JdgyxBnr4BE4psraXb3B6rROW1wc24IA14DDRifgWwIFGNjITFq2s8AhWAw==',
    needsBrotli: true,
  },
  {
    id: 'encoding/chain',
    encoding: 'gzip, br',
    base64: 'ixiAH4sIAAAAAAAAE6tWys9WsiopKk3VUSpIrMzJT0xRslKqGgWjgAZAqRYAwf8hFXACAAAD',
    needsBrotli: true,
  },
] as const;

describe.skipIf(skip)('l2 encoding cases', () => {
  it.each(ENCODINGS)('$id', async ({ id, encoding, base64, needsBrotli }) => {
    const compressed = Buffer.from(base64, 'base64');
    const seen: { acceptEncoding: string | null }[] = [];

    const server = await startLoopback((req, res) => {
      seen.push({ acceptEncoding: (req.headers['accept-encoding'] as string | undefined) ?? null });
      res.writeHead(200, {
        'content-type': 'application/json',
        'content-encoding': encoding,
        'content-length': String(compressed.byteLength),
        'connection': 'close',
      });
      res.end(compressed);
    });

    try {
      if (needsBrotli) {
        // A build without brotli would make this case meaningless; failing loudly beats skipping, which
        // would leave the snapshot missing and turn the manifest red with a less useful message.
        expect(buildMeta().features).toContain('brotli');
      }

      const output = await send(server.url(`/${id.split('/')[1]}`));
      const body = await readBody(output);

      expect(output.patch.error).toBeUndefined();
      expect(body.toString('utf8')).toBe(PAYLOAD);

      const facts = {
        case: assertRegistered(id),
        facts: {
          // Insomnia suppresses the advertisement but still asks curl to decode (see ACCEPT_ENCODING).
          serverAcceptEncoding: seen[0]?.acceptEncoding ?? null,
          bytesContent: output.patch.bytesContent,
          bytesRead: output.patch.bytesRead,
          bytesReadLessThanContent: Number(output.patch.bytesRead) < Number(output.patch.bytesContent),
          bodySha256: sha256(body),
        },
      };

      await expectSnapshot(stableStringify(facts), snapshotPath(id));
    } finally {
      await server.close();
    }
  });

  it.skipIf(skip)('encoding/br-truncated', async () => {
    const compressed = Buffer.from('G28C+B0JdgyxBnr4BE4psraXb3B6rROW1wc24IA14DDRifgWwIFG', 'base64');

    const server = await startLoopback((_req, res) => {
      res.writeHead(200, {
        'content-type': 'application/json',
        'content-encoding': 'br',
        'content-length': String(compressed.byteLength),
        'connection': 'close',
      });
      res.end(compressed);
    });

    try {
      expect(buildMeta().features).toContain('brotli');

      const output = await send(server.url('/encoding/br-truncated'));
      const body = await readBody(output);

      const facts = {
        case: assertRegistered('encoding/br-truncated'),
        facts: {
          bytesContent: output.patch.bytesContent,
          bytesRead: output.patch.bytesRead,
          error: output.patch.error ?? null,
          statusMessage: output.patch.statusMessage ?? null,
          bodySha256: sha256(body),
        },
      };

      await expectSnapshot(stableStringify(facts), snapshotPath('encoding/br-truncated'));
    } finally {
      await server.close();
    }
  });
});
