import { Curl } from '@getinsomnia/node-libcurl';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import type { RequestContext } from '../../../insomnia-scripting-environment/src/objects/interfaces';
import { database as db } from '../common/database';
import { resolveDbByKey } from '../main/templating-worker-database';
import { getOrCreateTemplatingDbAuthToken } from '../main/templating-worker-database-auth';
import { runScriptInQuickJs } from './quickjs-script-engine';

// Only the native libcurl module is stubbed (src/__mocks__/@getinsomnia/node-libcurl.ts). The script, the
// engine bridge, the host handler and the real curlRequest/createConfiguredCurlInstance all run for real.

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

describe('QuickJS sendRequest reaching the libcurl layer', () => {
  let opts: Record<string, any>;
  let performed: boolean;

  beforeEach(async () => {
    await db.init({ inMemoryOnly: true }, true);
    opts = {};
    performed = false;
    const origSetOpt = (Curl.prototype as any).setOpt;
    const origPerform = (Curl.prototype as any).perform;
    vi.spyOn(Curl.prototype as any, 'setOpt').mockImplementation(function (this: any, name: string, value: any) {
      opts[name] = value;
      return origSetOpt.call(this, name, value);
    });
    vi.spyOn(Curl.prototype as any, 'perform').mockImplementation(function (this: any) {
      performed = true;
      return origPerform.call(this);
    });
    // Route the engine's bridge fetch into the real host handler.
    vi.stubGlobal('fetch', async (url: string, init: RequestInit) => {
      const resp = await resolveDbByKey(new Request(url, init));
      return new Response(await resp.text(), { status: resp.status });
    });
  });

  afterEach(() => {
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  const run = (script: string) =>
    runScriptInQuickJs({ script, context: baseContext(), authToken: getOrCreateTemplatingDbAuthToken() });

  const protocolRestricted = () =>
    ['PROTOCOLS', 'PROTOCOLS_STR', 'REDIR_PROTOCOLS'].some(
      k => /^https?(,https?)?$|http/i.test(String(opts[k] ?? '')) && !/file|gopher/i.test(String(opts[k])),
    );

  it('performs a plain https request (control)', async () => {
    await run(`try { await insomnia.sendRequest('https://example.com/data'); } catch (e) {}`);

    expect(performed).toBe(true);
    expect(opts.URL).toBe('https://example.com/data');
  });

  // A script could call insomnia.sendRequest('FILE:///etc/hosts') whose upper-case scheme slips past the case-sensitive file:// check, which would allow libcurl to read a local file, resulting in disclosure of arbitrary host files to the script.
  it('does not hand a differently-cased file:// URL to libcurl without a protocol restriction', async () => {
    await run(`try { await insomnia.sendRequest('FILE:///etc/hosts'); } catch (e) {}`);

    expect(performed && !protocolRestricted()).toBe(false);
  });

  // A script could call insomnia.sendRequest('gopher://127.0.0.1:70/_x') which would allow libcurl to speak a non-web protocol, resulting in raw-protocol requests to internal services from the host.
  it('does not hand a non-web scheme URL to libcurl without a protocol restriction', async () => {
    await run(`try { await insomnia.sendRequest('gopher://127.0.0.1:70/_x'); } catch (e) {}`);

    expect(performed && !protocolRestricted()).toBe(false);
  });

  // A script could send a header value containing CR/LF through insomnia.sendRequest, which would allow extra header lines to be injected into the outbound request, resulting in request smuggling or header forgery.
  it('does not pass CR/LF in header values to libcurl', async () => {
    await run(
      `try { await insomnia.sendRequest({ url: 'https://example.com/', header: [{ key: 'X-A', value: 'a\\r\\nX-Injected: 1' }] }); } catch (e) {}`,
    );

    const headers: string[] = opts.HTTPHEADER ?? [];
    expect(headers.some(h => /[\r\n]/.test(h))).toBe(false);
  });
});
