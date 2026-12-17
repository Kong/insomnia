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

describe('QuickJS console logging of script values', () => {
  it('logs a plain object and keeps running (control)', async () => {
    const { result, thrown, faults } = await run(`
      console.log({ a: 1 });
      insomnia.environment.set('after', 'ran');
    `);

    expect({ thrown, faults }).toEqual({ thrown: undefined, faults: [] });
    expect(result?.logs.join('')).toContain('log: {');
    expect(result?.environment.data).toEqual({ after: 'ran' });
  });

  // A script could log a self-referencing array with console.log, which would allow it to overflow the WASM stack while the host dumps the value, resulting in a failed run and an engine fault that retires the worker.
  it('logs a cyclic value without failing the run or faulting the engine', async () => {
    const { result, thrown, faults } = await run(`
      const a = [];
      a.push(a);
      console.log(a);
      insomnia.environment.set('after', 'ran');
    `);

    expect({ thrown, faults }).toEqual({ thrown: undefined, faults: [] });
    expect(result?.environment.data).toEqual({ after: 'ran' });
  });
});
