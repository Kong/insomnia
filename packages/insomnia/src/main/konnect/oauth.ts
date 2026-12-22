import crypto from 'node:crypto';

import { isApiError } from 'insomnia-api';
import { type OAuth2ResponseType, type OAuth2Token, services } from 'insomnia-data';

import { getKonnectGlobalAuthServer, getOauthRedirectUrl, getProductName } from '~/common/constants';
import { insomniaFetch } from '~/common/insomnia-fetch';
import { createSingleFlight } from '~/common/single-flight';
import { authorizeUserInDefaultBrowser } from '~/main/authorize-user-in-default-browser';

import { deleteSecret, getSecret, setSecret } from '../ipc/secret-storage';
import {
  type AuthKeys,
  encodePKCE,
  encryptOAuthUrl,
  GRANT_TYPE_AUTHORIZATION_CODE,
  GRANT_TYPE_REFRESH,
  hideOAuthAuthorizationModal,
  INVALID_CLIENT_ERROR,
  INVALID_GRANT_ERROR,
  INVALID_TOKEN_ERROR,
  PKCE_CHALLENGE_S256,
  showOAuthAuthorizationModal,
  transformNewAccessTokenToOauthModel,
} from '../network/o-auth-2/get-token';

export type KonnectOAuthErrorCode =
  | 'discovery_failed'
  | 'unsupported_server'
  | 'registration_failed'
  | 'cancelled'
  | 'authorization_denied'
  | 'authorization_failed'
  | 'secret_storage_failed'
  | 'state_mismatch'
  | 'token_exchange_failed'
  | 'refresh_failed';

export class KonnectOAuthError extends Error {
  code: KonnectOAuthErrorCode;
  constructor(code: KonnectOAuthErrorCode, message: string) {
    super(message);
    this.name = 'KonnectOAuthError';
    this.code = code;
  }
}

export type KonnectOAuthLoginResult = { ok: true } | { ok: false; code: KonnectOAuthErrorCode; message: string };

const CLIENT_SECRET_STORAGE_KEY = 'konnectDynamicOAuthClient';
const REQUEST_TIMEOUT_MS = 15_000;
const DYNAMIC_CLIENT_EXPIRY_MS = 60_000;
const OIDC_CONFIGURATION_CACHE_TTL_MS = 60 * 60 * 1000;
const REQUIRED_SCOPES = ['openid', 'konnect:read'];
const OPTIONAL_SCOPES = ['konnect:write', 'offline_access'];
const REQUIRED_GRANT_TYPES = [GRANT_TYPE_AUTHORIZATION_CODE, GRANT_TYPE_REFRESH];
const REJECTED_REFRESH_CODES = [INVALID_GRANT_ERROR, INVALID_TOKEN_ERROR, INVALID_CLIENT_ERROR];
const OAUTH_RESPONSE_TYPE: OAuth2ResponseType = 'code';
const TOKEN_ENDPOINT_AUTH_METHODS = ['none', 'client_secret_basic', 'client_secret_post'];
// An OAuth access token within this window of its expiry is treated as stale and refreshed.
const KONNECT_ACCESS_TOKEN_REFRESH_LEEWAY_MS = 5000;
type TokenEndpointAuthMethod = (typeof TOKEN_ENDPOINT_AUTH_METHODS)[number];

interface OIDCConfiguration {
  authorization_endpoint: string;
  token_endpoint: string;
  registration_endpoint: string;
  grant_types_supported: string[];
  response_types_supported: string[];
  scopes_supported: string[];
  code_challenge_methods_supported: string[];
  token_endpoint_auth_methods_supported: string[];
}

interface ResolvedConfiguration {
  authServer: string;
  authorizationEndpoint: string;
  tokenEndpoint: string;
  registrationEndpoint: string;
  scope: string;
  tokenEndpointAuthMethod: TokenEndpointAuthMethod;
}

interface StoredClient {
  authServer: string;
  redirectUri: string;
  scope: string;
  clientId: string;
  tokenEndpointAuthMethod: TokenEndpointAuthMethod;
  // Not set for public clients (`none`)
  clientSecret?: string;
  // 0 or undefined means it never expires
  clientSecretExpiresAt?: number;
}

type OAuthRequestErrorKind = 'network' | 'http';

class OAuthRequestError extends Error {
  /** `network` when the server could not be reached, `http` when it responded with an error. */
  kind: OAuthRequestErrorKind;
  /** HTTP status, or 0 when the server could not be reached. */
  status: number;
  /** The `error` code from the server's JSON body, e.g. `invalid_grant`. */
  oauthError?: string;
  responseText: string;
  constructor(kind: OAuthRequestErrorKind, message: string, status: number, responseText: string, oauthError?: string) {
    super(message);
    this.name = 'OAuthRequestError';
    this.kind = kind;
    this.status = status;
    this.responseText = responseText;
    this.oauthError = oauthError;
  }
}

function isJsonResponse(response: Response) {
  // Some servers return JSON errors with content type `application/problem+json` instead of `application/json`
  const contentType = response.headers.get('content-type');
  return contentType?.includes('json') ?? false;
}

async function toOAuthRequestError(err: unknown, url: string): Promise<OAuthRequestError> {
  if (isApiError(err)) {
    const { response } = err;
    const isJson = isJsonResponse(response);
    if (isJson) {
      try {
        const json = await response.json();
        let oauthError: string | undefined;
        let errorMsg = response.statusText;
        if (typeof json?.error === 'string') {
          oauthError = json.error;
        }
        if (typeof json?.error_description === 'string') {
          errorMsg = json.error_description;
        } else if (typeof json?.message === 'string') {
          errorMsg = json.message;
        }
        return new OAuthRequestError('http', errorMsg, response.status, JSON.stringify(json), oauthError);
      } catch {}
    }
    // Avoid reading the response body if it has already been used (like json parse error), as it would throw an error.
    const responseText = response.bodyUsed ? err.message : await response.text();
    return new OAuthRequestError('http', response.statusText, response.status, responseText);
  }
  const reason = err instanceof Error ? err.message : String(err);
  return new OAuthRequestError('network', `Could not reach ${new URL(url).origin}: ${reason}`, 0, reason);
}

export const getDiscoveryUrl = () => `${getKonnectGlobalAuthServer()}/auth/.well-known/openid-configuration`;

async function request<T>(
  method: 'GET' | 'POST',
  url: string,
  options: { data?: unknown; headers?: Record<string, string>; timeout?: number } = {},
): Promise<T> {
  const { origin, pathname, search } = new URL(url);
  try {
    return await insomniaFetch<T>({
      method,
      origin,
      path: `${pathname}${search}`,
      data: options.data,
      timeout: options.timeout ?? REQUEST_TIMEOUT_MS,
      sessionId: null,
      headers: { Accept: 'application/json', ...options.headers },
      // For Konnect and auth server requests, json error has different content type `application/problem+json` or `application/json`, so we disable automatic parsing of the error body.
      parseErrorBody: false,
    });
  } catch (err) {
    throw await toOAuthRequestError(err, url);
  }
}

const supports = (supported: string[] | undefined, value: string) => !supported || supported.includes(value);

// Cache the resolved configuration in memory per auth server so token refreshes don't refetch it every time.
let cachedConfiguration: { value: ResolvedConfiguration; expiresAt: number } | null = null;

export const clearOIDCConfigurationCache = () => {
  cachedConfiguration = null;
};

export async function discoverOIDCConfiguration(): Promise<ResolvedConfiguration> {
  if (
    cachedConfiguration &&
    cachedConfiguration.value.authServer === getKonnectGlobalAuthServer() &&
    cachedConfiguration.expiresAt > Date.now()
  ) {
    return cachedConfiguration.value;
  }
  const value = await fetchOIDCConfiguration();
  cachedConfiguration = { value, expiresAt: Date.now() + OIDC_CONFIGURATION_CACHE_TTL_MS };
  return value;
}

async function fetchOIDCConfiguration(): Promise<ResolvedConfiguration> {
  const authServer = getKonnectGlobalAuthServer();
  let config: OIDCConfiguration;
  try {
    config = await request<OIDCConfiguration>('GET', getDiscoveryUrl());
  } catch (err) {
    throw new KonnectOAuthError(
      'discovery_failed',
      `Could not load the Kong API Gateway OpenID configuration: ${err instanceof Error ? err.message : String(err)}`,
    );
  }
  if (!config || typeof config !== 'object') {
    throw new KonnectOAuthError(
      'discovery_failed',
      'The Kong API Gateway OpenID configuration response was not valid JSON.',
    );
  }

  const { authorization_endpoint, token_endpoint, registration_endpoint } = config;
  if (!authorization_endpoint || !token_endpoint || !registration_endpoint) {
    throw new KonnectOAuthError(
      'unsupported_server',
      'The Kong API Gateway authorization server does not advertise the authorization, token and registration endpoints.',
    );
  }
  const missingGrantTypes = REQUIRED_GRANT_TYPES.filter(g => !supports(config.grant_types_supported, g));
  if (missingGrantTypes.length > 0) {
    throw new KonnectOAuthError(
      'unsupported_server',
      `The Kong API Gateway authorization server does not support grant types: ${missingGrantTypes.join(', ')}.`,
    );
  }
  if (!supports(config.response_types_supported, OAUTH_RESPONSE_TYPE)) {
    throw new KonnectOAuthError(
      'unsupported_server',
      `The Kong API Gateway authorization server does not support response type "${OAUTH_RESPONSE_TYPE}".`,
    );
  }
  const tokenEndpointAuthMethod = TOKEN_ENDPOINT_AUTH_METHODS.find(m =>
    supports(config.token_endpoint_auth_methods_supported, m),
  );
  if (!tokenEndpointAuthMethod) {
    throw new KonnectOAuthError(
      'unsupported_server',
      `The Kong API Gateway authorization server does not support any of the token endpoint auth methods: ${TOKEN_ENDPOINT_AUTH_METHODS.join(', ')}.`,
    );
  }
  if (!supports(config.code_challenge_methods_supported, PKCE_CHALLENGE_S256)) {
    throw new KonnectOAuthError(
      'unsupported_server',
      'The Kong API Gateway authorization server does not support PKCE with the S256 challenge method.',
    );
  }
  const missingScopes = REQUIRED_SCOPES.filter(s => !supports(config.scopes_supported, s));
  if (missingScopes.length > 0) {
    throw new KonnectOAuthError(
      'unsupported_server',
      `The Kong API Gateway authorization server does not support scopes: ${missingScopes.join(', ')}.`,
    );
  }
  const scope = [...REQUIRED_SCOPES, ...OPTIONAL_SCOPES.filter(s => supports(config.scopes_supported, s))].join(' ');

  return {
    authServer,
    authorizationEndpoint: authorization_endpoint,
    tokenEndpoint: token_endpoint,
    registrationEndpoint: registration_endpoint,
    scope,
    tokenEndpointAuthMethod,
  };
}

const readStoredClient = async (): Promise<StoredClient | null> => {
  let raw: string | null | undefined;
  try {
    raw = await getSecret(CLIENT_SECRET_STORAGE_KEY);
  } catch (err) {
    throw new KonnectOAuthError(
      'secret_storage_failed',
      `Could not read the Kong API Gateway client credentials in secure storage: ${err instanceof Error ? err.message : String(err)}`,
    );
  }
  if (!raw) {
    return null;
  }
  try {
    const parsed = JSON.parse(raw) as StoredClient;
    if (!parsed?.clientId || !TOKEN_ENDPOINT_AUTH_METHODS.includes(parsed.tokenEndpointAuthMethod)) {
      return null;
    }
    return parsed.tokenEndpointAuthMethod === 'none' || parsed.clientSecret ? parsed : null;
  } catch {
    return null;
  }
};

// Check if the stored client is still usable with the current configuration.
const isStoredClientUsable = (client: StoredClient, config: ResolvedConfiguration) =>
  client.authServer === config.authServer &&
  client.redirectUri === getOauthRedirectUrl() &&
  client.scope === config.scope &&
  client.tokenEndpointAuthMethod === config.tokenEndpointAuthMethod &&
  // For dynamic client, use a longer expiry threshold to ensure the client is still valid during oauth workflow in browser.
  (!client.clientSecretExpiresAt || client.clientSecretExpiresAt * 1000 - Date.now() > DYNAMIC_CLIENT_EXPIRY_MS);

async function registerOAuthClient(config: ResolvedConfiguration): Promise<StoredClient> {
  const redirectUri = getOauthRedirectUrl();
  let registration: Record<string, any>;
  try {
    registration = await request<Record<string, any>>('POST', config.registrationEndpoint, {
      data: {
        client_name: getProductName(),
        application_type: 'machine',
        grant_types: REQUIRED_GRANT_TYPES,
        token_endpoint_auth_method: config.tokenEndpointAuthMethod,
        response_types: [OAUTH_RESPONSE_TYPE],
        redirect_uris: [redirectUri],
        scope: config.scope,
      },
    });
  } catch (err) {
    throw new KonnectOAuthError(
      'registration_failed',
      `Failed to register Insomnia as a Kong API Gateway OAuth client: ${
        err instanceof OAuthRequestError && err.oauthError ? `${err.oauthError}: ` : ''
      }${err instanceof Error ? err.message : String(err)}`,
    );
  }
  if (!registration?.client_id) {
    throw new KonnectOAuthError(
      'registration_failed',
      'Failed to register Insomnia as a Kong API Gateway OAuth client: the response had no client_id.',
    );
  }
  const isPublicClient = config.tokenEndpointAuthMethod === 'none';
  if (!isPublicClient && !registration.client_secret) {
    throw new KonnectOAuthError(
      'registration_failed',
      'Failed to register Insomnia as a Kong API Gateway OAuth client: the response had no client_secret.',
    );
  }
  const client: StoredClient = {
    authServer: config.authServer,
    redirectUri,
    scope: config.scope,
    clientId: registration.client_id,
    tokenEndpointAuthMethod: config.tokenEndpointAuthMethod,
    ...(isPublicClient
      ? {}
      : {
          clientSecret: registration.client_secret,
          clientSecretExpiresAt: registration.client_secret_expires_at || 0,
        }),
  };
  try {
    await setSecret(CLIENT_SECRET_STORAGE_KEY, JSON.stringify(client));
  } catch (err) {
    throw new KonnectOAuthError(
      'secret_storage_failed',
      `Could not save the Kong API Gateway client credentials in secure storage: ${err instanceof Error ? err.message : String(err)}`,
    );
  }
  return client;
}

const isInvalidClientError = (err: unknown) =>
  err instanceof OAuthRequestError && err.oauthError === INVALID_CLIENT_ERROR;

const forgetStoredClient = () => deleteSecret(CLIENT_SECRET_STORAGE_KEY);

async function getOAuthClient(config: ResolvedConfiguration): Promise<StoredClient> {
  const stored = await readStoredClient();
  // We need to re-use the client as much as possible due to limitation that up to 5,000 clients per auth server are allowed.
  if (stored && isStoredClientUsable(stored, config)) {
    return stored;
  }
  return registerOAuthClient(config);
}

async function requestToken(
  config: Pick<ResolvedConfiguration, 'tokenEndpoint'>,
  client: StoredClient,
  params: Record<string, string>,
) {
  const body = new URLSearchParams(params);
  const headers: Record<string, string> = { 'Content-Type': 'application/x-www-form-urlencoded' };
  switch (client.tokenEndpointAuthMethod) {
    case 'client_secret_basic': {
      const credentials = `${encodeURIComponent(client.clientId)}:${encodeURIComponent(client.clientSecret ?? '')}`;
      headers.Authorization = `Basic ${Buffer.from(credentials).toString('base64')}`;
      break;
    }
    case 'client_secret_post': {
      body.set('client_id', client.clientId);
      body.set('client_secret', client.clientSecret ?? '');
      break;
    }
    default: {
      body.set('client_id', client.clientId);
    }
  }
  return request<Record<string, any>>('POST', config.tokenEndpoint, { data: body, headers });
}

const toTokenPatch = (body: Record<string, any>, fallbackRefreshToken = '') =>
  transformNewAccessTokenToOauthModel({
    ...(body as Partial<Record<AuthKeys, string | null>>),
    expires_in: body.expires_in == null ? undefined : String(body.expires_in),
    refresh_token: body.refresh_token || fallbackRefreshToken,
  });

async function authorizeInDefaultBrowser(authorizationUrl: string): Promise<string> {
  const { relayUrl, decryptOAuthResult } = encryptOAuthUrl(authorizationUrl);
  showOAuthAuthorizationModal(relayUrl);
  try {
    const result = await authorizeUserInDefaultBrowser({ url: relayUrl });
    return decryptOAuthResult(result);
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    if (message.startsWith('Canceled')) {
      throw new KonnectOAuthError('cancelled', 'Sign in was cancelled.');
    }
    throw new KonnectOAuthError('authorization_failed', `Could not complete sign in in the browser: ${message}`);
  } finally {
    hideOAuthAuthorizationModal();
  }
}

async function performLogin(organizationId: string) {
  const oidcConfig = await discoverOIDCConfiguration();
  const client = await getOAuthClient(oidcConfig);
  const redirectUri = getOauthRedirectUrl();
  const codeVerifier = encodePKCE(crypto.randomBytes(32));
  const codeChallenge = encodePKCE(crypto.createHash('sha256').update(codeVerifier).digest());

  const state = encodePKCE(crypto.randomBytes(16));

  const authorizationUrl = new URL(oidcConfig.authorizationEndpoint);
  authorizationUrl.search = new URLSearchParams({
    state,
    response_type: OAUTH_RESPONSE_TYPE,
    client_id: client.clientId,
    redirect_uri: redirectUri,
    scope: oidcConfig.scope,
    code_challenge: codeChallenge,
    code_challenge_method: PKCE_CHALLENGE_S256,
  }).toString();

  const redirectedTo = await authorizeInDefaultBrowser(authorizationUrl.toString());
  const redirectParams = new URL(redirectedTo).searchParams;

  if (redirectParams.get('state') !== state) {
    throw new KonnectOAuthError('state_mismatch', 'The sign in response did not match the request. Please try again.');
  }

  const error = redirectParams.get('error');
  if (error) {
    const description = redirectParams.get('error_description');
    throw new KonnectOAuthError(
      error === 'access_denied' ? 'authorization_denied' : 'authorization_failed',
      error === 'access_denied'
        ? 'Access was denied. Approve the request in Kong API Gateway to sign in.'
        : `Kong API Gateway returned an authorization error: ${description || error}`,
    );
  }
  const code = redirectParams.get('code');
  if (!code) {
    throw new KonnectOAuthError('authorization_failed', 'Kong API Gateway did not return an authorization code.');
  }

  let tokenResponse: Record<string, any>;
  try {
    tokenResponse = await requestToken(oidcConfig, client, {
      grant_type: GRANT_TYPE_AUTHORIZATION_CODE,
      code,
      redirect_uri: redirectUri,
      code_verifier: codeVerifier,
    });
  } catch (err) {
    if (isInvalidClientError(err)) {
      await forgetStoredClient();
    }
    throw new KonnectOAuthError(
      'token_exchange_failed',
      `Failed to exchange the authorization code for a token: ${err instanceof Error ? err.message : String(err)}`,
    );
  }
  if (!tokenResponse?.access_token) {
    throw new KonnectOAuthError('token_exchange_failed', 'Kong API Gateway did not return an access token.');
  }

  const existing = await services.oAuth2Token.getOrCreateByParentId(organizationId);
  await services.oAuth2Token.update(existing, toTokenPatch(tokenResponse));
}

export async function login(organizationId: string): Promise<KonnectOAuthLoginResult> {
  try {
    await performLogin(organizationId);
    return { ok: true };
  } catch (err) {
    if (err instanceof KonnectOAuthError) {
      return { ok: false, code: err.code, message: err.message };
    }
    return { ok: false, code: 'authorization_failed', message: err instanceof Error ? err.message : String(err) };
  }
}

const isFresh = (expiresAt: number | null | undefined) =>
  !expiresAt || expiresAt - Date.now() > KONNECT_ACCESS_TOKEN_REFRESH_LEEWAY_MS;

export interface KonnectOAuthAccessToken {
  accessToken: string;
  expiresAt: number | null;
}

// rejectedToken is a token the API just answered 401, indicating it is no longer valid.
async function _getOrRefreshAccessToken(
  existingToken: OAuth2Token,
  rejectedToken?: string,
): Promise<KonnectOAuthAccessToken | null> {
  const token = existingToken;
  const organizationId = token.parentId;
  if (!token) {
    return null;
  }
  // Access token is still valid and the API has not rejected it, return it
  if (token.accessToken && token.accessToken !== rejectedToken && isFresh(token.expiresAt)) {
    return { accessToken: token.accessToken, expiresAt: token.expiresAt };
  }
  if (!token.refreshToken) {
    return null;
  }
  const client = await readStoredClient();
  if (!client) {
    return null;
  }
  // Try to refresh the access token using the refresh token
  let tokenResponse: Record<string, any>;
  try {
    console.log('[Konnect OAuth] Attempting to refresh access token.');
    const config = await discoverOIDCConfiguration();
    tokenResponse = await requestToken(config, client, {
      grant_type: GRANT_TYPE_REFRESH,
      refresh_token: token.refreshToken,
    });
  } catch (err) {
    let isTokenRejected = false;
    if (err instanceof OAuthRequestError) {
      const isSuccessful = err.status >= 200 && err.status < 300;
      const oauthError = err.oauthError;
      const isRejectedOAuthError =
        !isSuccessful &&
        oauthError !== undefined &&
        (REJECTED_REFRESH_CODES.includes(oauthError) ||
          REJECTED_REFRESH_CODES.some(code => err.responseText.includes(code)));
      isTokenRejected = isRejectedOAuthError;
    }
    if (isTokenRejected) {
      console.log('[Konnect OAuth]Refresh token rejected, performing login again.');
      if (isInvalidClientError(err)) {
        // The client itself is gone: re-running login with it would end on the browser's "unable to retrieve client" page.
        console.log('[Konnect OAuth] Stored client is no longer valid, forgetting stored client.');
        await forgetStoredClient();
      }
      const existingOAuthToken = await services.oAuth2Token.getByParentId(organizationId);
      if (!existingOAuthToken) {
        // Signed out while the refresh was in flight: do not open a browser sign in.
        return null;
      }
      if (existingOAuthToken.refreshToken !== token.refreshToken) {
        // A concurrent sign in already stored a newer token: use it instead of signing in again.
        // Its refresh token differs from the rejected one, so this recursion cannot loop on the same token.
        return _getOrRefreshAccessToken(existingOAuthToken, rejectedToken);
      }
      // Clear the refresh token from the stored OAuth token since it has been rejected.
      await services.oAuth2Token.update(existingOAuthToken, {
        ...existingOAuthToken,
        refreshToken: '',
      });
      // The refresh token is no longer valid: re-run the browser authorization flow, which overwrites the stored token.
      // Keep the stale token until login succeeds so that OAuth stays "configured"
      await performLogin(organizationId);
      const renewed = await services.oAuth2Token.getByParentId(organizationId);
      return renewed?.accessToken ? { accessToken: renewed.accessToken, expiresAt: renewed.expiresAt } : null;
    }
    // Network or server trouble is transient: keep the stored token so a later attempt can succeed.
    throw err instanceof KonnectOAuthError
      ? err
      : new KonnectOAuthError(
          'refresh_failed',
          `Failed to refresh the Kong API Gateway token: ${err instanceof Error ? err.message : String(err)}`,
        );
  }

  if (!tokenResponse?.access_token) {
    throw new KonnectOAuthError('refresh_failed', 'Kong API Gateway did not return an access token when refreshing.');
  }
  const currentToken = await services.oAuth2Token.getByParentId(organizationId);
  if (!currentToken) {
    // No current token found like in-flight refresh after logout.
    return null;
  }
  const updated = await services.oAuth2Token.update(
    currentToken,
    toTokenPatch(tokenResponse, currentToken.refreshToken),
  );
  return updated.accessToken ? { accessToken: updated.accessToken, expiresAt: updated.expiresAt } : null;
}

const refreshFlight = createSingleFlight<KonnectOAuthAccessToken | null>();

// rejectedToken is a token the API just answered 401, indicating it is no longer valid.
export async function getOrRefreshAccessToken(
  existingToken: OAuth2Token,
  rejectedToken?: string,
): Promise<KonnectOAuthAccessToken | null> {
  const organizationId = existingToken.parentId;
  // Concurrent callers share one in-flight call per org, so only one refresh runs at a time.
  const run = () => refreshFlight(organizationId, () => _getOrRefreshAccessToken(existingToken, rejectedToken));
  const result = await run();

  // For the race condition:
  // 1. A asks for a token with no rejected token and start the in-flight check. The check reads DB and returns token T.
  // 2. While the check is still running, B asks for a token with rejectedToken = T. The single flight triggers by A returning T.
  // 3. We detect that the returned token matches the rejected token, so we run again to get a fresh token.
  if (rejectedToken && result?.accessToken === rejectedToken) {
    return run();
  }

  return result;
}

export type KonnectOAuthTokenState = 'none' | 'valid' | 'expired';

export async function getTokenStatus(
  organizationId: string,
): Promise<{ state: KonnectOAuthTokenState; expiresAt: number | null }> {
  const token = await services.oAuth2Token.getByParentId(organizationId);
  let state: KonnectOAuthTokenState = 'none';
  let expiresAt: number | null = null;
  if (token) {
    expiresAt = token.expiresAt ?? null;
    state = token.refreshToken || isFresh(token.expiresAt) ? 'valid' : 'expired';
  }
  return {
    state,
    expiresAt,
  };
}

export async function logout(organizationId: string): Promise<void> {
  const token = await services.oAuth2Token.getByParentId(organizationId);
  if (token) {
    await services.oAuth2Token.remove(token);
  }
  await forgetStoredClient();
}
