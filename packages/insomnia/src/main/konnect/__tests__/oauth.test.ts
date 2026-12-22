import { initDatabase, services } from 'insomnia-data';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { mainDatabase } from '../../database.main';
import {
  clearOIDCConfigurationCache,
  discoverOIDCConfiguration,
  getDiscoveryUrl,
  getOrRefreshAccessToken,
  getTokenStatus,
  login,
  logout,
} from '../oauth';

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
  clearOIDCConfigurationCache();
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

  it('caches the configuration until the TTL expires', async () => {
    vi.useFakeTimers();
    try {
      await discoverOIDCConfiguration();
      await discoverOIDCConfiguration();
      expect(callsTo(getDiscoveryUrl())).toHaveLength(1);

      vi.advanceTimersByTime(60 * 60 * 1000 + 1);
      await discoverOIDCConfiguration();
      expect(callsTo(getDiscoveryUrl())).toHaveLength(2);
    } finally {
      vi.useRealTimers();
    }
  });

  it('does not cache failures', async () => {
    routes[getDiscoveryUrl()] = () => ({ status: 503 });
    await expect(discoverOIDCConfiguration()).rejects.toMatchObject({ code: 'discovery_failed' });
    routes[getDiscoveryUrl()] = () => ({ body: discoveryDocument });
    await expect(discoverOIDCConfiguration()).resolves.toMatchObject({
      tokenEndpoint: discoveryDocument.token_endpoint,
    });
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

  it('reports expired when the access token is stale and no refresh token is stored', async () => {
    const token = await services.oAuth2Token.getOrCreateByParentId(ORG_ID);
    await services.oAuth2Token.update(token, { accessToken: 'stale', expiresAt: Date.now() - 1000 });
    expect((await getTokenStatus(ORG_ID)).state).toBe('expired');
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

describe('getOrRefreshAccessToken', () => {
  const seedClient = (client: Record<string, unknown> = {}) =>
    secrets.set(
      'konnectDynamicOAuthClient',
      JSON.stringify({
        authServer: AUTH_SERVER,
        redirectUri: REDIRECT_URI,
        scope: 'openid konnect:read konnect:write offline_access',
        clientId: 'client-1',
        tokenEndpointAuthMethod: 'none',
        ...client,
      }),
    );
  const seedToken = async (patch: Record<string, unknown>) => {
    const token = await services.oAuth2Token.getOrCreateByParentId(ORG_ID);
    await services.oAuth2Token.update(token, patch);
  };
  // getOrRefreshAccessToken takes the stored token, so read it from the DB like the caller does.
  const refreshStoredToken = async (rejectedToken?: string) => {
    const token = await services.oAuth2Token.getByParentId(ORG_ID);
    return getOrRefreshAccessToken(token!, rejectedToken);
  };

  it('returns a still-valid token without calling the network', async () => {
    const expiresAt = Date.now() + 3_600_000;
    await seedToken({ accessToken: 'valid', refreshToken: 'r', expiresAt });
    expect(await refreshStoredToken()).toEqual({ accessToken: 'valid', expiresAt });
    expect(calls).toHaveLength(0);
  });

  it('refreshes an expired token and keeps the refresh token when none is rotated in', async () => {
    seedClient();
    await seedToken({ accessToken: 'old', refreshToken: 'refresh-1', expiresAt: Date.now() - 1000 });
    routes[discoveryDocument.token_endpoint] = () => ({ body: { access_token: 'new', expires_in: 3600 } });

    expect((await refreshStoredToken())?.accessToken).toBe('new');

    expect(bodyOf(callsTo(discoveryDocument.token_endpoint)[0].init)).toMatchObject({
      grant_type: 'refresh_token',
      refresh_token: 'refresh-1',
      client_id: 'client-1',
    });
    expect(await services.oAuth2Token.getByParentId(ORG_ID)).toMatchObject({
      accessToken: 'new',
      refreshToken: 'refresh-1',
    });
  });

  it('refreshes with client_secret_basic for a stored confidential client', async () => {
    seedClient({ clientSecret: 'secret-1', tokenEndpointAuthMethod: 'client_secret_basic' });
    await seedToken({ accessToken: 'old', refreshToken: 'refresh-1', expiresAt: Date.now() - 1000 });
    routes[getDiscoveryUrl()] = () => ({
      body: { ...discoveryDocument, token_endpoint_auth_methods_supported: ['client_secret_basic'] },
    });
    routes[discoveryDocument.token_endpoint] = () => ({ body: { access_token: 'new', expires_in: 3600 } });

    expect((await refreshStoredToken())?.accessToken).toBe('new');

    const { init } = callsTo(discoveryDocument.token_endpoint)[0];
    expect((init?.headers as Record<string, string>).Authorization).toBe(
      `Basic ${Buffer.from('client-1:secret-1').toString('base64')}`,
    );
    const body = bodyOf(init);
    expect(body).toMatchObject({ grant_type: 'refresh_token', refresh_token: 'refresh-1' });
    expect(body).not.toHaveProperty('client_secret');
    expect(body).not.toHaveProperty('client_id');
  });

  it('refreshes with client_secret_post for a stored confidential client', async () => {
    seedClient({ clientSecret: 'secret-1', tokenEndpointAuthMethod: 'client_secret_post' });
    await seedToken({ accessToken: 'old', refreshToken: 'refresh-1', expiresAt: Date.now() - 1000 });
    routes[getDiscoveryUrl()] = () => ({
      body: { ...discoveryDocument, token_endpoint_auth_methods_supported: ['client_secret_post'] },
    });
    routes[discoveryDocument.token_endpoint] = () => ({ body: { access_token: 'new', expires_in: 3600 } });

    expect((await refreshStoredToken())?.accessToken).toBe('new');

    const { init } = callsTo(discoveryDocument.token_endpoint)[0];
    expect((init?.headers as Record<string, string>).Authorization).toBeUndefined();
    expect(bodyOf(init)).toMatchObject({ client_id: 'client-1', client_secret: 'secret-1' });
  });

  it('returns null without calling the network when the stored client has no auth method', async () => {
    secrets.set(
      'konnectDynamicOAuthClient',
      JSON.stringify({ authServer: AUTH_SERVER, clientId: 'legacy', clientSecret: 's' }),
    );
    await seedToken({ accessToken: 'old', refreshToken: 'refresh-1', expiresAt: Date.now() - 1000 });

    expect(await refreshStoredToken()).toBeNull();
    expect(calls).toHaveLength(0);
  });

  it('stores a rotated refresh token', async () => {
    seedClient();
    await seedToken({ accessToken: 'old', refreshToken: 'refresh-1', expiresAt: Date.now() - 1000 });
    routes[discoveryDocument.token_endpoint] = () => ({
      body: { access_token: 'new', refresh_token: 'refresh-2', expires_in: 3600 },
    });
    await refreshStoredToken();
    expect((await services.oAuth2Token.getByParentId(ORG_ID))?.refreshToken).toBe('refresh-2');
  });

  it('shares one refresh between concurrent callers', async () => {
    seedClient();
    await seedToken({ accessToken: 'old', refreshToken: 'refresh-1', expiresAt: Date.now() - 1000 });
    routes[discoveryDocument.token_endpoint] = () => ({ body: { access_token: 'new', expires_in: 3600 } });

    const results = await Promise.all([refreshStoredToken(), refreshStoredToken(), refreshStoredToken()]);

    expect(results.every(r => r?.accessToken === 'new')).toBe(true);
    expect(callsTo(discoveryDocument.token_endpoint)).toHaveLength(1);
  });

  describe('with a token the API rejected', () => {
    const seedValidToken = (accessToken: string) =>
      seedToken({ accessToken, refreshToken: 'refresh-1', expiresAt: Date.now() + 3_600_000 });

    it('refreshes it even though it has not expired', async () => {
      seedClient();
      await seedValidToken('rejected');
      routes[discoveryDocument.token_endpoint] = () => ({ body: { access_token: 'new', expires_in: 3600 } });

      expect((await refreshStoredToken('rejected'))?.accessToken).toBe('new');
      expect(callsTo(discoveryDocument.token_endpoint)).toHaveLength(1);
    });

    it('returns the replacement without refreshing again when it was already replaced', async () => {
      await seedValidToken('replacement');

      expect((await refreshStoredToken('rejected'))?.accessToken).toBe('replacement');
      expect(calls).toHaveLength(0);
    });

    it('shares one refresh between concurrent callers that were all rejected', async () => {
      seedClient();
      await seedValidToken('rejected');
      routes[discoveryDocument.token_endpoint] = () => ({ body: { access_token: 'new', expires_in: 3600 } });

      const results = await Promise.all([1, 2, 3].map(() => refreshStoredToken('rejected')));

      expect(results.every(r => r?.accessToken === 'new')).toBe(true);
      expect(callsTo(discoveryDocument.token_endpoint)).toHaveLength(1);
    });

    it('refreshes for a rejected caller that joined a call started before the rejection', async () => {
      seedClient();
      await seedValidToken('rejected');
      routes[discoveryDocument.token_endpoint] = () => ({ body: { access_token: 'new', expires_in: 3600 } });

      const [plain, rejected] = await Promise.all([refreshStoredToken(), refreshStoredToken('rejected')]);

      expect(plain?.accessToken).toBe('rejected');
      expect(rejected?.accessToken).toBe('new');
      expect(callsTo(discoveryDocument.token_endpoint)).toHaveLength(1);
    });
  });

  it('signs in again with the browser when the refresh token is rejected', async () => {
    seedClient();
    await seedToken({ accessToken: 'old', refreshToken: 'revoked', expiresAt: Date.now() - 1000 });
    routes[discoveryDocument.token_endpoint] = init =>
      bodyOf(init).grant_type === 'refresh_token'
        ? { status: 400, body: { error: 'invalid_grant' } }
        : { body: { access_token: 'access-2', refresh_token: 'refresh-2', expires_in: 3600 } };

    expect((await refreshStoredToken())?.accessToken).toBe('access-2');
    expect(await services.oAuth2Token.getByParentId(ORG_ID)).toMatchObject({
      accessToken: 'access-2',
      refreshToken: 'refresh-2',
    });
  });

  it('forgets a revoked client on refresh and signs in again with a freshly registered one', async () => {
    seedClient({ clientId: 'revoked-client' });
    await seedToken({ accessToken: 'old', refreshToken: 'refresh-1', expiresAt: Date.now() - 1000 });
    routes[discoveryDocument.token_endpoint] = init =>
      bodyOf(init).client_id === 'revoked-client'
        ? { status: 401, body: { error: 'invalid_client' } }
        : { body: { access_token: 'access-2', refresh_token: 'refresh-2', expires_in: 3600 } };

    expect((await refreshStoredToken())?.accessToken).toBe('access-2');

    expect(callsTo(discoveryDocument.registration_endpoint)).toHaveLength(1);
    expect(JSON.parse(secrets.get('konnectDynamicOAuthClient')!).clientId).toBe('client-1');
  });

  it('clears the rejected refresh token but keeps the token record when signing in again fails', async () => {
    seedClient();
    await seedToken({ accessToken: 'old', refreshToken: 'revoked', expiresAt: Date.now() - 1000 });
    routes[discoveryDocument.token_endpoint] = () => ({ status: 400, body: { error: 'invalid_grant' } });
    browser.respond = () => new Error('Canceled by user.');

    await expect(refreshStoredToken()).rejects.toMatchObject({ code: 'cancelled' });
    // The record stays so OAuth is still treated as configured and does not fall back to a PAT,
    // but the rejected refresh token is dropped so it is not retried.
    const stored = await services.oAuth2Token.getByParentId(ORG_ID);
    expect(stored).toBeTruthy();
    expect(stored?.refreshToken).toBe('');
  });

  it('keeps a refresh token stored by a concurrent sign in when the refresh is rejected', async () => {
    seedClient();
    await seedToken({ accessToken: 'old', refreshToken: 'rejected', expiresAt: Date.now() - 1000 });
    const stale = (await services.oAuth2Token.getByParentId(ORG_ID))!;
    await seedToken({ accessToken: 'new', refreshToken: 'newer', expiresAt: Date.now() + 3_600_000 });
    routes[discoveryDocument.token_endpoint] = () => ({ status: 400, body: { error: 'invalid_grant' } });
    const respond = vi.fn(() => new Error('Canceled by user.'));
    browser.respond = respond;
    await expect(getOrRefreshAccessToken(stale)).resolves.toMatchObject({ accessToken: 'new' });
    expect(respond).not.toHaveBeenCalled();
    expect((await services.oAuth2Token.getByParentId(ORG_ID))?.refreshToken).toBe('newer');
  });

  it('keeps the token and throws on a transient failure', async () => {
    seedClient();
    await seedToken({ accessToken: 'old', refreshToken: 'refresh-1', expiresAt: Date.now() - 1000 });
    routes[discoveryDocument.token_endpoint] = () => ({ status: 503 });

    await expect(refreshStoredToken()).rejects.toMatchObject({ code: 'refresh_failed' });
    expect((await services.oAuth2Token.getByParentId(ORG_ID))?.refreshToken).toBe('refresh-1');
  });
});

describe('getTokenStatus / logout', () => {
  it('reports connected after login and disconnected after logout', async () => {
    expect((await getTokenStatus(ORG_ID)).state).toBe('none');
    await login(ORG_ID);
    expect((await getTokenStatus(ORG_ID)).state).toBe('valid');

    await logout(ORG_ID);

    expect((await getTokenStatus(ORG_ID)).state).toBe('none');
    expect(await services.oAuth2Token.getByParentId(ORG_ID)).toBeFalsy();
    expect(secrets.has('konnectDynamicOAuthClient')).toBe(false);
  });
});
