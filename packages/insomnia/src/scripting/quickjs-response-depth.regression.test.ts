import { afterEach, describe, expect, it, vi } from 'vitest';

import type { RequestContext } from '../../../insomnia-scripting-environment/src/objects/interfaces';
import { runScriptInQuickJs } from './quickjs-script-engine';

// By calling json() on a response body nested tens of thousands of levels deep, the native JSON parse could
// overflow the sandbox's stack and ignore the script timeout, resulting in a stalled script run.

const baseContext = (): RequestContext => ({
  request: { _id: 'req_1', name: 'Test request', url: 'https://example.com' } as any,
  timelinePath: '',
  environment: { id: 'env_1', name: 'Base Environment', data: {} },
  baseEnvironment: { id: 'env_1', name: 'Base Environment', data: {} },
  timeout: 3000,
  settings: { timeout: 3000 } as any,
  clientCertificates: [],
  cookieJar: { cookies: [] } as any,
  requestInfo: {} as any,
  execution: {} as any,
  logs: [],
  transientVariables: { name: 'transientVariables', data: {} },
  parentFolders: [],
});

const nested = (depth: number) => '['.repeat(depth) + ']'.repeat(depth);

const runJson = async (depth: number) => {
  vi.stubGlobal(
    'fetch',
    vi.fn().mockResolvedValue({
      ok: true,
      status: 200,
      text: async () => JSON.stringify({ code: 200, status: 'OK', headers: [], body: nested(depth), responseTime: 1 }),
    }),
  );
  const started = Date.now();
  const result = await runScriptInQuickJs({
    script: `
      const res = await insomnia.sendRequest('https://example.com');
      try {
        res.json();
        insomnia.environment.set('outcome', 'parsed');
      } catch (e) {
        insomnia.environment.set('outcome', 'error:' + String(e && e.message));
      }
    `,
    context: baseContext(),
  }).catch(e => ({ environment: { data: { outcome: `engine:${e.message}` } } }));
  return {
    elapsed: Date.now() - started,
    outcome: (result.environment.data as Record<string, string>).outcome,
  };
};

describe('response.json() on deeply nested bodies', () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('rejects a body nested 30000 deep quickly with a clear error', async () => {
    const { elapsed, outcome } = await runJson(30_000);
    expect(outcome).toMatch(/^error:.*nested too deeply/);
    expect(elapsed).toBeLessThan(1000);
  }, 5000);

  it('rejects a body nested 8000 deep quickly with a clear error', async () => {
    const { elapsed, outcome } = await runJson(8000);
    expect(outcome).toMatch(/^error:.*nested too deeply/);
    expect(elapsed).toBeLessThan(1000);
  }, 5000);

  it('still parses a body nested 500 deep', async () => {
    expect((await runJson(500)).outcome).toBe('parsed');
  }, 5000);
});
