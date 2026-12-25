import { generateKeyPairSync, randomBytes } from 'node:crypto';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';

import forge from 'node-forge';
import { afterAll } from 'vitest';

// A throwaway PKI for the TLS cases, generated at run time.
//
// Why not committed fixtures: a private key in the repository is a permanent, if useless, key — and a
// certificate is only as reproducible as the machine that generated it (new serial, new `notBefore`).
// Generating here keeps the repository free of key material while keeping the *facts* identical: the
// cases only ever observe the CN, the negotiated protocol and the validation outcome.
//
// The parameters mirror what the snapshots were recorded with: RSA-2048, a `l2-test-ca` CA, a server
// certificate for `127.0.0.1`/`localhost`, a `l2-client` client certificate, and a 100-year validity
// with `notBefore` moved a day back so a slightly slow clock cannot make the chain "not yet valid".

export interface TestPki {
  // Directory holding the PEM files; pass it as `settings.dataFolders` so `isPathAllowed` accepts them.
  dir: string;
  caCertPath: string;
  caPem: string;
  serverCertPath: string;
  serverKeyPath: string;
  serverCert: string;
  serverKey: string;
  cnOnlyServerCert: string;
  cnOnlyServerKey: string;
  clientCertPath: string;
  clientKeyPath: string;
}

const CA_COMMON_NAME = 'l2-test-ca';
const SERVER_COMMON_NAME = 'l2-server';
const CLIENT_COMMON_NAME = 'l2-client';

const DAY_MS = 24 * 60 * 60 * 1000;
const VALIDITY_MS = 100 * 365 * DAY_MS;

interface KeyPairPem {
  publicKeyPem: string;
  privateKeyPem: string;
}

const generateKeyPair = (): KeyPairPem => {
  const { publicKey, privateKey } = generateKeyPairSync('rsa', {
    modulusLength: 2048,
    publicKeyEncoding: { type: 'spki', format: 'pem' },
    privateKeyEncoding: { type: 'pkcs1', format: 'pem' },
  });

  return { publicKeyPem: publicKey, privateKeyPem: privateKey };
};

const validity = () => {
  const now = Date.now();

  return { notBefore: new Date(now - DAY_MS), notAfter: new Date(now + VALIDITY_MS) };
};

// Serial numbers only have to be unique within this throwaway PKI.
// RFC 5280 wants a positive serial, and a DER integer whose top bit is set reads as negative: half of
// the raw random values would be serials like `-7f…` (OpenSSL prints them that way, and stricter Windows
// backends reject them). Clearing the top bit - and never returning zero - keeps it positive.
const serialNumber = () => {
  const bytes = randomBytes(8);
  bytes[0] &= 0x7f;
  if (bytes[0] === 0) {
    bytes[0] = 1;
  }
  return bytes.toString('hex');
};

// forge's typings expose `setExtensions(exts: any[])`, so the shape is spelled out here.
interface CertificateExtension {
  name: string;
  [key: string]: unknown;
}

const issueCertificate = ({
  subjectCommonName,
  issuerCert,
  publicKeyPem,
  signingPrivateKeyPem,
  extensions,
}: {
  subjectCommonName: string;
  // Absent for the self-signed CA; the issuer attributes are then the subject's own.
  issuerCert?: forge.pki.Certificate;
  publicKeyPem: string;
  signingPrivateKeyPem: string;
  extensions: CertificateExtension[];
}) => {
  const certificate = forge.pki.createCertificate();
  certificate.publicKey = forge.pki.publicKeyFromPem(publicKeyPem);
  certificate.serialNumber = serialNumber();
  Object.assign(certificate.validity, validity());

  const subject = [{ name: 'commonName', value: subjectCommonName }];
  certificate.setSubject(subject);
  // Self-signed for the CA, issued by it otherwise; the issuer has to carry the CA's subject verbatim.
  certificate.setIssuer(issuerCert ? issuerCert.subject.attributes : subject);
  certificate.setExtensions(extensions);
  certificate.sign(forge.pki.privateKeyFromPem(signingPrivateKeyPem), forge.md.sha256.create());

  return forge.pki.certificateToPem(certificate);
};

const createPki = (): TestPki => {
  const dir = mkdtempSync(path.join(tmpdir(), 'l2-certs-'));

  const caKeys = generateKeyPair();
  const caPem = issueCertificate({
    subjectCommonName: CA_COMMON_NAME,
    publicKeyPem: caKeys.publicKeyPem,
    signingPrivateKeyPem: caKeys.privateKeyPem,
    extensions: [{ name: 'basicConstraints', cA: true, critical: true }],
  });
  // Self-sign with the CA's own key; the issuer attributes above are the CA subject by construction.
  const caCert = forge.pki.certificateFromPem(caPem);

  const serverKeys = generateKeyPair();
  const serverCert = issueCertificate({
    subjectCommonName: SERVER_COMMON_NAME,
    issuerCert: caCert,
    publicKeyPem: serverKeys.publicKeyPem,
    signingPrivateKeyPem: caKeys.privateKeyPem,
    extensions: [
      { name: 'basicConstraints', cA: false },
      { name: 'extKeyUsage', serverAuth: true },
      {
        name: 'subjectAltName',
        altNames: [
          // An IP SAN is mandatory: connecting to 127.0.0.1 is hostname-verified even with a trusted CA.
          { type: 7, ip: '127.0.0.1' },
          { type: 2, value: 'localhost' },
        ],
      },
    ],
  });

  const cnOnlyServerKeys = generateKeyPair();
  const cnOnlyServerCert = issueCertificate({
    subjectCommonName: '127.0.0.1',
    issuerCert: caCert,
    publicKeyPem: cnOnlyServerKeys.publicKeyPem,
    signingPrivateKeyPem: caKeys.privateKeyPem,
    extensions: [
      { name: 'basicConstraints', cA: false },
      { name: 'extKeyUsage', serverAuth: true },
    ],
  });

  const clientKeys = generateKeyPair();
  const clientCert = issueCertificate({
    subjectCommonName: CLIENT_COMMON_NAME,
    issuerCert: caCert,
    publicKeyPem: clientKeys.publicKeyPem,
    signingPrivateKeyPem: caKeys.privateKeyPem,
    extensions: [
      { name: 'basicConstraints', cA: false },
      { name: 'extKeyUsage', clientAuth: true },
    ],
  });

  const caCertPath = path.join(dir, 'ca.pem');
  const serverCertPath = path.join(dir, 'server.pem');
  const serverKeyPath = path.join(dir, 'server.key');
  const clientCertPath = path.join(dir, 'client.pem');
  const clientKeyPath = path.join(dir, 'client.key');

  writeFileSync(caCertPath, caPem);
  writeFileSync(serverCertPath, serverCert);
  writeFileSync(serverKeyPath, serverKeys.privateKeyPem);
  writeFileSync(clientCertPath, clientCert);
  writeFileSync(clientKeyPath, clientKeys.privateKeyPem);

  return {
    dir,
    caCertPath,
    caPem,
    serverCertPath,
    serverKeyPath,
    serverCert,
    serverKey: serverKeys.privateKeyPem,
    cnOnlyServerCert,
    cnOnlyServerKey: cnOnlyServerKeys.privateKeyPem,
    clientCertPath,
    clientKeyPath,
  };
};

let cached: TestPki | null = null;

// One PKI per test file (the module registry is reset between files), shared by every case in it.
export const testPki = (): TestPki => {
  cached ??= createPki();

  return cached;
};

// `afterAll` rather than a process hook: vitest does not run `exit` listeners registered from a test
// module, and the directory only matters for the lifetime of the file.
afterAll(() => {
  if (cached) {
    rmSync(cached.dir, { recursive: true, force: true });
    cached = null;
  }
});
