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
  const result = await runScriptInQuickJs({ script, context: baseContext(), onEngineFault: e => faults.push(e) });
  return {
    results: (result.requestTestResults ?? []) as Record<string, unknown>[],
    faults: faults.map(f => f.message),
  };
};

const KNOWN = ['testCase', 'status', 'executionTime', 'errorMessage', 'category'];

describe('QuickJS test results reported to the host', () => {
  it('reports a result from insomnia.test() with only the known fields (control)', async () => {
    const { results, faults } = await run(`await insomnia.test('ok', () => {});`);

    expect(faults).toEqual([]);
    expect(results).toHaveLength(1);
    expect(results[0].testCase).toBe('ok');
    expect(results[0].status).toBe('passed');
    expect(Object.keys(results[0]).every(k => KNOWN.includes(k))).toBe(true);
  });

  // A script could overwrite the test results with objects carrying extra keys, including an own __proto__ key, which would allow unvalidated attacker-chosen data to pass the host's shape check, resulting in it reaching network.ts and the persisted Test Results.
  it('reports only the known fields for each test result', async () => {
    const { results } = await run(`
      globalThis.__testResults = [{
        testCase: 'x', status: 'passed', executionTime: 1, category: 'unknown',
        extra: 'smuggled',
        ['__proto__']: { polluted: true },
      }];
    `);

    expect(results).toHaveLength(1);
    const keys = Object.keys(results[0]);
    expect(keys.filter(k => !KNOWN.includes(k))).toEqual([]);
    expect(Object.prototype.hasOwnProperty.call(results[0], '__proto__')).toBe(false);
  });

  // A script could record a multi-megabyte errorMessage in a test result, which would allow it to inflate what the host keeps, resulting in an oversized Test Results payload and persisted data.
  it('bounds the size of a reported errorMessage', async () => {
    const { results } = await run(`
      globalThis.__testResults = [{
        testCase: 'big', status: 'failed', executionTime: 1, category: 'unknown',
        errorMessage: 'A'.repeat(3 * 1024 * 1024),
      }];
    `);

    expect(results).toHaveLength(1);
    expect(String(results[0].errorMessage).length).toBeLessThanOrEqual(100_000);
  });
});
