import { afterEach, describe, expect, it, vi } from 'vitest';

import type { RequestContext } from '../../../insomnia-scripting-environment/src/objects/interfaces';
import { runScriptInQuickJs } from './quickjs-script-engine';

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

describe('QuickJS sendRequest bridge request validation', () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  // The outermost host boundary (the protocol handler that feeds curl) is stubbed; the engine's own validation runs for real.
  const stubHostFetch = () => {
    const fetchMock = vi.fn().mockResolvedValue({
      ok: true,
      status: 200,
      text: () =>
        Promise.resolve(
          JSON.stringify({ code: 200, status: 'OK', headers: [], body: 'host-response', responseTime: 1 }),
        ),
    });
    vi.stubGlobal('fetch', fetchMock);
    return fetchMock;
  };

  const requestsReachingHost = (fetchMock: ReturnType<typeof vi.fn>) =>
    fetchMock.mock.calls.map(call => JSON.parse(call[1].body).options.request);

  it('forwards a plain https request to the host (control)', async () => {
    const fetchMock = stubHostFetch();

    await runScriptInQuickJs({
      script: `await insomnia.sendRequest({ url: 'https://example.com/items', headers: { 'X-Ok': 'yes' } });`,
      context: baseContext(),
    });

    expect(requestsReachingHost(fetchMock)).toEqual([
      expect.objectContaining({ url: 'https://example.com/items', headers: [{ name: 'X-Ok', value: 'yes' }] }),
    ]);
  });

  // A script could call insomnia.sendRequest with a FILE:/// (or other non-web scheme) URL, which would allow the host curl layer to open a local path, resulting in local file contents being read into the script's response.
  it('does not forward a non-http(s) scheme URL to the host', async () => {
    const fetchMock = stubHostFetch();

    await runScriptInQuickJs({
      script: `
        try { await insomnia.sendRequest('FILE:///etc/hosts'); } catch (e) {}
        try { await insomnia.sendRequest('gopher://127.0.0.1:70/_x'); } catch (e) {}
      `,
      context: baseContext(),
    });

    const urls = requestsReachingHost(fetchMock).map(r => r.url);
    expect(urls.filter(url => !/^https?:\/\//i.test(url))).toEqual([]);
  });

  // A script could put CR/LF line breaks in a header name or value, which would allow extra headers or a second request to be injected, resulting in forged requests sent with the user's network access.
  it('does not forward headers containing line breaks to the host', async () => {
    const fetchMock = stubHostFetch();

    await runScriptInQuickJs({
      script: `
        try {
          await insomnia.sendRequest({
            url: 'https://example.com',
            headers: { 'X-A': 'v\\r\\nX-Injected: 1', 'Bad\\r\\nName': 'x' },
          });
        } catch (e) {}
      `,
      context: baseContext(),
    });

    const headers = requestsReachingHost(fetchMock).flatMap(r => r.headers);
    expect(headers.filter(h => /[\r\n]/.test(h.name) || /[\r\n]/.test(h.value))).toEqual([]);
  });
});
