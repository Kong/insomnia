import { describe, expect, it } from 'vitest';

import { bodyFact, normalizeError, pickHeaders, sha256, tokenizePorts } from './normalize';
import { stableStringify } from './snapshot';

// These lock the rules that decide what a snapshot can notice. Each "must be equal" assertion has a
// matching "must stay different" one, otherwise a too-aggressive normaliser would pass forever while
// making the baseline blind.
describe('stableStringify', () => {
  it('is independent of key insertion order', () => {
    const first = { b: 1, a: { d: 2, c: [3, { f: 4, e: 5 }] } };
    const second = { a: { c: [3, { e: 5, f: 4 }], d: 2 }, b: 1 };

    expect(stableStringify(first)).toBe(stableStringify(second));
  });

  it('emits exactly one trailing newline, no CR and no trailing spaces', () => {
    const text = stableStringify({ a: 1, b: 'two' });

    // Raw snapshots are compared without trimming, so these bytes are the contract.
    expect(text.endsWith('\n')).toBe(true);
    expect(text.endsWith('\n\n')).toBe(false);
    expect(text).not.toContain('\r');
    expect(text.split('\n').every(line => line === line.trimEnd())).toBe(true);
  });
});

describe('tokenizePorts', () => {
  it('replaces every loopback port with the same token', () => {
    expect(tokenizePorts('http://127.0.0.1:54321/a')).toBe('http://127.0.0.1:{port}/a');
    expect(tokenizePorts('http://127.0.0.1:8080/a http://127.0.0.1:9090/b')).toBe(
      'http://127.0.0.1:{port}/a http://127.0.0.1:{port}/b',
    );
  });

  it('is idempotent and does not touch non-port numbers', () => {
    const once = tokenizePorts('http://127.0.0.1:54321/gzip');

    expect(tokenizePorts(once)).toBe(once);
    // A colon followed by a space is a header separator, not a port.
    expect(tokenizePorts('content-length: 1024')).toBe('content-length: 1024');
  });
});

describe('pickHeaders', () => {
  it('returns a stable order and drops volatile names', () => {
    const headers = [
      { name: 'Date', value: 'Thu, 01 Jan 1970 00:00:00 GMT' },
      { name: 'Content-Type', value: 'application/json' },
      { name: 'Keep-Alive', value: 'timeout=5' },
      { name: 'Content-Length', value: '42' },
    ];

    // `date` was asked for and must still be dropped: recording it would make the snapshot flaky.
    expect(pickHeaders(headers, ['content-length', 'date', 'content-type', 'keep-alive'])).toEqual([
      'content-length',
      'content-type',
    ]);
  });
});

describe('normalizeError', () => {
  it('strips host:port, absolute paths and the negotiated curl version', () => {
    const normalized = normalizeError(
      'Failed to connect to 127.0.0.1:12345 via /var/folders/xy/T/tmp.abc, libcurl/7.86.0',
    );

    expect(normalized).toBe('Failed to connect to <host> via <path>, libcurl/<version>');
  });

  it('keeps the protocol and the rest of a URL readable', () => {
    // The path rule must not swallow `//host/path`: the host:port is masked, the scheme and the path
    // survive, so a diff still shows *which* URL failed.
    expect(normalizeError('GET http://127.0.0.1:54321/gzip failed')).toBe('GET http://<host>/gzip failed');
  });

  it("masks libcurl's `port NNNN` wording", () => {
    expect(normalizeError('curl: (7) Failed to connect to 127.0.0.1 port 54321')).toBe(
      'curl: (7) Failed to connect to 127.0.0.1 port <PORT>',
    );
  });

  it('masks Windows absolute paths, including UNC shares', () => {
    expect(normalizeError('curl: (60) schannel: Cert file C:\\Users\\runner\\ca.pem rejected')).toBe(
      'curl: (60) schannel: Cert file <path> rejected',
    );
    expect(normalizeError('unable to load client key: \\\\build\\share\\key.pem')).toBe(
      'unable to load client key: <path>',
    );
  });

  it('leaves the HTTP version and status codes alone', () => {
    // The path rules are anchored to a token start on purpose: `HTTP/2` has a slash and `curl: (7)` has a
    // colon, and neither is a path.
    expect(normalizeError('HTTP/2 stream 0 was not closed cleanly: (0)')).toBe(
      'HTTP/2 stream 0 was not closed cleanly: (0)',
    );
    expect(normalizeError('curl: (7) could not connect')).toBe('curl: (7) could not connect');
  });

  it('is idempotent', () => {
    const once = normalizeError('peer 127.0.0.1:2048 said libcurl/8.10.1 from /tmp/x.pem');

    expect(normalizeError(once)).toBe(once);
  });

  it('keeps the error code and status distinguishable', () => {
    // The negative controls: these must NOT collapse into the same string.
    expect(normalizeError('curl: (35) SSL connect error')).not.toBe(normalizeError('curl: (60) SSL peer certificate'));
    expect(normalizeError('The requested URL returned error: 401')).not.toBe(
      normalizeError('The requested URL returned error: 403'),
    );
  });
});

describe('bodyFact', () => {
  it('hashes equal bytes equally and different bytes differently', () => {
    expect(sha256(Buffer.from('hello'))).toBe(bodyFact(Buffer.from('hello')).sha256);
    expect(bodyFact(Buffer.from('hello')).bytes).toBe(5);
    expect(bodyFact(Buffer.from('hello')).sha256).not.toBe(bodyFact(Buffer.from('hello ')).sha256);
  });

  it('truncates the preview to a readable size', () => {
    const body = Buffer.from('a'.repeat(200));

    expect(bodyFact(body)).toMatchObject({ bytes: 200, preview: 'a'.repeat(80) });
  });
});
