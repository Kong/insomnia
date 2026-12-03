import type { ResponsePluginEntry } from './headers';

/**
 * ACL restriction detector for Kong Gateway's `acl` plugin.
 *
 * Sources & evidence:
 * - https://github.com/Kong/kong/blob/master/kong/plugins/acl/handler.lua
 *   - Lines 60, 96, 117: all three access-denied branches call
 *     `return kong.response.error(403, "You cannot consume this service")`:
 *     1. Line 60: request has a credential (`kong.client.get_credential()`) but no
 *        `authenticated_groups` and no `consumer_id`.
 *     2. Line 96: authenticated consumer has no consumer groups when the plugin is in
 *        `ALLOW` mode.
 *     3. Line 117: `to_be_blocked == true` (consumer/authenticated groups did not match
 *        `config.allow` or matched `config.deny`).
 *   - Lines 120–125: when access is allowed, `kong.service.request.set_header` writes
 *     `X-Consumer-Groups` or `X-Authenticated-Groups` to the upstream request only;
 *     the plugin writes zero headers to the client response.
 * - https://github.com/Kong/kong/blob/master/kong/plugins/acl/schema.lua
 *   - `config` only defines `allow`, `deny`, `hide_groups_header`, and
 *     `always_use_authenticated_groups` (plus `include_consumer_groups`, `allow_when`,
 *     and `deny_when` in Kong Enterprise / 3.16+); unlike `rate-limiting` or
 *     `ip-restriction`, the ACL plugin schema provides no custom error status or
 *     message field, so `"You cannot consume this service"` is invariant.
 * - https://developer.konghq.com/plugins/acl/
 */
export const ACL_RESTRICTED_MESSAGE = 'You cannot consume this service';

/** Upper bound on 403 response body size inspected for ACL rejection messages (64 KiB). */
export const MAX_ACL_ERROR_BODY_BYTES = 64 * 1024;

const ACL_PLUGINS = ['acl'];

export interface AclObservation {
  message: string;
  headersUsed: string[];
}

function matchesAclErrorMessage(bodyText: string): boolean {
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
      return (parsed as Record<string, unknown>).message === ACL_RESTRICTED_MESSAGE;
    }
    return false;
  } catch {
    // Kong PDK `kong.response.error` also formats plain text, XML, or HTML according to `Accept`.
    return trimmed.includes(ACL_RESTRICTED_MESSAGE);
  }
}

export function readAclObservation(statusCode: number, responseBodyText?: string | null): AclObservation | null {
  if (statusCode !== 403 || !responseBodyText || !matchesAclErrorMessage(responseBodyText)) {
    return null;
  }
  return {
    message: ACL_RESTRICTED_MESSAGE,
    headersUsed: ['HTTP 403 status', `Response body ("${ACL_RESTRICTED_MESSAGE}")`],
  };
}

export function formatAclObservation(observation: AclObservation): string {
  return `Access restricted: ${observation.message} (HTTP 403)`;
}

export function buildAclPluginEntry(
  statusCode: number,
  responseBodyText?: string | null,
): ResponsePluginEntry | null {
  const observation = readAclObservation(statusCode, responseBodyText);
  if (observation === null) {
    return null;
  }
  return {
    id: 'acl',
    title: 'ACL',
    detail: formatAclObservation(observation),
    headersUsed: observation.headersUsed,
    supportedPlugins: ACL_PLUGINS,
  };
}
