import http from 'node:http';
import type { AddressInfo } from 'node:net';

// A minimal in-process HTTP server: the L2 suite must never depend on the network (a flaky external
// host would make the baseline unmaintainable), and it must not add a fixture-server dependency.
// Binding to port 0 on 127.0.0.1 keeps the run hermetic; the assigned port is tokenised before it
// reaches a snapshot.
export interface Loopback {
  // `path` is appended verbatim, so callers pass `/gzip` and get `http://127.0.0.1:54321/gzip`.
  url: (path: string) => string;
  // Number of requests that reached the handler; cases record it (e.g. retries, redirect chains, or
  // "exactly one hit" for a plain request).
  readonly hits: number;
  close: () => Promise<void>;
}

type Handler = (req: http.IncomingMessage, res: http.ServerResponse) => void;

export const startLoopback = (handler: Handler): Promise<Loopback> => {
  let hits = 0;

  const server = http.createServer((req, res) => {
    hits += 1;
    handler(req, res);
  });

  // `Promise.withResolvers` would read better but is not in this package's TS lib target.
  return new Promise<Loopback>((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', () => {
      // `listen(0)` binds an ephemeral port, so `address()` is always an AddressInfo here.
      const address = server.address() as AddressInfo;

      resolve({
        url: (path: string) => `http://127.0.0.1:${address.port}${path}`,
        get hits() {
          return hits;
        },
        close: () =>
          // `closeAllConnections` first: libcurl keeps connections alive, and a plain close() would
          // wait for them until the test timeout.
          new Promise<void>((closed, failed) => {
            server.closeAllConnections();
            server.close(error => (error ? failed(error) : closed()));
          }),
      });
    });
  });
};
