import {
  Client,
  type JSONRPCMessage,
  type JSONRPCRequest,
  type JSONRPCResponse,
  SdkError,
  SdkErrorCode,
  type StreamableHTTPClientTransport,
  type Transport,
  type TransportSendOptions,
} from '@modelcontextprotocol/client';
import type { StdioClientTransport } from '@modelcontextprotocol/client/stdio';
import { EmptyResultSchema, JSONRPCErrorResponseSchema, ServerNotificationSchema } from '@modelcontextprotocol/core';
import electron from 'electron';
import { type McpProtocolEra, models, services } from 'insomnia-data';

import { getAppVersion, getProductName, REALTIME_EVENTS_CHANNELS } from '~/common/constants';
import { eraToVersionNegotiation, getEffectiveProtocolEra } from '~/common/mcp-protocol-era';
import {
  getMcpMethodFromMessage,
  isServerDiscoverRequest,
  METHOD_ELICITATION_CREATE_MESSAGE,
  METHOD_LIST_PROMPTS,
  METHOD_LIST_RESOURCE_TEMPLATES,
  METHOD_LIST_RESOURCES,
  METHOD_LIST_ROOTS,
  METHOD_LIST_TOOLS,
  METHOD_NOTIFICATION_CANCELLED,
  METHOD_SAMPLING_CREATE_MESSAGE,
} from '~/common/mcp-utils';
import { redactConfidentialText } from '~/common/network/sensitive-value-collector';
import { invariant } from '~/common/utils/invariant';
import { AnalyticsEvent, trackAnalyticsEvent } from '~/main/analytics';
import {
  callTool,
  getPrompt,
  listPrompts,
  listResources,
  listResourceTemplates,
  listTools,
  readResource,
  responseElicitationRequest,
  responseSamplingRequest,
  sendRootListChangeNotification,
  subscribeResource,
  unsubscribeResource,
} from '~/main/mcp/client-requests';
import {
  activeConnectionContexts,
  type ConnectionContext,
  createConnectionContext,
  findPendingEvents,
  getReadyActiveMcpConnectionContext,
  isContextReady,
  takeRequestMethod,
  writeTimeline,
} from '~/main/mcp/common';
import {
  buildMcpRequestCurl,
  cancelRequest,
  clearConnectionContext,
  findMany,
  findNotifications,
  getIncomingMessageHttpInfo,
  getMcpReadyState,
  hasRequestResponded,
  parseAndLogMcpRequest,
  updateMcpConnectionState,
  writeEventLogAndNotify,
} from '~/main/mcp/common';
import { isMCPAuthError, McpOAuthClientProvider } from '~/main/mcp/oauth-client-provider';
import { wrapClientRequestWithAbort } from '~/main/mcp/request-abort';
import { createStdioTransport } from '~/main/mcp/transport-stdio';
import { createStreamableHTTPTransport } from '~/main/mcp/transport-streamable-http';
import type {
  McpClient,
  McpErrorEventWithoutBase,
  McpEventWithoutBase,
  McpNotificationEventWithoutBase,
  OpenMcpClientConnectionOptions,
  OpenMcpHTTPClientConnectionOptions,
  OpenMcpStdioClientConnectionOptions,
} from '~/main/mcp/types';

import { ipcMainHandle, ipcMainOn } from '../ipc/electron';

// Mcp connection and request options
interface CommonMcpOptions {
  requestId: string;
}

const _handleCloseMcpConnection = (context: ConnectionContext) => {
  const closeEvent: McpEventWithoutBase = {
    type: 'close',
    reason: 'Mcp connection closed',
  };
  writeEventLogAndNotify(context, closeEvent);

  writeTimeline(context, { value: 'Closed MCP connection', name: 'Text', timestamp: Date.now() });

  clearConnectionContext(context);
};

const _handleMcpMessage = (context: ConnectionContext, message: JSONRPCMessage) => {
  let messageEvent: McpEventWithoutBase | McpErrorEventWithoutBase | McpNotificationEventWithoutBase;
  let channel = REALTIME_EVENTS_CHANNELS.NEW_EVENT;
  // response headers of the HTTP response that delivered this message (HTTP transport only)
  const httpInfo = isOpenMcpHTTPClientConnectionOptions(context.options)
    ? getIncomingMessageHttpInfo(context, message as { id?: string | number; method?: string }, true)
    : undefined;
  if (JSONRPCErrorResponseSchema.safeParse(message).success) {
    // Error message
    const parsedError = JSONRPCErrorResponseSchema.parse(message);
    const { code: errorCode, message: originErrorMessage, data: errorData } = parsedError.error;
    let errorMessage = originErrorMessage;
    try {
      // Try to parse error message to JSON if possible
      errorMessage = JSON.parse(originErrorMessage);
    } catch {}
    messageEvent = {
      type: 'error',
      error: {
        code: errorCode,
        requestId: parsedError.id,
        message: errorMessage,
      },
      message: `MCP Error ${errorCode}`,
      ...(httpInfo ? { httpInfo } : {}),
    };
    if (errorData) {
      messageEvent.error.data = errorData;
    }
  } else if (ServerNotificationSchema.safeParse(message).success) {
    const notificationMethod = getMcpMethodFromMessage(message);
    // Server notification message
    messageEvent = {
      type: 'notification',
      direction: 'INCOMING',
      method: notificationMethod,
      data: ServerNotificationSchema.parse(message),
      ...(httpInfo ? { httpInfo } : {}),
    };
    if (notificationMethod === METHOD_NOTIFICATION_CANCELLED) {
      // Write cancelled notification event to both event and notification channel
      // This is used to terminate pending server requests waiting for elicitation response
      writeEventLogAndNotify(
        context,
        {
          ...messageEvent,
          type: 'message',
        },
        { channel },
      );
    }
    channel = REALTIME_EVENTS_CHANNELS.MCP_NOTIFICATION;
  } else {
    if ('result' in message && EmptyResultSchema.safeParse(message.result).success) {
      console.info('Ignoring empty result message');
      // ignore empty result message, this is used for resources subscribe and unsubscribe without a formal response schema
      return;
    }
    const method =
      takeRequestMethod(context, 'id' in message ? message.id : undefined) ?? getMcpMethodFromMessage(message);
    messageEvent = {
      type: 'message',
      method,
      data: message as JSONRPCResponse,
      direction: 'INCOMING',
      ...(httpInfo ? { httpInfo } : {}),
    };
  }
  writeEventLogAndNotify(context, messageEvent, { channel });
};

const _handleTransportError = (context: ConnectionContext, message: JSONRPCRequest, error: Error) => {
  const messageEvent: McpErrorEventWithoutBase = {
    type: 'error',
    message: error.name || 'Transport Error',
    error: {
      requestId: message.id,
      message: error.message || 'Transport Error',
      ...(error.cause ? { cause: (error.cause as Error).message || String(error.cause) } : {}),
    },
  };
  writeEventLogAndNotify(context, messageEvent);
  console.error(`Transport error for ${context.requestId}`, error);
};

const _handleMcpClientError = (context: ConnectionContext, error: Error, prefix?: string) => {
  const errorMessage = error.message || '';
  const messageEvent: McpEventWithoutBase = {
    type: 'error',
    message: prefix || 'Unknown error',
    error: errorMessage,
  };
  writeEventLogAndNotify(context, messageEvent);
  console.error(`MCP client error for ${context.requestId}`, error);
};

const createErrorResponse = async (
  context: ConnectionContext,
  {
    message,
    errorType,
  }: {
    message: string;
    errorType?: string;
  },
) => {
  const { requestId, responseId, environmentId, timelinePath, options, sensitiveValues } = context;
  const settings = await services.settings.get();
  const responsePatch = {
    _id: responseId,
    parentId: requestId,
    environmentId,
    timelinePath,
    status: 'danger',
    statusMessage: 'Error',
    error: sensitiveValues.size > 0 ? redactConfidentialText(message, [...sensitiveValues]) : message,
    errorType,
    transportType: options.transportType,
  };

  const res = await services.mcpResponse.updateOrCreate(responsePatch, settings.maxHistoryResponses);
  services.requestMeta.updateOrCreateByParentId(requestId, { activeResponseId: res._id });
};

export const isOpenMcpHTTPClientConnectionOptions = (
  options: OpenMcpClientConnectionOptions,
): options is OpenMcpHTTPClientConnectionOptions => {
  return options.transportType === models.mcpRequest.TRANSPORT_TYPES.HTTP;
};

export const isOpenMcpStdioClientConnectionOptions = (
  options: OpenMcpClientConnectionOptions,
): options is OpenMcpStdioClientConnectionOptions => {
  return options.transportType === models.mcpRequest.TRANSPORT_TYPES.STDIO;
};

/**
 * Logs the reply to the modern era's `server/discover` version-negotiation probe.
 *
 * The SDK sends the probe from a `ProbeWindow` before the client attaches to the transport.
 * It will detach the window and restore the original handle after the probe completes.
 * While that window will replace `transport.onmessage` with its own handler and does not
 * forward messages to the handler set in `wrapTransport`.
 * Without this wrapper the event log would show the probe request but never its reply.
 * See https://github.com/modelcontextprotocol/typescript-sdk/blob/v2.5.0/packages/client/src/client/versionNegotiation.ts#L178-L281
 *
 */
const logProbeReply = (
  context: ConnectionContext,
  transport: Transport,
  probeId: JSONRPCRequest['id'],
  onReply: () => void,
) => {
  const originProbeHandler = transport.onmessage;
  transport.onmessage = (message, extra) => {
    if ('id' in message && message.id === probeId) {
      onReply();
      _handleMcpMessage(context, message);
    }
    originProbeHandler?.(message, extra);
  };
};

const createMcpClient = (protocolEra: McpProtocolEra) =>
  new Client(
    {
      name: getProductName(),
      version: getAppVersion(),
    },
    {
      versionNegotiation: eraToVersionNegotiation(protocolEra),
      // TODO: Disable auto-fulfillment of input required requests for now, will implement in later PRs
      inputRequired: { autoFulfill: false },
      capabilities: {
        roots: {
          // declare the client to support list roots
          listChanged: true,
        },

        // declare the client to support elicitation
        elicitation: {},
        // declare the client to support sampling
        sampling: {},
      },
    },
  ) as McpClient;

// Connects with a client for the given era, and returns the client that ended up connected
const createTransportAndConnect = async (context: ConnectionContext, protocolEra: McpProtocolEra) => {
  let mcpClient = createMcpClient(protocolEra);
  let transport: StdioClientTransport | StreamableHTTPClientTransport;
  // Whether the server/discover probe is waiting for its reply, and whether the transport closed while it was
  let probePending = false;
  let closedDuringProbe = false;
  // Wrap the transport to log messages and errors, must be called before connecting the transport
  const wrapTransport = () => {
    probePending = false;
    closedDuringProbe = false;
    // Add message handler
    transport.onmessage = message => _handleMcpMessage(context, message);
    // The SDK forwards close events to this handler during the probe, and chains it once connected
    transport.onclose = () => {
      if (probePending) {
        closedDuringProbe = true;
      }
    };
    const originalSend: Transport['send'] = transport.send.bind(transport);
    transport.send = (message: JSONRPCRequest, options?: TransportSendOptions) => {
      // Log outgoing request. Over HTTP it is logged by the transport's fetch, once the request headers are known
      if (!isOpenMcpHTTPClientConnectionOptions(context.options)) {
        parseAndLogMcpRequest(context, message);
      }
      if (isServerDiscoverRequest(message)) {
        probePending = true;
        logProbeReply(context, transport, message.id, () => {
          probePending = false;
        });
      }
      return originalSend(message, options).catch(err => {
        // Capture transport send error and log as MCP error event
        _handleTransportError(context, message, err);
        // Re-throw the error to propagate it to the client caller
        throw err;
      });
    };
  };

  const { options: connectionOptions } = context;

  if (isOpenMcpStdioClientConnectionOptions(connectionOptions)) {
    const connectStdio = async () => {
      transport = await createStdioTransport(context, connectionOptions);
      wrapTransport();
      await mcpClient.connect(transport);
    };
    try {
      await connectStdio();
    } catch (error) {
      // The SDK probes on transport's own process (see transport-stdio.ts), so a legacy server that exits on the probe throws an error immediately.
      // In the auto era, start a fresh process with the legacy handshake instead.
      const exitedOnAutoProbe =
        protocolEra === models.mcpRequest.PROTOCOL_ERAS.AUTO &&
        closedDuringProbe &&
        error instanceof SdkError &&
        error.code === SdkErrorCode.EraNegotiationFailed;
      if (!exitedOnAutoProbe || context.abortController.signal.aborted) {
        throw error;
      }
      writeTimeline(context, {
        value:
          'The server process exited during the server/discover probe. Starting a new process and connecting with the legacy initialize handshake',
        name: 'Text',
        timestamp: Date.now(),
      });
      mcpClient = createMcpClient(models.mcpRequest.PROTOCOL_ERAS.LEGACY);
      await connectStdio();
    }
  } else {
    const authProvider = new McpOAuthClientProvider(context);
    transport = await createStreamableHTTPTransport(context, connectionOptions, authProvider);
    wrapTransport();
    // Use a longer timeout for initial connection to allow for auth flow to complete
    await mcpClient.connect(transport, { timeout: 3 * 60 * 1000 });
  }

  const mcpRequest = await services.mcpRequest.getById(connectionOptions.requestId);
  invariant(mcpRequest, 'MCP Request not found');

  let authType = 'none';
  if ('type' in mcpRequest.authentication) {
    authType =
      mcpRequest.authentication.type === 'oauth2'
        ? 'oauth2-' + mcpRequest.authentication.grantType
        : mcpRequest.authentication.type;
  }
  const authDisabled = 'disabled' in mcpRequest.authentication && mcpRequest.authentication.disabled;
  const isFirstConnection = !mcpRequest.connected;
  trackAnalyticsEvent(AnalyticsEvent.mcpClientConnected, {
    transportType: connectionOptions.transportType,
    firstTime: isFirstConnection,
    ...(connectionOptions.transportType === models.mcpRequest.TRANSPORT_TYPES.HTTP
      ? {
          authType,
          authDisabled,
        }
      : {}),
  });
  if (isFirstConnection) {
    // Mark as connected for the first time
    await services.mcpRequest.update(mcpRequest, { connected: true });
  }
  return mcpClient;
};

const openMcpClientConnection = async (options: OpenMcpClientConnectionOptions) => {
  const activeContext = getReadyActiveMcpConnectionContext(options.requestId);
  if (activeContext) {
    closeMcpConnection(activeContext);
  }

  const abortController = new AbortController();
  activeConnectionContexts.set(options.requestId, { abortController });

  const connectionContext = await createConnectionContext(options, abortController);
  activeConnectionContexts.set(options.requestId, connectionContext);

  try {
    await performConnection(connectionContext);
  } catch (error) {
    clearConnectionContext(connectionContext);
    throw error;
  }
};

const performConnection = async (context: ConnectionContext) => {
  const { abortController, options, requestId, mcpServerElicitationRequests, mcpServerSamplingRequests } = context;
  // Check if the connection has been aborted before proceeding
  if (abortController.signal.aborted) {
    clearConnectionContext(context);
    return;
  }

  // Connect with the era stored on the request, or with the default era when that one is not supported yet
  const protocolEra = getEffectiveProtocolEra(options.protocolEra);
  if (options.protocolEra && options.protocolEra !== protocolEra) {
    writeTimeline(context, {
      value: `Protocol era "${options.protocolEra}" is not supported yet, connecting with "${protocolEra}"`,
      name: 'Text',
      timestamp: Date.now(),
    });
  }

  let mcpClient: McpClient;
  try {
    updateMcpConnectionState(context, 'connecting');
    mcpClient = await createTransportAndConnect(context, protocolEra);
    mcpClient.onclose = () => _handleCloseMcpConnection(context);
    if (abortController.signal.aborted) {
      mcpClient.close();
      return;
    }
    // Set the connected client in context after successful connection, to ensure it could be closed properly
    updateMcpConnectionState(context, 'connecting', mcpClient);
    // Store the negotiated connection details in the response once the connection is established
    const response = await services.mcpResponse.getById(context.responseId);
    if (response) {
      await services.mcpResponse.updateOrCreate({
        _id: response._id,
        protocolEra: mcpClient.getProtocolEra(),
        protocolVersion: mcpClient.getNegotiatedProtocolVersion(),
        serverInfo: mcpClient.getServerVersion(),
      });
    }
  } catch (error) {
    // Log error when connection fails with exception
    createErrorResponse(context, {
      message:
        error instanceof Error
          ? error.message + (error.cause ? `\ncause: ${(error.cause as Error).message || String(error.cause)}` : '')
          : 'Something went wrong',
      errorType: isMCPAuthError(error) ? 'auth' : '',
    });
    console.error(`Failed to create ${options.transportType} transport: ${error}`);
    _handleCloseMcpConnection(context);
    return;
  }

  // Add roots request handler to indicate the client supports it
  mcpClient.setRequestHandler(METHOD_LIST_ROOTS, async () => {
    const mcpRequest = await services.mcpRequest.getById(requestId);
    invariant(mcpRequest, 'MCP request not found');
    return { roots: mcpRequest.roots };
  });

  // Add elicitation request handler to indicate the client supports it
  mcpClient.setRequestHandler(METHOD_ELICITATION_CREATE_MESSAGE, async (_request, ctx) => {
    return new Promise((resolve, reject) => {
      const serverRequestId = ctx.mcpReq.id;
      mcpServerElicitationRequests.set(serverRequestId, { resolve, reject });
    });
  });

  // add sampling request handler to indicate the client supports it
  mcpClient.setRequestHandler(METHOD_SAMPLING_CREATE_MESSAGE, async (_request, ctx) => {
    return new Promise((resolve, reject) => {
      const serverRequestId = ctx.mcpReq.id;
      mcpServerSamplingRequests.set(serverRequestId, { resolve, reject });
    });
  });

  mcpClient.setNotificationHandler(METHOD_NOTIFICATION_CANCELLED, notification => {
    const serverRequestId = notification.params.requestId;
    // handle server request cancellation
    if (serverRequestId !== undefined) {
      if (mcpServerElicitationRequests.has(serverRequestId)) {
        console.log('Received server request cancellation notification for elicitation request', serverRequestId);
        mcpServerElicitationRequests.delete(serverRequestId);
      }
      if (mcpServerSamplingRequests.has(serverRequestId)) {
        console.log('Received server request cancellation notification for sampling request', serverRequestId);
        mcpServerSamplingRequests.delete(serverRequestId);
      }
    }
  });
  wrapClientRequestWithAbort(mcpClient, context, requestId);

  const serverCapabilities = mcpClient.getServerCapabilities();
  const primitivePromises: Promise<unknown>[] = [];
  // Raw requests rather than listTools() and other methods in SDK v2 which fetch every page and go through the response cache.
  if (serverCapabilities?.tools) {
    primitivePromises.push(mcpClient.request({ method: METHOD_LIST_TOOLS }));
  }
  if (serverCapabilities?.resources) {
    primitivePromises.push(
      mcpClient.request({ method: METHOD_LIST_RESOURCES }),
      mcpClient.request({ method: METHOD_LIST_RESOURCE_TEMPLATES }),
    );
  }
  if (serverCapabilities?.prompts) {
    primitivePromises.push(mcpClient.request({ method: METHOD_LIST_PROMPTS }));
  }
  try {
    await Promise.all(primitivePromises);
  } catch (error) {
    console.warn('Failed to fetch one or more primitive types from MCP server', error);
  }
  // notify connection ready after capabilities and primitives are fetched
  updateMcpConnectionState(context, 'connected', mcpClient);
};

const closeMcpConnection = async (options: CommonMcpOptions) => {
  const { requestId } = options;
  const context = activeConnectionContexts.get(requestId);
  if (!context) {
    return;
  }

  const { abortController } = context;
  // Abort any ongoing connection
  abortController.abort();

  if (!isContextReady(context)) {
    return;
  }

  const { client } = context;
  // When client exists, it means the client connection has been established and could be closed gracefully
  if (!client) {
    return;
  }

  try {
    // Only terminate session if transport is StreamableHTTPClientTransport
    if ('terminateSession' in client.transport) {
      await client.transport.terminateSession();
    }
  } catch (err) {
    _handleMcpClientError(context, err as Error, 'Failed to terminate MCP session');
  } finally {
    // Always close the connection even the transport terminate session fails
    // This occurs when the server is not reachable, terminateSession failure will cause the connection to never close
    await client.close();
    // Execute clear resource subscription in main process rather than UI to make sure closeAllMcpConnections method will clear subscriptions
    await services.mcpRequest.clearResourceSubscriptions(requestId);
  }
  trackAnalyticsEvent(AnalyticsEvent.mcpClientDisconnected);
};

const closeAllMcpConnections = () => {
  for (const [requestId] of activeConnectionContexts) {
    closeMcpConnection({ requestId });
  }
};

export interface McpBridgeAPI {
  connect: typeof openMcpClientConnection;
  close: typeof closeMcpConnection;
  closeAll: typeof closeAllMcpConnections;
  authConfirmation: (confirmed: boolean) => void;
  primitive: {
    listTools: typeof listTools;
    callTool: typeof callTool;
    listPrompts: typeof listPrompts;
    getPrompt: typeof getPrompt;
    listResources: typeof listResources;
    listResourceTemplates: typeof listResourceTemplates;
    readResource: typeof readResource;
    subscribeResource: typeof subscribeResource;
    unsubscribeResource: typeof unsubscribeResource;
  };
  client: {
    responseElicitationRequest: typeof responseElicitationRequest;
    responseSamplingRequest: typeof responseSamplingRequest;
    hasRequestResponded: typeof hasRequestResponded;
    cancelRequest: typeof cancelRequest;
    buildRequestCurl: typeof buildMcpRequestCurl;
  };
  readyState: {
    getCurrent: typeof getMcpReadyState;
  };
  notification: {
    rootListChange: typeof sendRootListChangeNotification;
  };
  event: {
    findMany: typeof findMany;
    findNotifications: typeof findNotifications;
    findPendingEvents: typeof findPendingEvents;
  };
}

export const registerMcpHandlers = () => {
  ipcMainHandle('mcp.connect', (_, options: Parameters<typeof openMcpClientConnection>[0]) =>
    openMcpClientConnection(options),
  );
  ipcMainHandle(
    'mcp.primitive.listTools',
    (_, options: Parameters<typeof listTools>[0], requestOptions?: Parameters<typeof listTools>[1]) =>
      listTools(options, requestOptions),
  );
  ipcMainHandle(
    'mcp.primitive.callTool',
    (_, options: Parameters<typeof callTool>[0], requestOptions?: Parameters<typeof callTool>[1]) =>
      callTool(options, requestOptions),
  );
  ipcMainHandle(
    'mcp.primitive.listPrompts',
    (_, options: Parameters<typeof listPrompts>[0], requestOptions?: Parameters<typeof listPrompts>[1]) =>
      listPrompts(options, requestOptions),
  );
  ipcMainHandle(
    'mcp.primitive.getPrompt',
    (_, options: Parameters<typeof getPrompt>[0], requestOptions?: Parameters<typeof getPrompt>[1]) =>
      getPrompt(options, requestOptions),
  );
  ipcMainHandle(
    'mcp.primitive.listResources',
    (_, options: Parameters<typeof listResources>[0], requestOptions?: Parameters<typeof listResources>[1]) =>
      listResources(options, requestOptions),
  );
  ipcMainHandle(
    'mcp.primitive.listResourceTemplates',
    (
      _,
      options: Parameters<typeof listResourceTemplates>[0],
      requestOptions?: Parameters<typeof listResourceTemplates>[1],
    ) => listResourceTemplates(options, requestOptions),
  );
  ipcMainHandle(
    'mcp.primitive.readResource',
    (_, options: Parameters<typeof readResource>[0], requestOptions?: Parameters<typeof readResource>[1]) =>
      readResource(options, requestOptions),
  );
  ipcMainHandle('mcp.primitive.subscribeResource', (_, options: Parameters<typeof subscribeResource>[0]) =>
    subscribeResource(options),
  );
  ipcMainHandle('mcp.primitive.unsubscribeResource', (_, options: Parameters<typeof unsubscribeResource>[0]) =>
    unsubscribeResource(options),
  );
  ipcMainHandle('mcp.close', (_, options: Parameters<typeof closeMcpConnection>[0]) => closeMcpConnection(options));
  ipcMainOn('mcp.closeAll', closeAllMcpConnections);
  ipcMainHandle('mcp.readyState', (_, options: Parameters<typeof getMcpReadyState>[0]) => getMcpReadyState(options));
  ipcMainHandle('mcp.event.findMany', (_, options: Parameters<typeof findMany>[0]) => findMany(options));
  ipcMainHandle('mcp.event.findNotifications', (_, options: Parameters<typeof findNotifications>[0]) =>
    findNotifications(options),
  );
  ipcMainHandle('mcp.event.findPendingEvents', (_, options: Parameters<typeof findPendingEvents>[0]) =>
    findPendingEvents(options),
  );
  ipcMainHandle('mcp.notification.rootListChange', (_, options: Parameters<typeof sendRootListChangeNotification>[0]) =>
    sendRootListChangeNotification(options),
  );
  ipcMainOn('mcp.client.responseElicitationRequest', (_, options: Parameters<typeof responseElicitationRequest>[0]) =>
    responseElicitationRequest(options),
  );
  ipcMainOn('mcp.client.responseSamplingRequest', (_, options: Parameters<typeof responseSamplingRequest>[0]) =>
    responseSamplingRequest(options),
  );
  ipcMainHandle('mcp.client.hasRequestResponded', (_, options: Parameters<typeof hasRequestResponded>[0]) =>
    hasRequestResponded(options),
  );
  ipcMainHandle('mcp.client.buildRequestCurl', (_, options: Parameters<typeof buildMcpRequestCurl>[0]) =>
    buildMcpRequestCurl(options),
  );
  ipcMainHandle('mcp.client.cancelRequest', (_, options: Parameters<typeof cancelRequest>[0]) =>
    cancelRequest(options),
  );
};

electron.app.on('window-all-closed', closeAllMcpConnections);
