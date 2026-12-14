import { describe, expect, it } from 'vitest';

import { formatRateLimitObservation, readRateLimitObservation } from '../response-diagnostics';

const headers = (...entries: [string, string][]) => entries.map(([name, value]) => ({ name, value }));

describe('readRateLimitObservation', () => {
  it('reads the suffixed window headers from the response', () => {
    const observation = readRateLimitObservation(
      headers(
        ['X-RateLimit-Limit-Minute', '20'],
        ['X-RateLimit-Remaining-Minute', '16'],
        ['X-RateLimit-Limit-Hour', '300'],
        ['x-ratelimit-remaining-hour', '295'],
      ),
    );

    expect(observation?.windows).toEqual([
      { unit: 'minute', limit: 20, remaining: 16 },
      { unit: 'hour', limit: 300, remaining: 295 },
    ]);
  });

  it('ignores inherited object keys in the window suffix', () => {
    const observation = readRateLimitObservation(
      headers(
        ['X-RateLimit-Limit-Constructor', '20'],
        ['X-RateLimit-Limit-Hour', '300'],
        ['X-RateLimit-Remaining-Hour', '295'],
      ),
    );

    expect(observation?.windows).toEqual([{ unit: 'hour', limit: 300, remaining: 295 }]);
    expect(observation?.headersUsed).toEqual(['X-RateLimit-Limit-Hour', 'X-RateLimit-Remaining-Hour']);
  });

  it('reads custom numeric window sizes from rate-limiting-advanced and orders windows by duration', () => {
    const observation = readRateLimitObservation(
      headers(
        ['X-RateLimit-Limit-hour', '10'],
        ['X-RateLimit-Remaining-hour', '3'],
        ['X-RateLimit-Limit-minute', '5'],
        ['X-RateLimit-Remaining-minute', '4'],
        ['Retry-After', '46'],
        ['RateLimit-Reset', '46'],
        ['RateLimit-Remaining', '0'],
        ['RateLimit-Limit', '1'],
        ['X-RateLimit-Limit-10', '1'],
        ['X-RateLimit-Remaining-10', '0'],
      ),
    );

    expect(observation).toEqual({
      windows: [
        { unit: '10s', limit: 1, remaining: 0 },
        { unit: 'minute', limit: 5, remaining: 4 },
        { unit: 'hour', limit: 10, remaining: 3 },
      ],
      resetSeconds: 46,
      retryAfterSeconds: 46,
      headersUsed: [
        'X-RateLimit-Limit-10',
        'X-RateLimit-Remaining-10',
        'X-RateLimit-Limit-Minute',
        'X-RateLimit-Remaining-Minute',
        'X-RateLimit-Limit-Hour',
        'X-RateLimit-Remaining-Hour',
        'RateLimit-Reset',
        'Retry-After',
      ],
    });
    expect(formatRateLimitObservation(observation!)).toBe(
      '0 of 1 left in 10s, 4 of 5 left this minute, 3 of 10 left this hour, reset 46s after this response',
    );
  });

  it('keeps a window that only reports a remaining count', () => {
    const observation = readRateLimitObservation(headers(['X-RateLimit-Remaining-Minute', '4']));

    expect(observation?.windows).toEqual([{ unit: 'minute', limit: null, remaining: 4 }]);
  });

  it('keeps a window that only reports a limit', () => {
    const observation = readRateLimitObservation(headers(['X-RateLimit-Limit-Minute', '20']));

    expect(observation?.windows).toEqual([{ unit: 'minute', limit: 20, remaining: null }]);
  });

  it('falls back to the un-windowed draft headers', () => {
    const observation = readRateLimitObservation(
      headers(['RateLimit-Limit', '20'], ['RateLimit-Remaining', '7'], ['RateLimit-Reset', '42']),
    );

    expect(observation).toEqual({
      windows: [{ unit: null, limit: 20, remaining: 7 }],
      resetSeconds: 42,
      retryAfterSeconds: null,
      headersUsed: ['RateLimit-Limit', 'RateLimit-Remaining', 'RateLimit-Reset'],
    });
  });

  it('records which headers the observation came from', () => {
    const observation = readRateLimitObservation(
      headers(['X-RateLimit-Limit-Minute', '20'], ['X-RateLimit-Remaining-Minute', '16'], ['Retry-After', '30']),
    );

    expect(observation?.headersUsed).toEqual([
      'X-RateLimit-Limit-Minute',
      'X-RateLimit-Remaining-Minute',
      'Retry-After',
    ]);
  });

  it('reads Retry-After from an exhausted response', () => {
    const observation = readRateLimitObservation(
      headers(['X-RateLimit-Remaining-Minute', '0'], ['Retry-After', '30']),
    );

    expect(observation?.retryAfterSeconds).toBe(30);
  });

  it('keeps a throttled response that only carries Retry-After', () => {
    const observation = readRateLimitObservation(headers(['Retry-After', '30']));

    expect(observation).toEqual({
      windows: [],
      resetSeconds: null,
      retryAfterSeconds: 30,
      headersUsed: ['Retry-After'],
    });
  });

  it('reports nothing when the response carries no rate limit headers', () => {
    expect(readRateLimitObservation(headers(['Content-Type', 'application/json']))).toBeNull();
  });
});

describe('formatRateLimitObservation', () => {
  it('renders remaining of limit per window', () => {
    const observation = readRateLimitObservation(
      headers(
        ['X-RateLimit-Limit-Minute', '20'],
        ['X-RateLimit-Remaining-Minute', '16'],
        ['X-RateLimit-Limit-Hour', '300'],
        ['X-RateLimit-Remaining-Hour', '295'],
      ),
    );

    expect(formatRateLimitObservation(observation!)).toBe('16 of 20 left this minute, 295 of 300 left this hour');
  });

  it('omits the window name for the draft headers and appends the reset', () => {
    const observation = readRateLimitObservation(
      headers(['RateLimit-Limit', '20'], ['RateLimit-Remaining', '7'], ['RateLimit-Reset', '42']),
    );

    expect(formatRateLimitObservation(observation!)).toBe('7 of 20 left, reset 42s after this response');
  });

  it('renders a limit without a remaining count as allowed', () => {
    const observation = readRateLimitObservation(headers(['X-RateLimit-Limit-Minute', '20']));

    expect(formatRateLimitObservation(observation!)).toBe('20 allowed this minute');
  });
});
