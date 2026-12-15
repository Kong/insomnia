import { afterEach, describe, expect, it, vi } from 'vitest';

import type { RequestContext } from '../../../insomnia-scripting-environment/src/objects/interfaces';
import { runScriptInQuickJs } from './quickjs-script-engine';

// By retaining many large sendRequest response bodies inside one script run, the host could push far more
// data into the sandbox than its memory limit is meant to allow, resulting in unbounded memory use.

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

const stubFetchWithBody = (body: string) =>
  vi.stubGlobal(
    'fetch',
    vi.fn().mockImplementation(async () => ({
      ok: true,
      status: 200,
      text: async () => JSON.stringify({ code: 200, status: 'OK', headers: [], body, responseTime: 1 }),
    })),
  );

const MB = 1024 * 1024;

// Sends `count` requests one after another, keeping every body, and reports the outcome.
const retainScript = (count: number) => `
  const kept = [];
  try {
    for (let i = 0; i < ${count}; i++) {
      const res = await insomnia.sendRequest('https://example.com');
      kept.push(res.body);
    }
    insomnia.environment.set('outcome', 'ok:' + kept.length);
  } catch (e) {
    insomnia.environment.set('outcome', 'error:' + String(e && e.message) + ':kept=' + kept.length);
  }
`;

const run = async (script: string) => {
  const result = await runScriptInQuickJs({ script, context: baseContext() });
  return (result.environment.data as Record<string, string>).outcome;
};

describe('sendRequest response size limits', () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('rejects retaining eight 10 MB responses instead of succeeding past the memory limit', async () => {
    stubFetchWithBody('a'.repeat(10 * MB));
    const outcome = await run(retainScript(8));
    expect(outcome).toMatch(/^error:.*(too large|exceeds the limit)/);
  }, 30_000);

  it('rejects a single response larger than the per-response limit', async () => {
    stubFetchWithBody('a'.repeat(10 * MB));
    expect(await run(retainScript(1))).toMatch(/^error:.*too large.*kept=0$/);
  }, 30_000);

  it('rejects once the cumulative per-run budget is spent, keeping the earlier responses', async () => {
    stubFetchWithBody('a'.repeat(6 * MB));
    expect(await run(retainScript(5))).toMatch(/^error:.*total response size.*kept=2$/);
  }, 30_000);

  it('still returns a normal small response', async () => {
    stubFetchWithBody('hello');
    expect(await run(retainScript(1))).toBe('ok:1');
  });

  it('still allows several small responses in one run', async () => {
    stubFetchWithBody('a'.repeat(100_000));
    expect(await run(retainScript(20))).toBe('ok:20');
  });
});
