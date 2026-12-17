import { models, services } from 'insomnia-data';
import { beforeEach, describe, expect, it } from 'vitest';

import { generateAES256Key } from '~/common/account/crypt';
import { base64encode } from '~/common/utils/vault';
import { savePatchesMadeByScript } from '~/network/network';
import { getRuntime } from '~/runtimes';

import type { RequestContext } from '../../../insomnia-scripting-environment/src/objects/interfaces';
import { runScriptInQuickJs } from './quickjs-script-engine';

// Real DB documents, a real QuickJS run and the host's own persist step.
const setup = async () => {
  const symmetricKey = await generateAES256Key();
  await services.userSession.update({ vaultKey: base64encode(symmetricKey), vaultSalt: 'salt' });
  const workspace = await services.workspace.create();
  const baseEnvironment = await services.environment.getOrCreateForParentId(workspace._id);
  await services.environment.update(baseEnvironment, {
    data: {
      base_url: 'https://api.example.com',
      trace: 'none',
      [models.environment.vaultEnvironmentPath]: {
        token: await getRuntime().crypto.encryptSecretValue('vault-secret-value-1234', symmetricKey),
      },
    },
  });
  const request = await services.request.create({
    parentId: workspace._id,
    url: '{{ _.base_url }}/items',
    headers: [{ name: 'X-Trace', value: '{{ _.trace }}' }],
  });
  return { workspace, baseEnvironment: (await services.environment.getById(baseEnvironment._id))!, request };
};

const runScriptAndPersist = async (script: string, request: any, baseEnvironment: any) => {
  const context = {
    request: { _id: request._id, name: request.name, url: request.url } as any,
    timelinePath: '',
    environment: { id: baseEnvironment._id, name: baseEnvironment.name, data: baseEnvironment.data },
    baseEnvironment: { id: baseEnvironment._id, name: baseEnvironment.name, data: baseEnvironment.data },
    timeout: 30_000,
    settings: { timeout: 30_000 } as any,
    clientCertificates: [],
    cookieJar: { cookies: [] } as any,
    requestInfo: {} as any,
    execution: {} as any,
    logs: [],
    transientVariables: { name: 'transientVariables', data: {} },
    parentFolders: [],
  } as RequestContext;
  const output = await runScriptInQuickJs({ script, context });
  await savePatchesMadeByScript({
    mutatedContext: {
      ...output,
      cookieJar: undefined,
      environment: { ...output.environment, _id: baseEnvironment._id },
      parentFolders: [],
    } as any,
    environment: baseEnvironment,
    baseEnvironment,
    activeGlobalEnvironment: undefined,
    activeGlobalBaseEnvironment: undefined,
    originalRequestGroups: [],
  });
};

const hasDangerousKey = (value: unknown): boolean => {
  if (value === null || typeof value !== 'object') {
    return false;
  }
  return Reflect.ownKeys(value).some(
    key => key === '__proto__' || key === 'constructor' || key === 'prototype' || hasDangerousKey((value as any)[key]),
  );
};

const persistedData = async (baseEnvironment: any) =>
  (await services.environment.getById(baseEnvironment._id))!.data as Record<string, any>;

describe('script-written environment data persisted by the host', () => {
  beforeEach(async () => {
    await services.settings.getOrCreate();
  });

  it('persists a plain nested script-written environment object (control)', async () => {
    const { baseEnvironment, request } = await setup();

    await runScriptAndPersist(`insomnia.environment.set('cfg', { a: { b: 1 } });`, request, baseEnvironment);

    expect((await persistedData(baseEnvironment)).cfg).toEqual({ a: { b: 1 } });
  });

  // A script could write an environment value with a nested own "__proto__" key, which would slip past the top-level-only key filter, resulting in prototype-key data being persisted in the environment for later host merges to consume.
  it('does not persist nested __proto__/constructor/prototype keys from script-written environment data', async () => {
    const { baseEnvironment, request } = await setup();

    await runScriptAndPersist(
      `insomnia.environment.set('cfg', JSON.parse('{"a":{"__proto__":{"polluted":"yes"}},"b":{"constructor":{"prototype":{"x":1}}}}'));`,
      request,
      baseEnvironment,
    );

    const cfg = (await persistedData(baseEnvironment)).cfg;
    expect(hasDangerousKey(cfg)).toBe(false);
  });
});
