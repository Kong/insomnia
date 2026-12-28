import type { McpProtocolEra } from 'insomnia-data';
import { describe, expect, it } from 'vitest';

import {
  eraToVersionNegotiation,
  getEffectiveProtocolEra,
  isModernConnection,
  MODERN_PROTOCOL_VERSION,
} from './mcp-protocol-era';

describe('getEffectiveProtocolEra', () => {
  it('uses legacy when no era is set', () => {
    expect(getEffectiveProtocolEra()).toBe('legacy');
  });

  it('keeps a supported era', () => {
    expect(getEffectiveProtocolEra('legacy')).toBe('legacy');
    expect(getEffectiveProtocolEra('auto')).toBe('auto');
    expect(getEffectiveProtocolEra('modern')).toBe('modern');
  });

  it('falls back to legacy for an era it does not know', () => {
    expect(getEffectiveProtocolEra(String('future') as McpProtocolEra)).toBe('legacy');
  });
});

describe('isModernConnection', () => {
  it('is true only for a response that negotiated the modern era', () => {
    expect(isModernConnection({ protocolEra: 'modern' })).toBe(true);
    expect(isModernConnection({ protocolEra: 'legacy' })).toBe(false);
    // responses recorded before the era was stored were all legacy
    expect(isModernConnection({})).toBe(false);
    expect(isModernConnection()).toBe(false);
  });
});

describe('eraToVersionNegotiation', () => {
  it('maps each era to the SDK negotiation mode', () => {
    expect(eraToVersionNegotiation('legacy')).toEqual({ mode: 'legacy' });
    expect(eraToVersionNegotiation('auto')).toEqual({ mode: 'auto' });
    expect(eraToVersionNegotiation('modern')).toEqual({ mode: { pin: MODERN_PROTOCOL_VERSION } });
  });
});
