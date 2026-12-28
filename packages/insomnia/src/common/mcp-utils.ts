import {
  isInitializeRequest,
  isSpecType,
  type JSONRPCMessage,
  type Prompt,
  type Resource,
  type ResourceTemplateType as ResourceTemplate,
  type ServerCapabilities,
  type Tool,
  UriTemplate,
} from '@modelcontextprotocol/client';
import {
  CallToolRequestSchema,
  CallToolResultSchema,
  CancelledNotificationSchema,
  CreateMessageRequestSchema,
  DiscoverRequestSchema,
  DiscoverResultSchema,
  ElicitationCompleteNotificationSchema,
  ElicitRequestSchema,
  GetPromptRequestSchema,
  GetPromptResultSchema,
  InitializeRequestSchema,
  InitializeResultSchema,
  ListPromptsRequestSchema,
  ListPromptsResultSchema,
  ListResourcesRequestSchema,
  ListResourcesResultSchema,
  ListResourceTemplatesRequestSchema,
  ListResourceTemplatesResultSchema,
  ListRootsRequestSchema,
  ListToolsRequestSchema,
  ListToolsResultSchema,
  LoggingMessageNotificationSchema,
  ProgressNotificationSchema,
  PromptListChangedNotificationSchema,
  PromptSchema,
  ReadResourceRequestSchema,
  ReadResourceResultSchema,
  ResourceListChangedNotificationSchema,
  ResourceSchema,
  ResourceTemplateSchema,
  ResourceUpdatedNotificationSchema,
  ServerNotificationSchema,
  ServerRequestSchema,
  SubscribeRequestSchema,
  SubscriptionsAcknowledgedNotificationSchema,
  TaskStatusNotificationSchema,
  ToolListChangedNotificationSchema,
  ToolSchema,
  UnsubscribeRequestSchema,
} from '@modelcontextprotocol/core';
import type { RJSFSchema } from '@rjsf/utils';

import type { McpEvent, McpMessageEvent } from '~/main/mcp/types';

// methods for server features
export const METHOD_INITIALIZE = InitializeRequestSchema.shape.method.value;
// The modern (2026-07-28) era's replacement for initialize
export const METHOD_SERVER_DISCOVER = DiscoverRequestSchema.shape.method.value;
export const METHOD_LIST_TOOLS = ListToolsRequestSchema.shape.method.value;
export const METHOD_LIST_RESOURCES = ListResourcesRequestSchema.shape.method.value;
export const METHOD_LIST_RESOURCE_TEMPLATES = ListResourceTemplatesRequestSchema.shape.method.value;
export const METHOD_LIST_PROMPTS = ListPromptsRequestSchema.shape.method.value;
export const METHOD_CALL_TOOL = CallToolRequestSchema.shape.method.value;
export const METHOD_READ_RESOURCE = ReadResourceRequestSchema.shape.method.value;
export const METHOD_GET_PROMPT = GetPromptRequestSchema.shape.method.value;
export const METHOD_SUBSCRIBE_RESOURCE = SubscribeRequestSchema.shape.method.value;
export const METHOD_UNSUBSCRIBE_RESOURCE = UnsubscribeRequestSchema.shape.method.value;
// methods for client features
export const METHOD_SAMPLING_CREATE_MESSAGE = CreateMessageRequestSchema.shape.method.value;
export const METHOD_LIST_ROOTS = ListRootsRequestSchema.shape.method.value;
export const METHOD_ELICITATION_CREATE_MESSAGE = ElicitRequestSchema.shape.method.value;
// methods for notifications
export const METHOD_NOTIFICATION_CANCELLED = CancelledNotificationSchema.shape.method.value;
export const METHOD_NOTIFICATION_PROGRESS = ProgressNotificationSchema.shape.method.value;
export const METHOD_NOTIFICATION_LOGGING_MESSAGE = LoggingMessageNotificationSchema.shape.method.value;
export const METHOD_NOTIFICATION_RESOURCE_UPDATED = ResourceUpdatedNotificationSchema.shape.method.value;
export const METHOD_NOTIFICATION_RESOURCE_LIST_CHANGED = ResourceListChangedNotificationSchema.shape.method.value;
export const METHOD_NOTIFICATION_TOOL_LIST_CHANGED = ToolListChangedNotificationSchema.shape.method.value;
export const METHOD_NOTIFICATION_PROMPT_LIST_CHANGED = PromptListChangedNotificationSchema.shape.method.value;
export const METHOD_NOTIFICATION_ELICITATION_COMPLETE = ElicitationCompleteNotificationSchema.shape.method.value;
export const METHOD_NOTIFICATION_TASK_STATUS = TaskStatusNotificationSchema.shape.method.value;
export const METHOD_NOTIFICATION_SUBSCRIPTIONS_ACKNOWLEDGED =
  SubscriptionsAcknowledgedNotificationSchema.shape.method.value;
// method for json-rpc error
export const METHOD_JSONRPC_ERROR = 'JSON-RPC Error';

export const isServerDiscoverRequest = (message: unknown) => isSpecType.DiscoverRequest(message);
// The message that opens the connection: initialize for legacy and server/discover for modern era
export const isConnectionOpeningRequest = (message: unknown) =>
  isInitializeRequest(message) || isServerDiscoverRequest(message);

export const unsupportedMethodPrefix = 'Unsupported/';
export const METHOD_UNKNOWN = 'Unknown Method';
export const NOTIFICATION_METHODS = [
  METHOD_NOTIFICATION_CANCELLED,
  METHOD_NOTIFICATION_PROGRESS,
  METHOD_NOTIFICATION_LOGGING_MESSAGE,
  METHOD_NOTIFICATION_RESOURCE_UPDATED,
  METHOD_NOTIFICATION_RESOURCE_LIST_CHANGED,
  METHOD_NOTIFICATION_TOOL_LIST_CHANGED,
  METHOD_NOTIFICATION_PROMPT_LIST_CHANGED,
  METHOD_NOTIFICATION_ELICITATION_COMPLETE,
  METHOD_NOTIFICATION_TASK_STATUS,
  METHOD_NOTIFICATION_SUBSCRIPTIONS_ACKNOWLEDGED,
] as const;
export const CLIENT_METHODS = [
  METHOD_SAMPLING_CREATE_MESSAGE,
  METHOD_LIST_ROOTS,
  METHOD_ELICITATION_CREATE_MESSAGE,
] as const;
export const SERVER_METHODS = [
  METHOD_INITIALIZE,
  METHOD_SERVER_DISCOVER,
  METHOD_LIST_TOOLS,
  METHOD_LIST_RESOURCES,
  METHOD_LIST_RESOURCE_TEMPLATES,
  METHOD_LIST_PROMPTS,
  METHOD_CALL_TOOL,
  METHOD_READ_RESOURCE,
  METHOD_GET_PROMPT,
];
export const NOTIFICATIONS_LIST_CHANGED: string[] = [
  METHOD_NOTIFICATION_RESOURCE_LIST_CHANGED,
  METHOD_NOTIFICATION_TOOL_LIST_CHANGED,
  METHOD_NOTIFICATION_PROMPT_LIST_CHANGED,
];
export const MCP_SERVER_REQUEST_METHODS: string[] = [
  METHOD_SAMPLING_CREATE_MESSAGE,
  METHOD_ELICITATION_CREATE_MESSAGE,
  METHOD_LIST_ROOTS,
];

export type McpServerMethods = (typeof SERVER_METHODS)[number];
export type NotificationMethods = (typeof NOTIFICATION_METHODS)[number];
export type McpClientMethods = (typeof CLIENT_METHODS)[number];
export type UnsupportedMcpClientMethods = `${typeof unsupportedMethodPrefix}${string}`;

export type JSONRPCMessageMethods = McpServerMethods | McpClientMethods | NotificationMethods;
export interface McpServerData {
  serverCapabilities: ServerCapabilities;
  primitives: {
    tools: Tool[];
    resources: Resource[];
    resourceTemplates: ResourceTemplate[];
    prompts: Prompt[];
  };
}

type McpMessageEventMethods = JSONRPCMessageMethods | typeof METHOD_UNKNOWN | UnsupportedMcpClientMethods;
export const getMcpMethodFromMessage = (message: JSONRPCMessage): McpMessageEventMethods => {
  let method: McpMessageEventMethods = 'Unknown Method';
  if (ServerNotificationSchema.safeParse(message).success) {
    // for server notification messages
    method = ServerNotificationSchema.parse(message).method;
  } else if ('result' in message) {
    const messageResult = message.result;
    if (InitializeResultSchema.safeParse(messageResult).success) {
      method = METHOD_INITIALIZE;
    } else if (DiscoverResultSchema.safeParse(messageResult).success) {
      method = METHOD_SERVER_DISCOVER;
    } else if (ListToolsResultSchema.safeParse(messageResult).success) {
      method = METHOD_LIST_TOOLS;
    } else if (ListResourcesResultSchema.safeParse(messageResult).success) {
      method = METHOD_LIST_RESOURCES;
    } else if (ListResourceTemplatesResultSchema.safeParse(messageResult).success) {
      method = METHOD_LIST_RESOURCE_TEMPLATES;
    } else if (ListPromptsResultSchema.safeParse(messageResult).success) {
      method = METHOD_LIST_PROMPTS;
    } else if (GetPromptResultSchema.safeParse(messageResult).success) {
      method = METHOD_GET_PROMPT;
    } else if (ReadResourceResultSchema.safeParse(messageResult).success) {
      method = METHOD_READ_RESOURCE;
    } else if (CallToolResultSchema.safeParse(messageResult).success) {
      method = METHOD_CALL_TOOL;
    }
  } else if (ServerRequestSchema.safeParse(message).success) {
    const requestMethod = ServerRequestSchema.parse(message).method;
    // Support elicitation, sampling and listing roots requests from server
    method =
      requestMethod === METHOD_ELICITATION_CREATE_MESSAGE ||
      requestMethod === METHOD_SAMPLING_CREATE_MESSAGE ||
      requestMethod === METHOD_LIST_ROOTS
        ? requestMethod
        : `${unsupportedMethodPrefix}${requestMethod}`;
  }
  return method;
};

export const getDefaultServerCapabilities = () => {
  return {
    tools: {
      enabled: false,
      listChanged: false,
    },
    resources: {
      enabled: false,
      listChanged: false,
      subscribe: true,
    },
    prompts: {
      enabled: false,
      listChanged: false,
    },
  };
};

// One dropped entry from a partially-invalid list, e.g. a single malformed tool.
export interface McpListEntryError {
  label: string;
  reason: string;
}

// Structured description of why a list request failed or came back partially invalid, meant to be
// rendered directly (a one-line summary plus an optional per-entry breakdown) rather than a single
// flattened string.
export interface McpListValidationError {
  title: string;
  entries?: McpListEntryError[];
}

export interface McpListResult {
  data?: any;
  error?: McpListValidationError;
}

// Merges the (at most a couple) independent list errors for a primitive type - e.g. resources and
// resourceTemplates are two separate requests but share one root item - into a single error so the
// root item only ever carries one.
export const combineListErrors = (
  ...errors: (McpListValidationError | undefined)[]
): McpListValidationError | undefined => {
  const present = errors.filter((error): error is McpListValidationError => error !== undefined);
  if (present.length === 0) {
    return undefined;
  }
  if (present.length === 1) {
    return present[0];
  }
  return {
    title: present.map(error => error.title).join(' / '),
    entries: present.flatMap(error => error.entries || []),
  };
};

interface ZodLikeSchema {
  safeParse: (value: unknown) => {
    success: boolean;
    data?: unknown;
    error?: { issues: { path: PropertyKey[]; message: string }[] };
  };
}

const PRIMITIVE_LIST_CONFIG: Record<
  string,
  { itemsKey: string; resultSchema: ZodLikeSchema; itemSchema: ZodLikeSchema }
> = {
  [METHOD_LIST_TOOLS]: { itemsKey: 'tools', resultSchema: ListToolsResultSchema, itemSchema: ToolSchema },
  [METHOD_LIST_RESOURCES]: {
    itemsKey: 'resources',
    resultSchema: ListResourcesResultSchema,
    itemSchema: ResourceSchema,
  },
  [METHOD_LIST_RESOURCE_TEMPLATES]: {
    itemsKey: 'resourceTemplates',
    resultSchema: ListResourceTemplatesResultSchema,
    itemSchema: ResourceTemplateSchema,
  },
  [METHOD_LIST_PROMPTS]: { itemsKey: 'prompts', resultSchema: ListPromptsResultSchema, itemSchema: PromptSchema },
};

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

const labelForListItem = (item: unknown): string | undefined => {
  if (!isRecord(item)) {
    return undefined;
  }
  for (const key of ['name', 'uriTemplate', 'uri', 'title']) {
    const candidate = item[key];
    if (typeof candidate === 'string' && candidate.length > 0) {
      return candidate;
    }
  }
  return undefined;
};

const skippedEntriesTitle = (count: number) =>
  `${count} ${count === 1 ? 'entry' : 'entries'} ${count === 1 ? 'was' : 'were'} skipped because they do not match the MCP schema.`;

// Validates a list result against its schema.
// If the whole envelope is invalid (e.g. the items are not even an array), the entire list fails to render.
// If only some entries are malformed, the valid entries are still returned and the malformed ones are summarized as an error.
const validateListResult = (method: string, result: unknown): McpListResult => {
  const config = PRIMITIVE_LIST_CONFIG[method];
  if (!config) {
    return { data: result };
  }
  if (config.resultSchema.safeParse(result).success) {
    return { data: result };
  }
  const items = isRecord(result) ? result[config.itemsKey] : undefined;
  if (!Array.isArray(items)) {
    // Cannot even identify the list of entries in the response - the whole response is invalid
    return { error: { title: `The server returned a ${method} response that does not match the MCP schema.` } };
  }
  const validItems: unknown[] = [];
  const entries: McpListEntryError[] = [];
  items.forEach((item, index) => {
    const parsed = config.itemSchema.safeParse(item);
    if (parsed.success) {
      validItems.push(parsed.data);
      return;
    }
    // Only show first issue for each invalid item, with a count of any remaining issues
    const issues = parsed.error?.issues || [];
    const [issue] = issues;
    const reason = issue
      ? `${issue.path.length > 0 ? `${issue.path.join('.')}: ` : ''}${issue.message}${
          issues.length > 1 ? ` (And ${issues.length - 1} more)` : ''
        }`
      : 'did not match the expected shape';
    entries.push({ label: labelForListItem(item) || `index ${index}`, reason });
  });
  const cleanedResult = { ...(isRecord(result) ? result : {}), [config.itemsKey]: validItems };
  // Every entry is individually valid, but some other envelope field (e.g. nextCursor) still fails the schema.
  if (!config.resultSchema.safeParse(cleanedResult).success) {
    return { error: { title: `The server returned a ${method} response that does not match the MCP schema.` } };
  }
  if (entries.length === 0) {
    return { data: cleanedResult };
  }
  return {
    data: cleanedResult,
    error: { title: skippedEntriesTitle(entries.length), entries },
  };
};

// Finds the result data of the latest incoming event for a method
export const findFirstMatchEventData = (mcpEvents: McpEvent[], method: string) => {
  const firstMatchEvent = mcpEvents.find(
    event => 'method' in event && event.method === method && event.direction === 'INCOMING',
  ) as McpMessageEvent;
  if (firstMatchEvent) {
    return 'result' in firstMatchEvent.data ? firstMatchEvent.data.result : undefined;
  }
  return;
};

const isListRequestEvent = (event: McpEvent, method: string): event is McpMessageEvent =>
  'method' in event && event.method === method && event.direction === 'OUTGOING';

// Correlates one outgoing list request with its matching incoming response by request id, then validates the response
const findListPageResult = (
  mcpEvents: McpEvent[],
  outgoingEvent: McpMessageEvent,
  method: string,
): McpListResult | undefined => {
  const outgoingRequestId = 'id' in outgoingEvent.data ? outgoingEvent.data.id : undefined;
  if (outgoingRequestId === undefined) {
    return undefined;
  }
  const incomingEvent = mcpEvents.find(event => {
    if (event.type === 'message' && event.direction === 'INCOMING') {
      // Server-initiated requests (e.g. roots/list) use their own id space and can collide with the client's
      // request id, so only a JSON-RPC response (no `method`) can answer the outgoing request.
      return !('method' in event.data) && 'id' in event.data && event.data.id === outgoingRequestId;
    }
    if (event.type === 'error') {
      return event.error?.requestId === outgoingRequestId;
    }
    return false;
  });
  if (!incomingEvent) {
    // Response has not been received yet
    return undefined;
  }
  if (incomingEvent.type === 'error') {
    return {
      error: {
        title: `${incomingEvent.message || 'Error'}: ${incomingEvent.error?.message || `MCP server returned an error for ${method}`}`,
      },
    };
  }
  if (incomingEvent.type !== 'message') {
    return undefined;
  }
  const result = 'result' in incomingEvent.data ? incomingEvent.data.result : undefined;
  return validateListResult(method, result);
};

// Finds the result of the latest list request for a method (a single page)
export const findLatestListResult = (mcpEvents: McpEvent[], method: string): McpListResult | undefined => {
  const outgoingEvent = mcpEvents.find(event => isListRequestEvent(event, method)) as McpMessageEvent | undefined;
  return outgoingEvent ? findListPageResult(mcpEvents, outgoingEvent, method) : undefined;
};

const getRequestCursor = (outgoingEvent: McpMessageEvent): string | undefined => {
  const params = 'params' in outgoingEvent.data ? outgoingEvent.data.params : undefined;
  const cursor = isRecord(params) ? params.cursor : undefined;
  return typeof cursor === 'string' && cursor.length > 0 ? cursor : undefined;
};

// Rebuilds the full paginated list from the event log by replaying every list request in order:
// a request without a cursor starts a fresh list, a request with a cursor appends the next page.
// Skipped-entry errors accumulate across pages. A page that fails as a whole contributes no items and
// keeps the previous cursor (so Load More can retry), and its error clears once a later page succeeds.
export const findAccumulatedListResult = (mcpEvents: McpEvent[], method: string): McpListResult | undefined => {
  const config = PRIMITIVE_LIST_CONFIG[method];
  if (!config) {
    return findLatestListResult(mcpEvents, method);
  }
  // mcpEvents is latest-first
  const outgoingEvents = mcpEvents.filter(event => isListRequestEvent(event, method)).reverse() as McpMessageEvent[];
  let items: unknown[] = [];
  let nextCursor: string | undefined;
  let skippedEntries: McpListEntryError[] = [];
  let pageFailure: McpListValidationError | undefined;
  let hasPage = false;
  for (const outgoingEvent of outgoingEvents) {
    const page = findListPageResult(mcpEvents, outgoingEvent, method);
    if (!page) {
      continue;
    }
    hasPage = true;
    if (getRequestCursor(outgoingEvent) === undefined) {
      items = [];
      nextCursor = undefined;
      skippedEntries = [];
    }
    pageFailure = undefined;
    if (page.data === undefined) {
      pageFailure = page.error;
      continue;
    }
    items.push(...(page.data[config.itemsKey] as unknown[]));
    nextCursor = page.data.nextCursor;
    skippedEntries.push(...(page.error?.entries || []));
  }
  if (!hasPage) {
    return undefined;
  }
  const skippedError =
    skippedEntries.length > 0
      ? { title: skippedEntriesTitle(skippedEntries.length), entries: skippedEntries }
      : undefined;
  const error = combineListErrors(skippedError, pageFailure);
  return {
    data: { [config.itemsKey]: items, ...(nextCursor && { nextCursor }) },
    ...(error && { error }),
  };
};

export const isResourceTemplate = (resource: Resource | ResourceTemplate): resource is ResourceTemplate => {
  return 'uriTemplate' in resource && resource.uriTemplate !== undefined;
};

export const buildResourceJsonSchema = (resource: Resource | ResourceTemplate): RJSFSchema => {
  if (isResourceTemplate(resource)) {
    const uriTemplate = new UriTemplate(resource.uriTemplate);
    const properties: Record<string, any> = {};
    const required: string[] = [];
    uriTemplate.variableNames.forEach(name => {
      properties[name] = {
        type: 'string',
      };
      required.push(name);
    });
    return {
      type: 'object',
      properties,
      required,
    };
  }
  return {
    type: 'object',
    properties: {
      uri: {
        type: 'string',
        default: resource.uri,
      },
    },
    required: ['uri'],
    readOnly: true,
  };
};

export const fillUriTemplate = (template: string, values: Record<string, string>): string => {
  return new UriTemplate(template).expand(values);
};
