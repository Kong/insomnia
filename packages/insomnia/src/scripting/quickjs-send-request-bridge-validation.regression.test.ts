import { afterEach, describe, expect, it, vi } from 'vitest';

import type { RequestContext } from '../../../insomnia-scripting-environment/src/objects/interfaces';
import * as engine from './quickjs-script-engine';

const { runScriptInQuickJs } = engine;

const baseContext = (): RequestContext => ({
  request: { _id: 'req_1', name: 'Test request', url: 'https://example.com' } as any,
  timelinePath: '',
  environment: { id: 'env_1', name: 'Base Environment', data: {} },
  baseEnvironment: { id: 'env_1', name: 'Base Environment', data: {} },
  timeout: 30_000,
  settings: { timeout: 30_000 } as any,
  clientCertificates: [],
  cookieJar: { cookies: [] } as any,
  requestInfo: {} as any,
  execution: {} as any,
  logs: [],
  transientVariables: { name: 'transientVariables', data: {} },
  parentFolders: [],
});

const OK_RESPONSE = { code: 200, status: 'OK', headers: [], body: 'ok', responseTime: 1 };

const stubFetch = () => {
  const fetchMock = vi.fn().mockResolvedValue({
    ok: true,
    status: 200,
    text: () => Promise.resolve(JSON.stringify(OK_RESPONSE)),
  });
  vi.stubGlobal('fetch', fetchMock);
  return fetchMock;
};

const posted = (fetchMock: ReturnType<typeof stubFetch>) =>
  fetchMock.mock.calls.map(call => JSON.parse(call[1].body as string));

// What the bridge is allowed to forward: exactly this shape, an http(s) url and no CR/LF/NUL.
const expectSafePost = (body: any) => {
  expect(Object.keys(body)).toEqual(['options']);
  expect(Object.keys(body.options)).toEqual(['request']);
  const request = body.options.request;
  expect(Object.keys(request).filter(k => !['url', 'method', 'headers', 'body'].includes(k))).toEqual([]);
  expect(request.url).toMatch(/^https?:\/\//i);
  expect(request.method).toMatch(/^[!#$%&'*+\-.^_`|~0-9A-Za-z]+$/);
  for (const h of request.headers) {
    expect(`${h.name}${h.value}`).not.toMatch(/[\r\n\0]/);
  }
};

const run = async (script: string) => {
  const fetchMock = stubFetch();
  const result = await runScriptInQuickJs({ script, context: baseContext() });
  return { fetchMock, env: result.environment.data as Record<string, unknown> };
};

// Hands the host a hand-built payload through the real wrapper: the wrapper serializes its request with
// JSON.stringify and passes the string to the hidden bridge, so a script can swap that one call. Records
// the error message the script observes, if any.
const rawCallScript = (payload: unknown) => `
  const realStringify = JSON.stringify;
  let pending;
  try {
    JSON.stringify = () => ${JSON.stringify(JSON.stringify(payload))};
    pending = insomnia.sendRequest('https://example.com');
  } finally {
    JSON.stringify = realStringify;
  }
  try {
    await pending;
    insomnia.environment.set('error', '');
  } catch (e) {
    insomnia.environment.set('error', String(e.message));
  }
`;

// Runs insomnia.sendRequest and records the error message the script observes, if any.
const wrapperScript = (callExpr: string) => `
  try {
    await ${callExpr};
    insomnia.environment.set('error', '');
  } catch (e) {
    insomnia.environment.set('error', String(e.message));
  }
`;

// Every protocol the bundled libcurl speaks, plus case/format variants, and non-HTTP lookalikes.
const NON_HTTP_URLS = [
  'file:///etc/hosts',
  'FILE:///etc/hosts',
  'File:///etc/hosts',
  'file:/etc/hosts',
  'gopher://example.com/',
  'GoPher://example.com/',
  'gophers://example.com/',
  'dict://example.com/d:x',
  'ftp://example.com/x',
  'FTP://example.com/x',
  ' ftp://example.com/x',
  '\tftp://example.com/x',
  'ftp://user:pw@example.com/',
  'ftps://example.com/x',
  'sftp://example.com/x',
  'scp://example.com/x',
  'ldap://example.com/',
  'ldaps://example.com/',
  'smtp://example.com/',
  'smtps://example.com/',
  'imap://example.com/',
  'imaps://example.com/',
  'pop3://example.com/',
  'pop3s://example.com/',
  'rtsp://example.com/',
  'mqtt://example.com/',
  'smb://example.com/share',
  'smbs://example.com/share',
  'telnet://example.com/',
  'tftp://example.com/x',
  'ws://example.com/',
  'wss://example.com/',
  'data:text/plain,x',
  'about:blank',
];

const request = (over: Record<string, unknown>) => ({
  url: 'https://example.com',
  method: 'GET',
  headers: [],
  ...over,
});
const wrap = (req: Record<string, unknown>, extra: Record<string, unknown> = {}) => ({
  options: { request: req, ...extra },
});

describe('sendRequest bridge validation', () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  describe('raw bridge global', () => {
    it('is not reachable by name (control: insomnia.sendRequest still works)', async () => {
      // A script could skip the insomnia.sendRequest wrapper by doing a direct call to the __sendRequest global, a request of any shape could occur, resulting in the wrapper's limits not applying.
      const { env, fetchMock } = await run(`
        insomnia.environment.set('rawType', typeof __sendRequest);
        await insomnia.sendRequest('https://example.com');
      `);
      expect(env.rawType).toBe('undefined');
      expect(posted(fetchMock)).toHaveLength(1);
    });

    it('posts exactly the rebuilt payload for a valid hand-built request (control)', async () => {
      // A script could hand the bridge a payload by doing a swap of the wrapper's JSON.stringify, a valid request could still be sent, resulting in a post that proves the harness can observe a leak.
      const { env, fetchMock } = await run(rawCallScript(wrap(request({ url: 'https://example.com/ok' }))));
      expect(env.error).toBe('');
      expect(posted(fetchMock)).toEqual([
        { options: { request: { url: 'https://example.com/ok', method: 'GET', headers: [] } } },
      ]);
    });

    it('posts a hand-built body only as its rebuilt allowlisted shape (control)', async () => {
      // A script could hand the bridge a payload with a body by doing a swap of the wrapper's JSON.stringify, the body could be forwarded, resulting in a post that proves body fields are rebuilt.
      const { env, fetchMock } = await run(
        rawCallScript(
          wrap(request({ method: 'POST', headers: [{ name: 'X-A', value: 'caf\u00E9' }], body: { text: 'x' } })),
        ),
      );
      expect(env.error).toBe('');
      expect(posted(fetchMock)).toEqual([
        {
          options: {
            request: {
              url: 'https://example.com',
              method: 'POST',
              headers: [{ name: 'X-A', value: 'caf\u00E9' }],
              body: { text: 'x' },
            },
          },
        },
      ]);
    });

    it.each<[string, unknown, RegExp]>([
      [
        'extra request fields',
        wrap(
          request({
            cookies: [{ key: 'a', value: 'b' }],
            cookieJar: { cookies: [] },
            settingFollowRedirects: 'on',
            settingRebuildPath: false,
            settingSendCookies: false,
            suppressUserAgent: true,
          }),
        ),
        /unsupported request field\(s\): cookies, cookieJar, settingFollowRedirects/,
      ],
      ...NON_HTTP_URLS.map((url): [string, unknown, RegExp] => [
        `non-http url ${JSON.stringify(url)}`,
        wrap(request({ url })),
        /sendRequest: (only http: and https: urls are supported|url must be a string without control characters)/,
      ]),
      ['CR/LF in method', wrap(request({ method: 'GET\r\nX-Evil: 1' })), /method must be a valid HTTP token/],
      [
        'CR/LF in header value',
        wrap(request({ headers: [{ name: 'X-A', value: 'a\r\nX-Evil: 1' }] })),
        /header values must be strings without control characters/,
      ],
      [
        'CR/LF in cookie value',
        wrap(request({ cookies: [{ key: 'a', value: 'b\r\nX-Evil: 1' }] })),
        /unsupported request field\(s\): cookies/,
      ],
      [
        'caCertficatePath',
        wrap(request({}), { caCertficatePath: '/etc/ssl/some.pem' }),
        /unsupported option field\(s\): caCertficatePath/,
      ],
      [
        'extra top-level keys',
        { options: { request: request({}) }, other: 1 },
        /unsupported top-level field\(s\): other/,
      ],
      [
        'multipart file body',
        wrap(
          request({
            method: 'POST',
            body: { mimeType: 'multipart/form-data', params: [{ name: 'f', type: 'file', fileName: '/etc/hosts' }] },
          }),
        ),
        /only supports a text request body/,
      ],
    ])('cannot be used to post %s to the network layer', async (_name, payload, expectedError) => {
      // A script could send an unchecked request by swapping the wrapper's JSON.stringify to hand the bridge a hand-built payload, the network layer could receive fields the wrapper never sets, resulting in host-controlled options being overridden.
      const { env, fetchMock } = await run(rawCallScript(payload));
      expect(posted(fetchMock)).toEqual([]);
      expect(fetchMock).not.toHaveBeenCalled();
      expect(env.error).toMatch(expectedError);
    });
  });

  describe('url scheme', () => {
    it.each(NON_HTTP_URLS)('rejects %s with no fetch', async url => {
      // A script could read a local file or reach a non-HTTP service by calling insomnia.sendRequest with a non-http(s) url, which libcurl would open, resulting in the file contents or service reply returned as the response body.
      const { env, fetchMock } = await run(wrapperScript(`insomnia.sendRequest(${JSON.stringify(url)})`));
      expect(fetchMock).not.toHaveBeenCalled();
      expect(env.error).toMatch(/sendRequest/i);
    });

    it.each(NON_HTTP_URLS)('rejects %s in the object form and the callback form with no fetch', async url => {
      // A script could read a local file by doing an insomnia.sendRequest({ url }) or callback call with a file or other non-http(s) url, libcurl could open it, resulting in the file contents returned to the script.
      const { env, fetchMock } = await run(`
          try {
            await insomnia.sendRequest({ url: ${JSON.stringify(url)} });
            insomnia.environment.set('error', '');
          } catch (e) {
            insomnia.environment.set('error', String(e.message));
          }
          await new Promise(resolve => {
            insomnia.sendRequest(${JSON.stringify(url)}, err => {
              insomnia.environment.set('cbError', String(err));
              resolve();
            });
          });
        `);
      expect(fetchMock).not.toHaveBeenCalled();
      expect(env.error).toMatch(/sendRequest/i);
      expect(env.cbError).toMatch(/sendRequest/i);
    });

    it('never lets libcurl guess a protocol for a scheme-less ftp.* host', async () => {
      // A script could reach an FTP server by calling insomnia.sendRequest with the scheme-less url ftp.example.com, which libcurl would guess as ftp from the host prefix, resulting in a non-HTTP request leaving the app.
      const { env, fetchMock } = await run(wrapperScript(`insomnia.sendRequest('ftp.example.com')`));
      expect(env.error).toBe('');
      const bodies = posted(fetchMock);
      expect(bodies).toHaveLength(1);
      expect(bodies[0].options.request.url).toBe('http://ftp.example.com');
      bodies.forEach(expectSafePost);
    });

    it('never lets javascript:1 leave as a non-http url', async () => {
      // A script could send a non-http url by doing an insomnia.sendRequest call with javascript:1, which reads as host:port, the url could reach libcurl unchanged, resulting in a non-HTTP request leaving the app.
      const { env, fetchMock } = await run(wrapperScript(`insomnia.sendRequest('javascript:1')`));
      expect(env.error).toBe('');
      const bodies = posted(fetchMock);
      expect(bodies).toHaveLength(1);
      expect(bodies[0].options.request.url).toBe('http://javascript:1');
      bodies.forEach(expectSafePost);
    });

    it('accepts http and https urls (control)', async () => {
      // A script could be blocked from ordinary requests by doing an over-broad url check, legitimate http(s) calls could fail, resulting in broken scripts.
      const { fetchMock } = await run(`
        await insomnia.sendRequest('http://example.com/a');
        await insomnia.sendRequest('HTTPS://example.com/b');
        await insomnia.sendRequest('HTTP://example.com/c');
        await insomnia.sendRequest('Https://example.com/d');
      `);
      expect(posted(fetchMock)).toHaveLength(4);
    });
  });

  describe('control characters in the url', () => {
    const CONTROL_CHARS = [
      ...Array.from({ length: 0x20 }, (_, i) => String.fromCodePoint(i)),
      '\u007F',
      ...Array.from({ length: 0x20 }, (_, i) => String.fromCodePoint(0x80 + i)),
      '\u2028',
      '\u2029',
    ];
    const urls = CONTROL_CHARS.flatMap(c => {
      const label = `U+${c.codePointAt(0)!.toString(16).toUpperCase().padStart(4, '0')}`;
      return [
        [`${label} at the start`, `${c}http://x/`],
        [`${label} in the middle`, `http://x/a${c}b`],
        [`${label} at the end`, `http://x/${c}`],
      ] as const;
    });

    it.each(urls)('rejects %s through the wrapper with no fetch', async (_name, url) => {
      // A script could slip a control character into a url by calling insomnia.sendRequest with it, the host could forward it to libcurl unchecked, resulting in a url parsed differently than the validator saw.
      const { env, fetchMock } = await run(wrapperScript(`insomnia.sendRequest(${JSON.stringify(url)})`));
      expect(fetchMock).not.toHaveBeenCalled();
      expect(env.error).toMatch(/control characters/);
    });

    it.each(urls)('rejects %s in the exported validator', (_name, url) => {
      // A caller could slip a control character into a url by handing the validator a hand-built payload, the url could be rebuilt and forwarded, resulting in a url parsed differently than the validator saw.
      expect(() => (engine as any).validateSendRequestPayload(JSON.stringify(wrap(request({ url }))))).toThrow(
        /control characters/,
      );
    });
  });

  describe('control characters in method, header and mimeType values', () => {
    const BAD_CHARS = [
      '\u0001',
      '\u000B',
      '\u000C',
      '\u001C',
      '\u007F',
      '\u0085',
      '\u2028',
      '\u2029',
      '\r',
      '\n',
      '\0',
    ];
    const label = (c: string) => `U+${c.codePointAt(0)!.toString(16).toUpperCase().padStart(4, '0')}`;
    const validate = (payload: unknown) => (engine as any).validateSendRequestPayload(JSON.stringify(payload));

    // A script could put a control character into a method, header or mimeType by doing an insomnia.sendRequest call with it, the host could forward it to libcurl unchecked, resulting in a request line or header that other software reads differently.
    it.each(BAD_CHARS.map(c => [label(c), c] as const))('rejects %s in the method with no fetch', async (_l, c) => {
      const { env, fetchMock } = await run(
        wrapperScript(
          `insomnia.sendRequest({ url: 'https://example.com', method: 'GE${JSON.stringify(c).slice(1, -1)}T' })`,
        ),
      );
      expect(fetchMock).not.toHaveBeenCalled();
      expect(env.error).toMatch(/method/);
      expect(() => validate(wrap(request({ method: `GE${c}T` })))).toThrow(/method/);
    });

    it.each(BAD_CHARS.map(c => [label(c), c] as const))('rejects %s in a header value with no fetch', async (_l, c) => {
      const { env, fetchMock } = await run(
        wrapperScript(
          `insomnia.sendRequest({ url: 'https://example.com', headers: { 'X-A': 'a${JSON.stringify(c).slice(1, -1)}b' } })`,
        ),
      );
      expect(fetchMock).not.toHaveBeenCalled();
      expect(env.error).toMatch(/header values/);
      expect(() => validate(wrap(request({ headers: [{ name: 'X-A', value: `a${c}b` }] })))).toThrow(/header values/);
    });

    it.each(BAD_CHARS.map(c => [label(c), c] as const))('rejects %s in a header name with no fetch', async (_l, c) => {
      const { env, fetchMock } = await run(
        wrapperScript(
          `insomnia.sendRequest({ url: 'https://example.com', headers: { 'X-A${JSON.stringify(c).slice(1, -1)}B': '1' } })`,
        ),
      );
      expect(fetchMock).not.toHaveBeenCalled();
      expect(env.error).toMatch(/header names/);
      expect(() => validate(wrap(request({ headers: [{ name: `X-A${c}B`, value: '1' }] })))).toThrow(/header names/);
    });

    it.each(BAD_CHARS.map(c => [label(c), c] as const))('rejects %s in the body mimeType', (_l, c) => {
      expect(() =>
        validate(wrap(request({ method: 'POST', body: { mimeType: `text/${c}plain`, text: 'x' } }))),
      ).toThrow(/mimeType/);
    });

    it('accepts a tab and non-ASCII text in a header value (control)', () => {
      // A host caller could lose legitimate headers by doing an over-strict value check, a tab or UTF-8 text could be refused, resulting in broken API calls.
      const out = JSON.parse(validate(wrap(request({ headers: [{ name: 'X-A', value: 'caf\u00E9\tok' }] }))));
      expect(out.options.request.headers).toEqual([{ name: 'X-A', value: 'caf\u00E9\tok' }]);
    });

    it('accepts non-ASCII text in the mimeType (control)', () => {
      // A host caller could lose legitimate bodies by doing an over-strict mimeType check, UTF-8 text in a parameter could be refused, resulting in broken API calls.
      const out = JSON.parse(
        validate(wrap(request({ method: 'POST', body: { mimeType: 'text/plain; x=café', text: 'x' } }))),
      );
      expect(out.options.request.body.mimeType).toBe('text/plain; x=café');
    });
  });

  describe('CR/LF in request parts', () => {
    it('posts a clean request through the same call shapes (control)', async () => {
      // A script could be blocked from ordinary headers by doing an over-broad CR/LF check, clean requests could fail, resulting in broken scripts.
      const { env, fetchMock } = await run(
        wrapperScript(`insomnia.sendRequest({ url: 'https://example.com', method: 'GET', headers: { 'X-A': 'a b' } })`),
      );
      expect(env.error).toBe('');
      expect(posted(fetchMock)).toEqual([
        {
          options: {
            request: { url: 'https://example.com', method: 'GET', headers: [{ name: 'X-A', value: 'a b' }] },
          },
        },
      ]);
    });

    it.each([
      [
        'method',
        `insomnia.sendRequest({ url: 'https://example.com', method: 'GET\\r\\nX-Evil: 1' })`,
        /method must be a valid HTTP token/,
      ],
      [
        'header name',
        `insomnia.sendRequest({ url: 'https://example.com', headers: { 'X-A\\r\\nX-Evil': '1' } })`,
        /header names must be valid HTTP tokens/,
      ],
      [
        'header value',
        `insomnia.sendRequest({ url: 'https://example.com', headers: { 'X-A': 'a\\r\\nX-Evil: 1' } })`,
        /header values must be strings without control characters/,
      ],
      [
        'header value (array form)',
        `insomnia.sendRequest({ url: 'https://example.com', header: [{ key: 'X-A', value: 'a\\nb' }] })`,
        /header values must be strings without control characters/,
      ],
    ])('rejects CR/LF in %s with no fetch', async (_name, call, expectedError) => {
      // A script could inject extra HTTP headers by doing a insomnia.sendRequest call with CR/LF inside a method or header, libcurl could write it onto the wire, resulting in forged headers or a smuggled second request.
      const { env, fetchMock } = await run(wrapperScript(call));
      expect(fetchMock).not.toHaveBeenCalled();
      expect(env.error).toMatch(expectedError);
    });
  });

  describe('validator allowlist', () => {
    const validate = (payload: unknown) => (engine as any).validateSendRequestPayload(JSON.stringify(payload));

    it.each([
      ['extra request fields', wrap(request({ cookieJar: { cookies: [] } }))],
      ['settingFollowRedirects', wrap(request({ settingFollowRedirects: 'on' }))],
      ['cookies with CR/LF', wrap(request({ cookies: [{ key: 'a', value: 'b\r\nX: 1' }] }))],
      ['guest-supplied caCertficatePath', wrap(request({}), { caCertficatePath: '/etc/ssl/some.pem' })],
      ['extra top-level keys', { options: { request: request({}) }, other: 1 }],
      ['non-string url', wrap(request({ url: { href: 'https://example.com' } }))],
      ['method with a space', wrap(request({ method: 'GE T' }))],
      ['header name with a colon', wrap(request({ headers: [{ name: 'X:A', value: '1' }] }))],
      ['NUL in header value', wrap(request({ headers: [{ name: 'X-A', value: 'a\0b' }] }))],
      ['file body part', wrap(request({ method: 'POST', body: { fileName: '/etc/hosts' } }))],
      ['multipart body', wrap(request({ method: 'POST', body: { mimeType: 'multipart/form-data', text: 'x' } }))],
      [
        'urlencoded params body',
        wrap(
          request({
            method: 'POST',
            body: { mimeType: 'application/x-www-form-urlencoded', params: [{ name: 'a', value: 'b' }] },
          }),
        ),
      ],
      ['extra body keys', wrap(request({ method: 'POST', body: { text: 'x', params: [] } }))],
      ['non-string body text', wrap(request({ method: 'POST', body: { text: 5 } }))],
    ])('rejects %s', (_name, payload) => {
      // A caller could smuggle host-controlled options or unsupported body parts through the bridge by doing a hand-built payload, the shared handler could spread them over its defaults, resulting in cookies, settings, certificates or local files being used.
      expect(() => validate(payload)).toThrow(/sendRequest/);
    });

    it('rebuilds the request from the allowlist only', () => {
      // A valid payload could carry unknown properties along by doing a plain pass-through, they could reach the network layer, resulting in unvalidated fields being forwarded.
      const out = JSON.parse(validate(wrap(request({ method: 'POST', body: { text: 'x' } }))));
      expect(out).toEqual({
        options: { request: { url: 'https://example.com', method: 'POST', headers: [], body: { text: 'x' } } },
      });
    });

    it('still supports the documented shapes (control)', async () => {
      // A script could lose working requests by doing an over-strict shape check, supported calls could be refused, resulting in broken scripts.
      const { fetchMock } = await run(`
        await insomnia.sendRequest('https://example.com/get');
        await insomnia.sendRequest({ url: 'https://example.com/post', method: 'POST', body: 'hello' });
        await insomnia.sendRequest({ url: 'https://example.com/purge', method: 'PURGE' });
        await insomnia.sendRequest({ url: 'https://example.com/h1', headers: { 'X-A': '1' } });
        await insomnia.sendRequest({ url: 'https://example.com/h2', headers: [{ name: 'X-A', value: '1' }] });
      `);
      const bodies = posted(fetchMock);
      expect(bodies.map(b => b.options.request.method)).toEqual(['GET', 'POST', 'PURGE', 'GET', 'GET']);
      expect(bodies[1].options.request.body).toEqual({ mimeType: 'text/plain', text: 'hello' });
      expect(bodies[3].options.request.headers).toEqual([{ name: 'X-A', value: '1' }]);
      expect(bodies[4].options.request.headers).toEqual([{ name: 'X-A', value: '1' }]);
      bodies.forEach(expectSafePost);
    });

    it('accepts a JSON body with its mimeType (control)', () => {
      // A host caller could lose JSON requests by doing a text/plain-only body check, JSON bodies could be refused, resulting in broken API calls.
      const out = JSON.parse(
        validate(wrap(request({ method: 'POST', body: { mimeType: 'application/json', text: '{"a":1}' } }))),
      );
      expect(out.options.request.body).toEqual({ mimeType: 'application/json', text: '{"a":1}' });
    });
  });
});
