import { describe, expect, it } from 'vitest';

import { isWebSocketHeaderDocument } from './request-headers-kind';

describe('isWebSocketHeaderDocument', () => {
  it('uses the WebSocket header rows for WebSocket and Socket.IO requests', () => {
    expect(isWebSocketHeaderDocument({ type: 'WebSocketRequest' })).toBe(true);
    expect(isWebSocketHeaderDocument({ type: 'SocketIORequest' })).toBe(true);
  });

  it('uses the HTTP header rows for every other document', () => {
    const types = ['Request', 'McpRequest', 'RequestGroup', 'Workspace'] as const;

    for (const type of types) {
      expect(isWebSocketHeaderDocument({ type })).toBe(false);
    }
  });
});
