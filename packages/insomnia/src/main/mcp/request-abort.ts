import type { Client, Request, RequestOptions, StandardSchemaV1 } from '@modelcontextprotocol/client';

import {
  clearAbortControllerForMcpRequest,
  type ConnectionContext,
  setAbortControllerForMcpRequest,
} from '~/main/mcp/common';
import { peekNextRequestId } from '~/main/mcp/request-id';

// The untyped shape of Client.request, covering both of its overloads
type RawClientRequest = (
  request: Request,
  schemaOrOptions?: StandardSchemaV1 | RequestOptions,
  maybeOptions?: RequestOptions,
) => Promise<unknown>;

const isStandardSchema = (value: unknown): value is StandardSchemaV1 =>
  typeof value === 'object' && value !== null && '~standard' in value;

// Wraps client.request so every request gets an abort controller keyed by its JSON-RPC id, letting the user cancel it.
export const wrapClientRequestWithAbort = (client: Client, context: ConnectionContext, requestId: string) => {
  const originClientRequest = client.request.bind(client) as RawClientRequest;
  const requestWithAbortController: RawClientRequest = (request, schemaOrOptions, maybeOptions) => {
    const messageId = peekNextRequestId(client).toString();
    // add abort controller for each MCP client request
    const abortController = setAbortControllerForMcpRequest(context, { requestId, messageId });
    const withSignal = (options?: RequestOptions) => ({ ...options, signal: abortController.signal });

    const response = isStandardSchema(schemaOrOptions)
      ? originClientRequest(request, schemaOrOptions, withSignal(maybeOptions))
      : originClientRequest(request, withSignal(schemaOrOptions));
    return response.finally(() => {
      // clear abort controller after request is completed
      clearAbortControllerForMcpRequest(context, { requestId, messageId });
    });
  };
  client.request = requestWithAbortController as Client['request'];
};
