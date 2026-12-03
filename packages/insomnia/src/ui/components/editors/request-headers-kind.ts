import { models } from 'insomnia-data';

type HeaderDocumentKind = Parameters<typeof models.webSocketRequest.isWebSocketRequest>[0];

// Socket.IO runs over HTTP, but the headers editor presents the WebSocket
// handshake rows for it, so it shares the WebSocket header set.
export const isWebSocketHeaderDocument = (request: HeaderDocumentKind) =>
  models.webSocketRequest.isWebSocketRequest(request) || models.socketIORequest.isSocketIORequest(request);
