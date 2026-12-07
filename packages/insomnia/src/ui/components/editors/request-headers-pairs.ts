import { type McpRequest, models, type Request, type RequestGroup, type SocketIORequest, type WebSocketRequest, type Workspace } from 'insomnia-data';

import { getAppVersion } from '~/common/constants';
import { generateId } from '~/common/misc';

export type HeaderDocument = Request | RequestGroup | Workspace | WebSocketRequest | SocketIORequest | McpRequest;

export type HeaderDocumentLike = Pick<HeaderDocument, 'type' | 'headers'>;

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
export const supportsUserAgentHeader = (request: HeaderDocumentLike) =>
  !models.requestGroup.isRequestGroup(request) && !models.workspace.isWorkspace(request);

// The switchable row is hidden once the document sets its own User-Agent header.
export const showsUserAgentRow = (request: HeaderDocumentLike) =>
  supportsUserAgentHeader(request) &&
  !(request.headers ?? []).some(header => header.name.toLowerCase() === 'user-agent');

// The read-only rows the headers editor renders. Tab badges count these, so the
// badge and the list cannot drift apart.
export const getReadOnlyHeaderPairs = (request: HeaderDocumentLike) => {
  // Socket.IO runs over HTTP, but the headers editor shows the WebSocket
  // handshake rows for it, so it shares the WebSocket set.
  const pairs =
    models.webSocketRequest.isWebSocketRequest(request) || models.socketIORequest.isSocketIORequest(request)
      ? readOnlyWebsocketPairs
      : readOnlyHttpPairs;

  return pairs.filter(pair => showsUserAgentRow(request) || pair.name.toLowerCase() !== 'user-agent');
};

// The Headers tab badge: the enabled headers plus the read-only rows the editor renders.
export const countHeaders = (request: HeaderDocumentLike) =>
  (request.headers ?? []).filter(header => !header.disabled).length + getReadOnlyHeaderPairs(request).length;
