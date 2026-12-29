import { gunzipSync } from 'node:zlib';

import { describe, expect, it } from 'vitest';

import type { HeaderResult } from '~/main/network/libcurl-promise';

import { startLoopback } from '../helpers/loopback';
import { bodyFact, pickHeaders, tokenizePorts } from '../helpers/normalize';
import { assertRegistered } from '../helpers/registry';
import { readBody, send } from '../helpers/request';
import { shouldSkip, snapshotPath, stableStringify } from '../helpers/snapshot';

// The three cases below are the visible part of PR-2: negotiation, parsing, and the decompression
// error branch. They are plain loopback traffic — no TLS, no proxy, no external host — so a failure
// always means curl (or the code around it) changed, never the network.
//
// Facts go into the snapshot; the "must be 200" style assertions stay in code. A snapshot is meant
// to show *what changed*, not to be the only thing checking it.
const skip = shouldSkip();

// Compressed bodies are embedded instead of produced with `gzipSync` at run time: the exact bytes
// depend on the zlib build (and change on a Node upgrade), which would churn these snapshots for a
// reason that has nothing to do with curl.
const GZIP_JSON_BASE64 = 'H4sIAAAAAAAAE6tWys9WsiopKk3VUSpIrMzJT0xRslKqGAWjYBSMgiEClGoBngZLU8gEAAA=';
const GZIP_RETRY_BASE64 = 'H4sIAAAAAAAAE6tWys9WsiopKk3VUSpIrMzJT0xRslKqHAWDCijVAgAph3/kqAEAAA==';

const headerFacts = (headerResults: HeaderResult[]) =>
  headerResults.map(header => ({
    version: header.version,
    code: header.code,
    reason: header.reason,
    // Name list only: wire order is not a contract, and volatile names are dropped by the helper.
    headerNames: pickHeaders(header.headers, ['content-type', 'content-encoding', 'content-length']),
  }));

const hasHiddenMarker = (timeline: { value: string }[]) => timeline.some(entry => /hidden\)$/.test(entry.value));

// Consecutive duplicates carry no information and *do* vary: libcurl emits one debug entry per chunk
// it happens to read, so `DataIn` appears once per TCP segment. Collapsing runs keeps the shape
// ("headers, then data, then text") as a contract without making the snapshot depend on segmentation.
const timelineNames = (timeline: { name: string }[]) =>
  timeline.map(entry => entry.name).filter((name, index, all) => name !== all[index - 1]);

describe('l2 core cases', () => {
  it.skipIf(skip)('core/get-echo', async () => {
    const payload = JSON.stringify({ ok: true, from: 'loopback' });
    const seen: { method?: string; path?: string }[] = [];

    const server = await startLoopback((req, res) => {
      seen.push({ method: req.method, path: req.url });
      res.writeHead(200, {
        'content-type': 'application/json',
        'content-length': String(Buffer.byteLength(payload)),
      });
      res.end(payload);
    });

    try {
      const output = await send(server.url('/echo'));
      const body = await readBody(output);

      // Code assertions: the shape of a successful plain GET.
      expect(output.patch.error).toBeUndefined();
      expect(output.headerResults[0]?.code).toBe(200);
      expect(body.toString('utf8')).toBe(payload);
      expect(server.hits).toBe(1);

      const facts = {
        case: assertRegistered('core/get-echo'),
        facts: {
          request: { method: 'GET', url: tokenizePorts(server.url('/echo')) },
          server: { hits: server.hits, method: seen[0]?.method, path: seen[0]?.path },
          response: {
            headerResults: headerFacts(output.headerResults),
            bytesContent: output.patch.bytesContent,
            bytesRead: output.patch.bytesRead,
            effectiveUrl: tokenizePorts(output.patch.url ?? ''),
            body: bodyFact(body),
          },
          timeline: {
            names: timelineNames(output.debugTimeline),
            hasHiddenMarker: hasHiddenMarker(output.debugTimeline),
          },
        },
      };

      await expect(stableStringify(facts)).toMatchFileSnapshot(snapshotPath('core/get-echo'));
    } finally {
      await server.close();
    }
  });

  it.skipIf(skip)('encoding/gzip', async () => {
    const payload = JSON.stringify({ ok: true, payload: 'x'.repeat(1200) });
    const compressed = Buffer.from(GZIP_JSON_BASE64, 'base64');
    const seen: { acceptEncoding: string | null }[] = [];

    const server = await startLoopback((req, res) => {
      seen.push({ acceptEncoding: (req.headers['accept-encoding'] as string | undefined) ?? null });
      res.writeHead(200, {
        'content-type': 'application/json',
        'content-encoding': 'gzip',
        'content-length': String(compressed.byteLength),
      });
      res.end(compressed);
    });

    try {
      const output = await send(server.url('/gzip'));
      const body = await readBody(output);

      expect(output.patch.error).toBeUndefined();
      // The body the caller sees is the decompressed one; `bytesRead` stays the downloaded size.
      expect(body.toString('utf8')).toBe(payload);

      const facts = {
        case: assertRegistered('encoding/gzip'),
        facts: {
          request: { method: 'GET', url: tokenizePorts(server.url('/gzip')) },
          server: {
            hits: server.hits,
            // `null` is the product's deliberate behaviour, not a gap in the harness:
            // `parseHeaderStrings` appends an empty `Accept-Encoding` header to stop curl from
            // advertising its defaults, while CURLOPT_ACCEPT_ENCODING still enables decoding. The
            // fact stays here so a future change to that suppression shows up as a diff.
            acceptEncoding: seen[0]?.acceptEncoding,
          },
          response: {
            headerResults: headerFacts(output.headerResults),
            bytesContent: output.patch.bytesContent,
            bytesRead: output.patch.bytesRead,
            bytesReadLessThanContent: Number(output.patch.bytesRead) < Number(output.patch.bytesContent),
            body: bodyFact(body),
          },
          timeline: {
            names: timelineNames(output.debugTimeline),
            hasHiddenMarker: hasHiddenMarker(output.debugTimeline),
          },
        },
      };

      await expect(stableStringify(facts)).toMatchFileSnapshot(snapshotPath('encoding/gzip'));
    } finally {
      await server.close();
    }
  });

  it.skipIf(skip)('error/unknown-encoding-retry', async () => {
    const payload = JSON.stringify({ ok: true, payload: 'y'.repeat(400) });
    const compressed = Buffer.from(GZIP_RETRY_BASE64, 'base64');

    // The embedded fixture must still decode to the payload the assertions describe; otherwise the
    // case would keep passing while testing a different body.
    expect(gunzipSync(compressed).toString('utf8')).toBe(payload);
    const seen: { acceptEncoding: string | null }[] = [];

    // Always answers with an encoding libcurl cannot decode. The first attempt must fail with
    // CURLE_BAD_CONTENT_ENCODING; `curlRequest` then retries once with `noDecompress`.
    const server = await startLoopback((req, res) => {
      seen.push({ acceptEncoding: (req.headers['accept-encoding'] as string | undefined) ?? null });
      res.writeHead(200, {
        'content-type': 'application/json',
        'content-encoding': 'snappy',
        'content-length': String(compressed.byteLength),
      });
      res.end(compressed);
    });

    try {
      const output = await send(server.url('/snappy'));
      const body = await readBody(output);

      // The retry succeeded: no error surfaced, and the bytes are the undecoded payload.
      expect(output.patch.error).toBeUndefined();
      expect(server.hits).toBe(2);
      expect(seen[1]?.acceptEncoding ?? null).toBe(null);
      expect(body.equals(compressed)).toBe(true);

      const facts = {
        case: assertRegistered('error/unknown-encoding-retry'),
        facts: {
          request: { method: 'GET', url: tokenizePorts(server.url('/snappy')) },
          server: {
            hits: server.hits,
            // One entry per attempt: the retry sets ACCEPT_ENCODING to null, so neither request
            // advertises an encoding (see the gzip case for why the first one is already null).
            acceptEncodings: seen.map(entry => entry.acceptEncoding),
          },
          response: {
            headerResults: headerFacts(output.headerResults),
            bytesContent: output.patch.bytesContent,
            bytesRead: output.patch.bytesRead,
            body: bodyFact(body),
          },
          timeline: {
            names: timelineNames(output.debugTimeline),
            hasHiddenMarker: hasHiddenMarker(output.debugTimeline),
          },
        },
      };

      await expect(stableStringify(facts)).toMatchFileSnapshot(snapshotPath('error/unknown-encoding-retry'));
    } finally {
      await server.close();
    }
  });
});
