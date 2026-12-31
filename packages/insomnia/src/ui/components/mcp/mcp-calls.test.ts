import { describe, expect, it } from 'vitest';

import type { McpEvent } from '../../../main/mcp/types';
import { getCallStatus, getEventMetadata, pairMcpCalls } from './mcp-calls';

let seq = 0;
const message = (
  direction: 'INCOMING' | 'OUTGOING',
  method: string,
  data: Record<string, unknown>,
  timestamp: number,
): McpEvent => ({ _id: `evt_${String(++seq).padStart(4, '0')}`, requestId: 'req', timestamp, type: 'message', direction, method, data });

// same shape as the main process logs a server JSON-RPC error or a transport error
const errorEvent = (error: unknown, timestamp: number): McpEvent => ({
  _id: `evt_${String(++seq).padStart(4, '0')}`,
  requestId: 'req',
  timestamp,
  type: 'error',
  message: 'MCP Error',
  error,
});

const clientRequest =(id: number, ts: number, method = 'tools/list') =>
  message('OUTGOING', method, { jsonrpc: '2.0', id, method }, ts);
const serverResponse = (id: number, ts: number, method = 'tools/list') =>
  message('INCOMING', method, { jsonrpc: '2.0', id, result: {} }, ts);
const serverRequest = (id: number, ts: number, method = 'roots/list') =>
  message('INCOMING', method, { jsonrpc: '2.0', id, method }, ts);
const clientResponse = (id: number, ts: number, method = 'roots/list') =>
  message('OUTGOING', method, { jsonrpc: '2.0', id, result: { roots: [] } }, ts);

describe('pairMcpCalls', () => {
  it('pairs a client request with its response', () => {
    const req = clientRequest(1, 1000);
    const res = serverResponse(1, 1030);
    const [call, ...rest] = pairMcpCalls([req, res]);
    expect(rest).toHaveLength(0);
    expect(call).toMatchObject({ oneWay: false, duration: 30 });
    expect(call.request).toBe(req);
    expect(call.response).toBe(res);
  });

  it('pairs a server request (roots/list) with the client response', () => {
    const [call, ...rest] = pairMcpCalls([serverRequest(0, 1000), clientResponse(0, 1005)]);
    expect(rest).toHaveLength(0);
    expect(call).toMatchObject({ method: 'roots/list', duration: 5 });
    expect(call.response).toBeDefined();
  });

  it.each([
    ['oldest first', false],
    ['newest first', true],
  ])('does not depend on the input order (%s, same millisecond)', (_name, reversed) => {
    const events = [serverRequest(0, 1000), clientResponse(0, 1000)];
    const calls = pairMcpCalls(reversed ? [...events].reverse() : events);
    expect(calls).toHaveLength(1);
    expect(calls[0].request).toBe(events[0]);
    expect(calls[0].response).toBe(events[1]);
  });

  it('keeps client and server ids in separate namespaces', () => {
    const calls = pairMcpCalls([
      clientRequest(1, 1000, 'tools/call'),
      serverRequest(1, 1001),
      clientResponse(1, 1002),
      serverResponse(1, 1003, 'tools/call'),
    ]);
    expect(calls).toHaveLength(2);
    const byMethod = Object.fromEntries(calls.map(c => [c.method, c]));
    expect(byMethod['tools/call'].response).toMatchObject({ direction: 'INCOMING' });
    expect(byMethod['roots/list'].response).toMatchObject({ direction: 'OUTGOING' });
  });

  it('pairs a client JSON-RPC error response with the server request', () => {
    const error = message('OUTGOING', 'JSON-RPC Error', { jsonrpc: '2.0', id: 7, error: { code: -1, message: 'x' } }, 1010);
    const [call, ...rest] = pairMcpCalls([serverRequest(7, 1000), error]);
    expect(rest).toHaveLength(0);
    expect(call.response).toBe(error);
    expect(getCallStatus(call)).toBe('error');
  });

  it('pairs a server JSON-RPC error (logged as an error event) with the client request', () => {
    const error = errorEvent({ code: -32_602, requestId: 7, message: 'Invalid params' }, 1010);
    const calls = pairMcpCalls([clientRequest(7, 1000, 'tools/call'), error]);
    expect(calls).toHaveLength(1);
    expect(calls[0]).toMatchObject({ method: 'tools/call', oneWay: false, duration: 10 });
    expect(calls[0].response).toBe(error);
    expect(getCallStatus(calls[0])).toBe('error');
  });

  it('pairs a transport error with the client request it was raised for', () => {
    const error = errorEvent({ requestId: 2, message: 'fetch failed' }, 1005);
    const [call, ...rest] = pairMcpCalls([clientRequest(2, 1000), error]);
    expect(rest).toHaveLength(0);
    expect(call.response).toBe(error);
  });

  it('does not pair a server JSON-RPC error with a server request of the same id', () => {
    const error = errorEvent({ code: -1, requestId: 0, message: 'x' }, 1010);
    const calls = pairMcpCalls([serverRequest(0, 1000), error]);
    expect(calls).toHaveLength(2);
    expect(calls.every(c => !c.response)).toBe(true);
    expect(calls.find(c => c.request === error)).toMatchObject({ oneWay: true });
  });

  it('pairs a client cancellation (e.g. request timeout) with the client request it cancels', () => {
    const cancel = message(
      'OUTGOING',
      'notifications/cancelled',
      {
        jsonrpc: '2.0',
        method: 'notifications/cancelled',
        params: { requestId: 3, reason: 'McpError: MCP error -32001: Request timed out' },
      },
      61_000,
    );
    const calls = pairMcpCalls([clientRequest(3, 1000, 'tools/call'), cancel]);
    expect(calls).toHaveLength(1);
    expect(calls[0]).toMatchObject({ method: 'tools/call', oneWay: false, duration: 60_000 });
    expect(calls[0].response).toBe(cancel);
    expect(getCallStatus(calls[0])).toBe('cancelled');
    expect(getEventMetadata(cancel)).toMatchObject({ type: 'notification', correlation: 3 });
  });

  it('pairs a server cancellation with the server request it cancels, once', () => {
    const data = { jsonrpc: '2.0', method: 'notifications/cancelled', params: { requestId: 0 } };
    const cancel = message('INCOMING', 'notifications/cancelled', data, 1010);
    // an incoming cancellation is also logged as a notification event
    const notification: McpEvent = { ...cancel, _id: 'evt_notification', type: 'notification', data } as McpEvent;
    const calls = pairMcpCalls([serverRequest(0, 1000, 'elicitation/create'), cancel, notification]);
    expect(calls).toHaveLength(2);
    const call = calls.find(c => c.method === 'elicitation/create')!;
    expect(call.response).toBe(cancel);
    expect(calls.find(c => c.request === notification)).toMatchObject({ oneWay: true });
  });

  it('keeps a cancellation without a recorded request standalone and one-way', () => {
    const cancel = message(
      'OUTGOING',
      'notifications/cancelled',
      { jsonrpc: '2.0', method: 'notifications/cancelled', params: { requestId: 9 } },
      1000,
    );
    const [call, ...rest] = pairMcpCalls([cancel]);
    expect(rest).toHaveLength(0);
    expect(call).toMatchObject({ oneWay: true });
    expect(getCallStatus(call)).toBeUndefined();
  });

  it('keeps an error event without a request id standalone', () => {
    const error = errorEvent('Unknown error', 1000);
    const [call] = pairMcpCalls([error]);
    expect(call).toMatchObject({ oneWay: true });
    expect(call.request).toBe(error);
  });

  it('shows a response to an unrecognised server request (e.g. ping) standalone, not as a pending client request', () => {
    const ping = message('INCOMING', 'Unsupported/ping', { jsonrpc: '2.0', id: 3, method: 'ping' }, 1000);
    const pong = message('OUTGOING', 'Unknown Method', { jsonrpc: '2.0', id: 3, result: {} }, 1001);
    const calls = pairMcpCalls([ping, pong]);
    expect(calls).toHaveLength(2);
    expect(calls.every(c => !c.response)).toBe(true);
    expect(calls.find(c => c.request === pong)).toMatchObject({ oneWay: false });
  });

  it('keeps a response without a recorded request and a request without a response', () => {
    const calls = pairMcpCalls([clientRequest(1, 1000), serverResponse(2, 1001)]);
    expect(calls).toHaveLength(2);
    expect(calls.every(c => !c.response && !c.oneWay)).toBe(true);
  });

  it('pairs a reused id in order', () => {
    const [r1, s1, r2, s2] = [clientRequest(1, 1000), serverResponse(1, 1010), clientRequest(1, 2000), serverResponse(1, 2020)];
    const calls = pairMcpCalls([s2, r2, s1, r1]);
    expect(calls).toHaveLength(2);
    expect(calls[0].request).toBe(r2);
    expect(calls[0].response).toBe(s2);
    expect(calls[1].request).toBe(r1);
    expect(calls[1].response).toBe(s1);
  });

  it('keeps events that cannot be paired as one-way items, newest first', () => {
    const close: McpEvent = { _id: 'evt_close', requestId: 'req', timestamp: 3000, type: 'close', reason: 'bye' };
    const auth = message('OUTGOING', 'MCP Auth', { step: 1 }, 500);
    const calls = pairMcpCalls([auth, clientRequest(1, 1000), serverResponse(1, 1010), close]);
    expect(calls.map(c => c.request._id)).toEqual(['evt_close', calls[1].request._id, auth._id]);
    expect(calls[0].oneWay).toBe(true);
    expect(calls[2].oneWay).toBe(true);
  });
});

describe('getEventMetadata', () => {
  it('correlates a server JSON-RPC error by its request id', () => {
    expect(getEventMetadata(errorEvent({ code: -32_602, requestId: 7, message: 'x' }, 1000))).toEqual({
      type: 'error',
      direction: 'server-to-client',
      correlation: 7,
    });
  });

  it('marks a transport error as internal but keeps the correlation', () => {
    expect(getEventMetadata(errorEvent({ requestId: 2, message: 'fetch failed' }, 1000))).toEqual({
      type: 'error',
      direction: 'internal',
      correlation: 2,
    });
  });

  it('has no correlation for an error without a request id', () => {
    expect(getEventMetadata(errorEvent('Unknown error', 1000))).toEqual({
      type: 'error',
      direction: 'internal',
      correlation: undefined,
    });
  });
});
