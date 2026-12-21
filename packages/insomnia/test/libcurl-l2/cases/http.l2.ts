import { readFileSync } from 'node:fs';
import type http from 'node:http';
import { fileURLToPath } from 'node:url';

import { describe, expect, it } from 'vitest';

import type { HeaderResult } from '~/main/network/libcurl-promise';

import { type Loopback, startLoopback } from '../helpers/loopback';
import { pickHeaders, sha256, tokenizePorts } from '../helpers/normalize';
import { assertRegistered } from '../helpers/registry';
import { readBody, type RequestOverrides, send } from '../helpers/request';
import { expectSnapshot, shouldSkip, snapshotPath, stableStringify } from '../helpers/snapshot';

// Request shaping: methods, bodies, multipart, uploads, redirects, path handling, headers and cookies.
// Everything is plain HTTP against loopback, and every response carries `connection: close` so no case
// depends on keep-alive or on curl's connection-reuse debug lines.
const skip = shouldSkip();

const FIXTURES_DIR = fileURLToPath(new URL('../fixtures', import.meta.url));
const UPLOAD = readFileSync(fileURLToPath(new URL('../fixtures/upload.txt', import.meta.url)));
const OK_BODY = JSON.stringify({ ok: true });

// Consecutive debug entries repeat per TCP segment; collapsing runs keeps the shape, not the framing.
const timelineNames = (timeline: { name: string }[]) =>
  timeline.map(entry => entry.name).filter((name, index, all) => name !== all[index - 1]);

// The user agent carries the app version (package.json), which changes on every release; the fact is
// "Insomnia's UA", not the number.
const uaFact = (userAgent: string | undefined) =>
  userAgent && /^insomnia\/\d+\.\d+\.\d+/.test(userAgent) ? 'insomnia/<version>' : (userAgent ?? null);

// Code-point comparison, not `localeCompare`: the sort must not depend on ICU/locale data.
const compareCodePoints = (first: string, second: string) => (first < second ? -1 : first > second ? 1 : 0);

// Duplicate request headers are only visible in `rawHeaders` (Node merges `req.headers` into "a, b"),
// so this walks the flat pairs. The original name casing is kept because header casing fidelity is a
// wire fact; only the sort key is lowercased, so the recorded order is stable.
const headerPairs = (raw: string[], keep: string[]) => {
  const pairs: [string, string | null][] = [];

  for (let index = 0; index < raw.length; index += 2) {
    const name = raw[index];
    const lowerName = name.toLowerCase();

    if (keep.includes(lowerName)) {
      // The user agent embeds the app version, so it is masked here as well as in the `userAgent` fact.
      pairs.push([name, lowerName === 'user-agent' ? uaFact(raw[index + 1]) : raw[index + 1]]);
    }
  }

  return pairs.sort(
    ([firstA, secondA], [firstB, secondB]) =>
      compareCodePoints(firstA.toLowerCase(), firstB.toLowerCase()) || compareCodePoints(secondA ?? '', secondB ?? ''),
  );
};

const headerResultFacts = (headerResults: HeaderResult[]) =>
  headerResults.map(header => ({
    version: header.version,
    code: header.code,
    reason: header.reason,
    headerNames: pickHeaders(header.headers, ['content-type', 'content-encoding', 'content-length']),
  }));

// Hands the exact bytes the server received to `onEnd`, rather than trusting the client side.
const collectBody = (req: http.IncomingMessage, onEnd: (body: Buffer) => void) => {
  const chunks: Buffer[] = [];
  req.on('data', chunk => chunks.push(chunk as Buffer));
  req.on('end', () => onEnd(Buffer.concat(chunks)));
};

describe('l2 http cases', () => {
  it.skipIf(skip)('http/methods', async () => {
    const seen: { method?: string; path?: string; contentLength: string | null; bodyBytes: number }[] = [];

    const server = await startLoopback((req, res) => {
      collectBody(req, body => {
        seen.push({
          method: req.method,
          path: req.url,
          // GET/HEAD have no content-length header; `null` keeps the key present in the snapshot.
          contentLength: req.headers['content-length'] ?? null,
          bodyBytes: body.byteLength,
        });
        res.writeHead(200, {
          'content-type': 'application/json',
          'content-length': String(Buffer.byteLength(OK_BODY)),
          'connection': 'close',
        });
        res.end(OK_BODY);
      });
    });

    try {
      const requests: { path: string; method: string; req?: RequestOverrides }[] = [
        { path: '/m', method: 'GET' },
        { path: '/m', method: 'HEAD' },
        { path: '/m', method: 'POST' },
        { path: '/m', method: 'PATCH', req: { body: { mimeType: 'text/plain', text: 'patch-body' } } },
        { path: '/m', method: 'QUERY' },
      ];

      const results = [];

      for (const entry of requests) {
        const output = await send(server.url(entry.path), { method: entry.method, req: entry.req });

        expect(output.patch.error).toBeUndefined();
        results.push({
          ...seen[seen.length - 1],
          headers: headerResultFacts(output.headerResults),
          bytesContent: output.patch.bytesContent,
          bytesRead: output.patch.bytesRead,
        });
      }

      expect(seen.map(entry => entry.method)).toEqual(['GET', 'HEAD', 'POST', 'PATCH', 'QUERY']);
      // HEAD asks for headers only: curl reports zero body bytes even though the response has a body.
      expect(results[1]?.bytesContent).toBe(0);

      const facts = { case: assertRegistered('http/methods'), facts: { requests: results } };

      await expectSnapshot(stableStringify(facts), snapshotPath('http/methods'));
    } finally {
      await server.close();
    }
  });

  it.skipIf(skip)('http/body-forms', async () => {
    const seen: { method?: string; contentType?: string; contentLength?: string; body: Buffer }[] = [];

    const server = await startLoopback((req, res) => {
      collectBody(req, body => {
        seen.push({
          method: req.method,
          contentType: req.headers['content-type'],
          contentLength: req.headers['content-length'],
          body,
        });
        res.writeHead(200, { 'content-length': '0', 'connection': 'close' });
        res.end();
      });
    });

    try {
      await send(server.url('/b'), {
        method: 'POST',
        req: {
          headers: [{ name: 'Content-Type', value: 'text/plain' }],
          body: { mimeType: 'text/plain', text: 'raw-body' },
        },
      });
      await send(server.url('/b'), {
        method: 'POST',
        req: {
          headers: [{ name: 'Content-Type', value: 'application/x-www-form-urlencoded' }],
          body: { mimeType: 'application/x-www-form-urlencoded', params: [{ name: 'b', value: 'x+y&z' }] },
        },
      });

      expect(seen[0]?.body.toString()).toBe('raw-body');
      // Percent-encoded on the wire (`+` and `&` are escaped), so assert by decoding it back.
      expect(new URLSearchParams(seen[1]?.body.toString()).get('b')).toBe('x+y&z');

      const facts = {
        case: assertRegistered('http/body-forms'),
        facts: {
          requests: seen.map(entry => ({
            serverMethod: entry.method,
            contentType: entry.contentType,
            contentLength: entry.contentLength,
            bodyBytes: entry.body.byteLength,
            bodySha256: sha256(entry.body),
          })),
        },
      };

      await expectSnapshot(stableStringify(facts), snapshotPath('http/body-forms'));
    } finally {
      await server.close();
    }
  });

  it.skipIf(skip)('http/multipart', async () => {
    const seen: { contentType?: string; contentLength?: string; expect: string | null; body: Buffer }[] = [];

    const server = await startLoopback((req, res) => {
      collectBody(req, body => {
        seen.push({
          contentType: req.headers['content-type'],
          contentLength: req.headers['content-length'],
          expect: req.headers.expect ?? null,
          body,
        });
        res.writeHead(200, { 'content-length': '0', 'connection': 'close' });
        res.end();
      });
    });

    try {
      await send(server.url('/multi'), {
        method: 'POST',
        settings: { dataFolders: [FIXTURES_DIR] },
        req: {
          body: {
            mimeType: 'multipart/form-data',
            params: [
              { name: 'text', value: 'hello' },
              { name: 'file', value: '', type: 'file', fileName: `${FIXTURES_DIR}/upload.txt` },
            ],
          },
        },
      });

      const entry = seen[0];
      expect(entry?.contentType).toMatch(/^multipart\/form-data; boundary=/u);
      expect(entry?.body.includes(UPLOAD)).toBe(true);

      const facts = {
        case: assertRegistered('http/multipart'),
        facts: {
          contentTypeHasBoundary: Boolean(entry?.contentType?.includes('boundary=')),
          contentLength: entry?.contentLength,
          bodyBytes: entry?.body.byteLength,
          bodySha256: sha256(entry?.body ?? Buffer.alloc(0)),
          containsFileBytes: Boolean(entry?.body.includes(UPLOAD)),
          // `parseHeaderStrings` suppresses `Expect` whenever a body or a file is present; recorded as
          // observed so a curl that starts sending 100-continue again shows up here.
          expect: entry?.expect ?? null,
        },
      };

      await expectSnapshot(stableStringify(facts), snapshotPath('http/multipart'));
    } finally {
      await server.close();
    }
  });

  it.skipIf(skip)('http/file-upload', async () => {
    const seen: {
      method?: string;
      contentType?: string;
      contentLength?: string;
      expect: string | null;
      body: Buffer;
    }[] = [];

    const server = await startLoopback((req, res) => {
      collectBody(req, body => {
        seen.push({
          method: req.method,
          contentType: req.headers['content-type'],
          contentLength: req.headers['content-length'],
          expect: req.headers.expect ?? null,
          body,
        });
        res.writeHead(200, { 'content-length': '0', 'connection': 'close' });
        res.end();
      });
    });

    try {
      await send(server.url('/upload'), {
        method: 'PUT',
        settings: { dataFolders: [FIXTURES_DIR] },
        req: { body: { fileName: `${FIXTURES_DIR}/upload.txt` } },
      });

      const entry = seen[0];
      expect(entry?.method).toBe('PUT');
      expect(entry?.body.equals(UPLOAD)).toBe(true);

      const facts = {
        case: assertRegistered('http/file-upload'),
        facts: {
          serverMethod: entry?.method,
          // A file upload is the one body type sent without a content type (see parseHeaderStrings).
          contentType: entry?.contentType ?? null,
          contentLength: entry?.contentLength,
          bodyBytes: entry?.body.byteLength,
          bodySha256: sha256(entry?.body ?? Buffer.alloc(0)),
          expect: entry?.expect ?? null,
        },
      };

      await expectSnapshot(stableStringify(facts), snapshotPath('http/file-upload'));
    } finally {
      await server.close();
    }
  });

  it.skipIf(skip)('http/redirect-chain', async () => {
    const seen: { method?: string; bodyBytes: number }[] = [];

    const server = await startLoopback((req, res) => {
      collectBody(req, body => {
        seen.push({ method: req.method, bodyBytes: body.byteLength });

        if (req.url === '/start') {
          res.writeHead(302, { location: '/hop', connection: 'close' });
          res.end();
          return;
        }

        if (req.url === '/hop') {
          res.writeHead(302, { location: '/final', connection: 'close' });
          res.end();
          return;
        }

        res.writeHead(200, { 'content-length': String(Buffer.byteLength(OK_BODY)), 'connection': 'close' });
        res.end(OK_BODY);
      });
    });

    try {
      const output = await send(server.url('/start'), {
        method: 'POST',
        settings: { followRedirects: true },
        req: { body: { mimeType: 'text/plain', text: 'x' } },
      });

      expect(output.patch.error).toBeUndefined();
      expect(output.headerResults.map(header => header.code)).toEqual([302, 302, 200]);

      const facts = {
        case: assertRegistered('http/redirect-chain'),
        facts: {
          codes: output.headerResults.map(header => header.code),
          // A 302 turns the POST into a GET: documented curl behaviour, not an Insomnia choice.
          serverMethods: seen.map(entry => entry.method),
          serverBodyBytes: seen.map(entry => entry.bodyBytes),
          effectiveUrl: tokenizePorts(output.patch.url ?? ''),
          hits: server.hits,
          timeline: { names: timelineNames(output.debugTimeline) },
        },
      };

      await expectSnapshot(stableStringify(facts), snapshotPath('http/redirect-chain'));
    } finally {
      await server.close();
    }
  });

  it.skipIf(skip)('http/redirect-cross-origin', async () => {
    const altSeen: { method?: string; authorization?: string; trace?: string }[] = [];

    const alt = await startLoopback((req, res) => {
      const authorization = req.headers.authorization;

      altSeen.push({
        method: req.method,
        authorization,
        trace: req.headers['x-trace'] as string | undefined,
      });
      res.writeHead(200, { 'content-length': String(Buffer.byteLength(OK_BODY)), 'connection': 'close' });
      res.end(OK_BODY);
    });

    let origin: Loopback | undefined;

    try {
      origin = await startLoopback((req, res) => {
        collectBody(req, () => {
          res.writeHead(302, { location: alt.url('/final'), connection: 'close' });
          res.end();
        });
      });

      const output = await send(origin.url('/start'), {
        method: 'POST',
        settings: { followRedirects: true },
        req: {
          headers: [
            { name: 'Authorization', value: 'Bearer l2-token' },
            { name: 'X-Trace', value: 'keep' },
          ],
          body: { mimeType: 'text/plain', text: 'x' },
        },
      });

      expect(output.patch.error).toBeUndefined();
      expect(altSeen).toHaveLength(1);

      const facts = {
        case: assertRegistered('http/redirect-cross-origin'),
        facts: {
          codes: output.headerResults.map(header => header.code),
          altHits: alt.hits,
          altMethod: altSeen[0]?.method,
          altCustomHeader: altSeen[0]?.trace ?? null,
          // Recorded as observed: whether curl keeps credentials across origins is curl's call.
          altAuthorization: altSeen[0]?.authorization ?? null,
          effectiveUrl: tokenizePorts(output.patch.url ?? '', '{port:alt}'),
        },
      };

      await expectSnapshot(stableStringify(facts), snapshotPath('http/redirect-cross-origin'));
    } finally {
      // Reverse start order, and both inside one handler: if the origin server fails to start, `alt`
      // must still be closed.
      await origin?.close();
      await alt.close();
    }
  });

  it.skipIf(skip)('http/path-as-is', async () => {
    const seen: string[] = [];

    const server = await startLoopback((req, res) => {
      seen.push(req.url ?? '');
      res.writeHead(200, { 'content-length': '0', 'connection': 'close' });
      res.end();
    });

    try {
      const rawPath = '/a/../b//c/./d';
      await send(server.url(rawPath), { req: { settingRebuildPath: true } });
      await send(server.url(rawPath), { req: { settingRebuildPath: false } });

      expect(seen).toHaveLength(2);
      expect(seen[0]).not.toBe(seen[1]);

      const facts = {
        case: assertRegistered('http/path-as-is'),
        facts: { serverPaths: seen },
      };

      await expectSnapshot(stableStringify(facts), snapshotPath('http/path-as-is'));
    } finally {
      await server.close();
    }
  });

  it.skipIf(skip)('http/request-headers', async () => {
    const seen: { userAgent?: string; accept?: string; contentType?: string; pairs: [string, string | null][] }[] = [];

    const server = await startLoopback((req, res) => {
      seen.push({
        userAgent: req.headers['user-agent'],
        accept: req.headers.accept,
        contentType: req.headers['content-type'],
        pairs: headerPairs(req.rawHeaders, ['accept', 'x-mixed-case', 'x-dup', 'user-agent']),
      });
      res.writeHead(200, { 'content-length': '0', 'connection': 'close' });
      res.end();
    });

    try {
      // `suppressUserAgent` defaults to `true`, so only case 1 opts into the default UA.
      // 1: default user agent (masked; it carries the app version).
      await send(server.url('/h'), { req: { suppressUserAgent: false } });
      // 2: custom casing plus a duplicated header; the default (suppressed) UA must not appear.
      await send(server.url('/h'), {
        req: {
          headers: [
            { name: 'X-Mixed-Case', value: 'A' },
            { name: 'x-dup', value: 'a' },
            { name: 'x-dup', value: 'b' },
          ],
        },
      });
      // 3: suppressed explicitly, same as the default case 2: curl omits the header instead of sending
      // it empty.
      await send(server.url('/h'), { req: { suppressUserAgent: true } });

      expect(seen[0]?.userAgent).toMatch(/^insomnia\//u);
      expect(seen[2]?.userAgent).toBeUndefined();

      const facts = {
        case: assertRegistered('http/request-headers'),
        facts: {
          requests: seen.map(entry => ({
            userAgent: uaFact(entry.userAgent),
            accept: entry.accept ?? null,
            hasContentType: Boolean(entry.contentType),
            pairs: entry.pairs,
          })),
        },
      };

      await expectSnapshot(stableStringify(facts), snapshotPath('http/request-headers'));
    } finally {
      await server.close();
    }
  });

  it.skipIf(skip)('http/cookies', async () => {
    const seen: { cookie?: string }[] = [];

    const server = await startLoopback((req, res) => {
      seen.push({ cookie: req.headers.cookie });
      res.writeHead(200, { 'content-length': '0', 'connection': 'close' });
      res.end();
    });

    try {
      const output = await send(server.url('/c'), {
        req: {
          settingSendCookies: true,
          cookies: [{ name: 'c1', value: 'v1' }],
          cookieJar: {
            cookies: [
              {
                key: 'jar',
                value: 'v2',
                domain: '127.0.0.1',
                hostOnly: true,
                path: '/',
                secure: false,
                httpOnly: false,
                // Fixed so the COOKIELIST line (which embeds it) cannot drift between runs.
                expires: '2096-01-01T00:00:00.000Z',
              },
            ],
          },
        },
      });

      expect(output.patch.error).toBeUndefined();

      // curl reorders the jar and the per-request cookies, so the fact is the sorted set.
      const cookieHeaderSorted = (seen[0]?.cookie ?? '')
        .split(';')
        .map(part => part.trim())
        .filter(Boolean)
        .sort();

      expect(cookieHeaderSorted).toContain('c1=v1');

      const facts = {
        case: assertRegistered('http/cookies'),
        facts: { cookieHeaderSorted, hits: server.hits },
      };

      await expectSnapshot(stableStringify(facts), snapshotPath('http/cookies'));
    } finally {
      await server.close();
    }
  });

  it.skipIf(skip)('http/response-headers', async () => {
    const server = await startLoopback((req, res) => {
      if (req.url === '/dup') {
        res.setHeader('x-dup', ['one', 'two']);
        res.writeHead(200, { 'content-length': '0', 'connection': 'close' });
        res.end();
        return;
      }

      // No content-length: Node falls back to chunked transfer encoding.
      res.writeHead(200, { connection: 'close' });
      res.write('chunk-one|');
      res.end('chunk-two');
    });

    try {
      const dup = await send(server.url('/dup'));
      const chunked = await send(server.url('/chunked'));

      const dupHeaders = dup.headerResults[0]?.headers ?? [];
      const duplicates = dupHeaders.filter(header => header.name.toLowerCase() === 'x-dup');
      expect(duplicates).toHaveLength(2);

      const chunkedBody = await readBody(chunked);
      expect(chunkedBody.byteLength).toBeGreaterThan(0);

      const facts = {
        case: assertRegistered('http/response-headers'),
        facts: {
          dupPairs: duplicates.map(header => [header.name.toLowerCase(), header.value]),
          dupHeaderNames: pickHeaders(dupHeaders, ['content-length', 'content-type', 'x-dup']),
          dupCode: dup.headerResults[0]?.code,
          chunkedHeaderNames: pickHeaders(chunked.headerResults[0]?.headers ?? [], [
            'content-length',
            'transfer-encoding',
          ]),
          chunkedCode: chunked.headerResults[0]?.code,
          // SIZE_DOWNLOAD excludes chunk framing, so both counters see the decoded body.
          chunkedBytesContent: chunked.patch.bytesContent,
          chunkedBytesRead: chunked.patch.bytesRead,
        },
      };

      await expectSnapshot(stableStringify(facts), snapshotPath('http/response-headers'));
    } finally {
      await server.close();
    }
  });
});
