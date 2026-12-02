import { initDatabase, services } from 'insomnia-data';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { mainDatabase } from '../../database.main';
import { discover, getAccessToken, getDiscoveryUrl, getStatus, login, logout } from '../oauth';

const { secrets, browser } = vi.hoisted(() => ({
  secrets: new Map<string, string>(),
  browser: { respond: undefined as undefined | ((authorizationUrl: URL) => string | Error) },
}));

vi.mock('../../ipc/secret-storage', () => ({
  getSecret: async (key: string) => secrets.get(key) ?? null,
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
      body: { client_id: 'client-1', client_secret_expires_at: 0 },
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

describe('discover', () => {
  it('reads the well-known document from the global auth server', async () => {
    const config = await discover();
    expect(callsTo(`${AUTH_SERVER}/auth/.well-known/openid-configuration`)).toHaveLength(1);
    expect(config.tokenEndpoint).toBe(discoveryDocument.token_endpoint);
    expect(config.scope).toBe('openid konnect:read konnect:write offline_access');
  });

  it('drops optional scopes the server does not support', async () => {
    routes[getDiscoveryUrl()] = () => ({
      body: { ...discoveryDocument, scopes_supported: ['openid', 'konnect:read'] },
    });
    expect((await discover()).scope).toBe('openid konnect:read');
  });

  it.each([
    ['registration endpoint', { registration_endpoint: undefined }],
    ['refresh_token grant', { grant_types_supported: ['authorization_code'] }],
    ['code response type', { response_types_supported: ['token'] }],
    ['S256 PKCE', { code_challenge_methods_supported: ['plain'] }],
    ['public clients', { token_endpoint_auth_methods_supported: ['client_secret_basic'] }],
    ['required scope', { scopes_supported: ['openid'] }],
  ])('rejects a server without %s', async (_name, patch) => {
    routes[getDiscoveryUrl()] = () => ({ body: { ...discoveryDocument, ...patch } });
    await expect(discover()).rejects.toMatchObject({ code: 'unsupported_server' });
  });

  it('reports an unreachable server', async () => {
    routes[getDiscoveryUrl()] = () => ({ status: 503 });
    await expect(discover()).rejects.toMatchObject({ code: 'discovery_failed' });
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
    expect(JSON.parse(secrets.get('konnectOAuthClient')!)).toMatchObject({ clientId: 'client-1' });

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

  it('reuses the registered client on the next login', async () => {
    await login(ORG_ID);
    await login(ORG_ID);
    expect(callsTo(discoveryDocument.registration_endpoint)).toHaveLength(1);
  });

  it('registers again once the stored client secret has expired', async () => {
    secrets.set(
      'konnectOAuthClient',
      JSON.stringify({
        authServer: AUTH_SERVER,
        redirectUri: REDIRECT_URI,
        scope: 'openid konnect:read konnect:write offline_access',
        clientId: 'stale',
        clientSecret: 's',
        clientSecretExpiresAt: Math.floor(Date.now() / 1000) - 10,
      }),
    );
    await login(ORG_ID);
    expect(callsTo(discoveryDocument.registration_endpoint)).toHaveLength(1);
    expect(JSON.parse(secrets.get('konnectOAuthClient')!).clientId).toBe('client-1');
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
    expect(secrets.has('konnectOAuthClient')).toBe(false);
  });
});

describe('getAccessToken', () => {
  const seedClient = () =>
    secrets.set(
      'konnectOAuthClient',
      JSON.stringify({
        authServer: AUTH_SERVER,
        redirectUri: REDIRECT_URI,
        scope: 'openid konnect:read konnect:write offline_access',
        clientId: 'client-1',
      }),
    );
  const seedToken = async (patch: Record<string, unknown>) => {
    const token = await services.oAuth2Token.getOrCreateByParentId(ORG_ID);
    await services.oAuth2Token.update(token, patch);
  };

  it('returns null when nothing is stored', async () => {
    expect(await getAccessToken(ORG_ID)).toBeNull();
  });

  it('returns a still-valid token without calling the network', async () => {
    const expiresAt = Date.now() + 3_600_000;
    await seedToken({ accessToken: 'valid', refreshToken: 'r', expiresAt });
    expect(await getAccessToken(ORG_ID)).toEqual({ accessToken: 'valid', expiresAt });
    expect(calls).toHaveLength(0);
  });

  it('refreshes an expired token and keeps the refresh token when none is rotated in', async () => {
    seedClient();
    await seedToken({ accessToken: 'old', refreshToken: 'refresh-1', expiresAt: Date.now() - 1000 });
    routes[discoveryDocument.token_endpoint] = () => ({ body: { access_token: 'new', expires_in: 3600 } });

    expect((await getAccessToken(ORG_ID))?.accessToken).toBe('new');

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

  it('stores a rotated refresh token', async () => {
    seedClient();
    await seedToken({ accessToken: 'old', refreshToken: 'refresh-1', expiresAt: Date.now() - 1000 });
    routes[discoveryDocument.token_endpoint] = () => ({
      body: { access_token: 'new', refresh_token: 'refresh-2', expires_in: 3600 },
    });
    await getAccessToken(ORG_ID);
    expect((await services.oAuth2Token.getByParentId(ORG_ID))?.refreshToken).toBe('refresh-2');
  });

  it('shares one refresh between concurrent callers', async () => {
    seedClient();
    await seedToken({ accessToken: 'old', refreshToken: 'refresh-1', expiresAt: Date.now() - 1000 });
    routes[discoveryDocument.token_endpoint] = () => ({ body: { access_token: 'new', expires_in: 3600 } });

    const results = await Promise.all([getAccessToken(ORG_ID), getAccessToken(ORG_ID), getAccessToken(ORG_ID)]);

    expect(results.every(r => r?.accessToken === 'new')).toBe(true);
    expect(callsTo(discoveryDocument.token_endpoint)).toHaveLength(1);
  });

  it('clears the token when the refresh token is rejected', async () => {
    seedClient();
    await seedToken({ accessToken: 'old', refreshToken: 'revoked', expiresAt: Date.now() - 1000 });
    routes[discoveryDocument.token_endpoint] = () => ({ status: 400, body: { error: 'invalid_grant' } });

    expect(await getAccessToken(ORG_ID)).toBeNull();
    expect(await services.oAuth2Token.getByParentId(ORG_ID)).toBeFalsy();
  });

  it('keeps the token and throws on a transient failure', async () => {
    seedClient();
    await seedToken({ accessToken: 'old', refreshToken: 'refresh-1', expiresAt: Date.now() - 1000 });
    routes[discoveryDocument.token_endpoint] = () => ({ status: 503 });

    await expect(getAccessToken(ORG_ID)).rejects.toMatchObject({ code: 'refresh_failed' });
    expect((await services.oAuth2Token.getByParentId(ORG_ID))?.refreshToken).toBe('refresh-1');
  });
});

describe('getStatus / logout', () => {
  it('reports connected after login and disconnected after logout, keeping the registered client', async () => {
    expect((await getStatus(ORG_ID)).connected).toBe(false);
    await login(ORG_ID);
    expect((await getStatus(ORG_ID)).connected).toBe(true);

    await logout(ORG_ID);

    expect((await getStatus(ORG_ID)).connected).toBe(false);
    expect(await services.oAuth2Token.getByParentId(ORG_ID)).toBeFalsy();
    expect(secrets.has('konnectOAuthClient')).toBe(true);
  });
});
