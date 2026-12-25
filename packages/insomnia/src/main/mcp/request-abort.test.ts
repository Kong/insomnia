import { Client, type JSONRPCMessage, type StandardSchemaV1, type Transport } from '@modelcontextprotocol/client';
import { describe, expect, it } from 'vitest';

import type { ConnectionContext } from './common';
import { wrapClientRequestWithAbort } from './request-abort';

const HELD_METHOD = 'tools/call';

// A transport that answers like a 2025-11-25 server with tools and subscribable resources, except for HELD_METHOD, which it never answers.
// For each request it records the abort-controller keys registered at the moment the request is sent.
const createFakeServerTransport = (context: ConnectionContext) => {
  const sent: JSONRPCMessage[] = [];
  const controllerKeysAtSend = new Map<string | number, string[]>();
  const transport: Transport = {
    start: async () => {},
    close: async () => {},
    send: async message => {
      sent.push(message);
      if (!('method' in message) || !('id' in message)) {
        return;
      }
      controllerKeysAtSend.set(message.id, [...context.mcpRequestAbortControllers.keys()]);
      if (message.method === HELD_METHOD) {
        return;
      }
      const result =
        message.method === 'initialize'
          ? {
              protocolVersion: '2025-11-25',
              capabilities: { tools: {}, resources: { subscribe: true } },
              serverInfo: { name: 'fake', version: '1.0.0' },
            }
          : message.method === 'tools/list'
            ? { tools: [] }
            : {};
      queueMicrotask(() => transport.onmessage?.({ jsonrpc: '2.0', id: message.id, result }));
    },
  };
  return { transport, sent, controllerKeysAtSend };
};

// A result schema that replaces the server result, so a test can tell it was applied
const taggedSchema: StandardSchemaV1<unknown, { tagged: true }> = {
  '~standard': { version: 1, vendor: 'test', validate: () => ({ value: { tagged: true } }) },
};

const lastSentRequest = (sent: JSONRPCMessage[], method: string) =>
  sent.findLast(message => 'method' in message && 'id' in message && message.method === method) as
    | { id: string | number; method: string }
    | undefined;

const setup = async () => {
  const context = { mcpRequestAbortControllers: new Map<string, AbortController>() } as unknown as ConnectionContext;
  const client = new Client({ name: 'test', version: '1.0.0' }, { versionNegotiation: { mode: 'legacy' } });
  const fake = createFakeServerTransport(context);
  await client.connect(fake.transport);
  wrapClientRequestWithAbort(client, context, 'req_mcp');
  return { client, context, ...fake };
};

// Abort the request through its registered controller, as cancelRequest does for the Cancel button
const abortSentRequest = (context: ConnectionContext, id: string | number) => {
  const controller = context.mcpRequestAbortControllers.get(String(id));
  expect(controller).toBeDefined();
  controller!.abort();
};

describe('wrapClientRequestWithAbort', () => {
  describe('method-keyed overload', () => {
    it('registers the controller under the id an SDK helper sends, and clears it on completion', async () => {
      const { client, context, sent, controllerKeysAtSend } = await setup();

      await client.subscribeResource({ uri: 'file:///a' });

      const request = lastSentRequest(sent, 'resources/subscribe');
      expect(request).toBeDefined();
      expect(controllerKeysAtSend.get(request!.id)).toEqual([String(request!.id)]);
      expect(context.mcpRequestAbortControllers.size).toBe(0);
      await client.close();
    });

    it('cancels the request when its controller is aborted', async () => {
      const { client, context, sent } = await setup();

      const response = client.request({ method: HELD_METHOD, params: { name: 'slow' } });
      const request = lastSentRequest(sent, HELD_METHOD);
      expect(request).toBeDefined();
      abortSentRequest(context, request!.id);

      await expect(response).rejects.toThrow();
      expect(sent).toContainEqual(
        expect.objectContaining({ method: 'notifications/cancelled', params: expect.objectContaining({ requestId: request!.id }) }),
      );
      expect(context.mcpRequestAbortControllers.size).toBe(0);
      await client.close();
    });
  });

  describe('explicit result schema overload', () => {
    it('forwards the schema and registers the controller under the sent id', async () => {
      const { client, context, sent, controllerKeysAtSend } = await setup();

      const result = await client.request({ method: 'tools/list' }, taggedSchema);

      expect(result).toEqual({ tagged: true });
      const request = lastSentRequest(sent, 'tools/list');
      expect(request).toBeDefined();
      expect(controllerKeysAtSend.get(request!.id)).toEqual([String(request!.id)]);
      expect(context.mcpRequestAbortControllers.size).toBe(0);
      await client.close();
    });

    it('cancels the request when its controller is aborted', async () => {
      const { client, context, sent } = await setup();

      const response = client.request({ method: HELD_METHOD, params: { name: 'slow' } }, taggedSchema, {});
      const request = lastSentRequest(sent, HELD_METHOD);
      expect(request).toBeDefined();
      abortSentRequest(context, request!.id);

      await expect(response).rejects.toThrow();
      expect(sent).toContainEqual(
        expect.objectContaining({ method: 'notifications/cancelled', params: expect.objectContaining({ requestId: request!.id }) }),
      );
      expect(context.mcpRequestAbortControllers.size).toBe(0);
      await client.close();
    });
  });

  it('keeps a separate controller for each concurrent request', async () => {
    const { client, context, sent } = await setup();

    const first = client.request({ method: HELD_METHOD, params: { name: 'a' } });
    const second = client.request({ method: HELD_METHOD, params: { name: 'b' } }, taggedSchema);
    const [firstSent, secondSent] = sent.filter(message => 'method' in message && message.method === HELD_METHOD) as {
      id: string | number;
    }[];
    expect([...context.mcpRequestAbortControllers.keys()]).toEqual([String(firstSent.id), String(secondSent.id)]);

    abortSentRequest(context, secondSent.id);
    await expect(second).rejects.toThrow();
    expect([...context.mcpRequestAbortControllers.keys()]).toEqual([String(firstSent.id)]);

    abortSentRequest(context, firstSent.id);
    await expect(first).rejects.toThrow();
    await client.close();
  });
});
