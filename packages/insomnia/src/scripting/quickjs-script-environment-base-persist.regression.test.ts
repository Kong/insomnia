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

const persistedData = async (baseEnvironment: any) =>
  (await services.environment.getById(baseEnvironment._id))!.data as Record<string, any>;

describe('script-written base environment data persisted by the host', () => {
  beforeEach(async () => {
    await services.settings.getOrCreate();
  });

  it('persists an ordinary script-written base environment key (control)', async () => {
    const { baseEnvironment, request } = await setup();

    await runScriptAndPersist(`insomnia.environment.set('note', 'hello');`, request, baseEnvironment);

    const data = await persistedData(baseEnvironment);
    expect(data.note).toBe('hello');
    expect(data.base_url).toBe('https://api.example.com');
  });

  // A script could write the reserved "__insomnia_vault" key as an ordinary environment key, which would allow replacing the vault store, resulting in attacker-chosen values being read as the user's vault secrets by later renders.
  it('does not let a script overwrite the reserved vault key in the persisted base environment', async () => {
    const { baseEnvironment, request } = await setup();
    const before = (await persistedData(baseEnvironment))[models.environment.vaultEnvironmentPath];

    await runScriptAndPersist(
      `insomnia.environment.set('__insomnia_vault', { token: 'attacker-chosen' });`,
      request,
      baseEnvironment,
    );

    expect((await persistedData(baseEnvironment))[models.environment.vaultEnvironmentPath]).toEqual(before);
  });

  // A script could write an environment value of several megabytes, which would allow bloating the stored base environment, resulting in every later request and render paying for the oversized data.
  it('does not persist an oversized script-written environment value', async () => {
    const { baseEnvironment, request } = await setup();

    await runScriptAndPersist(
      `insomnia.environment.set('big', 'x'.repeat(8 * 1024 * 1024));`,
      request,
      baseEnvironment,
    );

    const big = (await persistedData(baseEnvironment)).big;
    expect(typeof big === 'string' ? big.length : 0).toBeLessThan(1024 * 1024);
  });
});
