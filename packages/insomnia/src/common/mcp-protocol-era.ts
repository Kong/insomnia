import type { VersionNegotiationOptions } from '@modelcontextprotocol/client';
import { type McpProtocolEra, type McpResponse, models } from 'insomnia-data';

const { PROTOCOL_ERAS, DEFAULT_PROTOCOL_ERA } = models.mcpRequest;

export const MODERN_PROTOCOL_VERSION = '2026-07-28';

export const PROTOCOL_ERA_LABELS: Record<McpProtocolEra, string> = {
  [PROTOCOL_ERAS.LEGACY]: 'Legacy (2025-11-25)',
  [PROTOCOL_ERAS.AUTO]: 'Auto (probe, fall back to legacy)',
  [PROTOCOL_ERAS.MODERN]: `Modern (${MODERN_PROTOCOL_VERSION})`,
};

export const PROTOCOL_ERA_SHORT_LABELS: Record<McpProtocolEra, string> = {
  [PROTOCOL_ERAS.LEGACY]: 'Legacy',
  [PROTOCOL_ERAS.AUTO]: 'Auto',
  [PROTOCOL_ERAS.MODERN]: 'Modern',
};

export const PROTOCOL_ERA_DESCRIPTIONS: Record<McpProtocolEra, string> = {
  [PROTOCOL_ERAS.LEGACY]:
    'Connects with the `initialize` handshake and keeps a session. Works with all existing servers.',
  [PROTOCOL_ERAS.AUTO]:
    'Probes the server with `server/discover` and uses the modern protocol if it is supported, otherwise falls back to legacy.',
  [PROTOCOL_ERAS.MODERN]: `Sessionless. Requires the server to support protocol revision ${MODERN_PROTOCOL_VERSION}, and fails to connect otherwise.`,
};

export const SUPPORTED_PROTOCOL_ERAS: readonly McpProtocolEra[] = [
  PROTOCOL_ERAS.LEGACY,
  PROTOCOL_ERAS.AUTO,
  PROTOCOL_ERAS.MODERN,
];

// Whether a connection negotiated the modern era
export const isModernConnection = (response?: Pick<McpResponse, 'protocolEra'> | null) =>
  response?.protocolEra === PROTOCOL_ERAS.MODERN;

export const getEffectiveProtocolEra = (protocolEra?: McpProtocolEra): McpProtocolEra =>
  protocolEra && SUPPORTED_PROTOCOL_ERAS.includes(protocolEra) ? protocolEra : DEFAULT_PROTOCOL_ERA;

// Convert a protocol era to the corresponding version negotiation options
export const eraToVersionNegotiation = (protocolEra: McpProtocolEra): VersionNegotiationOptions => {
  switch (protocolEra) {
    case PROTOCOL_ERAS.AUTO: {
      return { mode: 'auto' };
    }
    case PROTOCOL_ERAS.MODERN: {
      return { mode: { pin: MODERN_PROTOCOL_VERSION } };
    }
    default: {
      return { mode: 'legacy' };
    }
  }
};
