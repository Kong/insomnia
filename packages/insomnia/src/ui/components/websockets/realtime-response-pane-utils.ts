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
  const body = timeline
    .filter(entry => entry.name === 'DataOut')
    .map(entry => entry.value)
    .join('');
  if (!body.trim() || new TextEncoder().encode(body).byteLength > MAX_ACL_ERROR_BODY_BYTES) {
    return null;
  }
  return body;
}
