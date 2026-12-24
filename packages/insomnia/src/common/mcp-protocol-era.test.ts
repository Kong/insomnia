import { describe, expect, it } from 'vitest';

import { eraToVersionNegotiation, getEffectiveProtocolEra, MODERN_PROTOCOL_VERSION } from './mcp-protocol-era';

describe('getEffectiveProtocolEra', () => {
  it('uses legacy when no era is set', () => {
    expect(getEffectiveProtocolEra()).toBe('legacy');
  });

  it('keeps a supported era', () => {
    expect(getEffectiveProtocolEra('legacy')).toBe('legacy');
  });

  it('falls back to legacy for an era that is not supported yet', () => {
    expect(getEffectiveProtocolEra('auto')).toBe('legacy');
    expect(getEffectiveProtocolEra('modern')).toBe('legacy');
  });
});

describe('eraToVersionNegotiation', () => {
  it('maps each era to the SDK negotiation mode', () => {
    expect(eraToVersionNegotiation('legacy')).toEqual({ mode: 'legacy' });
    expect(eraToVersionNegotiation('auto')).toEqual({ mode: 'auto' });
    expect(eraToVersionNegotiation('modern')).toEqual({ mode: { pin: MODERN_PROTOCOL_VERSION } });
  });
});
