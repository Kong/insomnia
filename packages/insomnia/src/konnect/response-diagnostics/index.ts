import type { ResponseHeader } from 'insomnia-data';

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
  type CorsObservation,
  formatCorsObservation,
  formatRateLimitObservation,
  type RateLimitObservation,
  type RateLimitWindowObservation,
  readCorsObservation,
  readRateLimitObservation,
  type ResponsePluginEntry,
};

/** Collects all plugin diagnostic entries inferred from a response's headers and status code. */
export function readResponsePluginEntries(headers: ResponseHeader[], statusCode: number): ResponsePluginEntry[] {
  const entries: ResponsePluginEntry[] = [];

  const rateLimitEntry = buildRateLimitPluginEntry(headers, statusCode);
  if (rateLimitEntry !== null) {
    entries.push(rateLimitEntry);
  }

  const corsEntry = buildCorsPluginEntry(headers);
  if (corsEntry !== null) {
    entries.push(corsEntry);
  }

  return entries;
}
