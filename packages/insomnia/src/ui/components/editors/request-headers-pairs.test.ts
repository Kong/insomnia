import { describe, expect, it } from 'vitest';

import { countHeaders, getReadOnlyHeaderPairs } from './request-headers-pairs';

const pairNames = (request: Parameters<typeof getReadOnlyHeaderPairs>[0]) =>
  getReadOnlyHeaderPairs(request).map(pair => pair.name);

describe('getReadOnlyHeaderPairs', () => {
  it('renders the WebSocket handshake rows for WebSocket and Socket.IO requests', () => {
    for (const type of ['WebSocketRequest', 'SocketIORequest'] as const) {
      expect(pairNames({ type })).toEqual([
        'Connection',
        'Upgrade',
        'Sec-WebSocket-Key',
        'Sec-WebSocket-Version',
        'Sec-WebSocket-Extensions',
        'User-Agent',
      ]);
    }
  });

  it('renders the HTTP rows for the other request types', () => {
    for (const type of ['Request', 'McpRequest'] as const) {
      expect(pairNames({ type })).toEqual(['Accept', 'Host', 'User-Agent']);
    }
  });

  it('hides the User-Agent row once the document sets its own header', () => {
    expect(pairNames({ type: 'Request', headers: [{ name: 'User-Agent', value: 'custom' }] })).toEqual([
      'Accept',
      'Host',
    ]);
    expect(pairNames({ type: 'SocketIORequest', headers: [{ name: 'user-agent', value: 'custom' }] })).toEqual([
      'Connection',
      'Upgrade',
      'Sec-WebSocket-Key',
      'Sec-WebSocket-Version',
      'Sec-WebSocket-Extensions',
    ]);
  });

  it('hides the User-Agent row for request groups and workspaces', () => {
    for (const type of ['RequestGroup', 'Workspace'] as const) {
      expect(pairNames({ type })).toEqual(['Accept', 'Host']);
    }
  });
});

describe('countHeaders', () => {
  it('counts the enabled headers plus the rows the editor renders', () => {
    // The document's own User-Agent hides the read-only User-Agent row:
    // one enabled header + Accept + Host.
    expect(
      countHeaders({
        type: 'Request',
        headers: [
          { name: 'User-Agent', value: 'custom' },
          { name: 'Disabled', value: 'x', disabled: true },
        ],
      }),
    ).toBe(3);
    expect(countHeaders({ type: 'Workspace', headers: [] })).toBe(2);
  });
});
