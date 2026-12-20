import type { ResponseHeader } from 'insomnia-data';

import { readIntHeader, readRawHeader, type ResponsePluginEntry } from './headers';

/**
 * CORS response header parser for Kong Gateway's `cors` plugin.
 *
 * Sources:
 * - https://developer.konghq.com/plugins/cors/
 * - https://github.com/Kong/kong/blob/master/kong/plugins/cors/handler.lua
 *
 * Header semantics:
 * - `Access-Control-Allow-Origin`: allowed origin (`*` or concrete origin) emitted when
 *   the request origin matches (or when `allow_origin_absent` is enabled for a single
 *   non-regex origin or `*`).
 * - `Access-Control-Allow-Credentials`: `true` when `config.credentials` is enabled.
 * - `Access-Control-Expose-Headers`: comma-separated response headers exposed to browsers
 *   on non-preflight requests.
 * - `Access-Control-Allow-Methods`, `Access-Control-Allow-Headers`, `Access-Control-Max-Age`,
 *   `Access-Control-Allow-Private-Network`: preflight (`OPTIONS`) response headers.
 * - `Vary: Origin`: added by Kong whenever `origins` contains specific domains or regexes,
 *   even if the request `Origin` did not match and `Access-Control-Allow-Origin` was cleared.
 */
const CORS_PLUGINS = ['cors'];

export interface CorsObservation {
  allowOrigin: string | null;
  allowCredentials: boolean;
  allowMethods: string[];
  allowHeaders: string[];
  exposeHeaders: string[];
  maxAgeSeconds: number | null;
  allowPrivateNetwork: boolean;
  varyOrigin: boolean;
  headersUsed: string[];
}

export function readCorsObservation(headers: ResponseHeader[]): CorsObservation | null {
  const headersUsed: string[] = [];

  const readString = (name: string): string | null => {
    const value = readRawHeader(headers, name);
    if (value !== null) {
      headersUsed.push(name);
    }
    return value;
  };

  const readBoolean = (name: string): boolean => {
    const value = readRawHeader(headers, name);
    if (value?.toLowerCase() === 'true') {
      headersUsed.push(name);
      return true;
    }
    return false;
  };

  const readList = (name: string): string[] => {
    const raw = readRawHeader(headers, name);
    if (raw === null) {
      return [];
    }
    const items = raw
      .split(',')
      .map(item => item.trim())
      .filter(Boolean);
    if (items.length > 0) {
      headersUsed.push(name);
    }
    return items;
  };

  const readNonNegativeInt = (name: string): number | null => {
    const value = readIntHeader(headers, name);
    if (value !== null && value >= 0) {
      headersUsed.push(name);
      return value;
    }
    return null;
  };

  const allowOrigin = readString('Access-Control-Allow-Origin');
  const allowCredentials = readBoolean('Access-Control-Allow-Credentials');
  const allowMethods = readList('Access-Control-Allow-Methods');
  const allowHeaders = readList('Access-Control-Allow-Headers');
  const exposeHeaders = readList('Access-Control-Expose-Headers');
  const maxAgeSeconds = readNonNegativeInt('Access-Control-Max-Age');
  const allowPrivateNetwork = readBoolean('Access-Control-Allow-Private-Network');

  // Kong appends Vary: Origin via add_header in header_filter, so inspect every Vary header.
  const varyOrigin = headers.some(
    entry =>
      entry.name.toLowerCase() === 'vary' &&
      entry.value.split(',').some(token => token.trim().toLowerCase() === 'origin'),
  );
  if (varyOrigin) {
    headersUsed.push('Vary');
  }

  if (headersUsed.length === 0) {
    return null;
  }

  return {
    allowOrigin,
    allowCredentials,
    allowMethods,
    allowHeaders,
    exposeHeaders,
    maxAgeSeconds,
    allowPrivateNetwork,
    varyOrigin,
    headersUsed,
  };
}

/** `Allows: https://app.example.com, credentials` or an origin-mismatch notice. */
export function formatCorsObservation(observation: CorsObservation): string {
  const allowed: string[] = [];
  if (observation.allowOrigin !== null) {
    allowed.push(observation.allowOrigin);
  }
  if (observation.allowCredentials) {
    allowed.push('credentials');
  }
  if (observation.allowMethods.length > 0) {
    allowed.push(`methods: ${observation.allowMethods.join(', ')}`);
  }
  if (observation.allowHeaders.length > 0) {
    allowed.push(`headers: ${observation.allowHeaders.join(', ')}`);
  }
  if (observation.exposeHeaders.length > 0) {
    allowed.push(`expose: ${observation.exposeHeaders.join(', ')}`);
  }
  if (observation.maxAgeSeconds !== null) {
    allowed.push(`max age: ${observation.maxAgeSeconds}s`);
  }
  if (observation.allowPrivateNetwork) {
    allowed.push('private network');
  }

  if (observation.allowOrigin === null) {
    // Only claim a rejected origin when Kong's Vary: Origin signature is present.
    const mismatch = observation.varyOrigin
      ? 'Origin not matched (no Access-Control-Allow-Origin returned)'
      : 'No Access-Control-Allow-Origin returned';
    return allowed.length > 0 ? `${mismatch}; also returned: ${allowed.join(', ')}` : mismatch;
  }

  return `Allows: ${allowed.join(', ')}`;
}

export function buildCorsPluginEntry(headers: ResponseHeader[]): ResponsePluginEntry | null {
  const observation = readCorsObservation(headers);
  if (observation === null) {
    return null;
  }
  return {
    id: 'cors',
    title: 'CORS',
    detail: formatCorsObservation(observation),
    source: 'headers',
    headersUsed: observation.headersUsed,
    supportedPlugins: CORS_PLUGINS,
  };
}
