import type { ResponseTimelineEntry } from 'insomnia-data';

import { MAX_ACL_ERROR_BODY_BYTES } from '../../../konnect/response-diagnostics';

/**
 * Kong rejects a WebSocket upgrade with a plain HTTP response (401/403 for the
 * `acl` plugin). The main-process WebSocket client records that response body as
 * `DataOut` timeline entries, so reassemble it for the ACL response detector.
 */
export function readWebSocketErrorMessage(timeline: ResponseTimelineEntry[], statusCode: number): string | null {
  if (statusCode !== 401 && statusCode !== 403) {
    return null;
  }
  const encoder = new TextEncoder();
  let body = '';
  let bytes = 0;
  for (const entry of timeline) {
    if (entry.name !== 'DataOut') {
      continue;
    }
    bytes += encoder.encode(entry.value).byteLength;
    if (bytes > MAX_ACL_ERROR_BODY_BYTES) {
      return null;
    }
    body += entry.value;
  }
  if (!body.trim()) {
    return null;
  }
  return body;
}
