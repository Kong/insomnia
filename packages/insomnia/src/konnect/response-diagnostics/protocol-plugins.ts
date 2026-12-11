import type { ResponsePluginEntryId } from './headers';

/** Plugin ids the pane can detect, in display order. */
export const RESPONSE_PLUGIN_IDS = ['rate-limiting', 'cors', 'acl'] as const satisfies readonly ResponsePluginEntryId[];

/**
 * Plugin ids that can run on each protocol the pane supports
 * (https://developer.konghq.com/gateway/entities/plugin/). A new detector is registered
 * here once, and every response pane keeps reading the same source of truth.
 */
export const RESPONSE_PLUGINS_BY_PROTOCOL = {
  http: RESPONSE_PLUGIN_IDS,
  grpc: RESPONSE_PLUGIN_IDS,
  // Only the ACL plugin supports the ws/wss protocols; rate limiting and CORS do not run there.
  ws: ['acl'],
} as const satisfies Record<string, readonly ResponsePluginEntryId[]>;
