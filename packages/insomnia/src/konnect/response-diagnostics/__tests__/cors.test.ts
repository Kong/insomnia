import { describe, expect, it } from 'vitest';

import { formatCorsObservation, readCorsObservation } from '../cors';

const headers = (...entries: [string, string][]) => entries.map(([name, value]) => ({ name, value }));

describe('readCorsObservation and formatCorsObservation', () => {
  it('formats origin and credentials from a regular CORS response', () => {
    const observation = readCorsObservation(
      headers(
        ['Access-Control-Allow-Origin', 'https://app.example.com'],
        ['Access-Control-Allow-Credentials', 'true'],
        ['Vary', 'Origin'],
      ),
    );

    expect(observation).toEqual({
      allowOrigin: 'https://app.example.com',
      allowCredentials: true,
      allowMethods: [],
      allowHeaders: [],
      exposeHeaders: [],
      maxAgeSeconds: null,
      allowPrivateNetwork: false,
      varyOrigin: true,
      headersUsed: ['Access-Control-Allow-Origin', 'Access-Control-Allow-Credentials', 'Vary'],
    });
    expect(formatCorsObservation(observation!)).toBe('Allows: https://app.example.com, credentials');
  });

  it('includes preflight and exposed headers when present', () => {
    const observation = readCorsObservation(
      headers(
        ['Access-Control-Allow-Origin', '*'],
        ['Access-Control-Allow-Methods', 'GET, POST, OPTIONS'],
        ['Access-Control-Allow-Headers', 'Authorization, Content-Type'],
        ['Access-Control-Expose-Headers', 'X-Request-Id'],
        ['Access-Control-Max-Age', '3600'],
        ['Access-Control-Allow-Private-Network', 'true'],
      ),
    );

    expect(formatCorsObservation(observation!)).toBe(
      'Allows: *, methods: GET, POST, OPTIONS, headers: Authorization, Content-Type, expose: X-Request-Id, max age: 3600s, private network',
    );
  });

  it('reports an origin mismatch when Vary: Origin is present without Access-Control-Allow-Origin', () => {
    const observation = readCorsObservation(headers(['Vary', 'Accept-Encoding'], ['Vary', 'Origin']));

    expect(observation?.allowOrigin).toBeNull();
    expect(observation?.varyOrigin).toBe(true);
    expect(observation?.headersUsed).toEqual(['Vary']);
    expect(formatCorsObservation(observation!)).toBe(
      'Origin not matched (no Access-Control-Allow-Origin returned)',
    );
  });

  it('preserves exposed headers alongside an origin mismatch notice', () => {
    const observation = readCorsObservation(
      headers(['Vary', 'Origin'], ['Access-Control-Expose-Headers', 'X-Request-Id']),
    );

    expect(formatCorsObservation(observation!)).toBe(
      'Origin not matched (no Access-Control-Allow-Origin returned); also returned: expose: X-Request-Id',
    );
  });

  it('does not claim a rejected origin without the Vary: Origin signature', () => {
    const observation = readCorsObservation(headers(['Access-Control-Expose-Headers', 'X-Request-Id']));

    expect(formatCorsObservation(observation!)).toBe(
      'No Access-Control-Allow-Origin returned; also returned: expose: X-Request-Id',
    );
  });

  it('returns null when no CORS or Vary: Origin headers exist', () => {
    expect(readCorsObservation(headers(['Vary', 'Accept-Encoding'], ['Content-Type', 'application/json']))).toBeNull();
  });
});
