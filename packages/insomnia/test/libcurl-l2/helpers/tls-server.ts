import type http from 'node:http';
import http2 from 'node:http2';
import https from 'node:https';
import type { TLSSocket } from 'node:tls';

// TLS and HTTP/2 servers for the L2 cases. Two details are the reason this is a helper rather than a
// few lines in each case:
//
// 1. the facts come from Node's side of the connection (`getProtocol`, `alpnProtocol`, peer CN), not
//    from parsing curl output, so they are stable across curl builds and TLS backends;
// 2. an HTTP/2 session has to be destroyed on teardown. Without it vitest hangs until the test
//    timeout (reproduced while probing), because the session keeps the event loop alive.

interface TlsFacts {
  httpHits: number;
  handshakeErrors: number;
  // Node's error code for the handshake failure (e.g. ERR_SSL_PEER_DID_NOT_RETURN_A_CERTIFICATE).
  // Never the message: the text is backend-specific and must not reach a snapshot.
  tlsClientError: string | null;
  peerCertCN: string | null;
  tlsProtocol: string | null;
  alpn: string | null;
}

export interface TlsFixture {
  url: (path: string) => string;
  readonly facts: TlsFacts;
  close: () => Promise<void>;
}

type FixtureServer = https.Server | http2.Http2Server | http2.Http2SecureServer;

interface TlsServerOptions {
  key: string;
  cert: string;
  requestCert?: boolean;
  ca?: string;
  handler?: http.RequestListener;
}

const closeServer = (server: FixtureServer) =>
  new Promise<void>((resolve, reject) => {
    // libcurl keeps connections alive; without this the close callback waits for the test timeout.
    (server as https.Server).closeAllConnections?.();
    server.close(error => (error ? reject(error) : resolve()));
  });

// Rejects instead of hanging when the port is already taken or the address is unusable.
const listenAndGetPort = (server: FixtureServer): Promise<number> =>
  new Promise<number>((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', () => {
      server.off('error', reject);
      const address = server.address();
      resolve(typeof address === 'object' && address ? address.port : 0);
    });
  });

const newFacts = (): TlsFacts => ({
  httpHits: 0,
  handshakeErrors: 0,
  tlsClientError: null,
  peerCertCN: null,
  tlsProtocol: null,
  alpn: null,
});

// The same two listeners on both server kinds: a refused handshake and the negotiated parameters of an
// accepted one.
const attachTlsFacts = (server: https.Server | http2.Http2SecureServer, state: TlsFacts): void => {
  server.on('tlsClientError', (error: NodeJS.ErrnoException) => {
    state.handshakeErrors += 1;
    // `code` is stable; the message is not, and a snapshot must not contain it.
    state.tlsClientError = error.code ?? 'no-code';
  });

  server.on('secureConnection', socket => {
    const tlsSocket = socket as TLSSocket;
    const certificate = tlsSocket.getPeerCertificate();
    const commonName = certificate?.subject?.CN;

    // Node types the CN as `string | string[]`; a single-valued certificate is the normal case.
    state.peerCertCN = typeof commonName === 'string' ? commonName : (commonName?.[0] ?? null);
    state.tlsProtocol = tlsSocket.getProtocol();
    // Node reports `false` (not null) when no ALPN protocol was negotiated.
    state.alpn = tlsSocket.alpnProtocol || null;
  });
};

export const startTls = async ({
  key,
  cert,
  requestCert = false,
  ca,
  handler,
}: TlsServerOptions): Promise<TlsFixture> => {
  const state = newFacts();

  const server = https.createServer({ key, cert, requestCert, rejectUnauthorized: requestCert, ca }, (req, res) => {
    state.httpHits += 1;

    if (handler) {
      handler(req, res);
      return;
    }

    res.writeHead(200, { 'content-type': 'text/plain', 'content-length': '2', 'connection': 'close' });
    res.end('ok');
  });

  attachTlsFacts(server, state);

  const port = await listenAndGetPort(server);

  return {
    url: (path: string) => `https://127.0.0.1:${port}${path}`,
    get facts() {
      return { ...state };
    },
    close: () => closeServer(server),
  };
};

interface H2Options {
  // Omitted for a cleartext (h2c) server.
  tls?: { key: string; cert: string };
  handler?: (req: http2.Http2ServerRequest, res: http2.Http2ServerResponse) => void;
}

export const startH2 = async ({ tls, handler }: H2Options = {}): Promise<TlsFixture & { httpVersion: string }> => {
  const state = newFacts();
  const sessions = new Set<http2.ServerHttp2Session>();
  let httpVersion = '';

  const onRequest = (req: http2.Http2ServerRequest, res: http2.Http2ServerResponse) => {
    state.httpHits += 1;
    httpVersion = req.httpVersion;

    if (handler) {
      handler(req, res);
      return;
    }

    res.writeHead(200, { 'content-type': 'text/plain' });
    res.end('ok');
  };

  const server = tls
    ? http2.createSecureServer({ key: tls.key, cert: tls.cert, allowHTTP1: false }, onRequest)
    : http2.createServer(onRequest);

  server.on('session', session => {
    sessions.add(session);
    session.on('close', () => sessions.delete(session));
    // Without a listener a late protocol error is re-thrown as an unhandled event.
    session.on('error', () => sessions.delete(session));
  });

  if (tls) {
    attachTlsFacts(server as http2.Http2SecureServer, state);
  }

  const port = await listenAndGetPort(server);
  const scheme = tls ? 'https' : 'http';

  return {
    url: (path: string) => `${scheme}://127.0.0.1:${port}${path}`,
    get facts() {
      return { ...state };
    },
    get httpVersion() {
      return httpVersion;
    },
    close: async () => {
      // Sessions keep the event loop (and vitest) alive; destroy them before closing the listener.
      for (const session of sessions) {
        session.destroy();
      }

      await closeServer(server);
    },
  };
};
