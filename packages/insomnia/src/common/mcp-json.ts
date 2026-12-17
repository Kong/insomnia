import { quote } from 'shell-quote';
import { z } from 'zod/v4';

import { mcpClientToInsomniaV5Yaml, type McpClientYamlInput } from './insomnia-v5';

function isObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/** `{ KEY: value }` → `[{ name: 'KEY', value: 'value' }]` */
const pairsSchema = (field: string) =>
  z
    .record(z.string(), z.unknown(), `"${field}" must be an object`)
    .default({})
    .transform(record => Object.entries(record).map(([name, value]) => ({ name, value: String(value ?? '') })));

const common = {
  description: z.string('"description" must be a string').optional(),
};

const stdioServerSchema = z.object({
  type: z.literal('stdio'),
  command: z.string('"command" is required for stdio').trim().min(1, '"command" is required for stdio'),
  args: z.array(z.coerce.string(), '"args" must be an array').default([]),
  env: pairsSchema('env'),
  ...common,
});

const httpServerSchema = z.object({
  type: z.literal('http'),
  url: z.string('"url" is required for http').trim().min(1, '"url" is required for http'),
  headers: pairsSchema('headers'),
  ...common,
});

/**
 * A single server entry. `type` is optional in most clients, so it is inferred from `command` / `url` (`serverUrl` in Windsurf),
 * and `streamable-http` is an alias of `http`.
 */
const mcpServerSchema = z.preprocess(
  raw => {
    if (!isObject(raw)) {
      return raw;
    }
    const url = raw.url ?? raw.serverUrl;
    const type =
      typeof raw.type === 'string'
        ? raw.type.toLowerCase()
        : 'command' in raw
          ? 'stdio'
          : url !== undefined
            ? 'http'
            : undefined;
    return { ...raw, url, type: type === 'streamable-http' ? 'http' : type };
  },
  z.discriminatedUnion('type', [stdioServerSchema, httpServerSchema], {
    error: ({ input }) => {
      if (!isObject(input)) {
        return 'Server config must be an object';
      }
      const { type } = input;
      if (type === 'sse') {
        return 'SSE transport is not supported';
      }
      if (typeof type === 'string') {
        return `Unsupported transport type "${type}"`;
      }
      return 'Either "command" (stdio) or "url" (http) is required';
    },
  }),
);

const serversSchema = z.record(z.string(), z.unknown());

/** `mcpServers` (Claude Desktop / Claude Code / Cursor / Windsurf) or `servers` (VS Code) */
const mcpJsonSchema = z.union([
  z.object({ mcpServers: serversSchema, inputs: z.unknown().optional() }),
  z.object({
    servers: serversSchema.refine(servers =>
      Object.values(servers).some(s => isObject(s) && ('command' in s || 'url' in s)),
    ),
    inputs: z.unknown().optional(),
  }),
]);

function parseMcpJson(content: string) {
  try {
    const result = mcpJsonSchema.safeParse(JSON.parse(content));
    if (!result.success) {
      return null;
    }
    const { inputs } = result.data;
    return { servers: 'mcpServers' in result.data ? result.data.mcpServers : result.data.servers, inputs };
  } catch {
    return null;
  }
}

export function isMcpJson(content: string): boolean {
  return parseMcpJson(content) !== null;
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

export function mcpJsonToInsomniaV5Yamls(content: string): McpJsonConversion {
  const result: McpJsonConversion = { entries: [], errors: [], warnings: [] };
  const json = parseMcpJson(content);
  if (!json) {
    return result;
  }
  if (Array.isArray(json.inputs) && json.inputs.length) {
    result.warnings.push('"inputs" is not supported and was ignored');
  }

  const usedNames = new Set<string>();
  for (const [serverName, rawServer] of Object.entries(json.servers)) {
    const parsed = mcpServerSchema.safeParse(rawServer);
    if (!parsed.success) {
      result.errors.push({ name: serverName, message: parsed.error.issues[0]?.message ?? 'Invalid server config' });
      continue;
    }
    const server = parsed.data;

    // rename server if the name is already used
    let name = serverName;
    for (let i = 2; usedNames.has(name); i++) {
      name = `${serverName} (${i})`;
    }
    usedNames.add(name);

    const input: McpClientYamlInput = {
      name,
      description: server.description,
      ...(server.type === 'stdio'
        ? { transportType: 'stdio', url: quote([server.command, ...server.args]), env: server.env }
        : { transportType: 'streamable-http', url: server.url, headers: server.headers }),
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
