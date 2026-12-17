import type { ResponseHeader } from 'insomnia-data';

import { buildAclPluginEntry, MAX_ACL_ERROR_BODY_BYTES } from './acl';
import { buildCorsPluginEntry } from './cors';
import type { ResponsePluginEntry, ResponsePluginEntryId, ResponsePluginEntrySource } from './headers';
import { RESPONSE_PLUGIN_IDS, RESPONSE_PLUGINS_BY_PROTOCOL } from './protocol-plugins';
import { buildRateLimitPluginEntry } from './rate-limiting';

export { MAX_ACL_ERROR_BODY_BYTES, RESPONSE_PLUGINS_BY_PROTOCOL };
export type { ResponsePluginEntry, ResponsePluginEntrySource };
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
