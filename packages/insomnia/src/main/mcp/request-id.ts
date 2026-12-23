import type { Client } from '@modelcontextprotocol/client';

// The JSON-RPC id the client will give its next request.
// The SDK exposes no hook that reports the id of a request it sends, but the private `_requestMessageId` contains the next request id.
export const peekNextRequestId = (client: Client): number => {
  const { _requestMessageId: nextId } = client as unknown as { _requestMessageId: unknown };
  if (typeof nextId !== 'number') {
    throw new TypeError('Cannot read the next MCP request id from the SDK client');
  }
  return nextId;
};
