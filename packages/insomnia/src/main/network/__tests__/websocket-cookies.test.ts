import fs from 'node:fs';
import type { AddressInfo } from 'node:net';
import os from 'node:os';
import path from 'node:path';

import { models, services } from 'insomnia-data';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { WebSocketServer } from 'ws';

const handlers = new Map<string, (...args: any[]) => any>();
vi.mock('../../ipc/electron', () => ({
  ipcMainHandle: (channel: string, handler: (...args: any[]) => any) => handlers.set(channel, handler),
  ipcMainOn: (channel: string, handler: (...args: any[]) => any) => handlers.set(channel, handler),
}));

const { registerWebSocketHandlers } = await import('../websocket');

describe('webSocket.open cookies', () => {
  let server: WebSocketServer;
  let url: string;
  let received: (string | undefined)[];

  let dataPath: string;
  const originalDataPath = process.env.INSOMNIA_DATA_PATH;

  beforeAll(async () => {
    dataPath = fs.mkdtempSync(path.join(os.tmpdir(), 'insomnia-websocket-cookies-'));
    fs.mkdirSync(path.join(dataPath, 'responses'));
    process.env.INSOMNIA_DATA_PATH = dataPath;
    registerWebSocketHandlers();
    server = new WebSocketServer({ host: '127.0.0.1', port: 0 });
    server.on('connection', (_socket, req) => {
      received.push(req.headers.cookie);
    });
    await new Promise(resolve => server.once('listening', resolve));
    url = `ws://127.0.0.1:${(server.address() as AddressInfo).port}/`;
  });

  afterAll(async () => {
    await new Promise(resolve => server.close(resolve));
    process.env.INSOMNIA_DATA_PATH = originalDataPath;
    fs.rmSync(dataPath, { recursive: true, force: true });
  });

  beforeEach(() => {
    received = [];
  });

  const open = async ({
    cookies,
    settingSendCookies = true,
    authentication,
  }: {
    cookies: { key: string; value: string; domain: string; hostOnly?: boolean; path?: string }[];
    settingSendCookies?: boolean;
    authentication: any;
  }) => {
    const workspace = await services.workspace.create({ name: 'ws' });
    const request = await services.webSocketRequest.create({ parentId: workspace._id, url, settingSendCookies });
    const cookieJar = { ...models.cookieJar.init(), cookies } as any;
    await handlers.get('webSocket.open')!(
      {},
      {
        requestId: request._id,
        workspaceId: workspace._id,
        url,
        headers: [],
        authentication,
        cookieJar,
      },
    );
    await vi.waitFor(() => expect(received).toHaveLength(1), { timeout: 5000 });
    handlers.get('webSocket.close')!({}, { requestId: request._id });
    return received[0];
  };

  const apiKeyCookie = { type: 'apikey', key: 'session', value: 'abc123', addTo: 'cookie' };
  const unrelatedCookie = { key: 'other', value: '1', domain: 'example.com' };

  it('sends the API key cookie when the cookie jar is empty', async () => {
    expect(await open({ cookies: [], authentication: apiKeyCookie })).toBe('session=abc123');
  });

  it('sends the API key cookie when no jar cookie matches the URL', async () => {
    expect(await open({ cookies: [unrelatedCookie], authentication: apiKeyCookie })).toBe('session=abc123');
  });

  it('sends the API key cookie when sending cookies from the jar is off', async () => {
    expect(await open({ cookies: [], settingSendCookies: false, authentication: apiKeyCookie })).toBe('session=abc123');
  });

  it('sends the jar cookies together with the API key cookie', async () => {
    const jarCookie = { key: 'jar', value: 'from-jar', domain: '127.0.0.1', hostOnly: true, path: '/' };
    expect(await open({ cookies: [jarCookie], authentication: apiKeyCookie })).toBe('jar=from-jar; session=abc123');
  });

  it('does not send a bogus cookie when no jar cookie matches and there is no API key cookie', async () => {
    expect(await open({ cookies: [unrelatedCookie], authentication: { type: 'none' } })).toBeUndefined();
  });
});
