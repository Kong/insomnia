import { Client, type JSONRPCMessage, type Transport } from '@modelcontextprotocol/client';
import { describe, expect, it } from 'vitest';

import { peekNextRequestId } from './request-id';

// A transport that answers every request the way a 2025-11-25 server with tools would, and records what was sent.
const createFakeServerTransport = () => {
  const sent: JSONRPCMessage[] = [];
  const transport: Transport = {
    start: async () => {},
    close: async () => {},
    send: async message => {
      sent.push(message);
      if (!('method' in message) || !('id' in message)) {
        return;
      }
      const result =
        message.method === 'initialize'
          ? { protocolVersion: '2025-11-25', capabilities: { tools: {} }, serverInfo: { name: 'fake', version: '1.0.0' } }
          : { tools: [] };
      queueMicrotask(() => transport.onmessage?.({ jsonrpc: '2.0', id: message.id, result }));
    },
  };
  return { transport, sent };
};

describe('peekNextRequestId', () => {
  it('returns the id the next request is sent with', async () => {
    const client = new Client({ name: 'test', version: '1.0.0' }, { versionNegotiation: { mode: 'legacy' } });
    const { transport, sent } = createFakeServerTransport();
    await client.connect(transport);

    for (let i = 0; i < 2; i++) {
      const expectedId = peekNextRequestId(client);
      await client.request({ method: 'tools/list' });
      const lastRequest = sent.findLast(message => 'method' in message && 'id' in message);
      expect(lastRequest).toMatchObject({ method: 'tools/list', id: expectedId });
    }
    await client.close();
  });
});
