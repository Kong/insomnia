import type {
  Client,
  ClientRequest,
  JSONRPCResponse,
  Notification,
  StreamableHTTPClientTransport,
} from '@modelcontextprotocol/client';
import type { StdioClientTransport } from '@modelcontextprotocol/client/stdio';
import type { McpProtocolEra, models, RequestAuthentication, RequestHeader } from 'insomnia-data';
import type z from 'zod';

// The SDK's Client exposes `transport` as the generic `Transport | undefined`.
// Narrow it to the transports Insomnia uses so transport-specific methods (e.g. terminateSession) type-check.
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

export interface OpenMcpConnectionProtocolOptions {
  // The protocol era stored on the request. Legacy, Auto, or Modern
  protocolEra: McpProtocolEra;
}

export interface OpenMcpConnectionSensitiveOptions {
  /** confidential values registered while rendering the connect payload, for main-process timeline/event-log redaction (T10) */
  sensitiveValues?: string[];
}

export interface OpenMcpStdioClientConnectionOptions
  extends CommonMcpOptions,
    OpenMcpConnectionProtocolOptions,
    OpenMcpConnectionSensitiveOptions {
  workspaceId: string;
  // TODO: should rename to command or urlOrCommand
  url: string;
  transportType: typeof models.mcpRequest.TRANSPORT_TYPES.STDIO;
  env: Record<string, string>;
}

export interface OpenMcpHTTPClientConnectionOptions
  extends CommonMcpOptions,
    OpenMcpConnectionProtocolOptions,
    OpenMcpConnectionSensitiveOptions {
  workspaceId: string;
  url: string;
  transportType: typeof models.mcpRequest.TRANSPORT_TYPES.HTTP;
  headers: RequestHeader[];
  authentication: RequestAuthentication;
}

export type OpenMcpClientConnectionOptions = OpenMcpHTTPClientConnectionOptions | OpenMcpStdioClientConnectionOptions;
export type McpReadyState = 'disconnected' | 'connecting' | 'connected';
export type McpEventDirection = 'INCOMING' | 'OUTGOING';
