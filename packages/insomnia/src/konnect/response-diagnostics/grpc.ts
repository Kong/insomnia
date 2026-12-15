import type { ResponseHeader } from 'insomnia-data';

import { ACL_RESTRICTED_MESSAGE, ACL_UNAUTHORIZED_MESSAGE } from './acl';
import { buildCorsPluginEntry } from './cors';
import { readRawHeader, type ResponsePluginEntry, type ResponsePluginEntryId } from './headers';
import { RESPONSE_PLUGINS_BY_PROTOCOL } from './protocol-plugins';
import { buildRateLimitPluginEntry } from './rate-limiting';

/**
 * ACL detector for Kong Gateway's `acl` plugin on gRPC routes.
 *
 * Sources & evidence:
 * - https://github.com/Kong/kong/blob/master/kong/plugins/acl/handler.lua
 *   - A failed group check calls `kong.response.error(403, "You cannot consume this service")`.
 *   - A request with no consumer or credential calls `kong.response.error(401)`.
 * - https://github.com/Kong/kong/blob/master/kong/pdk/response.lua
 *   - For `application/grpc` over HTTP/2, `_RESPONSE.error` leaves the body empty and
 *     `send()` sets `grpc-status` from `HTTP_TO_GRPC_STATUS` (403 → 7, 401 → 16, 429 → 8)
 *     and `grpc-message` from `GRPC_MESSAGES`, i.e. `"PermissionDenied"` /
 *     `"Unauthenticated"`. The HTTP body message never reaches a gRPC client.
 *   - Custom gateways may still use the HTTP messages as the gRPC message, so those are
 *     accepted as well.
 *   - Kong's generic messages are not plugin-specific: any access plugin, or the upstream
 *     service itself, can put the same pair on the wire. The pane therefore reports those
 *     as an access restriction with candidate producers instead of naming one plugin.
 *   - grpc-js surfaces that pair as `StatusObject.code` / `StatusObject.details`, so
 *     the client never sees the HTTP status of a rejected upgrade call.
 * - Authentication plugins (`key-auth`, `basic-auth`, `jwt`, `hmac-auth`, `ldap-auth`)
 *   also answer 401 → 16, but always with a `WWW-Authenticate` response header.
 */

const GRPC_PERMISSION_DENIED = 7;
const GRPC_RESOURCE_EXHAUSTED = 8;
const GRPC_UNAUTHENTICATED = 16;

/** `grpc-message` Kong writes for every 403/401 it generates (`GRPC_MESSAGES` in kong/pdk/response.lua). */
const GRPC_PERMISSION_DENIED_MESSAGE = 'PermissionDenied';
const GRPC_UNAUTHENTICATED_MESSAGE = 'Unauthenticated';

const ACL_PLUGINS = ['acl'];
const ACCESS_PLUGIN_CANDIDATES = ['acl', 'other access plugins'];

interface GrpcAclObservation {
  code: number;
  /** The `grpc-message` exactly as the response carried it. */
  message: string;
  /** True for Kong's generic message; any access plugin or the upstream can produce it. */
  genericMessage: boolean;
  headersUsed: string[];
}

export function readGrpcAclObservation(
  code: number,
  details?: string,
  headers: ResponseHeader[] = [],
): GrpcAclObservation | null {
  const message = details?.trim() ?? '';

  if (
    code === GRPC_PERMISSION_DENIED &&
    (message === GRPC_PERMISSION_DENIED_MESSAGE || message === ACL_RESTRICTED_MESSAGE)
  ) {
    return {
      code,
      message,
      genericMessage: message === GRPC_PERMISSION_DENIED_MESSAGE,
      headersUsed: ['gRPC status 7 (PERMISSION_DENIED)', `gRPC message ("${message}")`],
    };
  }

  if (
    code === GRPC_UNAUTHENTICATED &&
    (message === GRPC_UNAUTHENTICATED_MESSAGE || message === ACL_UNAUTHORIZED_MESSAGE) &&
    readRawHeader(headers, 'WWW-Authenticate') === null
  ) {
    return {
      code,
      message,
      genericMessage: message === GRPC_UNAUTHENTICATED_MESSAGE,
      headersUsed: [
        'gRPC status 16 (UNAUTHENTICATED, no WWW-Authenticate header)',
        `gRPC message ("${message}")`,
      ],
    };
  }

  return null;
}

function formatGrpcAclObservation(observation: GrpcAclObservation): string {
  if (observation.genericMessage) {
    const status =
      observation.code === GRPC_UNAUTHENTICATED ? 'gRPC status 16, no WWW-Authenticate' : 'gRPC status 7';
    return `Access restricted: ${observation.message} (${status}) — acl, another plugin, or the upstream service may have produced it`;
  }
  if (observation.code === GRPC_UNAUTHENTICATED) {
    return 'Access restricted: Unauthorized — ACL requires an authenticated consumer (gRPC status 16)';
  }
  return `Access restricted: ${observation.message} (gRPC status 7)`;
}

function buildGrpcAclPluginEntry(
  code: number,
  details?: string,
  headers: ResponseHeader[] = [],
): ResponsePluginEntry | null {
  const observation = readGrpcAclObservation(code, details, headers);
  if (observation === null) {
    return null;
  }
  return {
    id: 'acl',
    title: observation.genericMessage ? 'Access restriction' : 'ACL',
    detail: formatGrpcAclObservation(observation),
    source: 'status-and-trailers',
    headersUsed: observation.headersUsed,
    supportedPlugins: observation.genericMessage ? ACCESS_PLUGIN_CANDIDATES : ACL_PLUGINS,
  };
}

/**
 * Collects plugin diagnostics for a gRPC call. All three detected plugins support the
 * grpc/grpcs protocols (https://developer.konghq.com/gateway/entities/plugin/), and the
 * entry order matches the HTTP and WebSocket panes.
 */
export function readGrpcResponsePluginEntries(
  code: number,
  details?: string,
  headers: ResponseHeader[] = [],
): ResponsePluginEntry[] {
  const detectors: Record<ResponsePluginEntryId, () => ResponsePluginEntry | null> = {
    'rate-limiting': () => buildRateLimitPluginEntry(headers, code === GRPC_RESOURCE_EXHAUSTED ? 429 : 200),
    cors: () => buildCorsPluginEntry(headers),
    acl: () => buildGrpcAclPluginEntry(code, details, headers),
  };

  const entries: ResponsePluginEntry[] = [];
  for (const id of RESPONSE_PLUGINS_BY_PROTOCOL.grpc) {
    const entry = detectors[id]();
    if (entry !== null) {
      entries.push(entry);
    }
  }
  return entries;
}
