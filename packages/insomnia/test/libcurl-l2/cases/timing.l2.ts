import http from 'node:http';
import type net from 'node:net';

import { describe, expect, it } from 'vitest';

import type { CurlRequestOutput } from '~/main/network/libcurl-promise';

import { type Loopback, startLoopback } from '../helpers/loopback';
import { normalizeError, sha256 } from '../helpers/normalize';
import { assertRegistered } from '../helpers/registry';
import { send } from '../helpers/request';
import { expectSnapshot, shouldSkip, snapshotPath, stableStringify } from '../helpers/snapshot';

// Timeouts and the timeline data cap. Nothing here asserts wall-clock time: the two timeout cases only
// record *that* the transfer timed out and what the error-path patch looks like, and the cap case only
// records how the debug callback chunks a known body. The timeline itself is never snapshot — the
// timeout message embeds milliseconds and byte counts.
const skip = shouldSkip();

// 1 s rather than the 200 ms the probe used: the mid-body case depends on 22 bytes arriving before the
// deadline, and the suite runs files serially in a single fork (so a busy machine can delay a tick). No
// fact or assertion derives from the value itself.
const TIMEOUT_MS = 1000;

const PARTIAL_BODY = 'x'.repeat(22);
const POST_BODY = 'z'.repeat(2048);

const CAPPED_KB = 1;
const UNCAPPED_KB = 4;

interface StallServer {
  url: (path: string) => string;
  readonly hits: number;
  close: () => Promise<void>;
}

// Accepts the request and never finishes the response. `partial` sends a head plus a short body first, so
// the client has seen a data chunk before the deadline.
const startStall = async ({ partial }: { partial: boolean }): Promise<StallServer> => {
  const sockets = new Set<net.Socket>();
  let hits = 0;

  const server = http.createServer((req, res) => {
    hits += 1;
    // Drain the request so the server is not backpressured; nothing is answered from here on.
    req.resume();

    if (partial) {
      res.writeHead(200, { 'content-type': 'text/plain', 'content-length': '100' });
      res.flushHeaders();
      res.write(PARTIAL_BODY);
    }
  });

  server.on('connection', socket => {
    sockets.add(socket);
    socket.on('close', () => sockets.delete(socket));
    socket.on('error', () => sockets.delete(socket));
  });

  await new Promise<void>((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', () => {
      server.off('error', reject);
      resolve();
    });
  });

  const address = server.address();
  const port = typeof address === 'object' && address ? address.port : 0;

  return {
    url: (path: string) => `http://127.0.0.1:${port}${path}`,
    get hits() {
      return hits;
    },
    close: async () => {
      // The response is deliberately unfinished, so the connection would outlive the test: destroying the
      // sockets is what keeps the suite from hanging (a plain close() waits for them).
      for (const socket of sockets) {
        socket.destroy();
      }
      server.closeAllConnections();
      // `close()` only reports an error when the server is not running; passing it on keeps a half-closed
      // fixture from looking like a clean shutdown.
      await new Promise<void>((resolve, reject) => server.close(error => (error ? reject(error) : resolve())));
    },
  };
};

// The error path resolves a patch with exactly these keys; success also carries `bytesContent`, `bytesRead`
// and `url`, so the key list is a fact about how failures are reported.
const patchKeys = (output: CurlRequestOutput) => Object.keys(output.patch).sort();

// A chunk was received before the deadline. The mid-body fixture sends 22 B, so the entry reads
// `Received 22 B chunk`; the unit is part of the pattern because curl switches to KB for larger chunks.
// Only the boolean is recorded: the text carries the byte count and the timeout message carries
// milliseconds.
const sawDataChunk = (output: CurlRequestOutput) =>
  output.debugTimeline.some(entry => /^Received \d+(?:\.\d+)? (?:B|KB) chunk$/.test(entry.value));

const timeoutFacts = (output: CurlRequestOutput) => ({
  error: output.patch.error ? normalizeError(output.patch.error) : null,
  statusMessage: output.patch.statusMessage,
  patchKeys: patchKeys(output),
  codes: output.headerResults.map(header => header.code),
  versions: output.headerResults.map(header => header.version),
  sawDataChunk: sawDataChunk(output),
  // The partial body is written to a file, but the error resolve never hands the path back.
  hasResponseBodyPath: output.responseBodyPath !== undefined,
});

const HIDDEN_MARKER = /^\(\d+(?:\.\d+)? (?:B|KB) hidden\)$/u;

const dataOutFacts = (output: CurlRequestOutput) => {
  const entries = output.debugTimeline.filter(entry => entry.name === 'DataOut');
  const hiddenEntry = entries.find(entry => HIDDEN_MARKER.test(entry.value));
  const inline = entries.map(entry => entry.value).join('');
  // Nothing was logged at all: record that, rather than the digest of an empty string.
  const hasInline = entries.length > 0 && !hiddenEntry;

  return {
    dataOutEvents: entries.length,
    hidden: Boolean(hiddenEntry),
    marker: hiddenEntry?.value ?? null,
    inlineBytes: hasInline ? Buffer.byteLength(inline) : 0,
    inlineSha256: hasInline ? sha256(Buffer.from(inline)) : null,
  };
};

describe('l2 timing cases', () => {
  it.skipIf(skip)('timeout/no-response', async () => {
    const server = await startStall({ partial: false });

    try {
      const output = await send(server.url('/stall'), { settings: { timeout: TIMEOUT_MS } });

      expect(output.patch.error).toBeTruthy();
      expect(output.headerResults[0]?.code).toBe(0);
      expect(server.hits).toBe(1);

      const facts = { case: assertRegistered('timeout/no-response'), facts: timeoutFacts(output) };

      await expectSnapshot(stableStringify(facts), snapshotPath('timeout/no-response'));
    } finally {
      await server.close();
    }
  });

  it.skipIf(skip)('timeout/mid-body', async () => {
    const server = await startStall({ partial: true });

    try {
      const output = await send(server.url('/stall'), { settings: { timeout: TIMEOUT_MS } });

      expect(output.patch.error).toBeTruthy();
      expect(output.headerResults[0]?.code).toBe(0);
      expect(server.hits).toBe(1);
      // The point of this variant: data arrived, and was still discarded when the deadline hit.
      expect(sawDataChunk(output)).toBe(true);

      const facts = { case: assertRegistered('timeout/mid-body'), facts: timeoutFacts(output) };

      await expectSnapshot(stableStringify(facts), snapshotPath('timeout/mid-body'));
    } finally {
      await server.close();
    }
  });

  it.skipIf(skip)('timeline/data-out-cap', async () => {
    // Two servers, so the second request is a fresh connection: a reused one adds debug lines that carry
    // pointer addresses and would make the snapshot machine-specific. They go into `targets` so a failure
    // while starting the second one still closes the first.
    const targets: Loopback[] = [];
    const okResponse = (_req: http.IncomingMessage, res: http.ServerResponse) => {
      res.writeHead(200, { 'content-length': '2', 'connection': 'close' });
      res.end('ok');
    };

    const post = (url: string, maxTimelineDataSizeKB: number) =>
      send(url, {
        method: 'POST',
        settings: { maxTimelineDataSizeKB },
        req: {
          headers: [{ name: 'Content-Type', value: 'text/plain' }],
          body: { mimeType: 'text/plain', text: POST_BODY },
        },
      });

    try {
      const cappedTarget = await startLoopback(okResponse);
      targets.push(cappedTarget);
      const uncappedTarget = await startLoopback(okResponse);
      targets.push(uncappedTarget);

      const capped = await post(cappedTarget.url('/upload'), CAPPED_KB);
      const uncapped = await post(uncappedTarget.url('/upload'), UNCAPPED_KB);

      expect(capped.patch.error).toBeUndefined();
      expect(uncapped.patch.error).toBeUndefined();

      const facts = {
        case: assertRegistered('timeline/data-out-cap'),
        facts: {
          capped: { maxTimelineDataSizeKB: CAPPED_KB, ...dataOutFacts(capped) },
          uncapped: { maxTimelineDataSizeKB: UNCAPPED_KB, ...dataOutFacts(uncapped) },
          codes: [capped.headerResults[0]?.code, uncapped.headerResults[0]?.code],
        },
      };

      await expectSnapshot(stableStringify(facts), snapshotPath('timeline/data-out-cap'));
    } finally {
      for (const target of targets) {
        await target.close();
      }
    }
  });
});
