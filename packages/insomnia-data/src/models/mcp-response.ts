import type { BaseModel } from './base-types';
import type { PROTOCOL_ERAS } from './mcp-request';
import { type McpTransportType, TRANSPORT_TYPES } from './mcp-request';
import type { ResponseHeader } from './response';

export const name = 'Mcp Response';
export const type = 'McpResponse';
export const prefix = 'mcp-response';
export const canDuplicate = false;
export const canSync = false;

// The era a connection settled on: auto resolves to one of these
export type McpNegotiatedEra = typeof PROTOCOL_ERAS.LEGACY | typeof PROTOCOL_ERAS.MODERN;

export interface BaseMcpResponse {
  environmentId: string | null;
  // Only for STDIO transport
  status: string;
  // Only for HTTP transport
  statusCode: number;
  statusMessage: string;
  url: string;
  elapsedTime: number;
  headers: ResponseHeader[];
  // Event logs are stored on the filesystem
  eventLogPath: string;
  // Actual timelines are stored on the filesystem
  timelinePath: string;
  error: string;
  errorType?: string;
  requestVersionId: string | null;
  transportType: McpTransportType;
  // What the connection negotiated, set once it is established. Absent on responses recorded before these were added,
  // which were all legacy, and on connections that failed.
  protocolEra?: McpNegotiatedEra;
  protocolVersion?: string;
  // The server's name and version, from the initialize result (legacy) or the server/discover result (modern)
  serverInfo?: { name: string; version: string; [key: string]: unknown };
}

export type McpResponse = BaseModel & BaseMcpResponse;

export const isMcpResponse = (model: Pick<BaseModel, 'type'>): model is McpResponse => model.type === type;

export function init(): BaseMcpResponse {
  return {
    url: '',
    elapsedTime: 0,
    headers: [],
    timelinePath: '',
    eventLogPath: '',
    error: '',
    errorType: '',
    status: '',
    statusCode: 0,
    statusMessage: '',
    requestVersionId: null,
    environmentId: null,
    transportType: TRANSPORT_TYPES.HTTP,
  };
}

export const optionalKeys: (keyof BaseMcpResponse)[] = ['protocolEra', 'protocolVersion', 'serverInfo'];
