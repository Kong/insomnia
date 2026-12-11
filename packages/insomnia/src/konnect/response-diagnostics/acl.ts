import type { ResponseHeader } from 'insomnia-data';

import { readRawHeader, type ResponsePluginEntry } from './headers';

/**
 * ACL restriction detector for Kong Gateway's `acl` plugin.
 *
 * Sources & evidence:
 * - https://github.com/Kong/kong/blob/master/kong/plugins/acl/handler.lua
 *   - Lines 60, 96, 117: when a credential or consumer is present but its groups do not
 *     satisfy `config.allow` / `config.deny`, the plugin calls:
 *     `return kong.response.error(403, "You cannot consume this service")`
 *   - Lines 63, 99: when no consumer, no `authenticated_groups`, and no credential exist on
 *     the request (for example when `acl` is enabled on a route without an authentication
 *     plugin, or an anonymous consumer has no groups), the plugin calls:
 *     `return kong.response.error(401)`
 *     In Kong PDK (`kong/pdk/response.lua` lines 113, 1140–1142), `kong.response.error(401)`
 *     with no message argument defaults to `HTTP_ERROR_MESSAGES[401] = "Unauthorized"` (e.g.
 *     `{"message":"Unauthorized","request_id":"..."}`) and sets no `WWW-Authenticate` header,
 *     whereas Kong authentication plugins (`key-auth`, `basic-auth`, `jwt`, `hmac-auth`,
 *     `ldap-auth`) always include a `WWW-Authenticate` response header on `401` responses.
 *   - Lines 120–125: when access is allowed, `kong.service.request.set_header` writes
 *     `X-Consumer-Groups` or `X-Authenticated-Groups` to the upstream request only;
 *     the plugin writes zero headers to the client response.
 * - https://github.com/Kong/kong/blob/master/kong/plugins/acl/schema.lua
 *   - `config` only defines `allow`, `deny`, `hide_groups_header`, and
 *     `always_use_authenticated_groups` (plus `include_consumer_groups`, `allow_when`,
 *     and `deny_when` in Kong Enterprise / 3.16+); the ACL plugin schema provides no
 *     custom error status or message field.
 * - https://developer.konghq.com/plugins/acl/
 */
export const ACL_RESTRICTED_MESSAGE = 'You cannot consume this service';
export const ACL_UNAUTHORIZED_MESSAGE = 'Unauthorized';

/** Upper bound on 401/403 response body size inspected for ACL rejection messages (64 KiB). */
export const MAX_ACL_ERROR_BODY_BYTES = 64 * 1024;

const ACL_PLUGINS = ['acl'];

export interface AclObservation {
  statusCode: 401 | 403;
  message: string;
  headersUsed: string[];
}

function matchesErrorMessage(bodyText: string, expectedMessage: string): boolean {
  if (bodyText.length > MAX_ACL_ERROR_BODY_BYTES) {
    return false;
  }
  const trimmed = bodyText.trim();
  if (!trimmed) {
    return false;
  }
  try {
    const parsed: unknown = JSON.parse(trimmed);
    if (typeof parsed === 'object' && parsed !== null && !Array.isArray(parsed)) {
      return (parsed as Record<string, unknown>).message === expectedMessage;
    }
    return false;
  } catch {
    // Kong PDK `kong.response.error` also formats plain text, XML, or HTML according to `Accept`.
    return trimmed.includes(expectedMessage);
  }
}

export function readAclObservation(
  statusCode: number,
  responseBodyText?: string | null,
  headers: ResponseHeader[] = [],
): AclObservation | null {
  if (!responseBodyText) {
    return null;
  }

  if (statusCode === 403 && matchesErrorMessage(responseBodyText, ACL_RESTRICTED_MESSAGE)) {
    return {
      statusCode: 403,
      message: ACL_RESTRICTED_MESSAGE,
      headersUsed: ['HTTP 403 status', `Response body ("${ACL_RESTRICTED_MESSAGE}")`],
    };
  }

  if (
    statusCode === 401 &&
    readRawHeader(headers, 'WWW-Authenticate') === null &&
    matchesErrorMessage(responseBodyText, ACL_UNAUTHORIZED_MESSAGE)
  ) {
    return {
      statusCode: 401,
      message: ACL_UNAUTHORIZED_MESSAGE,
      headersUsed: [
        'HTTP 401 status (no WWW-Authenticate header)',
        `Response body ("${ACL_UNAUTHORIZED_MESSAGE}")`,
      ],
    };
  }

  return null;
}

export function formatAclObservation(observation: AclObservation): string {
  if (observation.statusCode === 401) {
    return 'Access restricted: Unauthorized — ACL requires an authenticated consumer (HTTP 401)';
  }
  return `Access restricted: ${observation.message} (HTTP 403)`;
}

export function buildAclPluginEntry(
  statusCode: number,
  responseBodyText?: string | null,
  headers: ResponseHeader[] = [],
): ResponsePluginEntry | null {
  const observation = readAclObservation(statusCode, responseBodyText, headers);
  if (observation === null) {
    return null;
  }
  return {
    id: 'acl',
    title: 'ACL',
    detail: formatAclObservation(observation),
    source: 'status-and-body',
    headersUsed: observation.headersUsed,
    supportedPlugins: ACL_PLUGINS,
  };
}
