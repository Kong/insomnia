import { createHash } from 'node:crypto';

// Normalisation decides what the snapshots are allowed to notice. Too little and every run is a
// false regression; too much and the baseline goes blind to exactly the upgrades it is meant to
// police. Each rule below therefore has a narrow, named reason and a matching assertion in
// `normalize.selftest.l2.ts`.

// Loopback ports are assigned by the OS, so they change every run. Only a numeric port that follows
// a colon and is followed by a path/query boundary is replaced: a header value like
// `content-length: 1024` has a space after the colon and stays untouched, and replacing `{port}`
// again is a no-op, which keeps the function idempotent.
const PORT_RE = /:(\d{1,5})(?=[/"'?\s]|$)/g;

// Idempotent: `{port}` contains no digits, so running it twice is a no-op.
export const tokenizePorts = (value: string, token = '{port}'): string => value.replace(PORT_RE, `:${token}`);

// Headers whose value changes on every response (or on every server build). They are dropped by
// name even when a case asks for them, because a snapshot that contains a `date` fails forever.
const VOLATILE_HEADERS: Record<string, true> = {
  'age': true,
  'date': true,
  'etag': true,
  'expires': true,
  'keep-alive': true,
  'last-modified': true,
  'set-cookie': true,
  'server': true,
  'via': true,
};

export interface HeaderLike {
  name: string;
  value: string;
}

// Name list only, sorted: wire order is not a contract, presence and spelling are. A volatile header
// that a case asks for is silently dropped rather than recorded, so one forgotten rule cannot make a
// baseline flaky.
export const pickHeaders = (headers: HeaderLike[], keep: string[]): string[] => {
  const present = new Set(headers.map(header => header.name.toLowerCase()));
  const lowerKeep = keep.map(name => name.toLowerCase());

  return lowerKeep.filter(name => present.has(name) && !VOLATILE_HEADERS[name]).sort();
};

// libcurl error strings embed a few values that are local to the machine or the run. Everything else
// — the error code, the wording, the HTTP status — is left alone on purpose: "Error (35)" turning
// into "Error (60)" is precisely the kind of change this layer exists to surface.
const VOLATILE_ERROR_FRAGMENTS: [RegExp, string][] = [
  // `127.0.0.1:54321`, `localhost:8080` — host:port pairs.
  [/\b(?:[a-z0-9.-]+|\[[0-9a-f:]+\]):\d{1,5}\b/giu, '<host>'],
  // `port 54321` — libcurl's own wording in connect failures.
  [/\bport \d{1,5}\b/giu, 'port <PORT>'],
  // Absolute paths: temp files, bundled CA bundles. Anchored to the start of a token and rejecting
  // `//` so a URL survives: without that, `http://127.0.0.1:54321/gzip` became `http:<path>` and the
  // protocol/authority distinction was lost.
  [/(?:^|(?<=[\s(='"]))(?!\/\/)(?:[A-Za-z]:)?(?:\/[^\s:,'"()]+)+/gu, '<path>'],
  // Windows absolute paths: a drive letter or a UNC prefix followed by backslash segments. Separate from
  // the POSIX rule above, which requires a `/` - and would otherwise read `HTTP/2` as a path. The
  // lookbehind keeps it anchored to a token start, so `curl: (7)` and `HTTP/2 ...` are untouched.
  [/(?:^|(?<=[\s(='"]))[A-Za-z]:(?:\\[^\s:,'"()]+)+/gu, '<path>'],
  [/(?:^|(?<=[\s(='"]))\\{2}[^\s:,'"()]+(?:\\[^\s:,'"()]+)+/gu, '<path>'],
  // A version negotiated or announced at runtime, not the one under test.
  [/libcurl\/\d+\.\d+\.\d+/gu, 'libcurl/<version>'],
];

// Idempotent by construction: every replacement produces text that no rule matches again.
export const normalizeError = (message: string): string =>
  VOLATILE_ERROR_FRAGMENTS.reduce(
    (normalized, [pattern, replacement]) => normalized.replace(pattern, replacement),
    message,
  ).trim();

export const sha256 = (body: Buffer): string => createHash('sha256').update(body).digest('hex');

// Bodies are compared by digest and length; the bytes themselves would bloat the baseline and are not
// a contract. The preview keeps a human able to recognise the payload while staying small.
const PREVIEW_BYTES = 80;

// Printable ASCII only, decoded one byte per character: a binary body (a compressed payload, say) must
// not inject decoder-dependent replacement characters into a snapshot.
const NON_PRINTABLE = /[^\u0020-\u007E]/g;

export const bodyFact = (body: Buffer): { sha256: string; bytes: number; preview: string } => ({
  sha256: sha256(body),
  bytes: body.byteLength,
  preview: body.subarray(0, PREVIEW_BYTES).toString('latin1').replace(NON_PRINTABLE, '.'),
});
