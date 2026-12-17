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

describe('environment unset from a script', () => {
  it('removes an ordinary key via insomnia.environment.unset (control)', async () => {
    const result = await runScriptInQuickJs({
      script: `insomnia.environment.unset('foo');`,
      context: contextWithVault(),
    });

    expect((result.environment.data as Record<string, unknown>).foo).toBeUndefined();
    expect((result.environment.data as Record<string, unknown>)[vaultKey]).toEqual({ token: 'enc-secret' });
  });

  // A script could call the raw __envUnset bridge global with the reserved "__insomnia_vault" key, which would allow deleting the vault store from the environment, resulting in the user's vault secrets being dropped from later renders and persisted saves.
  it('does not let a script delete the reserved vault key through the raw unset global', async () => {
    const result = await runScriptInQuickJs({
      script: `__envUnset('${vaultKey}');`,
      context: contextWithVault(),
    });

    expect((result.environment.data as Record<string, unknown>)[vaultKey]).toEqual({ token: 'enc-secret' });
  });

  // A script could call insomnia.environment.unset with the reserved "__insomnia_vault" key, which would allow deleting the vault store from the environment, resulting in the user's vault secrets being dropped from later renders and persisted saves.
  it('does not let insomnia.environment.unset delete the reserved vault key', async () => {
    const result = await runScriptInQuickJs({
      script: `insomnia.environment.unset('${vaultKey}');`,
      context: contextWithVault(),
    });

    expect((result.environment.data as Record<string, unknown>)[vaultKey]).toEqual({ token: 'enc-secret' });
  });

  // A script could reach the raw __envUnset bridge global with a non-string key, which would allow skipping the wrapper's String(key) coercion, resulting in host-side key coercion driven by script-controlled objects.
  it('does not expose the raw unset bridge to user code', async () => {
    const result = await runScriptInQuickJs({
      script: `insomnia.environment.set('rawUnsetType', typeof __envUnset);`,
      context: contextWithVault(),
    });

    expect((result.environment.data as Record<string, unknown>).rawUnsetType).toBe('undefined');
  });
});
