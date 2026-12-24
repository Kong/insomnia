import { parse } from 'shell-quote';
import { describe, expect, it } from 'vitest';
import { parse as parseYaml } from 'yaml';

import { isMcpJson, mcpJsonToInsomniaV5Yamls } from './mcp-json';

describe('mcp-json', () => {
  it('detects mcp.json and ignores other json', () => {
    expect(isMcpJson('{"mcpServers":{}}')).toBe(true);
    expect(isMcpJson('{"servers":{"a":{"command":"x"}}}')).toBe(true);
    expect(isMcpJson('{"servers":{"a":1}}')).toBe(false);
    expect(isMcpJson('{"log":{"entries":[]}}')).toBe(false);
    expect(isMcpJson('not json')).toBe(false);
  });

  it('converts stdio and http servers', () => {
    const { entries, errors } = mcpJsonToInsomniaV5Yamls(
      JSON.stringify({
        mcpServers: {
          fs: { command: 'npx', args: ['-y', 'server fs', '/my dir'], env: { TOKEN: 'abc' } },
          remote: { url: 'https://mcp.example.com/mcp', headers: { Authorization: 'Bearer x' } },
          legacy: { type: 'sse', url: 'https://x/sse' },
          broken: {},
        },
      }),
    );
    expect(entries.map(e => e.name)).toEqual(['fs', 'remote']);
    expect(errors.map(e => e.name)).toEqual(['legacy', 'broken']);

    const fs = parseYaml(entries[0].yaml).mcpRequest;
    expect(fs.transportType).toBe('stdio');
    expect(parse(fs.url)).toEqual(['npx', '-y', 'server fs', '/my dir']);
    expect(fs.env).toMatchObject([{ name: 'TOKEN', value: 'abc' }]);

    const remote = parseYaml(entries[1].yaml).mcpRequest;
    expect(remote.transportType).toBe('streamable-http');
    expect(remote.url).toBe('https://mcp.example.com/mcp');
    expect(remote.headers).toEqual([{ name: 'Authorization', value: 'Bearer x' }]);
  });

  it('infers or normalizes the transport type', () => {
    const { entries, errors } = mcpJsonToInsomniaV5Yamls(
      JSON.stringify({
        servers: {
          windsurf: { serverUrl: 'https://x/mcp' },
          streamable: { type: 'Streamable-HTTP', url: 'https://y/mcp', description: 'desc' },
          explicitStdio: { type: 'stdio', command: ' node ', args: ['a', 1] },
        },
      }),
    );
    expect(errors).toEqual([]);
    const [windsurf, streamable, explicitStdio] = entries.map(e => parseYaml(e.yaml).mcpRequest);
    expect(windsurf).toMatchObject({ transportType: 'streamable-http', url: 'https://x/mcp' });
    expect(streamable).toMatchObject({ transportType: 'streamable-http', url: 'https://y/mcp' });
    expect(explicitStdio).toMatchObject({ transportType: 'stdio', url: 'node a 1' });
  });

  it('reports why a server was skipped', () => {
    const { entries, errors } = mcpJsonToInsomniaV5Yamls(
      JSON.stringify({
        mcpServers: {
          notObject: 'x',
          legacy: { type: 'sse', url: 'https://x/sse' },
          ws: { type: 'websocket', url: 'wss://x' },
          empty: {},
          noCommand: { type: 'stdio' },
          blankUrl: { url: '  ' },
          badArgs: { command: 'node', args: 'a b' },
        },
      }),
    );
    expect(entries).toEqual([]);
    expect(errors).toEqual([
      { name: 'notObject', message: 'Server config must be an object' },
      { name: 'legacy', message: 'SSE transport is not supported' },
      { name: 'ws', message: 'Unsupported transport type "websocket"' },
      { name: 'empty', message: 'Either "command" (stdio) or "url" (http) is required' },
      { name: 'noCommand', message: '"command" is required for stdio' },
      { name: 'blankUrl', message: '"url" is required for http' },
      { name: 'badArgs', message: '"args" must be an array' },
    ]);
  });
});
