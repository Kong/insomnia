import { initDatabase, services } from 'insomnia-data';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { mainDatabase } from '../../database.main';
import { getAccessToken, getDiscoveryUrl, login } from '../oauth';

const { secrets, browser } = vi.hoisted(() => ({
  secrets: new Map<string, string>(),
  browser: { opened: [] as URL[] },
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
  encryptOAuthUrl: (authorizationUrl: string) => ({
    relayUrl: authorizationUrl,
    decryptOAuthResult: (result: { redirectUrl: string }) => result.redirectUrl,
  }),
}));

vi.mock('~/main/authorize-user-in-default-browser', () => ({
  authorizeUserInDefaultBrowser: async ({ url }: { url: string }) => {
    browser.opened.push(new URL(url));
    return { redirectUrl: 'https://app.insomnia.rest/oauth/redirect?code=auth-code' };
  },
}));

const ORG_ID = 'org_konnect_acc_1';
const AUTH_SERVER = 'https://konnect-global.us.identity.konghq.com';
const CLIENT_KEY = 'konnectDynamicOAuthClient';
const TOKEN_URL = `${AUTH_SERVER}/auth/token`;
const REGISTER_URL = `${AUTH_SERVER}/auth/register`;

const discoveryDocument = {
  authorization_endpoint: `${AUTH_SERVER}/auth/authorize`,
  token_endpoint: TOKEN_URL,
  registration_endpoint: REGISTER_URL,
  grant_types_supported: ['authorization_code', 'refresh_token'],
  response_types_supported: ['code'],
  scopes_supported: ['openid', 'offline_access', 'konnect:read', 'konnect:write'],
  token_endpoint_auth_methods_supported: ['none'],
};

type Handler = (body: Record<string, string>) => { status?: number; body?: unknown };
let routes: Record<string, Handler>;
let calls: { url: string; body: Record<string, string> }[];

const json = (body: unknown, status: number) =>
  new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });
const callsTo = (url: string) => calls.filter(c => c.url === url);
const storedClientId = () => JSON.parse(secrets.get(CLIENT_KEY)!).clientId;

const seedClient = (clientId: string) =>
  secrets.set(CLIENT_KEY, JSON.stringify({ authServer: AUTH_SERVER, clientId, clientSecret: 's' }));

const unknownClient = () => ({ status: 401, body: { error: 'invalid_client' } });

beforeEach(async () => {
  await initDatabase(mainDatabase, { inMemoryOnly: true }, true);
  secrets.clear();
  browser.opened = [];
  calls = [];
  routes = {
    [getDiscoveryUrl()]: () => ({ body: discoveryDocument }),
    [REGISTER_URL]: () => ({ status: 201, body: { client_id: 'new-client', client_secret: 's' } }),
    [TOKEN_URL]: body =>
      body.code === 'insomnia-client-probe'
        ? { status: 400, body: { error: 'invalid_grant' } }
        : { body: { access_token: 'access-1', refresh_token: 'refresh-1', expires_in: 3600 } },
  };
  vi.stubGlobal(
    'fetch',
    vi.fn(async (url: string, init?: RequestInit) => {
      const body = init?.body ? Object.fromEntries(new URLSearchParams(String(init.body))) : {};
      calls.push({ url, body });
      const handler = routes[url];
      if (!handler) {
        throw new Error(`unexpected fetch ${url}`);
      }
      const { status = 200, body: responseBody = {} } = handler(body);
      return json(responseBody, status);
    }),
  );
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.clearAllMocks();
});

describe('login with a stored client', () => {
  it('reuses the client when the server still knows it', async () => {
    seedClient('known-client');
    expect(await login(ORG_ID)).toEqual({ ok: true });
    expect(callsTo(REGISTER_URL)).toHaveLength(0);
    expect(browser.opened[0].searchParams.get('client_id')).toBe('known-client');
  });

  it('registers a new client before opening the browser when the server reports invalid_client', async () => {
    seedClient('revoked-client');
    routes[TOKEN_URL] = body =>
      body.client_id === 'revoked-client'
        ? unknownClient()
        : { body: { access_token: 'access-1', refresh_token: 'refresh-1', expires_in: 3600 } };

    expect(await login(ORG_ID)).toEqual({ ok: true });

    expect(callsTo(REGISTER_URL)).toHaveLength(1);
    expect(browser.opened).toHaveLength(1);
    expect(browser.opened[0].searchParams.get('client_id')).toBe('new-client');
    expect(storedClientId()).toBe('new-client');
  });

  it.each([
    ['a server error', { status: 503, body: { error: 'server_error' } }],
    ['an unrelated oauth error', { status: 400, body: { error: 'invalid_request' } }],
  ])('keeps the client on %s from the probe', async (_name, response) => {
    seedClient('known-client');
    routes[TOKEN_URL] = body =>
      body.code === 'insomnia-client-probe'
        ? response
        : { body: { access_token: 'access-1', refresh_token: 'refresh-1', expires_in: 3600 } };

    await login(ORG_ID);

    expect(callsTo(REGISTER_URL)).toHaveLength(0);
    expect(storedClientId()).toBe('known-client');
  });

  it('keeps the client when the probe cannot reach the server', async () => {
    seedClient('known-client');
    routes[TOKEN_URL] = body => {
      if (body.code === 'insomnia-client-probe') {
        throw new Error('network down');
      }
      return { body: { access_token: 'access-1', refresh_token: 'refresh-1', expires_in: 3600 } };
    };

    await login(ORG_ID);

    expect(callsTo(REGISTER_URL)).toHaveLength(0);
    expect(storedClientId()).toBe('known-client');
  });

  it('forgets the client when the token exchange reports invalid_client', async () => {
    routes[TOKEN_URL] = body => (body.code === 'auth-code' ? unknownClient() : { status: 400, body: { error: 'invalid_grant' } });

    expect(await login(ORG_ID)).toMatchObject({ ok: false, code: 'token_exchange_failed' });

    expect(secrets.has(CLIENT_KEY)).toBe(false);
  });
});

describe('refresh with a revoked client', () => {
  it('forgets the client and signs in again with a freshly registered one', async () => {
    seedClient('revoked-client');
    const token = await services.oAuth2Token.getOrCreateByParentId(ORG_ID);
    await services.oAuth2Token.update(token, {
      accessToken: 'old',
      refreshToken: 'refresh-1',
      expiresAt: Date.now() - 1000,
    });
    routes[TOKEN_URL] = body => {
      if (body.client_id === 'revoked-client') {
        return unknownClient();
      }
      return { body: { access_token: 'access-2', refresh_token: 'refresh-2', expires_in: 3600 } };
    };

    expect((await getAccessToken(ORG_ID))?.accessToken).toBe('access-2');

    expect(callsTo(REGISTER_URL)).toHaveLength(1);
    expect(browser.opened).toHaveLength(1);
    expect(browser.opened[0].searchParams.get('client_id')).toBe('new-client');
    expect(storedClientId()).toBe('new-client');
  });
});
