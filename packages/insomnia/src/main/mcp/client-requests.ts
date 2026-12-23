import type {
  CallToolRequest,
  CallToolRequestOptions,
  CreateMessageResult,
  GetPromptRequest,
  ListPromptsRequest,
  ListResourcesRequest,
  ListToolsRequest,
  ReadResourceRequest,
  RequestOptions,
  SubscribeRequest,
  UnsubscribeRequest,
} from '@modelcontextprotocol/client';

import {
  METHOD_LIST_PROMPTS,
  METHOD_LIST_RESOURCE_TEMPLATES,
  METHOD_LIST_RESOURCES,
  METHOD_LIST_TOOLS,
  METHOD_READ_RESOURCE,
  METHOD_SUBSCRIBE_RESOURCE,
  METHOD_UNSUBSCRIBE_RESOURCE,
} from '~/common/mcp-utils';
import { AnalyticsEvent, trackAnalyticsEvent } from '~/main/analytics';
import { getActiveMcpClient, getReadyActiveMcpConnectionContext, writeEventLogAndNotify } from '~/main/mcp/common';
import { peekNextRequestId } from '~/main/mcp/request-id';
import type { CommonMcpOptions, McpMessageEventWithoutBase } from '~/main/mcp/types';

// Request options arrive over IPC, so drop the fields that hold functions or an AbortSignal: structured clone can't carry them.
type IpcRequestOptions<T> = Omit<
  T,
  'signal' | 'onprogress' | 'onresumptiontoken' | 'requestSignal' | 'onRequestStreamEnd'
>;

// The list and read helpers send raw requests rather than calling listTools() and friends: in SDK v2 those fetch every
// page when no cursor is given and serve results from the response cache, while the UI pages through lists itself and
// should always see what the server returns.

export const listTools = async (
  options: CommonMcpOptions & ListToolsRequest['params'],
  requestOptions?: IpcRequestOptions<RequestOptions>,
) => {
  const { requestId, ...params } = options;
  const mcpClient = getActiveMcpClient(requestId);
  if (mcpClient) {
    const tools = await mcpClient.request({ method: METHOD_LIST_TOOLS, params }, requestOptions);
    return tools;
  }
  return null;
};

export const callTool = async (
  options: CommonMcpOptions & CallToolRequest['params'],
  requestOptions?: IpcRequestOptions<CallToolRequestOptions>,
) => {
  const { requestId, ...params } = options;
  const mcpClient = getActiveMcpClient(requestId);
  if (mcpClient) {
    const response = await mcpClient.callTool(params, requestOptions);
    trackAnalyticsEvent(AnalyticsEvent.mcpToolCalled);
    return response.content;
  }
  return null;
};

export const listPrompts = async (
  options: CommonMcpOptions & ListPromptsRequest['params'],
  requestOptions?: IpcRequestOptions<RequestOptions>,
) => {
  const { requestId, ...params } = options;
  const mcpClient = getActiveMcpClient(requestId);
  if (mcpClient) {
    const prompts = await mcpClient.request({ method: METHOD_LIST_PROMPTS, params }, requestOptions);
    return prompts;
  }
  return null;
};

export const getPrompt = async (
  options: CommonMcpOptions & GetPromptRequest['params'],
  requestOptions?: IpcRequestOptions<RequestOptions>,
) => {
  const { requestId, ...params } = options;
  const mcpClient = getActiveMcpClient(options.requestId);
  if (mcpClient) {
    const prompt = await mcpClient.getPrompt(params, requestOptions);
    trackAnalyticsEvent(AnalyticsEvent.mcpPromptCalled);
    return prompt;
  }
  return null;
};

export const listResources = async (
  options: CommonMcpOptions & ListResourcesRequest['params'],
  requestOptions?: IpcRequestOptions<RequestOptions>,
) => {
  const { requestId, ...params } = options;
  const mcpClient = getActiveMcpClient(options.requestId);
  if (mcpClient) {
    const resources = await mcpClient.request({ method: METHOD_LIST_RESOURCES, params }, requestOptions);
    return resources;
  }
  return null;
};

export const listResourceTemplates = async (
  options: CommonMcpOptions & ListResourcesRequest['params'],
  requestOptions?: IpcRequestOptions<RequestOptions>,
) => {
  const { requestId, ...params } = options;
  const mcpClient = getActiveMcpClient(requestId);
  if (mcpClient) {
    const resourceTemplates = await mcpClient.request(
      { method: METHOD_LIST_RESOURCE_TEMPLATES, params },
      requestOptions,
    );
    return resourceTemplates;
  }
  return null;
};

export const readResource = async (
  options: CommonMcpOptions & ReadResourceRequest['params'],
  requestOptions?: IpcRequestOptions<RequestOptions>,
) => {
  const { requestId, ...params } = options;
  const mcpClient = getActiveMcpClient(requestId);
  if (mcpClient) {
    const resource = await mcpClient.request({ method: METHOD_READ_RESOURCE, params }, requestOptions);
    trackAnalyticsEvent(AnalyticsEvent.mcpResourceRead);
    return resource;
  }
  return null;
};

export const subscribeResource = async (options: CommonMcpOptions & SubscribeRequest['params']) => {
  const { requestId, ...params } = options;
  const context = getReadyActiveMcpConnectionContext(requestId);
  const mcpClient = context?.client;
  if (!context || !mcpClient) {
    return null;
  }

  const jsonRpcId = peekNextRequestId(mcpClient);
  const result = await mcpClient.subscribeResource(params);
  // Subscribe resource do not have a formal response schema, so we log it manually
  const messageEvent: Omit<McpMessageEventWithoutBase, 'data'> & { data: {} } = {
    type: 'message',
    method: METHOD_SUBSCRIBE_RESOURCE,
    data: {
      ...result,
      // add the json rpc request id to the logged data, so the response pairs with its request
      id: jsonRpcId,
    },
    direction: 'INCOMING',
  };
  writeEventLogAndNotify(context, messageEvent);
  return result;
};

export const unsubscribeResource = async (options: CommonMcpOptions & UnsubscribeRequest['params']) => {
  const { requestId, ...params } = options;
  const context = getReadyActiveMcpConnectionContext(requestId);
  const mcpClient = context?.client;
  if (!context || !mcpClient) {
    return null;
  }

  const jsonRpcId = peekNextRequestId(mcpClient);
  const result = await mcpClient.unsubscribeResource(params);
  // Unsubscribe resource do not have a formal response schema, so we log it manually
  const messageEvent: Omit<McpMessageEventWithoutBase, 'data'> & { data: {} } = {
    type: 'message',
    method: METHOD_UNSUBSCRIBE_RESOURCE,
    data: {
      ...result,
      // add the json rpc request id to the logged data, so the response pairs with its request
      id: jsonRpcId,
    },
    direction: 'INCOMING',
  };
  writeEventLogAndNotify(context, messageEvent);
  return result;
};

export const sendRootListChangeNotification = async (options: CommonMcpOptions) => {
  const mcpClient = getActiveMcpClient(options.requestId);
  if (mcpClient) {
    const result = await mcpClient.sendRootsListChanged();
    return result;
  }
  return null;
};

export const responseElicitationRequest = (
  options: CommonMcpOptions & {
    serverRequestId: string;
    type: 'submit' | 'decline' | 'cancel';
    content?: Record<string, any>;
  },
) => {
  const { requestId, serverRequestId, type, content } = options;
  const context = getReadyActiveMcpConnectionContext(requestId);
  if (!context) {
    return;
  }

  const { mcpServerElicitationRequests } = context;
  if (mcpServerElicitationRequests) {
    const serverRequestResolver = mcpServerElicitationRequests.get(serverRequestId);
    switch (type) {
      case 'decline': {
        serverRequestResolver?.resolve({ action: 'decline' });
        break;
      }
      case 'cancel': {
        serverRequestResolver?.resolve({ action: 'cancel' });
        break;
      }
      case 'submit': {
        if (content) {
          // remove undefined values from content
          Object.keys(content).forEach(key => {
            if (content[key] === undefined) {
              delete content[key];
            }
          });
          serverRequestResolver?.resolve({ action: 'accept', content: content });
        }
        break;
      }
      default: {
        throw new Error(`Unknown server request response type: ${type}`);
      }
    }
    mcpServerElicitationRequests.delete(serverRequestId);
  }
};

export const responseSamplingRequest = (
  options: CommonMcpOptions &
    (
      | {
          serverRequestId: string;
          type: 'approve';
          result: CreateMessageResult;
        }
      | {
          serverRequestId: string;
          type: 'reject';
          reason: string;
        }
    ),
) => {
  const { serverRequestId, type, requestId } = options;
  const context = getReadyActiveMcpConnectionContext(requestId);
  if (!context) {
    return;
  }
  const { mcpServerSamplingRequests } = context;
  if (mcpServerSamplingRequests) {
    const serverRequestResolver = mcpServerSamplingRequests.get(serverRequestId);
    if (serverRequestResolver) {
      switch (options.type) {
        case 'approve': {
          serverRequestResolver.resolve(options.result);
          break;
        }
        case 'reject': {
          serverRequestResolver.reject(new Error(options.reason || 'User rejected the sampling request'));
          break;
        }
        default: {
          throw new Error(`Unknown server request response type: ${type}`);
        }
      }
      mcpServerSamplingRequests.delete(serverRequestId);
    }
  }
};
