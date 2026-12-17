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

describe('QuickJS handling of server-controlled response bodies', () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  // Only the outermost host boundary (the protocol handler that feeds curl) is stubbed to return the remote server's body.
  const stubHostFetch = (body: string) =>
    vi.stubGlobal(
      'fetch',
      vi.fn().mockResolvedValue({
        ok: true,
        status: 200,
        text: () => Promise.resolve(JSON.stringify({ code: 200, status: 'OK', headers: [], body, responseTime: 1 })),
      }),
    );

  const script = `
    const response = await insomnia.sendRequest('https://example.com/data');
    let parsed;
    try { parsed = response.json(); } catch (e) { insomnia.environment.set('parseError', true); }
    insomnia.environment.set('parsed', parsed !== undefined);
  `;

  const run = async () => {
    const faults: Error[] = [];
    let result: RequestContext | undefined;
    let thrown: unknown;
    try {
      // A host-side stack overflow escapes the run as an unhandled rejection and the run never settles.
      const settled = new Promise<never>((_, reject) => setTimeout(() => reject(new Error('run never settled')), 3000));
      result = await Promise.race([
        runScriptInQuickJs({ script, context: baseContext(), onEngineFault: e => faults.push(e) }),
        settled,
      ]);
    } catch (e) {
      thrown = e;
    }
    return { result, thrown, faults };
  };

  it('parses a shallow JSON response body (control)', async () => {
    stubHostFetch('[[[1]]]');

    const { result, thrown, faults } = await run();

    expect({ thrown, faults }).toEqual({ thrown: undefined, faults: [] });
    expect(result?.environment.data).toEqual({ parsed: true });
  });

  // A script could call response.json() on a deeply nested JSON body served by a remote host, which would allow that server to overflow the WASM stack outside the script's own error handling, resulting in a host exception or engine fault on every send.
  it('contains a deeply nested JSON response body as a script error without a host exception or engine fault', async () => {
    const depth = 50_000;
    stubHostFetch('['.repeat(depth) + ']'.repeat(depth));

    const { result, thrown, faults } = await run();

    expect({ thrown: thrown && String(thrown), faults: faults.map(f => f.message) }).toEqual({
      thrown: undefined,
      faults: [],
    });
    expect(result?.environment.data).toEqual({ parseError: true, parsed: false });

    // The engine is still usable afterwards.
    stubHostFetch('[1]');
    const next = await run();
    expect(next.result?.environment.data).toEqual({ parsed: true });
  });
});
