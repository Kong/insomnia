import { describe, expect, it } from 'vitest';

import type { RequestContext } from '../../../insomnia-scripting-environment/src/objects/interfaces';
import { runScriptInQuickJs } from './quickjs-script-engine';

const baseContext = (timeout = 30_000): RequestContext => ({
  request: { _id: 'req_1', name: 'Test request', url: 'https://example.com' } as any,
  timelinePath: '',
  environment: { id: 'env_1', name: 'Base Environment', data: {} },
  baseEnvironment: { id: 'env_1', name: 'Base Environment', data: {} },
  timeout,
  settings: { timeout } as any,
  clientCertificates: [],
  cookieJar: { cookies: [] } as any,
  requestInfo: {} as any,
  execution: {} as any,
  logs: [],
  transientVariables: { name: 'transientVariables', data: {} },
  parentFolders: [],
});

// A script can replace the results array with an object whose serialization misbehaves. The host
// reads results back after the script finished; that read must fail the run cleanly and never leave
// a live handle behind for runtime teardown.
describe('reading insomnia.test() results back after the script', () => {
  const hostileResults: Record<string, string> = {
    'toJSON that throws': `globalThis.__testResults = { toJSON() { throw new Error('boom'); } };`,
    'toJSON that throws a non-Error': `globalThis.__testResults = { toJSON() { throw null; } };`,
    'toJSON that spins past the deadline': `globalThis.__testResults = { toJSON() { while (true) {} } };`,
    'getter that throws': `globalThis.__testResults = { get a() { throw 1; } };`,
    'revoked proxy': `const r = Proxy.revocable({}, {}); r.revoke(); globalThis.__testResults = r.proxy;`,
    'cyclic structure': `const a = []; a.push(a); globalThis.__testResults = a;`,
    'BigInt element': `globalThis.__testResults = [10n];`,
  };
  for (const [name, script] of Object.entries(hostileResults)) {
    it(`fails the run with an ordinary error for: ${name}`, async () => {
      const faults: Error[] = [];
      let thrown: unknown;
      try {
        await runScriptInQuickJs({ script, context: baseContext(1000), onEngineFault: (e: Error) => faults.push(e) } as any);
      } catch (e) {
        thrown = e;
      }
      expect(thrown).toBeInstanceOf(Error);
      expect(faults).toEqual([]);
    }, 15_000);
  }
});

describe('reporting an error thrown by the script itself', () => {
  it('reports a thrown self-referencing object without faulting the engine', async () => {
    const faults: Error[] = [];
    await runScriptInQuickJs({
      script: `const a = {}; a.self = a; throw a;`,
      context: baseContext(),
      onEngineFault: (e: Error) => faults.push(e),
    } as any).catch(() => {});
    expect(faults).toEqual([]);
  });
});
