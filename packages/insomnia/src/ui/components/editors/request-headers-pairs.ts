import { type McpRequest, models, type Request, type RequestGroup, type RequestHeader, type SocketIORequest, type WebSocketRequest, type Workspace } from 'insomnia-data';

import { getAppVersion } from '~/common/constants';
import { generateId } from '~/common/misc';

export type HeaderDocument = Request | RequestGroup | Workspace | WebSocketRequest | SocketIORequest | McpRequest;

type HeaderDocumentKind = Parameters<typeof models.webSocketRequest.isWebSocketRequest>[0] & {
  headers?: RequestHeader[];
};

const readOnlyWebsocketPairs = [
  { name: 'Connection', value: 'Upgrade', canDisable: false },
  { name: 'Upgrade', value: 'websocket', canDisable: false },
  { name: 'Sec-WebSocket-Key', value: '<calculated at runtime>', canDisable: false },
  { name: 'Sec-WebSocket-Version', value: '13', canDisable: false },
  { name: 'Sec-WebSocket-Extensions', value: 'permessage-deflate; client_max_window_bits', canDisable: false },
  { name: 'User-Agent', value: 'insomnia/' + getAppVersion(), canDisable: true },
].map(pair => ({ ...pair, id: generateId('pair') }));
const readOnlyHttpPairs = [
  { name: 'Accept', value: '*/*', canDisable: false },
  { name: 'Host', value: '<calculated at runtime>', canDisable: false },
  { name: 'User-Agent', value: 'insomnia/' + getAppVersion(), canDisable: true },
].map(pair => ({ ...pair, id: generateId('pair') }));

// Only these documents own a disableUserAgentHeader field and the switchable row.
export const supportsUserAgentHeader = (request: HeaderDocumentKind) =>
  !models.requestGroup.isRequestGroup(request) && !models.workspace.isWorkspace(request);

// The switchable row is hidden once the document sets its own User-Agent header.
export const showsUserAgentRow = (request: HeaderDocumentKind) =>
  supportsUserAgentHeader(request) &&
  !(request.headers ?? []).some(header => header.name.toLowerCase() === 'user-agent');

// The read-only rows the headers editor renders. Tab badges count these, so the
// badge and the list cannot drift apart.
export const getReadOnlyHeaderPairs = (request: HeaderDocumentKind) => {
  // Socket.IO runs over HTTP, but the headers editor shows the WebSocket
  // handshake rows for it, so it shares the WebSocket set.
  const pairs =
    models.webSocketRequest.isWebSocketRequest(request) || models.socketIORequest.isSocketIORequest(request)
      ? readOnlyWebsocketPairs
      : readOnlyHttpPairs;

  return pairs.filter(pair => showsUserAgentRow(request) || pair.name.toLowerCase() !== 'user-agent');
};
