import { quote } from 'shell-quote';

import { mcpClientToInsomniaV5Yaml, type McpClientYamlInput } from './insomnia-v5';

type JsonObject = Record<string, unknown>;

function isObject(value: unknown): value is JsonObject {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function parseJson(content: string): JsonObject | null {
  try {
    const parsed = JSON.parse(content);
    return isObject(parsed) ? parsed : null;
  } catch {
    return null;
  }
}

/** `mcpServers` (Claude Desktop / Claude Code / Cursor / Windsurf) or `servers` (VS Code) */
function getServers(json: JsonObject): Record<string, unknown> | null {
  if (isObject(json.mcpServers)) {
    return json.mcpServers;
  }
  if (isObject(json.servers)) {
    const servers = json.servers;
    const looksLikeMcp = Object.values(servers).some(s => isObject(s) && ('command' in s || 'url' in s));
    return looksLikeMcp ? servers : null;
  }
  return null;
}

export function isMcpJson(content: string): boolean {
  const json = parseJson(content);
  return !!json && getServers(json) !== null;
}

export interface McpJsonEntry {
  name: string;
  yaml: string;
}

export interface McpJsonConversion {
  entries: McpJsonEntry[];
  /** Servers that were skipped, with the reason */
  errors: { name: string; message: string }[];
  warnings: string[];
}

function toPairs(value: unknown): { name: string; value: string }[] {
  return isObject(value) ? Object.entries(value).map(([name, v]) => ({ name, value: String(v ?? '') })) : [];
}

export function mcpJsonToInsomniaV5Yamls(content: string): McpJsonConversion {
  const result: McpJsonConversion = { entries: [], errors: [], warnings: [] };
  const json = parseJson(content);
  const servers = json && getServers(json);
  if (!json || !servers) {
    return result;
  }
  if (Array.isArray(json.inputs) && json.inputs.length) {
    result.warnings.push('"inputs" is not supported and was ignored');
  }

  const usedNames = new Set<string>();
  for (const [serverName, rawServer] of Object.entries(servers)) {
    if (!isObject(rawServer)) {
      result.errors.push({ name: serverName, message: 'Server config must be an object' });
      continue;
    }
    const command = typeof rawServer.command === 'string' ? rawServer.command.trim() : '';
    const url =
      typeof rawServer.url === 'string'
        ? rawServer.url.trim()
        : typeof rawServer.serverUrl === 'string'
          ? rawServer.serverUrl.trim()
          : '';
    const type = typeof rawServer.type === 'string' ? rawServer.type.toLowerCase() : '';

    if (type === 'sse') {
      result.errors.push({ name: serverName, message: 'SSE transport is not supported' });
      continue;
    }
    const isStdio = type === 'stdio' || (!type && !!command);
    const isHttp = type === 'http' || type === 'streamable-http' || (!type && !command && !!url);
    if (type && !isStdio && !isHttp) {
      result.errors.push({ name: serverName, message: `Unsupported transport type "${type}"` });
      continue;
    }
    if ((isStdio && !command) || (isHttp && !url) || (!isStdio && !isHttp)) {
      result.errors.push({ name: serverName, message: 'Either "command" (stdio) or "url" (http) is required' });
      continue;
    }

    // rename server if the name is already used
    let name = serverName;
    for (let i = 2; usedNames.has(name); i++) {
      name = `${serverName} (${i})`;
    }
    usedNames.add(name);

    const input: McpClientYamlInput = {
      name,
      description: typeof rawServer.description === 'string' ? rawServer.description : undefined,
      ...(isStdio
        ? {
            transportType: 'stdio',
            url: quote([command, ...(Array.isArray(rawServer.args) ? rawServer.args.map(String) : [])]),
            env: toPairs(rawServer.env),
          }
        : { transportType: 'streamable-http', url, headers: toPairs(rawServer.headers) }),
    };

    try {
      result.entries.push({ name, yaml: mcpClientToInsomniaV5Yaml(input) });
    } catch (err) {
      result.errors.push({
        name: serverName,
        message: err instanceof Error ? err.message : 'Invalid server config',
      });
    }
  }
  return result;
}
