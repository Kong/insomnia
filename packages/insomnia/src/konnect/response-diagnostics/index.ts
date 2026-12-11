import type { ResponseHeader } from 'insomnia-data';

import {
  ACL_RESTRICTED_MESSAGE,
  ACL_UNAUTHORIZED_MESSAGE,
  type AclObservation,
  buildAclPluginEntry,
  formatAclObservation,
  MAX_ACL_ERROR_BODY_BYTES,
  readAclObservation,
} from './acl';
import { buildCorsPluginEntry, type CorsObservation, formatCorsObservation, readCorsObservation } from './cors';
import type { ResponsePluginEntry, ResponsePluginEntryId } from './headers';
import {
  buildRateLimitPluginEntry,
  formatRateLimitObservation,
  type RateLimitObservation,
  type RateLimitWindowObservation,
  readRateLimitObservation,
} from './rate-limiting';

export {
  ACL_RESTRICTED_MESSAGE,
  ACL_UNAUTHORIZED_MESSAGE,
  type AclObservation,
  type CorsObservation,
  formatAclObservation,
  formatCorsObservation,
  formatRateLimitObservation,
  MAX_ACL_ERROR_BODY_BYTES,
  type RateLimitObservation,
  type RateLimitWindowObservation,
  readAclObservation,
  readCorsObservation,
  readRateLimitObservation,
  type ResponsePluginEntry,
  type ResponsePluginEntryId,
};

/** Plugin ids the pane can detect, in display order. */
export const RESPONSE_PLUGIN_IDS = ['rate-limiting', 'cors', 'acl'] as const satisfies readonly ResponsePluginEntryId[];

/**
 * Plugin ids that can run on each protocol the pane supports
 * (https://developer.konghq.com/gateway/entities/plugin/). A new detector is registered
 * here once, and every response pane keeps reading the same source of truth.
 */
export const RESPONSE_PLUGINS_BY_PROTOCOL = {
  http: RESPONSE_PLUGIN_IDS,
  // Only the ACL plugin supports the ws/wss protocols; rate limiting and CORS do not run there.
  ws: ['acl'],
} as const satisfies Record<string, readonly ResponsePluginEntryId[]>;

/**
 * Collects plugin diagnostic entries inferred from a response's headers, status code, and body.
 * `plugins` limits the detectors to the plugins that can run on the request's protocol.
 */
export function readResponsePluginEntries(
  headers: ResponseHeader[],
  statusCode: number,
  responseBodyText?: string | null,
  plugins: readonly ResponsePluginEntryId[] = RESPONSE_PLUGINS_BY_PROTOCOL.http,
): ResponsePluginEntry[] {
  // A `Record` keyed by the closed id union: adding an id without a detector (or vice versa)
  // is a compile error.
  const detectors: Record<ResponsePluginEntryId, () => ResponsePluginEntry | null> = {
    'rate-limiting': () => buildRateLimitPluginEntry(headers, statusCode),
    cors: () => buildCorsPluginEntry(headers),
    acl: () => buildAclPluginEntry(statusCode, responseBodyText, headers),
  };

  const entries: ResponsePluginEntry[] = [];
  for (const id of RESPONSE_PLUGIN_IDS) {
    if (!plugins.includes(id)) {
      continue;
    }
    const entry = detectors[id]();
    if (entry !== null) {
      entries.push(entry);
    }
  }
  return entries;
}
