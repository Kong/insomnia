import { describe, expect, it } from 'vitest';

import type { CurlRequestOutput } from '~/main/network/libcurl-promise';

import { testPki } from '../helpers/certs';
import { assertRegistered } from '../helpers/registry';
import { send } from '../helpers/request';
import { expectSnapshot, shouldSkip, snapshotPath, stableStringify } from '../helpers/snapshot';
import { startTls, type TlsFixture } from '../helpers/tls-server';

// TLS behaviour, all over loopback with self-signed test certificates. The client side is libcurl; the
// server-side facts come from Node's TLSSocket, which is what makes them comparable across platforms.
//
// Deliberately not recorded: TLS error text (the wording differs per backend: OpenSSL, LibreSSL,
// Schannel) and the debug timeline (cipher names, `ALPN: offers h2`, OS CA bundle paths). The error is
// reduced to a class, which is enough to tell "verification failed" from "the handshake itself broke".
const skip = shouldSkip();

// Generated per run (see helpers/certs.ts): a fresh CA/server/client chain, same parameters as the
// recorded baselines, so the facts below never depend on certificate bytes.
const pki = testPki();

// The only part of the error text we trust across backends.
const tlsErrorClass = (message: string | undefined) => {
  if (!message) {
    return null;
  }

  if (/certificate|untrusted|self.signed/i.test(message)) {
    return 'verification';
  }

  // `receiving data` is how the client reports a peer that tore the handshake down after we connected
  // (the mTLS-without-certificate case); it is a handshake rejection even though the text says nothing
  // about TLS.
  if (/ssl|tls|handshake|schannel|sec_e|receiving data/i.test(message)) {
    return 'handshake';
  }

  return 'other';
};

interface ClientSide {
  codes: number[];
  versions: string[];
  bytesContent?: number;
  statusMessage?: string;
  errorClass: string | null;
}

const clientFacts = (output: CurlRequestOutput): ClientSide => ({
  codes: output.headerResults.map(header => header.code),
  versions: output.headerResults.map(header => header.version),
  bytesContent: output.patch.bytesContent,
  statusMessage: output.patch.statusMessage,
  errorClass: tlsErrorClass(output.patch.error),
});

// `tlsClientError` is read only by `tls/client-cert-missing`. `tls/untrusted-rejected` also fails in the
// handshake, but there the alert is what curl reports; on this side Node adds parsing noise (e.g. an
// alert read as a bad packet), which must not reach a snapshot.
const serverFacts = (server: TlsFixture) => ({
  httpHits: server.facts.httpHits,
  handshakeErrors: server.facts.handshakeErrors,
  tlsProtocol: server.facts.tlsProtocol,
  alpn: server.facts.alpn,
  peerCertCN: server.facts.peerCertCN,
});

// The server records its own facts asynchronously: `secureConnection` / `tlsClientError` can land after
// curl already gave up, so reading `server.facts` straight after `send()` occasionally sees none of them.
// Poll with a bound rather than assuming, and fail loudly if the server never saw the attempt.
const waitForServerAttempt = async (server: TlsFixture, timeoutMs = 2000) => {
  const deadline = Date.now() + timeoutMs;

  while (server.facts.httpHits + server.facts.handshakeErrors < 1) {
    if (Date.now() >= deadline) {
      throw new Error(`the server saw neither a request nor a handshake within ${timeoutMs}ms`);
    }

    await new Promise(resolve => setTimeout(resolve, 20));
  }
};

describe('l2 tls cases', () => {
  it.skipIf(skip)('tls/untrusted-rejected', async () => {
    const server = await startTls({ key: pki.serverKey, cert: pki.serverCert });

    try {
      const output = await send(server.url('/secure'));

      expect(output.patch.error).toBeTruthy();
      await waitForServerAttempt(server);

      const facts = {
        case: assertRegistered('tls/untrusted-rejected'),
        facts: { client: clientFacts(output), server: serverFacts(server) },
      };

      await expectSnapshot(stableStringify(facts), snapshotPath('tls/untrusted-rejected'));
    } finally {
      await server.close();
    }
  });

  it.skipIf(skip)('tls/validation-disabled', async () => {
    const server = await startTls({ key: pki.serverKey, cert: pki.serverCert });

    try {
      const output = await send(server.url('/secure'), { settings: { validateSSL: false } });

      expect(output.patch.error).toBeUndefined();

      const facts = {
        case: assertRegistered('tls/validation-disabled'),
        facts: { client: clientFacts(output), server: serverFacts(server) },
      };

      await expectSnapshot(stableStringify(facts), snapshotPath('tls/validation-disabled'));
    } finally {
      await server.close();
    }
  });

  it.skipIf(skip)('tls/custom-ca', async () => {
    const server = await startTls({ key: pki.serverKey, cert: pki.serverCert });

    try {
      // `CAINFO_BLOB` is fed from the fixture while `SSL_OPTIONS=NativeCa` stays set: the two have to
      // coexist (see applyBaseTransportOptions).
      const output = await send(server.url('/secure'), { tls: { caCertficatePath: pki.caCertPath } });

      expect(output.patch.error).toBeUndefined();

      const facts = {
        case: assertRegistered('tls/custom-ca'),
        facts: { client: clientFacts(output), server: serverFacts(server) },
      };

      await expectSnapshot(stableStringify(facts), snapshotPath('tls/custom-ca'));
    } finally {
      await server.close();
    }
  });

  it.skipIf(skip)('tls/client-cert-pem', async () => {
    const server = await startTls({ key: pki.serverKey, cert: pki.serverCert, requestCert: true, ca: pki.caPem });

    try {
      const output = await send(server.url('/mtls'), {
        // The certificate paths must be inside `dataFolders`; the test CA itself is passed as the
        // trust anchor so verification stays on.
        settings: { dataFolders: [pki.dir] },
        tls: { certificates: [{ cert: pki.clientCertPath, key: pki.clientKeyPath }], caCertficatePath: pki.caCertPath },
      });

      // The server reached exactly one decision for the single request: it accepted the connection
      // (`httpHits`) or refused the handshake (`handshakeErrors`), never both, never neither.
      expect(server.facts.httpHits + server.facts.handshakeErrors).toBe(1);

      const facts = {
        case: assertRegistered('tls/client-cert-pem'),
        facts: { client: clientFacts(output), server: serverFacts(server) },
      };

      await expectSnapshot(stableStringify(facts), snapshotPath('tls/client-cert-pem'));
    } finally {
      await server.close();
    }
  });

  it.skipIf(skip)('tls/client-cert-missing', async () => {
    const server = await startTls({ key: pki.serverKey, cert: pki.serverCert, requestCert: true, ca: pki.caPem });

    try {
      // Trusts the server but sends no client certificate: the server must refuse during the handshake.
      const output = await send(server.url('/mtls'), { tls: { caCertficatePath: pki.caCertPath } });

      expect(output.patch.error).toBeTruthy();
      // `<= 1` rather than `=== 1`: this only guards against counting the same failure twice; a backend
      // that rejects before Node's TLS layer runs can legitimately report 0.
      expect(server.facts.handshakeErrors).toBeLessThanOrEqual(1);
      await waitForServerAttempt(server);

      const facts = {
        case: assertRegistered('tls/client-cert-missing'),
        facts: {
          client: clientFacts(output),
          server: { ...serverFacts(server), tlsClientError: server.facts.tlsClientError },
        },
      };

      await expectSnapshot(stableStringify(facts), snapshotPath('tls/client-cert-missing'));
    } finally {
      await server.close();
    }
  });
});
