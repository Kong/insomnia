import { describe, expect, it } from 'vitest';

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

const run = async (script: string) => {
  const faults: Error[] = [];
  let result: RequestContext | undefined;
  let thrown: unknown;
  try {
    const settled = new Promise<never>((_, reject) => setTimeout(() => reject(new Error('run never settled')), 5000));
    result = await Promise.race([
      runScriptInQuickJs({ script, context: baseContext(), onEngineFault: e => faults.push(e) }),
      settled,
    ]);
  } catch (e) {
    thrown = e;
  }
  return { result, thrown: thrown && String(thrown), faults: faults.map(f => f.message) };
};

// Assumed caps (none exist in the tree): total console log output <= 1 MiB, thrown error message <= 64 KiB.
const MAX_TOTAL_LOG_CHARS = 1024 * 1024;
const MAX_ERROR_MESSAGE_CHARS = 64 * 1024;

describe('QuickJS host-side copies of script output are bounded', () => {
  it('keeps small logs and a short thrown error intact (control)', async () => {
    const small = await run(`console.log('hello'); console.log('world');`);
    expect(small.thrown).toBeUndefined();
    expect(small.result?.logs.join('')).toContain('hello');

    const err = await run(`throw new Error('boom');`);
    expect(err.thrown).toContain('boom');
  });

  // A script could log the same 1 MB string reference many times, which would allow it to make the host copy and serialise each one outside the VM memory limit, resulting in host memory growth far beyond the sandbox budget.
  it('caps the total size of console logs returned to the host', async () => {
    const { result } = await run(`
      const big = 'x'.repeat(1024 * 1024);
      for (let i = 0; i < 20; i++) { console.log(big); }
    `);
    const total = (result?.logs ?? []).reduce((n, l) => n + l.length, 0);
    expect(total).toBeLessThanOrEqual(MAX_TOTAL_LOG_CHARS);
  });

  // A script could throw an error with a multi-megabyte message, which would allow it to have the host copy it unbounded into a host Error, resulting in oversized error text reaching logs and the UI.
  it('caps the length of a thrown error message copied to the host', async () => {
    const { thrown } = await run(`throw new Error('x'.repeat(4 * 1024 * 1024));`);
    expect((thrown ?? '').length).toBeLessThanOrEqual(MAX_ERROR_MESSAGE_CHARS * 2);
  });
});
