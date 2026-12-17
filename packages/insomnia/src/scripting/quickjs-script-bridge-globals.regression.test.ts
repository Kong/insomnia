import { models } from 'insomnia-data';
import { describe, expect, it } from 'vitest';

import type { RequestContext } from '../../../insomnia-scripting-environment/src/objects/interfaces';
import { runScriptInQuickJs } from './quickjs-script-engine';

const vaultKey = models.environment.vaultEnvironmentPath;

const contextWithVault = (): RequestContext => ({
  request: { _id: 'req_1', name: 'Test request', url: 'https://example.com' } as any,
  timelinePath: '',
  environment: { id: 'env_1', name: 'Base Environment', data: { foo: 'bar', [vaultKey]: { token: 'enc-secret' } } },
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

describe('raw environment and variable bridge functions', () => {
  it('still lets the public environment and variables API set and get values (control)', async () => {
    const result = await runScriptInQuickJs({
      script: `
        insomnia.environment.set('envKey', { a: 1 });
        insomnia.variables.set('varKey', 'v');
        insomnia.environment.set('envRead', insomnia.environment.get('envKey'));
        insomnia.environment.set('varRead', insomnia.variables.get('varKey'));
      `,
      context: contextWithVault(),
    });

    const data = result.environment.data as Record<string, unknown>;
    expect(data.envKey).toEqual({ a: 1 });
    expect(data.envRead).toEqual({ a: 1 });
    expect(data.varRead).toBe('v');
  });

  // A script could reach the raw __envGet/__envSet/__varGet/__varSet/__requestJSON globals, which would allow skipping the insomnia.* wrappers' normalisation and key handling, resulting in direct calls into host bridge functions with script-chosen arguments.
  it('does not expose the raw bridge globals to user code', async () => {
    const result = await runScriptInQuickJs({
      script: `
        const names = ['__envGet', '__envSet', '__varGet', '__varSet', '__requestJSON'];
        insomnia.environment.set('reachable', names.filter(n => typeof globalThis[n] !== 'undefined'));
      `,
      context: contextWithVault(),
    });

    expect((result.environment.data as Record<string, unknown>).reachable).toEqual([]);
  });

  // A script could call the raw __envSet global with a non-JSON value, which would allow skipping the wrapper's JSON.stringify normalisation, resulting in unnormalised host-side parsing and an arbitrary raw string stored as environment data.
  it('does not let a raw __envSet call store a value the wrapper would not have produced', async () => {
    const result = await runScriptInQuickJs({
      script: `
        try { __envSet('rawKey', 'not json {'); } catch (e) {}
        try { __envSet(Symbol('s'), '1'); } catch (e) {}
      `,
      context: contextWithVault(),
    });

    const data = result.environment.data as Record<string, unknown>;
    expect(data.rawKey).toBeUndefined();
    expect(Object.keys(data)).not.toContain('');
  });
});
