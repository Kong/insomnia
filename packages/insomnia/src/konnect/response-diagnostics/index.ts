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
import {
  buildGrpcAclPluginEntry,
  formatGrpcAclObservation,
  type GrpcAclObservation,
  readGrpcAclObservation,
  readGrpcResponsePluginEntries,
} from './grpc';
import type { ResponsePluginEntry, ResponsePluginEntryId, ResponsePluginEntrySource } from './headers';
import { RESPONSE_PLUGIN_IDS, RESPONSE_PLUGINS_BY_PROTOCOL } from './protocol-plugins';
export { RESPONSE_PLUGIN_IDS, RESPONSE_PLUGINS_BY_PROTOCOL } from './protocol-plugins';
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
  buildGrpcAclPluginEntry,
  type CorsObservation,
  formatAclObservation,
  formatCorsObservation,
  formatGrpcAclObservation,
  formatRateLimitObservation,
  type GrpcAclObservation,
  MAX_ACL_ERROR_BODY_BYTES,
  type RateLimitObservation,
  type RateLimitWindowObservation,
  readAclObservation,
  readCorsObservation,
  readGrpcAclObservation,
  readGrpcResponsePluginEntries,
  readRateLimitObservation,
  type ResponsePluginEntry,
  type ResponsePluginEntryId,
  type ResponsePluginEntrySource,
};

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
