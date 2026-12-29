import { describe, expect, it } from 'vitest';

import type { CurlRequestOutput } from '~/main/network/libcurl-promise';

import { testPki } from '../helpers/certs';
import { startLoopback } from '../helpers/loopback';
import { normalizeError } from '../helpers/normalize';
import { assertRegistered } from '../helpers/registry';
import { send } from '../helpers/request';
import { expectSnapshot, shouldSkip, snapshotPath, stableStringify } from '../helpers/snapshot';
import { startH2, startTls } from '../helpers/tls-server';

// HTTP version selection. Two things are checked for every case: the log line Insomnia itself writes
// (`httpVersionLog`, a literal in `getHttpVersion`) and what the server actually saw (Node's
// `req.httpVersion` / `alpnProtocol`). The response-side `version` comes from curl's raw header block.
//
// No timeline: for TLS it contains backend-specific handshake text (cipher names, CA bundle paths).
const skip = shouldSkip();

// Generated per run (see helpers/certs.ts); the facts below never contain certificate bytes.
const pki = testPki();

// The line `createConfiguredCurlInstance` pushes for the requested version, e.g. "Using HTTP 1.0" or
// "Using default HTTP version". It is Insomnia's own string, so it is safe to record.
const httpVersionLog = (output: CurlRequestOutput) =>
  output.debugTimeline.map(entry => entry.value).find(value => /^Using (default )?HTTP/.test(value)) ?? null;

// Shared by the cases that expect a successful transfer, so `error` is always null.
const clientFacts = (output: CurlRequestOutput) => ({
  codes: output.headerResults.map(header => header.code),
  versions: output.headerResults.map(header => header.version),
  error: null,
});

describe('l2 version cases', () => {
  it.skipIf(skip)('version/http-1-0', async () => {
    const seen: { httpVersion?: string; method?: string }[] = [];

    const server = await startLoopback((req, res) => {
      seen.push({ httpVersion: req.httpVersion, method: req.method });
      res.writeHead(200, { 'content-length': '2', 'connection': 'close' });
      res.end('ok');
    });

    try {
      const output = await send(server.url('/h1'), { settings: { preferredHttpVersion: 'V1_0' } });

      expect(output.patch.error).toBeUndefined();
      expect(seen[0]?.httpVersion).toBe('1.0');

      const facts = {
        case: assertRegistered('version/http-1-0'),
        facts: {
          httpVersionLog: httpVersionLog(output),
          server: { httpVersion: seen[0]?.httpVersion, method: seen[0]?.method },
          client: clientFacts(output),
        },
      };

      await expectSnapshot(stableStringify(facts), snapshotPath('version/http-1-0'));
    } finally {
      await server.close();
    }
  });

  it.skipIf(skip)('version/http-2-alpn', async () => {
    const server = await startH2({ tls: { key: pki.serverKey, cert: pki.serverCert } });

    try {
      const output = await send(server.url('/'), {
        settings: { preferredHttpVersion: 'V2_0' },
        tls: { caCertficatePath: pki.caCertPath },
      });

      expect(output.patch.error).toBeUndefined();

      const facts = {
        case: assertRegistered('version/http-2-alpn'),
        facts: {
          httpVersionLog: httpVersionLog(output),
          server: {
            alpn: server.facts.alpn,
            httpVersion: server.httpVersion,
            httpHits: server.facts.httpHits,
          },
          client: clientFacts(output),
        },
      };

      await expectSnapshot(stableStringify(facts), snapshotPath('version/http-2-alpn'));
    } finally {
      await server.close();
    }
  });

  it.skipIf(skip)('version/http-2-fallback', async () => {
    // This server does not offer h2 through ALPN. Asking for HTTP/2 must fall back to 1.1 rather than
    // fail; that "negotiate, do not force" behaviour is the point of the case.
    const server = await startTls({ key: pki.serverKey, cert: pki.serverCert });

    try {
      const output = await send(server.url('/'), {
        settings: { preferredHttpVersion: 'V2_0' },
        tls: { caCertficatePath: pki.caCertPath },
      });

      expect(output.patch.error).toBeUndefined();

      const facts = {
        case: assertRegistered('version/http-2-fallback'),
        facts: {
          httpVersionLog: httpVersionLog(output),
          server: { alpn: server.facts.alpn, tlsProtocol: server.facts.tlsProtocol },
          client: clientFacts(output),
        },
      };

      await expectSnapshot(stableStringify(facts), snapshotPath('version/http-2-fallback'));
    } finally {
      await server.close();
    }
  });

  it.skipIf(skip)('version/http-2-prior-knowledge', async () => {
    // Cleartext h2 (h2c): no ALPN, curl sends the HTTP/2 preface immediately.
    const server = await startH2();

    try {
      const output = await send(server.url('/'), { settings: { preferredHttpVersion: 'V2PriorKnowledge' } });

      expect(output.patch.error).toBeUndefined();

      const facts = {
        case: assertRegistered('version/http-2-prior-knowledge'),
        facts: {
          httpVersionLog: httpVersionLog(output),
          server: {
            httpVersion: server.httpVersion,
            httpHits: server.facts.httpHits,
          },
          client: clientFacts(output),
        },
      };

      await expectSnapshot(stableStringify(facts), snapshotPath('version/http-2-prior-knowledge'));
    } finally {
      await server.close();
    }
  });

  it.skipIf(skip)('version/http-2-prior-knowledge-mismatch', async () => {
    // A plain HTTP/1.1 server receives the h2 preface it never asked for. The error text comes from
    // curl_easy_strerror, so recording it after normalizeError makes a CURLcode change visible.
    const server = await startLoopback((_req, res) => {
      res.writeHead(200, { 'content-length': '2' });
      res.end('ok');
    });

    try {
      const output = await send(server.url('/'), { settings: { preferredHttpVersion: 'V2PriorKnowledge' } });

      expect(output.patch.error).toBeTruthy();

      const facts = {
        case: assertRegistered('version/http-2-prior-knowledge-mismatch'),
        facts: {
          httpVersionLog: httpVersionLog(output),
          client: {
            codes: output.headerResults.map(header => header.code),
            versions: output.headerResults.map(header => header.version),
            error: normalizeError(output.patch.error ?? ''),
          },
          server: { httpHits: server.hits },
        },
      };

      await expectSnapshot(stableStringify(facts), snapshotPath('version/http-2-prior-knowledge-mismatch'));
    } finally {
      await server.close();
    }
  });

  it.skipIf(skip)('version/http-3', async () => {
    // This build has no HTTP/3. A stored 'v3' setting is treated as the default version so libcurl
    // never sees CURL_HTTP_VERSION_3 (curl 8.x rejects it at setopt when HTTP/3 is not compiled
    // in). The case pins that it still succeeds and records the log line.
    const server = await startTls({ key: pki.serverKey, cert: pki.serverCert });

    try {
      const output = await send(server.url('/'), {
        settings: { preferredHttpVersion: 'v3' },
        tls: { caCertficatePath: pki.caCertPath },
      });

      expect(output.patch.error).toBeUndefined();

      const facts = {
        case: assertRegistered('version/http-3'),
        facts: {
          httpVersionLog: httpVersionLog(output),
          server: { alpn: server.facts.alpn },
          client: clientFacts(output),
        },
      };

      await expectSnapshot(stableStringify(facts), snapshotPath('version/http-3'));
    } finally {
      await server.close();
    }
  });
});
