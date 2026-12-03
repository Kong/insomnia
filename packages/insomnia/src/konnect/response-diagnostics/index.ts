import type { ResponseHeader } from 'insomnia-data';

import { buildAclPluginEntry, MAX_ACL_ERROR_BODY_BYTES } from './acl';
import { buildCorsPluginEntry } from './cors';
import type { ResponsePluginEntry } from './headers';
import { buildRateLimitPluginEntry } from './rate-limiting';

export { MAX_ACL_ERROR_BODY_BYTES };
export type { ResponsePluginEntry };

/** Collects all plugin diagnostic entries inferred from a response's headers, status code, and body. */
export function readResponsePluginEntries(
  headers: ResponseHeader[],
  statusCode: number,
  responseBodyText?: string | null,
): ResponsePluginEntry[] {
  const entries: ResponsePluginEntry[] = [];

  const rateLimitEntry = buildRateLimitPluginEntry(headers, statusCode);
  if (rateLimitEntry !== null) {
    entries.push(rateLimitEntry);
  }

  const corsEntry = buildCorsPluginEntry(headers);
  if (corsEntry !== null) {
    entries.push(corsEntry);
  }

  const aclEntry = buildAclPluginEntry(statusCode, responseBodyText, headers);
  if (aclEntry !== null) {
    entries.push(aclEntry);
  }

  return entries;
}
