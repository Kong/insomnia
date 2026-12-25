import { Curl, CurlAuth, CurlProxy, CurlSslOpt } from '@getinsomnia/node-libcurl';
import { describe, expect, it } from 'vitest';

import {
  applyBaseTransportOptions,
  applyManualProxy,
  applyResolvedProxy,
  type CurlOptionSink,
  parseResolvedProxy,
  resolveManualProxy,
  shouldBypassProxyForHost,
} from '~/main/network/libcurl-promise';

describe('shouldBypassProxyForHost()', () => {
  it('returns false when there is no noProxy setting', () => {
    expect(shouldBypassProxyForHost('rest.rodeo', '')).toBe(false);
  });

  it('returns false when there is no hostname', () => {
    expect(shouldBypassProxyForHost(null, '.rest.rodeo')).toBe(false);
  });

  it('matches an exact hostname without a leading dot', () => {
    expect(shouldBypassProxyForHost('rest.rodeo', 'rest.rodeo')).toBe(true);
  });

  it('does not match a subdomain when the entry has no leading dot', () => {
    expect(shouldBypassProxyForHost('api.rest.rodeo', 'rest.rodeo')).toBe(false);
  });

  it('matches the bare domain when the entry has a leading dot', () => {
    expect(shouldBypassProxyForHost('rest.rodeo', '.rest.rodeo')).toBe(true);
  });

  it('matches any subdomain when the entry has a leading dot', () => {
    expect(shouldBypassProxyForHost('api.rest.rodeo', '.rest.rodeo')).toBe(true);
  });

  it('does not match an unrelated domain that shares a suffix', () => {
    expect(shouldBypassProxyForHost('notrest.rodeo', '.rest.rodeo')).toBe(false);
  });

  it('honors every entry in a comma-separated list, not just the first', () => {
    const noProxy = '.rest.rodeo,.konghq.com,localhost';
    expect(shouldBypassProxyForHost('rest.rodeo', noProxy)).toBe(true);
    expect(shouldBypassProxyForHost('api.rest.rodeo', noProxy)).toBe(true);
    expect(shouldBypassProxyForHost('konghq.com', noProxy)).toBe(true);
    expect(shouldBypassProxyForHost('api.konghq.com', noProxy)).toBe(true);
  });

  it('trims whitespace around entries', () => {
    expect(shouldBypassProxyForHost('api.rest.rodeo', ' .rest.rodeo , .konghq.com ')).toBe(true);
  });

  it('is case-insensitive', () => {
    expect(shouldBypassProxyForHost('API.REST.RODEO', '.rest.rodeo')).toBe(true);
  });

  it('returns false for a host that does not match any entry', () => {
    expect(shouldBypassProxyForHost('example.com', '.rest.rodeo,.konghq.com')).toBe(false);
  });
});

describe('parseResolvedProxy()', () => {
  it.each([undefined, '', '   '])('returns null for the empty PAC value %j', pacString => {
    expect(parseResolvedProxy(pacString)).toBe(null);
  });

  it('returns null for DIRECT', () => {
    expect(parseResolvedProxy('DIRECT')).toBe(null);
  });

  it('only looks at the first directive', () => {
    expect(parseResolvedProxy('DIRECT; PROXY h:1')).toBe(null);
    expect(parseResolvedProxy('PROXY host:1; PROXY host:2')).toEqual({
      proxyUrl: 'host:1',
      proxyType: CurlProxy.Http,
    });
  });

  it.each([
    ['PROXY host:8080', 'host:8080', CurlProxy.Http],
    ['HTTP host:8080', 'host:8080', CurlProxy.Http],
    ['HTTPS host:8443', 'host:8443', CurlProxy.Https],
    ['SOCKS host:1080', 'host:1080', CurlProxy.Socks4],
    ['SOCKS4 host:1080', 'host:1080', CurlProxy.Socks4],
    ['SOCKS5 host:1080', 'host:1080', CurlProxy.Socks5],
  ])('maps %s to the matching CurlProxy member', (pacString, proxyUrl, proxyType) => {
    expect(parseResolvedProxy(pacString)).toEqual({ proxyUrl, proxyType });
  });

  it('tolerates padding, and returns null when the address or the directive is unusable', () => {
    expect(parseResolvedProxy('  PROXY   host:1  ')).toEqual({ proxyUrl: 'host:1', proxyType: CurlProxy.Http });
    expect(parseResolvedProxy('PROXY')).toBe(null);
    // The PAC directive is matched case-sensitively; upstream lower-cases nothing.
    expect(parseResolvedProxy('proxy host:1')).toBe(null);
  });
});

describe('shouldBypassProxyForHost() IP and list handling', () => {
  it('matches an exact IP but leaves CIDR to curl', () => {
    expect(shouldBypassProxyForHost('127.0.0.1', '127.0.0.1')).toBe(true);
    // CIDR entries are passed to curl as NOPROXY; this function deliberately does not parse them.
    expect(shouldBypassProxyForHost('10.1.2.3', '10.0.0.0/8')).toBe(false);
  });

  it('ignores empty entries in the list', () => {
    expect(shouldBypassProxyForHost('rest.rodeo', ',,')).toBe(false);
    expect(shouldBypassProxyForHost('rest.rodeo', ' .rest.rodeo ,, ')).toBe(true);
  });

  it('does not normalise a trailing dot', () => {
    expect(shouldBypassProxyForHost('rest.rodeo.', '.rest.rodeo')).toBe(false);
  });
});

describe('resolveManualProxy()', () => {
  const settings = { httpProxy: 'http-proxy.local:1111', httpsProxy: 'https-proxy.local:2222', noProxy: '' };

  it('picks httpsProxy for https URLs and adds the scheme', () => {
    expect(resolveManualProxy('https://api.example.com/x', settings)).toEqual({
      proxy: 'http://https-proxy.local:2222',
      noProxy: '',
    });
  });

  it('picks httpProxy for http URLs', () => {
    expect(resolveManualProxy('http://api.example.com/x', settings)).toEqual({
      proxy: 'http://http-proxy.local:1111',
      noProxy: '',
    });
  });

  it('clears the proxy when noProxy matches but still returns the raw list', () => {
    expect(resolveManualProxy('https://api.example.com/x', { ...settings, noProxy: '.example.com' })).toEqual({
      proxy: '',
      noProxy: '.example.com',
    });
  });

  it('clears the proxy when the matching proxy setting is empty', () => {
    expect(resolveManualProxy('http://api.example.com/x', { ...settings, httpProxy: '' })).toEqual({
      proxy: '',
      noProxy: '',
    });
  });

  it('returns the raw noProxy list unchanged when the host does not match it', () => {
    expect(resolveManualProxy('http://a.test', { ...settings, noProxy: '.other.test,10.0.0.0/8' })).toEqual({
      proxy: 'http://http-proxy.local:1111',
      noProxy: '.other.test,10.0.0.0/8',
    });
  });
});

// The helpers are pure setOpt sequences, so the tests assert the exact calls — order and count.
const recorder = (): { curl: CurlOptionSink; calls: [unknown, unknown][] } => {
  const calls: [unknown, unknown][] = [];
  // `setOpt` is an overload set that returns the handle; the seam only needs the call itself, and no
  // concrete function can satisfy every overload.
  const curl = {
    setOpt: (option: unknown, value: unknown) => {
      calls.push([option, value]);
    },
  } as unknown as CurlOptionSink;

  return { curl, calls };
};

describe('applyResolvedProxy()', () => {
  it('clears PROXY and leaves PROXYTYPE alone for a direct connection', () => {
    const { curl, calls } = recorder();

    applyResolvedProxy(curl, null);

    expect(calls).toEqual([[Curl.option.PROXY, '']]);
  });

  it('sets PROXYTYPE before PROXY', () => {
    const { curl, calls } = recorder();

    applyResolvedProxy(curl, { proxyUrl: 'h:8080', proxyType: CurlProxy.Socks5 });

    expect(calls).toEqual([
      [Curl.option.PROXYTYPE, CurlProxy.Socks5],
      [Curl.option.PROXY, 'h:8080'],
    ]);
  });

  it('emits PROXYTYPE then PROXY on each invocation', () => {
    const { curl, calls } = recorder();

    applyResolvedProxy(curl, { proxyUrl: 'h:8080', proxyType: CurlProxy.Http });
    applyResolvedProxy(curl, { proxyUrl: 'h:8080', proxyType: CurlProxy.Http });

    expect(calls).toEqual([
      [Curl.option.PROXYTYPE, CurlProxy.Http],
      [Curl.option.PROXY, 'h:8080'],
      [Curl.option.PROXYTYPE, CurlProxy.Http],
      [Curl.option.PROXY, 'h:8080'],
    ]);
  });
});

describe('applyManualProxy()', () => {
  it('sets PROXY, then PROXYAUTH, then NOPROXY', () => {
    const { curl, calls } = recorder();

    applyManualProxy(curl, { proxy: 'http://p:1', noProxy: '.a.com' });

    expect(calls).toEqual([
      [Curl.option.PROXY, 'http://p:1'],
      [Curl.option.PROXYAUTH, CurlAuth.Any],
      [Curl.option.NOPROXY, '.a.com'],
    ]);
  });

  it('only clears PROXY when there is neither a proxy nor a bypass list', () => {
    const { curl, calls } = recorder();

    applyManualProxy(curl, { proxy: '', noProxy: '' });

    expect(calls).toEqual([[Curl.option.PROXY, '']]);
  });

  it('still sends NOPROXY when the proxy was bypassed', () => {
    const { curl, calls } = recorder();

    applyManualProxy(curl, { proxy: '', noProxy: '.a.com' });

    expect(calls).toEqual([
      [Curl.option.PROXY, ''],
      [Curl.option.NOPROXY, '.a.com'],
    ]);
  });

  it('does not send NOPROXY for an empty bypass list', () => {
    const { curl, calls } = recorder();

    applyManualProxy(curl, { proxy: 'http://p:1', noProxy: '' });

    expect(calls).toEqual([
      [Curl.option.PROXY, 'http://p:1'],
      [Curl.option.PROXYAUTH, CurlAuth.Any],
    ]);
  });
});

describe('applyBaseTransportOptions()', () => {
  it('sets ACCEPT_ENCODING then SSL_OPTIONS and nothing else', () => {
    const { curl, calls } = recorder();

    applyBaseTransportOptions(curl, { caCert: null });

    expect(calls).toEqual([
      [Curl.option.ACCEPT_ENCODING, ''],
      [Curl.option.SSL_OPTIONS, CurlSslOpt.NativeCa],
    ]);
  });

  it('passes null for ACCEPT_ENCODING when decompression is disabled', () => {
    const { curl, calls } = recorder();

    applyBaseTransportOptions(curl, { caCert: null, noDecompress: true });

    expect(calls).toEqual([
      [Curl.option.ACCEPT_ENCODING, null],
      [Curl.option.SSL_OPTIONS, CurlSslOpt.NativeCa],
    ]);
  });

  it('inserts CAINFO_BLOB between ACCEPT_ENCODING and SSL_OPTIONS when a CA is given', () => {
    const { curl, calls } = recorder();

    applyBaseTransportOptions(curl, { caCert: 'PEM-BYTES' });

    expect(calls).toEqual([
      [Curl.option.ACCEPT_ENCODING, ''],
      [Curl.option.CAINFO_BLOB, 'PEM-BYTES'],
      [Curl.option.SSL_OPTIONS, CurlSslOpt.NativeCa],
    ]);
  });

  it('treats an empty CA string as absent', () => {
    const { curl, calls } = recorder();

    applyBaseTransportOptions(curl, { caCert: '' });

    expect(calls).toEqual([
      [Curl.option.ACCEPT_ENCODING, ''],
      [Curl.option.SSL_OPTIONS, CurlSslOpt.NativeCa],
    ]);
  });
});
