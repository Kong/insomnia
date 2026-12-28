import type { JSONRPCRequest } from '@modelcontextprotocol/client';
import { StdioClientTransport } from '@modelcontextprotocol/client/stdio';
import type { McpResponse } from 'insomnia-data';
import { models, services } from 'insomnia-data';
import { shellPath } from 'shell-path';
import { parse } from 'shell-quote';

import { isConnectionOpeningRequest } from '~/common/mcp-utils';
import { redactConfidentialText } from '~/common/network/sensitive-value-collector';
import { type ConnectionContext, writeTimeline } from '~/main/mcp/common';
import type { OpenMcpStdioClientConnectionOptions } from '~/main/mcp/types';

// Subclassed only so the SDK sends the server/discover probe on auto era using this transport's own process.
//
// When the transport is exactly the SDK's StdioClientTransport, the SDK sends the probe to a short-lived copy of the
// server spawned from the same command, args and env.
// A legacy server that exits on any request before `initialize` then loses only the copy.
// For a subclass, the SDK probes in place, so the probe and its reply are logged like any other message.
// Refer: https://github.com/modelcontextprotocol/typescript-sdk/blob/v2.5.0/packages/client/src/client/versionNegotiation.ts#L590-L613
// In this situation, we will re-connect with a fresh process using the legacy handshake.(see createTransportAndConnect in main/network/mcp.ts)
class InsomniaStdioClientTransport extends StdioClientTransport {}

export const createStdioTransport = async (
  context: ConnectionContext,
  options: OpenMcpStdioClientConnectionOptions,
) => {
  const { responseId, environmentId, timelinePath, eventLogPath } = context;
  const { url, requestId, env } = options;
  if (!url) {
    throw new Error('Command is required for STDIO transport');
  }
  const parseResult = parse(url);
  if (parseResult.find(arg => typeof arg !== 'string')) {
    throw new Error('Invalid command format');
  }
  const [command, ...args] = parseResult as string[];

  const initialTimelines = [
    { value: `Preparing request to STDIO: ${url}`, name: 'Text', timestamp: Date.now() },
    { value: `Current time is ${new Date().toISOString()}`, name: 'Text', timestamp: Date.now() },
  ];
  // Add stdio-specific timeline info
  initialTimelines.push({
    value: `Run command: ${url}`,
    name: 'HeaderOut',
    timestamp: Date.now(),
  });
  const pathEnv = (await shellPath()) || process.env.PATH || '';
  // Filter out empty keys from env
  const filteredEnv = Object.fromEntries(Object.entries(env).filter(([key]) => key.trim().length));
  const finalEnv = {
    PATH: pathEnv,
    ...filteredEnv,
  };
  const stringifiedEnv = Object.entries(finalEnv)
    .map(([key, value]) => `${key}=${value}`)
    .join(' ')
    .trim();
  if (stringifiedEnv) {
    initialTimelines.push({
      value: `With env: ${stringifiedEnv}`,
      name: 'HeaderOut',
      timestamp: Date.now(),
    });
  }
  initialTimelines.map(t => writeTimeline(context, t));

  const start = performance.now();
  const transport = new InsomniaStdioClientTransport({
    command,
    args,
    env: finalEnv,
    stderr: 'pipe',
  });

  // Capture stderr logs for debugging
  const stderrStream = transport.stderr;
  stderrStream?.on('data', (chunk: Buffer) => {
    const stderrData = chunk.toString().trim();
    if (!stderrData) return; // Skip empty lines

    // Log stderr output to timeline with appropriate categorization
    writeTimeline(context, {
      value: stderrData,
      name: 'HeaderIn',
      timestamp: Date.now(),
    });
  });
  // Wrap the original send method to log outgoing requests for stdio transport
  const originalSend = transport.send.bind(transport);
  transport.send = async (message: JSONRPCRequest) => {
    // Create the response model for the message that opens the connection (initialize, or server/discover in the
    // modern era) and add process status timeline
    if (isConnectionOpeningRequest(message)) {
      // Add process started timeline (similar to HTTP response timeline)
      writeTimeline(context, { value: 'Process started and ready', name: 'Text', timestamp: Date.now() });

      const responsePatch: Partial<McpResponse> = {
        _id: responseId,
        parentId: requestId,
        environmentId,
        url: context.sensitiveValues.size > 0 ? redactConfidentialText(url, [...context.sensitiveValues]) : url,
        status: 'success',
        elapsedTime: performance.now() - start,
        timelinePath,
        eventLogPath,
        transportType: models.mcpRequest.TRANSPORT_TYPES.STDIO,
      };
      const settings = await services.settings.get();
      const res = await services.mcpResponse.updateOrCreate(responsePatch, settings.maxHistoryResponses);
      services.requestMeta.updateOrCreateByParentId(requestId, { activeResponseId: res._id });
    }

    return originalSend(message);
  };
  return transport;
};
