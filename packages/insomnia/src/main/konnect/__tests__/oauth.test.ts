import { initDatabase, services } from 'insomnia-data';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { mainDatabase } from '../../database.main';
import { discoverOIDCConfiguration, getDiscoveryUrl, login } from '../oauth';

const { secrets, browser, secretFailure } = vi.hoisted(() => ({
  secrets: new Map<string, string>(),
  secretFailure: { get: false },
  browser: { respond: undefined as undefined | ((authorizationUrl: URL) => string | Error) },
}));

vi.mock('../../ipc/secret-storage', () => ({
  getSecret: async (key: string) => {
    if (secretFailure.get) {
      throw new Error('keychain unavailable');
    }
    return secrets.get(key) ?? null;
  },
  setSecret: async (key: string, value: string) => void secrets.set(key, value),
  deleteSecret: async (key: string) => void secrets.delete(key),
}));

vi.mock('../../network/o-auth-2/get-token', async importOriginal => ({
  ...(await importOriginal<Record<string, unknown>>()),
  showOAuthAuthorizationModal: vi.fn(),
  hideOAuthAuthorizationModal: vi.fn(),
  // The relay URL carries the real authorization URL so the fake browser can answer it.
  encryptOAuthUrl: (authorizationUrl: string) => ({
    relayUrl: authorizationUrl,
    decryptOAuthResult: (result: { redirectUrl: string }) => result.redirectUrl,
  }),
}));

vi.mock('~/main/authorize-user-in-default-browser', () => ({
  authorizeUserInDefaultBrowser: async ({ url }: { url: string }) => {
    const answer = browser.respond!(new URL(url));
    if (answer instanceof Error) {
      throw answer;
    }
    return { redirectUrl: answer };
  },
}));

const ORG_ID = 'org_konnect_acc_1';
const AUTH_SERVER = 'https://konnect-global.us.identity.konghq.com';
const REDIRECT_URI = 'https://app.insomnia.rest/oauth/redirect';

const discoveryDocument = {
  authorization_endpoint: `${AUTH_SERVER}/auth/authorize`,
  token_endpoint: `${AUTH_SERVER}/auth/token`,
  registration_endpoint: `${AUTH_SERVER}/auth/register`,
  grant_types_supported: ['authorization_code', 'refresh_token', 'client_credentials'],
  response_types_supported: ['code'],
  scopes_supported: ['openid', 'offline_access', 'konnect:read', 'konnect:write', 'email'],
  code_challenge_methods_supported: ['S256'],
  token_endpoint_auth_methods_supported: ['none', 'client_secret_post'],
};

type Handler = (init: RequestInit | undefined) => { status?: number; body?: unknown };
let routes: Record<string, Handler>;
let calls: { url: string; init?: RequestInit }[];

const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });

const installFetch = () =>
  vi.stubGlobal(
    'fetch',
    vi.fn(async (url: string, init?: RequestInit) => {
      calls.push({ url, init });
      const handler = routes[url];
      if (!handler) {
        throw new Error(`unexpected fetch ${url}`);
      }
      const { status = 200, body = {} } = handler(init);
      return json(body, status);
    }),
  );

const bodyOf = (init: RequestInit | undefined) => Object.fromEntries(new URLSearchParams(String(init?.body)));
const callsTo = (url: string) => calls.filter(c => c.url === url);

const approve = (authorizationUrl: URL, overrides: Record<string, string> = {}) => {
  const redirect = new URL(REDIRECT_URI);
  redirect.searchParams.set('code', 'auth-code');
  redirect.searchParams.set('state', authorizationUrl.searchParams.get('state')!);
  Object.entries(overrides).forEach(([k, v]) => redirect.searchParams.set(k, v));
  return redirect.toString();
};

beforeEach(async () => {
  await initDatabase(mainDatabase, { inMemoryOnly: true }, true);
  secrets.clear();
  calls = [];
  routes = {
    [getDiscoveryUrl()]: () => ({ body: discoveryDocument }),
    [discoveryDocument.registration_endpoint]: () => ({
      status: 201,
      body: { client_id: 'client-1', client_secret: 'secret-1', client_secret_expires_at: 0 },
    }),
    [discoveryDocument.token_endpoint]: () => ({
      body: { access_token: 'access-1', refresh_token: 'refresh-1', expires_in: 3600, token_type: 'Bearer' },
    }),
  };
  browser.respond = approve;
  installFetch();
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.clearAllMocks();
});

describe('discoverOIDCConfiguration', () => {
  it('reads the well-known document from the global auth server', async () => {
    const config = await discoverOIDCConfiguration();
    expect(callsTo(`${AUTH_SERVER}/auth/.well-known/openid-configuration`)).toHaveLength(1);
    expect(config.tokenEndpoint).toBe(discoveryDocument.token_endpoint);
    expect(config.scope).toBe('openid konnect:read konnect:write offline_access');
  });

  it('drops optional scopes the server does not support', async () => {
    routes[getDiscoveryUrl()] = () => ({
      body: { ...discoveryDocument, scopes_supported: ['openid', 'konnect:read'] },
    });
    expect((await discoverOIDCConfiguration()).scope).toBe('openid konnect:read');
  });

  it.each([
    ['registration endpoint', { registration_endpoint: undefined }],
    ['refresh_token grant', { grant_types_supported: ['authorization_code'] }],
    ['code response type', { response_types_supported: ['token'] }],
    ['S256 PKCE', { code_challenge_methods_supported: ['plain'] }],
    ['a usable token endpoint auth method', { token_endpoint_auth_methods_supported: ['private_key_jwt'] }],
    ['required scope', { scopes_supported: ['openid'] }],
  ])('rejects a server without %s', async (_name, patch) => {
    routes[getDiscoveryUrl()] = () => ({ body: { ...discoveryDocument, ...patch } });
    await expect(discoverOIDCConfiguration()).rejects.toMatchObject({ code: 'unsupported_server' });
  });

  it.each([
    [['none', 'client_secret_basic', 'client_secret_post'], 'none'],
    [['client_secret_post', 'client_secret_basic'], 'client_secret_basic'],
    [['client_secret_post'], 'client_secret_post'],
    [undefined, 'none'],
  ])('picks the token endpoint auth method from %j: %s', async (supported, expected) => {
    routes[getDiscoveryUrl()] = () => ({
      body: { ...discoveryDocument, token_endpoint_auth_methods_supported: supported },
    });
    expect((await discoverOIDCConfiguration()).tokenEndpointAuthMethod).toBe(expected);
  });

  it('reports an unreachable server', async () => {
    routes[getDiscoveryUrl()] = () => ({ status: 503 });
    await expect(discoverOIDCConfiguration()).rejects.toMatchObject({ code: 'discovery_failed' });
  });
});

describe('login', () => {
  it('registers a client, exchanges the code with PKCE and stores the token under the Konnect organization', async () => {
    let authorizationUrl!: URL;
    browser.respond = url => {
      authorizationUrl = url;
      return approve(url);
    };

    expect(await login(ORG_ID)).toEqual({ ok: true });

    const registration = JSON.parse(String(callsTo(discoveryDocument.registration_endpoint)[0].init?.body));
    expect(registration).toEqual({
      client_name: 'Insomnia',
      application_type: 'machine',
      grant_types: ['authorization_code', 'refresh_token'],
      token_endpoint_auth_method: 'none',
      response_types: ['code'],
      redirect_uris: [REDIRECT_URI],
      scope: 'openid konnect:read konnect:write offline_access',
    });
    const stored = JSON.parse(secrets.get('konnectDynamicOAuthClient')!);
    expect(stored).toMatchObject({ clientId: 'client-1', tokenEndpointAuthMethod: 'none' });
    expect(stored).not.toHaveProperty('clientSecret');

    expect(authorizationUrl.searchParams.get('client_id')).toBe('client-1');
    expect(authorizationUrl.searchParams.get('code_challenge_method')).toBe('S256');
    const exchange = bodyOf(callsTo(discoveryDocument.token_endpoint)[0].init);
    expect(exchange).toMatchObject({
      grant_type: 'authorization_code',
      code: 'auth-code',
      client_id: 'client-1',
      redirect_uri: REDIRECT_URI,
    });
    expect(exchange.code_verifier).toBeTruthy();
    expect(exchange).not.toHaveProperty('client_secret');

    const token = await services.oAuth2Token.getByParentId(ORG_ID);
    expect(token).toMatchObject({ accessToken: 'access-1', refreshToken: 'refresh-1' });
    expect(token!.expiresAt).toBeGreaterThan(Date.now());
  });

  it('registers a confidential client and authenticates the token request with client_secret_basic', async () => {
    routes[getDiscoveryUrl()] = () => ({
      body: {
        ...discoveryDocument,
        token_endpoint_auth_methods_supported: ['client_secret_post', 'client_secret_basic'],
      },
    });
    expect(await login(ORG_ID)).toEqual({ ok: true });

    const registration = JSON.parse(String(callsTo(discoveryDocument.registration_endpoint)[0].init?.body));
    expect(registration.token_endpoint_auth_method).toBe('client_secret_basic');
    expect(JSON.parse(secrets.get('konnectDynamicOAuthClient')!)).toMatchObject({
      clientId: 'client-1',
      clientSecret: 'secret-1',
      tokenEndpointAuthMethod: 'client_secret_basic',
    });

    const { init } = callsTo(discoveryDocument.token_endpoint)[0];
    expect((init?.headers as Record<string, string>).Authorization).toBe(
      `Basic ${Buffer.from('client-1:secret-1').toString('base64')}`,
    );
    const exchange = bodyOf(init);
    expect(exchange).not.toHaveProperty('client_secret');
    expect(exchange).not.toHaveProperty('client_id');
  });

  it('authenticates the token request with client_secret_post when it is the only secret method', async () => {
    routes[getDiscoveryUrl()] = () => ({
      body: { ...discoveryDocument, token_endpoint_auth_methods_supported: ['client_secret_post'] },
    });
    expect(await login(ORG_ID)).toEqual({ ok: true });

    const { init } = callsTo(discoveryDocument.token_endpoint)[0];
    expect((init?.headers as Record<string, string>).Authorization).toBeUndefined();
    expect(bodyOf(init)).toMatchObject({ client_id: 'client-1', client_secret: 'secret-1' });
  });

  it('fails registration when a confidential client gets no client_secret', async () => {
    routes[getDiscoveryUrl()] = () => ({
      body: { ...discoveryDocument, token_endpoint_auth_methods_supported: ['client_secret_basic'] },
    });
    routes[discoveryDocument.registration_endpoint] = () => ({ status: 201, body: { client_id: 'client-1' } });
    expect(await login(ORG_ID)).toMatchObject({ ok: false, code: 'registration_failed' });
    expect(secrets.has('konnectDynamicOAuthClient')).toBe(false);
  });

  it('registers again when the stored client uses a different auth method than the server now prefers', async () => {
    secrets.set(
      'konnectDynamicOAuthClient',
      JSON.stringify({
        authServer: AUTH_SERVER,
        redirectUri: REDIRECT_URI,
        scope: 'openid konnect:read konnect:write offline_access',
        clientId: 'old',
        clientSecret: 's',
        tokenEndpointAuthMethod: 'client_secret_post',
      }),
    );
    await login(ORG_ID);
    expect(callsTo(discoveryDocument.registration_endpoint)).toHaveLength(1);
    expect(JSON.parse(secrets.get('konnectDynamicOAuthClient')!)).toMatchObject({
      clientId: 'client-1',
      tokenEndpointAuthMethod: 'none',
    });
  });

  it('reuses the registered client on the next login', async () => {
    await login(ORG_ID);
    await login(ORG_ID);
    expect(callsTo(discoveryDocument.registration_endpoint)).toHaveLength(1);
  });

  it('saves the redirect uri and scope with the registered client', async () => {
    await login(ORG_ID);
    expect(JSON.parse(secrets.get('konnectDynamicOAuthClient')!)).toMatchObject({
      redirectUri: REDIRECT_URI,
      scope: 'openid konnect:read konnect:write offline_access',
    });
  });

  it.each([
    ['redirect uri', { redirectUri: 'https://other.example/oauth/redirect' }],
    ['scope', { scope: 'openid konnect:read' }],
    ['redirect uri (missing)', { redirectUri: undefined }],
    ['scope (missing)', { scope: undefined }],
  ])('registers again when the stored client has a different %s', async (_name, override) => {
    secrets.set(
      'konnectDynamicOAuthClient',
      JSON.stringify({
        authServer: AUTH_SERVER,
        redirectUri: REDIRECT_URI,
        scope: 'openid konnect:read konnect:write offline_access',
        clientId: 'old',
        tokenEndpointAuthMethod: 'none',
        ...override,
      }),
    );
    await login(ORG_ID);
    expect(callsTo(discoveryDocument.registration_endpoint)).toHaveLength(1);
    expect(JSON.parse(secrets.get('konnectDynamicOAuthClient')!).clientId).toBe('client-1');
  });

  it('registers again once the stored client secret has expired', async () => {
    secrets.set(
      'konnectDynamicOAuthClient',
      JSON.stringify({
        authServer: AUTH_SERVER,
        redirectUri: REDIRECT_URI,
        scope: 'openid konnect:read konnect:write offline_access',
        clientId: 'stale',
        clientSecret: 's',
        tokenEndpointAuthMethod: 'none',
        clientSecretExpiresAt: Math.floor(Date.now() / 1000) - 10,
      }),
    );
    await login(ORG_ID);
    expect(callsTo(discoveryDocument.registration_endpoint)).toHaveLength(1);
    expect(JSON.parse(secrets.get('konnectDynamicOAuthClient')!).clientId).toBe('client-1');
  });

  it('reports a rejected registration with the server message', async () => {
    routes[discoveryDocument.registration_endpoint] = () => ({
      status: 400,
      body: { error: 'invalid_redirect_uri', message: 'redirect not allowed' },
    });
    expect(await login(ORG_ID)).toMatchObject({
      ok: false,
      code: 'registration_failed',
      message: expect.stringContaining('invalid_redirect_uri'),
    });
  });

  it('maps a cancelled browser flow to the cancelled code', async () => {
    browser.respond = () => new Error('Canceled by user.');
    expect(await login(ORG_ID)).toMatchObject({ ok: false, code: 'cancelled' });
    expect(await services.oAuth2Token.getByParentId(ORG_ID)).toBeFalsy();
  });

  it('reports an access_denied redirect', async () => {
    browser.respond = url => {
      const redirect = new URL(REDIRECT_URI);
      redirect.searchParams.set('error', 'access_denied');
      redirect.searchParams.set('state', url.searchParams.get('state')!);
      return redirect.toString();
    };
    expect(await login(ORG_ID)).toMatchObject({ ok: false, code: 'authorization_denied' });
  });

  it('reports a secret storage failure separately from authorization failures', async () => {
    secretFailure.get = true;
    try {
      expect(await login(ORG_ID)).toMatchObject({ ok: false, code: 'secret_storage_failed' });
    } finally {
      secretFailure.get = false;
    }
  });

  it('rejects a redirect with a mismatched state', async () => {
    browser.respond = url => approve(url, { state: 'forged' });
    expect(await login(ORG_ID)).toMatchObject({ ok: false, code: 'state_mismatch' });
    expect(callsTo(discoveryDocument.token_endpoint)).toHaveLength(0);
  });

  it('reports a failed token exchange and forgets a client the server rejects', async () => {
    routes[discoveryDocument.token_endpoint] = () => ({
      status: 401,
      body: { error: 'invalid_client', error_description: 'unknown client' },
    });
    expect(await login(ORG_ID)).toMatchObject({ ok: false, code: 'token_exchange_failed' });
    expect(secrets.has('konnectDynamicOAuthClient')).toBe(false);
  });
});
