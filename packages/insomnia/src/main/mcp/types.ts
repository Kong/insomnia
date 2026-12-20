import type { Client } from '@modelcontextprotocol/sdk/client/index.js';
import type { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';
import type { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import type { ClientRequest, JSONRPCResponse, Notification } from '@modelcontextprotocol/sdk/types.js';
import type { models, RequestAuthentication, RequestHeader } from 'insomnia-data';
import type z from 'zod';

// Refer the SDK: https://github.com/modelcontextprotocol/typescript-sdk/blob/main/src/shared/protocol.ts#L504
// The Client type has missing transport property
export type McpClient = Client & { transport: StreamableHTTPClientTransport | StdioClientTransport };

export interface McpRequestOptions {
  requestId: string;
  request: ClientRequest;
  schema: z.ZodType;
  signal?: AbortSignal;
}

/** HTTP request (OUTGOING) or response (INCOMING) that carried an event, HTTP transport only */
export interface McpEventHttpInfo {
  /** e.g. `POST https://host/mcp` for requests, `200 OK` for responses */
  summary: string;
  headers: { name: string; value: string }[];
  /** the HTTP method and url a request was sent with, used to rebuild it as curl */
  method?: string;
  url?: string;
}

export interface McpEventBase {
  _id: string;
  requestId: string;
  timestamp: number;
}
export interface McpCloseEventWithoutBase {
  type: 'close';
  reason: string;
}
export interface McpMessageEventWithoutBase {
  type: 'message';
  direction: 'INCOMING';
  data: JSONRPCResponse | {};
  method: string;
  httpInfo?: McpEventHttpInfo;
}
export type McpMessageEvent = McpEventBase & McpMessageEventWithoutBase;
export interface McpErrorEventWithoutBase {
  type: 'error';
  message: string;
  error: any;
  /** HTTP response that carried a JSON-RPC error from the server, HTTP transport only */
  httpInfo?: McpEventHttpInfo;
}
export interface McpRequestEventWithoutBase {
  type: 'message';
  direction: 'OUTGOING';
  method: string;
  data: any;
  httpInfo?: McpEventHttpInfo;
}
export interface McpNotificationEventWithoutBase {
  type: 'notification';
  method: string;
  direction: 'INCOMING';
  data: Notification;
  httpInfo?: McpEventHttpInfo;
}
export interface McpAuthEventWithoutBase {
  type: 'message';
  method: 'MCP Auth';
  direction: 'OUTGOING' | 'INCOMING';
  data: Record<string, any>;
}

export type McpNotificationEvent = McpEventBase & McpNotificationEventWithoutBase;
export type McpEventWithoutBase =
  | McpMessageEventWithoutBase
  | McpRequestEventWithoutBase
  | McpCloseEventWithoutBase
  | McpErrorEventWithoutBase
  | McpNotificationEventWithoutBase
  | McpAuthEventWithoutBase;
export type McpEvent = McpEventBase & McpEventWithoutBase;

export interface CommonMcpOptions {
  requestId: string;
}

export interface OpenMcpConnectionSensitiveOptions {
  /** confidential values registered while rendering the connect payload, for main-process timeline/event-log redaction (T10) */
  sensitiveValues?: string[];
}

export interface OpenMcpStdioClientConnectionOptions extends CommonMcpOptions, OpenMcpConnectionSensitiveOptions {
  workspaceId: string;
  // TODO: should rename to command or urlOrCommand
  url: string;
  transportType: typeof models.mcpRequest.TRANSPORT_TYPES.STDIO;
  env: Record<string, string>;
}

export interface OpenMcpHTTPClientConnectionOptions extends CommonMcpOptions, OpenMcpConnectionSensitiveOptions {
  workspaceId: string;
  url: string;
  transportType: typeof models.mcpRequest.TRANSPORT_TYPES.HTTP;
  headers: RequestHeader[];
  authentication: RequestAuthentication;
}

export type OpenMcpClientConnectionOptions = OpenMcpHTTPClientConnectionOptions | OpenMcpStdioClientConnectionOptions;
export type McpReadyState = 'disconnected' | 'connecting' | 'connected';
export type McpEventDirection = 'INCOMING' | 'OUTGOING';
