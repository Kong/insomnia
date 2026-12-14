import { METHOD_JSONRPC_ERROR, unsupportedMethodPrefix } from '../../../common/mcp-utils';
import type { McpEvent } from '../../../main/mcp/types';

export interface McpCall {
  /** stable key, the _id of the first event of the call */
  id: string;
  method: string;
  /** JSON-RPC notification (method without id): no reply is expected */
  oneWay: boolean;
  request: McpEvent;
  response?: McpEvent;
  timestamp: number;
  /** milliseconds between request and response, when responded */
  duration?: number;
}

const getJsonRpcId = (event: McpEvent): string | number | null => {
  if (event.type !== 'message' || !event.data || typeof event.data !== 'object' || !('id' in event.data)) {
    return null;
  }
  const id = (event.data as { id?: string | number | null }).id;
  return id === undefined || id === null ? null : id;
};

const byTimeThenId = (a: McpEvent, b: McpEvent) =>
  a.timestamp - b.timestamp || (a._id < b._id ? -1 : a._id > b._id ? 1 : 0);

/** A JSON-RPC request carries a method in its payload, a response / error doesn't */
const isJsonRpcRequest = (event: McpEvent) =>
  event.type === 'message' && !!event.data && typeof event.data === 'object' && 'method' in event.data;

/**
 * Pairs request and response message events by JSON-RPC id. Events that can't be paired are kept as standalone items.
 * Client-initiated and server-initiated ids live in separate namespaces, told apart by the direction of the request
 * (a response always travels in the opposite direction of its request).
 * The result doesn't depend on the order of `events`: requests and responses are told apart by their payload, not by arrival order.
 * Returned calls are sorted newest first, same as the stream view.
 */
export const pairMcpCalls = (events: McpEvent[]): McpCall[] => {
  const calls: McpCall[] = [];
  const groups = new Map<string, { requests: McpEvent[]; responses: McpEvent[] }>();

  const addCall = (event: McpEvent, method: string, oneWay: boolean) => {
    const call: McpCall = { id: event._id, method, request: event, timestamp: event.timestamp, oneWay };
    calls.push(call);
    return call;
  };

  for (const event of events) {
    if (event.type !== 'message') {
      // open / close / error / notification events can't be paired, keep them standalone as in the stream
      addCall(event, 'method' in event ? event.method : '', true);
      continue;
    }
    const id = getJsonRpcId(event);
    if (id === null || event.method.startsWith(unsupportedMethodPrefix)) {
      // no id means it can't be paired (e.g. MCP Auth), show it standalone
      addCall(event, event.method, id === null);
      continue;
    }

    const isRequest = isJsonRpcRequest(event);
    // key: if it's a response, invert the direction to find the corresponding request.
    const requestDirection = isRequest ? event.direction : event.direction === 'INCOMING' ? 'OUTGOING' : 'INCOMING';
    const key = `${requestDirection}:${id}`;
    let group = groups.get(key);
    if (!group) {
      group = { requests: [], responses: [] };
      groups.set(key, group);
    }
    (isRequest ? group.requests : group.responses).push(event);
  }

  for (const { requests, responses } of groups.values()) {
    requests.sort(byTimeThenId);
    responses.sort(byTimeThenId);
    // the n-th request gets the n-th response, so a reused id is still paired in order
    requests.forEach((request, i) => {
      const call = addCall(request, (request as { method: string }).method, false);
      const response = responses[i];
      if (response) {
        call.response = response;
        call.duration = response.timestamp - request.timestamp;
      }
    });
    // response without a recorded request (e.g. cleared log), show standalone
    for (const response of responses.slice(requests.length)) {
      addCall(response, (response as { method: string }).method, false);
    }
  }

  return calls.sort((a, b) => byTimeThenId(b.request, a.request));
};

export type McpCallStatus = 'pending' | 'success' | 'error';

/** Status of a request/response call, undefined for one-way items (notifications, open, close...) */
export const getCallStatus = (call: McpCall): McpCallStatus | undefined => {
  if (call.oneWay) {
    return undefined;
  }
  if (!call.response) {
    return 'pending';
  }
  const response = call.response;
  const isError =
    response.type === 'error' ||
    ('method' in response && response.method === METHOD_JSONRPC_ERROR) ||
    (response.type === 'message' && !!response.data && typeof response.data === 'object' && 'error' in response.data);
  return isError ? 'error' : 'success';
};

/** Maps the _id of both events of each call to the call's status */
export const getEventStatuses = (calls: McpCall[]): Map<string, McpCallStatus> => {
  const statuses = new Map<string, McpCallStatus>();
  for (const call of calls) {
    const status = getCallStatus(call);
    if (status) {
      statuses.set(call.request._id, status);
      if (call.response) {
        statuses.set(call.response._id, status);
      }
    }
  }
  return statuses;
};

export interface McpEventMetadata {
  type: string;
  direction: 'client-to-server' | 'server-to-client' | 'internal';
  /** JSON-RPC id, ties a request to its response */
  correlation?: string | number;
}

/** Derives the display metadata of an event from the JSON-RPC shape of its payload */
export const getEventMetadata = (event: McpEvent): McpEventMetadata => {
  if (event.type === 'close' || event.type === 'error') {
    return { type: event.type, direction: 'internal' };
  }
  const direction = event.direction === 'OUTGOING' ? 'client-to-server' : 'server-to-client';
  const data = (event.data ?? {}) as { id?: string | number | null; method?: string; error?: unknown };
  const correlation = data.id ?? undefined;
  if (event.type === 'notification') {
    return { type: 'notification', direction };
  }
  let type = 'message';
  if (event.method !== 'MCP Auth') {
    if (data.method) {
      type = correlation === undefined ? 'notification' : 'request';
    } else if (correlation !== undefined) {
      type = data.error ? 'error' : 'response';
    }
  }
  return { type, direction, correlation };
};
