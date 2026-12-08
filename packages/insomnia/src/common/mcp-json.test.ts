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
});
