import { type FetchConfig, ResponseFailError } from 'insomnia-api';

import {
  getApiBaseURL,
  getApiSwimlaneHeaders,
  getClientString,
  INSOMNIA_FETCH_TIME_OUT,
  PLAYWRIGHT_TEST,
} from './constants';
import { generateId } from './misc';

type FetchImplementation = (input: string, init?: RequestInit) => Promise<Response>;

// node fetch ignores the system proxy and OS certs — main swaps in net.fetch (entry.main.ts)
let fetchImpl: FetchImplementation = (input, init) => globalThis.fetch(input, init);

export function setFetchImplementation(impl: FetchImplementation) {
  fetchImpl = impl;
}

// Stable, proxy-aware fetch handle for callers that need a raw `fetch` (e.g. the v3 SDK's
// Configuration.fetchApi). It delegates to the current `fetchImpl` on every call rather than
// capturing it, so it works regardless of whether setFetchImplementation() has run yet.
export const proxyAwareFetch: typeof globalThis.fetch = (input, init) =>
  fetchImpl(input as string, init as RequestInit | undefined);

// Adds headers, retries and opens deep links returned from the api
export async function insomniaFetch<T = void>({
  method,
  path,
  data,
  sessionId,
  organizationId,
  origin,
  headers,
  timeout = INSOMNIA_FETCH_TIME_OUT,
  onDeepLink,
  parseErrorBody = true,
}: FetchConfig & {
  // It's not used at all, should be removed?
  retries?: number;
  onDeepLink?: (uri: string) => void;
}): Promise<T> {
  // Determine if the request body should be sent as raw data (URLSearchParams, FormData, Blob, ArrayBuffer) or JSON body.
  const isRawBody =
    data instanceof URLSearchParams || data instanceof FormData || data instanceof Blob || data instanceof ArrayBuffer;
  const hasContentTypeHeader = Object.keys(headers || {}).some(key => key.toLowerCase() === 'content-type');

  const config: RequestInit = {
    method,
    headers: {
      ...headers,
      'X-Insomnia-Client': getClientString(),
      'insomnia-request-id': generateId('desk'),
      'X-Origin': origin || getApiBaseURL(),
      ...(sessionId ? { 'X-Session-Id': sessionId } : {}),
      ...(data && !isRawBody && !hasContentTypeHeader ? { 'Content-Type': 'application/json' } : {}),
      ...(organizationId ? { 'X-Insomnia-Org-Id': organizationId } : {}),
      ...(PLAYWRIGHT_TEST ? { 'X-Mockbin-Test': 'true' } : {}),
      // Only attach the lane header to insomnia-api, not to other origins passed in
      ...(!origin || origin === getApiBaseURL() ? getApiSwimlaneHeaders() : {}),
    },
    ...(data ? { body: isRawBody ? (data as BodyInit) : JSON.stringify(data) } : {}),
    signal: AbortSignal.timeout(timeout),
  };
  if ((!origin || origin === getApiBaseURL()) && sessionId === undefined) {
    // This is a ensure that only Insomnia related requests will check for a session ID.
    throw new Error(`No session ID provided to ${method}:${path}`);
  }

  try {
    const response = await fetchImpl((origin || getApiBaseURL()) + path, config);
    const uri = response.headers.get('x-insomnia-command');
    if (uri && onDeepLink) {
      onDeepLink(uri);
    }
    const isJson = response.headers.get('content-type')?.includes('application/json') || path.match(/\.json$/);
    if (!response.ok) {
      let errName = `CODE-${response.status}`;
      let errMsg = response.statusText;
      if (isJson && parseErrorBody) {
        try {
          const json = await response.json();
          if (typeof json?.error === 'string') {
            errName = json.error;
          }
          if (typeof json?.message === 'string') {
            errMsg = json.message;
          }
        } catch {}
      }
      throw new ResponseFailError(errName, errMsg, response);
    }
    return isJson ? response.json() : (response.text() as Promise<T>);
  } catch (err) {
    if (!(err instanceof Error)) {
      throw err;
    }
    // AbortSignal.timeout() gives TimeoutError, not AbortError
    if (err.name === 'AbortError' || err.name === 'TimeoutError') {
      throw new Error(`insomniaFetch timed out: ${method} ${path}`, { cause: err });
    }
    // the real error (ECONNREFUSED, cert problems) hides in err.cause, sometimes nested in an AggregateError
    const cause = (err as { cause?: string | { code?: string; message?: string; errors?: { code?: string }[] } }).cause;
    const detail = typeof cause === 'string' ? cause : cause?.code || cause?.errors?.[0]?.code || cause?.message;
    if (detail) {
      // fresh Error (don't mutate err.message) so a re-observed/retried error doesn't append the detail twice
      throw new Error(`${err.message} (${detail})`, { cause: err });
    }
    throw err;
  }
}
