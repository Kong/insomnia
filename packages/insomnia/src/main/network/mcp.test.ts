import fs from 'node:fs';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import os from 'node:os';
import path from 'node:path';

import { ipcMain, type IpcMainInvokeEvent } from 'electron';
import { type McpProtocolEra, type McpResponse, models, services } from 'insomnia-data';
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';

import type { McpEvent } from '~/main/mcp/types';

import { registerMcpHandlers } from './mcp';

// Analytics is not under test: every event name resolves to itself and nothing is sent
vi.mock('~/main/analytics', () => ({
  AnalyticsEvent: new Proxy({}, { get: (_, name) => name }),
  trackAnalyticsEvent: vi.fn(),
}));

const SERVER_INFO = { name: 'fake-server', version: '1.0.0' };
const SERVER_INFO_META = { 'io.modelcontextprotocol/serverInfo': SERVER_INFO };
const MODERN_VERSION = '2026-07-28';
const LEGACY_VERSION = '2025-11-25';
const TOOL = { name: 'add', inputSchema: { type: 'object' } };

interface JsonRpcMessage { jsonrpc: '2.0'; id?: string | number; method?: string; params?: unknown }

// The results a modern (2026-07-28) or legacy (2025-11-25) server answers with, shaped like the SDK's own server's
const modernResult = (message: JsonRpcMessage) => {
  const result =
    message.method === 'server/discover'
      ? { supportedVersions: [MODERN_VERSION], capabilities: { tools: {} } }
      : { tools: [TOOL] };
  return { ...result, resultType: 'complete', ttlMs: 0, cacheScope: 'private', _meta: SERVER_INFO_META };
};
const legacyResult = (message: JsonRpcMessage) =>
  message.method === 'initialize'
    ? { protocolVersion: LEGACY_VERSION, capabilities: { tools: {} }, serverInfo: SERVER_INFO }
    : { tools: [TOOL] };

// The same fake as a stdio server, run with node
const STDIO_MODERN_SERVER = `
const readline = require('node:readline');
const meta = ${JSON.stringify(SERVER_INFO_META)};
readline.createInterface({ input: process.stdin }).on('line', line => {
  const message = JSON.parse(line);
  if (message.id === undefined) return;
  const result = message.method === 'server/discover'
    ? { supportedVersions: ['${MODERN_VERSION}'], capabilities: { tools: {} } }
    : { tools: [${JSON.stringify(TOOL)}] };
  process.stdout.write(JSON.stringify({ jsonrpc: '2.0', id: message.id, result: { ...result, resultType: 'complete', ttlMs: 0, cacheScope: 'private', _meta: meta } }) + '\\n');
});
`;

// A legacy stdio server that exits on any request before initialize, as some servers on older SDKs do
const STDIO_LEGACY_EXITING_SERVER = `
const readline = require('node:readline');
readline.createInterface({ input: process.stdin }).on('line', line => {
  const message = JSON.parse(line);
  if (message.method === 'server/discover') process.exit(1);
  if (message.id === undefined) return;
  const result = message.method === 'initialize'
    ? { protocolVersion: '${LEGACY_VERSION}', capabilities: { tools: {} }, serverInfo: ${JSON.stringify(SERVER_INFO)} }
    : { tools: [${JSON.stringify(TOOL)}] };
  process.stdout.write(JSON.stringify({ jsonrpc: '2.0', id: message.id, result }) + '\\n');
});
`;

interface RecordedRequest {
  path?: string;
  method?: string;
  headers: http.IncomingHttpHeaders;
}

let server: http.Server;
let baseUrl: string;
let tmpDir: string;
let stdioServerPath: string;
let stdioLegacyExitingServerPath: string;
const recorded: RecordedRequest[] = [];
// The IPC handlers registerMcpHandlers installs, by channel
const handlers = new Map<string, Parameters<typeof ipcMain.handle>[1]>();

beforeAll(async () => {
  tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'insomnia-mcp-test-'));
  process.env['INSOMNIA_DATA_PATH'] = tmpDir;
  // Created by the app at startup: each connection writes its event log and timeline here
  fs.mkdirSync(path.join(tmpDir, 'responses'));
  stdioServerPath = path.join(tmpDir, 'modern-stdio-server.cjs');
  fs.writeFileSync(stdioServerPath, STDIO_MODERN_SERVER);
  stdioLegacyExitingServerPath = path.join(tmpDir, 'legacy-exiting-stdio-server.cjs');
  fs.writeFileSync(stdioLegacyExitingServerPath, STDIO_LEGACY_EXITING_SERVER);

  // `/modern` serves only the 2026-07-28 era, sessionless; `/legacy` only the 2025-11-25 handshake, with a session
  server = http.createServer(async (req, res) => {
    let body = '';
    for await (const chunk of req) {
      body += chunk;
    }
    recorded.push({ path: req.url, method: req.method, headers: req.headers });
    const isModern = req.url === '/modern';
    if (req.method !== 'POST') {
      res.writeHead(isModern ? 405 : req.method === 'DELETE' ? 200 : 405).end();
      return;
    }
    const message = JSON.parse(body) as JsonRpcMessage;
    if (message.id === undefined) {
      res.writeHead(202).end();
      return;
    }
    res.writeHead(200, {
      'content-type': 'application/json',
      ...(!isModern && message.method === 'initialize' ? { 'mcp-session-id': 'session-1' } : {}),
    });
    // A legacy-only server does not know the modern probe
    if (!isModern && message.method === 'server/discover') {
      res.end(JSON.stringify({ jsonrpc: '2.0', id: message.id, error: { code: -32_601, message: 'Method not found' } }));
      return;
    }
    const result = isModern ? modernResult(message) : legacyResult(message);
    res.end(JSON.stringify({ jsonrpc: '2.0', id: message.id, result }));
  });
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
  baseUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;

  registerMcpHandlers();
  for (const [channel, handler] of vi.mocked(ipcMain.handle).mock.calls) {
    handlers.set(channel, handler);
  }
});

afterEach(() => {
  recorded.length = 0;
});

afterAll(async () => {
  await new Promise(resolve => server.close(resolve));
  fs.rmSync(tmpDir, { recursive: true, force: true });
});

const invoke = (channel: string, options: unknown) => {
  const handler = handlers.get(channel);
  if (!handler) {
    throw new Error(`No handler for ${channel}`);
  }
  // None of the MCP handlers reads the IPC event
  return handler({} as IpcMainInvokeEvent, options);
};

// Connects a new MCP request with the given era, and returns its response and logged events once connected
const connect = async ({
  protocolEra,
  url,
  transportType,
}: {
  protocolEra: McpProtocolEra;
  url: string;
  transportType: models.mcpRequest.McpTransportType;
}) => {
  const workspace = await services.workspace.create({ scope: 'mcp' });
  const request = await services.mcpRequest.create({ parentId: workspace._id, url, transportType, protocolEra });
  const isHttp = transportType === models.mcpRequest.TRANSPORT_TYPES.HTTP;
  await invoke('mcp.connect', {
    requestId: request._id,
    workspaceId: workspace._id,
    url,
    transportType,
    protocolEra,
    ...(isHttp ? { headers: [], authentication: {} } : { env: {} }),
  });
  expect(await invoke('mcp.readyState', { requestId: request._id })).toBe('connected');

  const [response] = (await services.mcpResponse.findByParentId(request._id)) as McpResponse[];
  const events: McpEvent[] = await invoke('mcp.event.findMany', { responseId: response._id });
  await invoke('mcp.close', { requestId: request._id });
  return { response, events };
};

const loggedMethods = (events: McpEvent[], direction: 'INCOMING' | 'OUTGOING') =>
  events
    .filter(event => event.type === 'message' && 'direction' in event && event.direction === direction)
    .map(event => ('method' in event ? event.method : undefined))
    .reverse();

describe('MCP connection', () => {
  it('connects in the modern era over HTTP and records what was negotiated', async () => {
    const { response, events } = await connect({
      protocolEra: 'modern',
      url: `${baseUrl}/modern`,
      transportType: 'streamable-http',
    });

    expect(response).toMatchObject({
      statusCode: 200,
      protocolEra: 'modern',
      protocolVersion: MODERN_VERSION,
      serverInfo: SERVER_INFO,
    });
    // The server/discover probe and its reply are both logged, and the reply is labelled with its request's method
    expect(loggedMethods(events, 'OUTGOING')).toEqual(['server/discover', 'tools/list']);
    expect(loggedMethods(events, 'INCOMING')).toEqual(['server/discover', 'tools/list']);
    // Sessionless: no session header, no standalone GET stream and no DELETE on close
    expect(recorded.every(request => request.method === 'POST')).toBe(true);
    expect(recorded.some(request => request.headers['mcp-session-id'])).toBe(false);
    expect(recorded.map(request => request.headers['mcp-protocol-version'])).toEqual([
      MODERN_VERSION,
      MODERN_VERSION,
    ]);
  });

  it('connects in the modern era over stdio, logging the probe sent on its own process', async () => {
    const { response, events } = await connect({
      protocolEra: 'modern',
      url: `"${process.execPath}" "${stdioServerPath}"`,
      transportType: 'stdio',
    });

    expect(response).toMatchObject({
      status: 'success',
      protocolEra: 'modern',
      protocolVersion: MODERN_VERSION,
      serverInfo: SERVER_INFO,
    });
    expect(loggedMethods(events, 'OUTGOING')).toEqual(['server/discover', 'tools/list']);
    expect(loggedMethods(events, 'INCOMING')).toEqual(['server/discover', 'tools/list']);
  });

  it('connects in the legacy era with the initialize handshake and records what was negotiated', async () => {
    const { response, events } = await connect({
      protocolEra: 'legacy',
      url: `${baseUrl}/legacy`,
      transportType: 'streamable-http',
    });

    expect(response).toMatchObject({
      statusCode: 200,
      protocolEra: 'legacy',
      protocolVersion: LEGACY_VERSION,
      serverInfo: SERVER_INFO,
    });
    expect(loggedMethods(events, 'OUTGOING')).toEqual(['initialize', 'notifications/initialized', 'tools/list']);
    expect(loggedMethods(events, 'INCOMING')).toEqual(['initialize', 'tools/list']);
    expect(recorded.some(request => request.headers['mcp-session-id'] === 'session-1')).toBe(true);
  });

  it('connects in the modern era when the auto probe finds a modern server', async () => {
    const { response, events } = await connect({
      protocolEra: 'auto',
      url: `${baseUrl}/modern`,
      transportType: 'streamable-http',
    });

    expect(response).toMatchObject({ protocolEra: 'modern', protocolVersion: MODERN_VERSION });
    expect(loggedMethods(events, 'OUTGOING')).toEqual(['server/discover', 'tools/list']);
  });

  it('falls back to the legacy handshake when the auto probe finds a legacy server', async () => {
    const { response, events } = await connect({
      protocolEra: 'auto',
      url: `${baseUrl}/legacy`,
      transportType: 'streamable-http',
    });

    expect(response).toMatchObject({ protocolEra: 'legacy', protocolVersion: LEGACY_VERSION });
    // The failed probe stays in the log ahead of the handshake
    expect(loggedMethods(events, 'OUTGOING')).toEqual([
      'server/discover',
      'initialize',
      'notifications/initialized',
      'tools/list',
    ]);
  });

  it('starts a fresh legacy process when a stdio server exits on the auto probe', async () => {
    const { response, events } = await connect({
      protocolEra: 'auto',
      url: `"${process.execPath}" "${stdioLegacyExitingServerPath}"`,
      transportType: 'stdio',
    });

    expect(response).toMatchObject({ status: 'success', protocolEra: 'legacy', protocolVersion: LEGACY_VERSION });
    // The probe that made the first process exit stays in the log ahead of the second process's handshake
    expect(loggedMethods(events, 'OUTGOING')).toEqual([
      'server/discover',
      'initialize',
      'notifications/initialized',
      'tools/list',
    ]);
    const timeline = fs.readFileSync(response.timelinePath, 'utf8');
    expect(timeline).toContain('The server process exited during the server/discover probe');
  });
});
