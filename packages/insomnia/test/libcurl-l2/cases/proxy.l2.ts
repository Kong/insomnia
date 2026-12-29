import { randomBytes } from 'node:crypto';
import http from 'node:http';
import net from 'node:net';

import { describe, expect, it } from 'vitest';

import { type CurlRequestOutput, shouldBypassProxyForHost } from '~/main/network/libcurl-promise';

import { testPki } from '../helpers/certs';
import { startLoopback } from '../helpers/loopback';
import { normalizeError, tokenizePorts } from '../helpers/normalize';
import { assertRegistered } from '../helpers/registry';
import { send } from '../helpers/request';
import { expectSnapshot, shouldSkip, snapshotPath, stableStringify } from '../helpers/snapshot';
import { startTls } from '../helpers/tls-server';

// Manual proxy behaviour: the request line curl sends to a forwarding proxy, `noProxy` handling, proxy
// authentication (both plain and inside a CONNECT tunnel) and SOCKS5. The proxies below are minimal but
// faithful in the two ways that matter:
//
// - each connection serves one request head, except that a rejected request keeps the connection open:
//   curl retries it on the same socket after a 407 (a one-shot proxy makes that case hang until the
//   timeout);
// - every socket is tracked and destroyed on close, because a CONNECT tunnel is detached from the HTTP
//   server's connection pool and `closeAllConnections()` cannot reach it.
const skip = shouldSkip();

const pki = testPki();

interface ProxyRequest {
  // `other` covers a request shape this fixture cannot parse: it is recorded instead of thrown so a
  // curl that changes its proxy request format shows up as a snapshot diff, not as a crashed worker.
  kind: 'connect' | 'absolute' | 'other';
  hasProxyAuthorization: boolean;
  // CONNECT: "host:port"; absolute: the full request line and the Host header.
  target?: string;
  requestLine?: string;
  host?: string;
}

interface HttpProxy {
  url: string;
  readonly hits: number;
  readonly requests: readonly ProxyRequest[];
  close: () => Promise<void>;
}

const HOP_BY_HOP = ['proxy-authorization', 'proxy-connection', 'connection', 'keep-alive', 'te', 'trailer', 'upgrade'];

// Bare Basic token: the `Basic ` scheme is compared separately and case-insensitively (see `authorized`).
const credentials = (auth: { user: string; pass: string }) =>
  Buffer.from(`${auth.user}:${auth.pass}`).toString('base64');

// A forwarding HTTP proxy that also speaks CONNECT. `auth`, when given, requires Basic credentials and
// answers 407 without closing the connection, like a real proxy.
//
// Scope: one request head per connection (407 retries are the exception, see above), GET-like requests
// with no body, and the upstream response written back verbatim. Chunked request bodies are not forwarded (Node would
// de-chunk them while the original `Transfer-Encoding` header is still emitted), so all proxy cases use
// bodyless requests. A request shape it cannot parse is recorded as `kind: 'other'` and answered with
// 400, so a change in curl's request format surfaces as a snapshot diff instead of a crash.
const startHttpProxy = async (options: { auth?: { user: string; pass: string } } = {}): Promise<HttpProxy> => {
  const requests: ProxyRequest[] = [];
  const sockets = new Set<net.Socket>();
  const expectedAuthorization = options.auth ? credentials(options.auth) : null;

  const server = net.createServer(socket => {
    sockets.add(socket);
    socket.on('close', () => sockets.delete(socket));
    socket.on('error', () => sockets.delete(socket));

    let buffer = Buffer.alloc(0);

    const reject = () => {
      socket.write(
        'HTTP/1.1 407 Proxy Authentication Required\r\n' +
          'Proxy-Authenticate: Basic realm="l2-proxy"\r\n' +
          'Content-Length: 0\r\n' +
          'Connection: keep-alive\r\n\r\n',
      );
    };

    const badRequest = () => {
      socket.end('HTTP/1.1 400 Bad Request\r\nContent-Length: 0\r\nConnection: close\r\n\r\n');
    };

    // The scheme is compared case-insensitively; the credentials themselves are exact.
    const authorized = (authorization?: string) => {
      if (!expectedAuthorization) {
        return true;
      }

      const [scheme, token] = (authorization ?? '').split(' ');

      return scheme?.toLowerCase() === 'basic' && token === expectedAuthorization;
    };

    const onData = (chunk: Buffer) => {
      buffer = Buffer.concat([buffer, chunk]);

      const headerEnd = buffer.indexOf('\r\n\r\n');

      if (headerEnd === -1) {
        return;
      }

      const head = buffer.subarray(0, headerEnd).toString('latin1');
      buffer = buffer.subarray(headerEnd + 4);
      socket.off('data', onData);

      const lines = head.split('\r\n');
      const requestLine = lines[0];
      const [method, target, version] = requestLine.split(' ');
      const headers: Record<string, string> = {};

      for (const line of lines.slice(1)) {
        const separator = line.indexOf(':');

        if (separator > 0) {
          headers[line.slice(0, separator).trim().toLowerCase()] = line.slice(separator + 1).trim();
        }
      }

      const proxyAuthorization = headers['proxy-authorization'];

      if (!method || !target || !version) {
        requests.push({ kind: 'other', requestLine, hasProxyAuthorization: Boolean(proxyAuthorization) });
        badRequest();
        return;
      }

      if (method === 'CONNECT') {
        requests.push({
          kind: 'connect',
          target,
          hasProxyAuthorization: Boolean(proxyAuthorization),
        });

        if (!authorized(proxyAuthorization)) {
          reject();
          socket.on('data', onData);
          return;
        }

        const separator = target.lastIndexOf(':');
        const host = separator > 0 ? target.slice(0, separator) : '';
        const port = separator > 0 ? Number(target.slice(separator + 1)) : Number.NaN;

        // `net.connect` throws synchronously for an out-of-range port (`ERR_SOCKET_BAD_PORT`), so both
        // the range check and the call itself have to be guarded.
        if (!host || !Number.isInteger(port) || port < 1 || port > 65_535) {
          badRequest();
          return;
        }

        let upstream: net.Socket;

        try {
          upstream = net.connect(port, host, () => {
            socket.write('HTTP/1.1 200 Connection Established\r\n\r\n');
            upstream.pipe(socket);
            socket.pipe(upstream);
          });
        } catch {
          badRequest();
          return;
        }

        sockets.add(upstream);
        upstream.on('close', () => sockets.delete(upstream));
        upstream.on('error', () => socket.destroy());
        return;
      }

      // One request per connection. The response is relayed with whatever `Connection` header the target
      // sent, so this relies on the targets closing the connection (all of them do); a keep-alive client
      // would otherwise hang on its next request.
      requests.push({
        kind: 'absolute',
        requestLine: `${method} ${target} ${version}`,
        host: headers.host,
        hasProxyAuthorization: Boolean(proxyAuthorization),
      });

      if (!authorized(proxyAuthorization)) {
        reject();
        socket.on('data', onData);
        return;
      }

      let url: URL;

      try {
        url = new URL(target);
      } catch {
        badRequest();
        return;
      }

      const upstreamHeaders = Object.fromEntries(
        Object.entries(headers).filter(([name]) => !HOP_BY_HOP.includes(name)),
      );

      let upstream: http.ClientRequest;

      try {
        upstream = http.request(
          {
            host: url.hostname,
            port: url.port,
            path: `${url.pathname}${url.search}`,
            method,
            headers: upstreamHeaders,
          },
          response => {
            socket.write(`HTTP/1.1 ${response.statusCode} ${response.statusMessage}\r\n`);
            for (let index = 0; index < response.rawHeaders.length; index += 2) {
              socket.write(`${response.rawHeaders[index]}: ${response.rawHeaders[index + 1]}\r\n`);
            }
            socket.write('\r\n');
            response.on('error', () => socket.destroy());
            response.pipe(socket);
          },
        );
      } catch {
        // `http.request` rejects malformed method/header tokens synchronously (`ERR_INVALID_HTTP_TOKEN`);
        // a curl that starts sending one must show up as a failed request, not as a crashed worker.
        badRequest();
        return;
      }

      upstream.on('error', () => socket.destroy());
      upstream.end();
    };

    socket.on('data', onData);
  });

  await new Promise<void>((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', () => {
      server.off('error', reject);
      // A late server-level error must not become an uncaught exception.
      server.on('error', () => {
        // Intentionally ignored: only the listen(0) failure above is actionable.
      });
      resolve();
    });
  });

  const address = server.address();
  const port = typeof address === 'object' && address ? address.port : 0;

  return {
    url: `127.0.0.1:${port}`,
    get hits() {
      return requests.length;
    },
    get requests() {
      return requests;
    },
    close: async () => {
      // `net.Server.close()` waits for every connection to end and there is no `closeAllConnections()`
      // equivalent, so the tracked sockets (including CONNECT tunnels, which are not HTTP-level
      // connections at all) are destroyed first.
      for (const socket of sockets) {
        socket.destroy();
      }
      await new Promise<void>(resolve => server.close(() => resolve()));
    },
  };
};

interface SocksRequest {
  atyp: number;
  host: string;
  port: number;
}

interface SocksProxy {
  url: string;
  readonly requests: readonly SocksRequest[];
  close: () => Promise<void>;
}

// Minimal SOCKS5 (no authentication, CONNECT only). The domain case hard-maps `localhost` to
// 127.0.0.1: the name is resolved by the proxy, and a Windows/dual-stack resolver could otherwise pick
// ::1 while the target only listens on IPv4.
const startSocks5 = async (): Promise<SocksProxy> => {
  const requests: SocksRequest[] = [];
  const sockets = new Set<net.Socket>();

  const server = net.createServer(socket => {
    sockets.add(socket);
    socket.on('close', () => sockets.delete(socket));
    socket.on('error', () => sockets.delete(socket));

    let phase: 'greeting' | 'request' | 'relay' = 'greeting';
    let buffer = Buffer.alloc(0);

    // REP 0x05 is "connection refused". Written without closing: a half-closed socket mid-handshake turns
    // the failure into a different (connection-level) error.
    const fail = () => {
      socket.write(Buffer.from([0x05, 0x05, 0x00, 0x01, 0, 0, 0, 0, 0, 0]));
    };

    const onData = (chunk: Buffer) => {
      if (phase === 'relay') {
        return;
      }

      buffer = Buffer.concat([buffer, chunk]);

      if (phase === 'greeting') {
        if (buffer.length < 2) {
          return;
        }

        const methodCount = buffer[1];

        if (buffer.length < 2 + methodCount) {
          return;
        }

        buffer = buffer.subarray(2 + methodCount);
        phase = 'request';
        // 0x05 = SOCKS5, 0x00 = no authentication.
        socket.write(Buffer.from([0x05, 0x00]));
      }

      if (phase !== 'request' || buffer.length < 4) {
        return;
      }

      const atyp = buffer[3];
      let host = '';
      let offset = 4;

      if (atyp === 0x01) {
        if (buffer.length < 4 + 4 + 2) {
          return;
        }
        host = Array.from(buffer.subarray(4, 8)).join('.');
        offset = 8;
      } else if (atyp === 0x03) {
        if (buffer.length < 5) {
          return;
        }
        const length = buffer[4];
        if (buffer.length < 5 + length + 2) {
          return;
        }
        host = buffer.subarray(5, 5 + length).toString('latin1');
        offset = 5 + length;
      } else {
        socket.destroy();
        return;
      }

      const port = buffer.readUInt16BE(offset);
      requests.push({ atyp, host, port });
      phase = 'relay';
      let replied = false;
      socket.off('data', onData);

      const upstream = net.connect(port, host === 'localhost' ? '127.0.0.1' : host, () => {
        replied = true;
        // BND.ADDR/PORT are zeroed so the proxy's own ephemeral port never reaches a snapshot.
        socket.write(Buffer.from([0x05, 0x00, 0x00, 0x01, 0, 0, 0, 0, 0, 0]));
        upstream.pipe(socket);
        socket.pipe(upstream);
      });

      sockets.add(upstream);
      upstream.on('close', () => sockets.delete(upstream));
      upstream.on('error', () => {
        // Before the success reply the handshake is still open, so answer with REP 0x05 (refused). After
        // it, the tunnel is established and a second reply would corrupt the stream: just drop the socket.
        if (replied) {
          socket.destroy();
        } else {
          fail();
        }
      });
    };

    socket.on('data', onData);
  });

  await new Promise<void>((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', () => {
      server.off('error', reject);
      // A late server-level error must not become an uncaught exception.
      server.on('error', () => {
        // Intentionally ignored: only the listen(0) failure above is actionable.
      });
      resolve();
    });
  });

  const address = server.address();
  const port = typeof address === 'object' && address ? address.port : 0;

  return {
    url: `127.0.0.1:${port}`,
    get requests() {
      return requests;
    },
    close: async () => {
      for (const socket of sockets) {
        socket.destroy();
      }
      await new Promise<void>(resolve => server.close(() => resolve()));
    },
  };
};

// "A port that will refuse the connection": bind to an ephemeral port, read it, close it. This is an
// approximation — another process could grab the port in the window between close and connect, which
// would turn the expected refusal into a hang. Using a fixed low port instead would be worse: Windows
// firewalls can filter it into a timeout rather than a refusal.
const makeClosedPort = async (): Promise<number> => {
  const server = net.createServer();
  await new Promise<void>((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', () => {
      server.off('error', reject);
      resolve();
    });
  });
  const address = server.address();
  const port = typeof address === 'object' && address ? address.port : 0;
  await new Promise<void>(resolve => server.close(() => resolve()));

  return port;
};

// Generated per run rather than committed as a literal: the proxy only compares them, so a random value
// is just as good and cannot be mistaken for a real credential.
const PROXY_USER = randomBytes(8).toString('hex');
const PROXY_PASS = randomBytes(8).toString('hex');
const PROXY_WRONG_PASS = randomBytes(8).toString('hex');

const proxyUrlWithAuth = (proxy: HttpProxy, pass = PROXY_PASS) => `${PROXY_USER}:${pass}@${proxy.url}`;

const clientFacts = (output: CurlRequestOutput) => ({
  codes: output.headerResults.map(header => header.code),
  reasons: output.headerResults.map(header => header.reason),
  bytesContent: output.patch.bytesContent,
  // Two libcurl constants can appear here: "Failure when receiving data from the peer" (CONNECT refused
  // mid-handshake) and "proxy handshake error" (a SOCKS5 reply with a non-zero REP, which curl reports as
  // CURLE_PROXY rather than CURLE_COULDNT_CONNECT). Neither is platform-native text.
  error: output.patch.error ? normalizeError(output.patch.error) : null,
});

const proxyFacts = (proxy: HttpProxy) => ({
  hits: proxy.hits,
  requests: proxy.requests.map(request => ({
    kind: request.kind,
    hasProxyAuthorization: request.hasProxyAuthorization,
    ...(request.requestLine ? { requestLine: tokenizePorts(request.requestLine) } : {}),
    ...(request.host ? { host: tokenizePorts(request.host) } : {}),
    ...(request.target ? { target: tokenizePorts(request.target) } : {}),
  })),
});

describe('l2 proxy cases', () => {
  it.skipIf(skip)('proxy/http-absolute-form', async () => {
    const proxy = await startHttpProxy();
    let targetPath = '';
    const target = await startLoopback((req, res) => {
      targetPath = req.url ?? '';
      res.writeHead(200, { 'content-length': '2', 'connection': 'close' });
      res.end('ok');
    });

    try {
      const output = await send(target.url('/x'), { settings: { httpProxy: proxy.url } });

      expect(output.patch.error).toBeUndefined();

      const facts = {
        case: assertRegistered('proxy/http-absolute-form'),
        facts: {
          client: clientFacts(output),
          proxy: proxyFacts(proxy),
          target: { hits: target.hits, path: targetPath },
        },
      };

      await expectSnapshot(stableStringify(facts), snapshotPath('proxy/http-absolute-form'));
    } finally {
      await target.close();
      await proxy.close();
    }
  });

  it.skipIf(skip)('proxy/no-proxy-match', async () => {
    const proxy = await startHttpProxy();
    const target = await startLoopback((_req, res) => {
      res.writeHead(200, { 'content-length': '2', 'connection': 'close' });
      res.end('ok');
    });

    try {
      const output = await send(target.url('/x'), { settings: { httpProxy: proxy.url, noProxy: '127.0.0.1' } });

      expect(output.patch.error).toBeUndefined();
      expect(proxy.hits).toBe(0);
      expect(target.hits).toBe(1);

      const facts = {
        case: assertRegistered('proxy/no-proxy-match'),
        facts: { client: clientFacts(output), proxy: { hits: proxy.hits }, target: { hits: target.hits } },
      };

      await expectSnapshot(stableStringify(facts), snapshotPath('proxy/no-proxy-match'));
    } finally {
      await target.close();
      await proxy.close();
    }
  });

  it.skipIf(skip)('proxy/no-proxy-miss', async () => {
    const proxy = await startHttpProxy();
    const target = await startLoopback((_req, res) => {
      res.writeHead(200, { 'content-length': '2', 'connection': 'close' });
      res.end('ok');
    });

    try {
      const output = await send(target.url('/x'), { settings: { httpProxy: proxy.url, noProxy: 'example.com' } });

      expect(output.patch.error).toBeUndefined();
      expect(proxy.hits).toBe(1);
      expect(target.hits).toBe(1);

      const facts = {
        case: assertRegistered('proxy/no-proxy-miss'),
        facts: { client: clientFacts(output), proxy: { hits: proxy.hits }, target: { hits: target.hits } },
      };

      await expectSnapshot(stableStringify(facts), snapshotPath('proxy/no-proxy-miss'));
    } finally {
      await target.close();
      await proxy.close();
    }
  });

  it.skipIf(skip)('proxy/no-proxy-cidr', async () => {
    const proxy = await startHttpProxy();
    const target = await startLoopback((_req, res) => {
      res.writeHead(200, { 'content-length': '2', 'connection': 'close' });
      res.end('ok');
    });

    try {
      const output = await send(target.url('/x'), { settings: { httpProxy: proxy.url, noProxy: '127.0.0.0/8' } });

      expect(output.patch.error).toBeUndefined();

      const facts = {
        case: assertRegistered('proxy/no-proxy-cidr'),
        facts: {
          // This pins the *application-level* JS predicate only: it does not evaluate CIDR, so it says
          // "do not bypass" while curl's NOPROXY does bypass. The layer that matters is expressed by
          // `proxy.hits` / `target.hits` below.
          noProxyJsBypass: shouldBypassProxyForHost('127.0.0.1', '127.0.0.0/8'),
          client: clientFacts(output),
          proxy: { hits: proxy.hits },
          target: { hits: target.hits },
        },
      };

      await expectSnapshot(stableStringify(facts), snapshotPath('proxy/no-proxy-cidr'));
    } finally {
      await target.close();
      await proxy.close();
    }
  });

  it.skipIf(skip)('proxy/no-proxy-wildcard', async () => {
    const proxy = await startHttpProxy();
    const target = await startLoopback((_req, res) => {
      res.writeHead(200, { 'content-length': '2', 'connection': 'close' });
      res.end('ok');
    });

    try {
      const output = await send(target.url('/x'), { settings: { httpProxy: proxy.url, noProxy: '*' } });

      expect(output.patch.error).toBeUndefined();
      expect(proxy.hits).toBe(0);
      expect(target.hits).toBe(1);

      const facts = {
        case: assertRegistered('proxy/no-proxy-wildcard'),
        facts: {
          // The JS predicate does not implement the `*` wildcard, so curl's NOPROXY is the only
          // layer that can bypass the proxy here.
          noProxyJsBypass: shouldBypassProxyForHost('127.0.0.1', '*'),
          client: clientFacts(output),
          proxy: { hits: proxy.hits },
          target: { hits: target.hits },
        },
      };

      await expectSnapshot(stableStringify(facts), snapshotPath('proxy/no-proxy-wildcard'));
    } finally {
      await target.close();
      await proxy.close();
    }
  });

  it.skipIf(skip)('proxy/auth-basic', async () => {
    const proxy = await startHttpProxy({ auth: { user: PROXY_USER, pass: PROXY_PASS } });
    const target = await startLoopback((_req, res) => {
      res.writeHead(200, { 'content-length': '2', 'connection': 'close' });
      res.end('ok');
    });

    try {
      const output = await send(target.url('/x'), { settings: { httpProxy: proxyUrlWithAuth(proxy) } });

      expect(output.patch.error).toBeUndefined();

      const facts = {
        case: assertRegistered('proxy/auth-basic'),
        facts: { client: clientFacts(output), proxy: proxyFacts(proxy), target: { hits: target.hits } },
      };

      await expectSnapshot(stableStringify(facts), snapshotPath('proxy/auth-basic'));
    } finally {
      await target.close();
      await proxy.close();
    }
  });

  it.skipIf(skip)('proxy/auth-missing', async () => {
    const proxy = await startHttpProxy({ auth: { user: PROXY_USER, pass: PROXY_PASS } });
    const target = await startLoopback((_req, res) => {
      res.writeHead(200, { 'content-length': '2', 'connection': 'close' });
      res.end('ok');
    });

    try {
      const output = await send(target.url('/x'), { settings: { httpProxy: proxy.url } });

      // A 407 without credentials is a regular response, not a curl error.
      expect(output.patch.error).toBeUndefined();

      const facts = {
        case: assertRegistered('proxy/auth-missing'),
        facts: { client: clientFacts(output), proxy: proxyFacts(proxy), target: { hits: target.hits } },
      };

      await expectSnapshot(stableStringify(facts), snapshotPath('proxy/auth-missing'));
    } finally {
      await target.close();
      await proxy.close();
    }
  });

  it.skipIf(skip)('proxy/connect-tunnel', async () => {
    const proxy = await startHttpProxy();
    const target = await startTls({ key: pki.serverKey, cert: pki.serverCert });

    try {
      const output = await send(target.url('/secure'), {
        settings: { httpsProxy: proxy.url, validateSSL: false },
      });

      expect(output.patch.error).toBeUndefined();
      expect(target.facts.httpHits).toBe(1);

      const facts = {
        case: assertRegistered('proxy/connect-tunnel'),
        facts: {
          client: clientFacts(output),
          proxy: proxyFacts(proxy),
          tls: { tlsProtocol: target.facts.tlsProtocol, httpHits: target.facts.httpHits },
        },
      };

      await expectSnapshot(stableStringify(facts), snapshotPath('proxy/connect-tunnel'));
    } finally {
      await target.close();
      await proxy.close();
    }
  });

  it.skipIf(skip)('proxy/connect-auth', async () => {
    const proxy = await startHttpProxy({ auth: { user: PROXY_USER, pass: PROXY_PASS } });
    const target = await startTls({ key: pki.serverKey, cert: pki.serverCert });

    try {
      const output = await send(target.url('/secure'), {
        settings: { httpsProxy: proxyUrlWithAuth(proxy), validateSSL: false },
      });

      expect(output.patch.error).toBeUndefined();

      const facts = {
        case: assertRegistered('proxy/connect-auth'),
        facts: { client: clientFacts(output), proxy: proxyFacts(proxy) },
      };

      await expectSnapshot(stableStringify(facts), snapshotPath('proxy/connect-auth'));
    } finally {
      await target.close();
      await proxy.close();
    }
  });

  it.skipIf(skip)('proxy/connect-auth-wrong-password', async () => {
    const proxy = await startHttpProxy({ auth: { user: PROXY_USER, pass: PROXY_PASS } });
    const target = await startTls({ key: pki.serverKey, cert: pki.serverCert });

    try {
      // Wrong credentials rather than none: curl retries the CONNECT once and then gives up.
      const output = await send(target.url('/secure'), {
        settings: { httpsProxy: proxyUrlWithAuth(proxy, PROXY_WRONG_PASS), validateSSL: false },
      });

      expect(output.patch.error).toBeTruthy();

      const facts = {
        case: assertRegistered('proxy/connect-auth-wrong-password'),
        facts: { client: clientFacts(output), proxy: proxyFacts(proxy) },
      };

      await expectSnapshot(stableStringify(facts), snapshotPath('proxy/connect-auth-wrong-password'));
    } finally {
      await target.close();
      await proxy.close();
    }
  });

  it.skipIf(skip)('proxy/connect-auth-missing', async () => {
    const proxy = await startHttpProxy({ auth: { user: PROXY_USER, pass: PROXY_PASS } });
    const target = await startTls({ key: pki.serverKey, cert: pki.serverCert });

    try {
      // No credentials in the proxy URL: curl sends CONNECT without Proxy-Authorization.
      const output = await send(target.url('/secure'), {
        settings: { httpsProxy: proxy.url, validateSSL: false },
      });

      const facts = {
        case: assertRegistered('proxy/connect-auth-missing'),
        facts: { client: clientFacts(output), proxy: proxyFacts(proxy) },
      };

      await expectSnapshot(stableStringify(facts), snapshotPath('proxy/connect-auth-missing'));
    } finally {
      await target.close();
      await proxy.close();
    }
  });

  it.skipIf(skip)('proxy/socks5-ip', async () => {
    const proxy = await startSocks5();
    const target = await startLoopback((_req, res) => {
      res.writeHead(200, { 'content-length': '2', 'connection': 'close' });
      res.end('ok');
    });

    try {
      const output = await send(target.url('/x'), { settings: { httpProxy: `socks5://${proxy.url}` } });

      expect(output.patch.error).toBeUndefined();

      const facts = {
        case: assertRegistered('proxy/socks5-ip'),
        facts: {
          client: clientFacts(output),
          socks: { requests: proxy.requests.map(request => ({ atyp: request.atyp, host: request.host })) },
        },
      };

      await expectSnapshot(stableStringify(facts), snapshotPath('proxy/socks5-ip'));
    } finally {
      await target.close();
      await proxy.close();
    }
  });

  it.skipIf(skip)('proxy/socks5h-domain', async () => {
    const proxy = await startSocks5();
    const target = await startLoopback((_req, res) => {
      res.writeHead(200, { 'content-length': '2', 'connection': 'close' });
      res.end('ok');
    });

    try {
      const address = target.url('/x').replace('127.0.0.1', 'localhost');
      const output = await send(address, { settings: { httpProxy: `socks5h://${proxy.url}` } });

      expect(output.patch.error).toBeUndefined();

      const facts = {
        case: assertRegistered('proxy/socks5h-domain'),
        facts: {
          client: clientFacts(output),
          socks: { requests: proxy.requests.map(request => ({ atyp: request.atyp, host: request.host })) },
        },
      };

      await expectSnapshot(stableStringify(facts), snapshotPath('proxy/socks5h-domain'));
    } finally {
      await target.close();
      await proxy.close();
    }
  });

  it.skipIf(skip)('proxy/socks5-refused', async () => {
    const proxy = await startSocks5();
    const closedPort = await makeClosedPort();

    try {
      const output = await send(`http://127.0.0.1:${closedPort}/x`, {
        settings: { httpProxy: `socks5://${proxy.url}` },
      });

      expect(output.patch.error).toBeTruthy();

      const facts = {
        case: assertRegistered('proxy/socks5-refused'),
        facts: {
          client: clientFacts(output),
          socks: { requests: proxy.requests.map(request => ({ atyp: request.atyp })) },
        },
      };

      await expectSnapshot(stableStringify(facts), snapshotPath('proxy/socks5-refused'));
    } finally {
      await proxy.close();
    }
  });
});
