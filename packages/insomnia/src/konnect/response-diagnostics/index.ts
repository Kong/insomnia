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
import type { ResponsePluginEntry } from './headers';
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
};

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
