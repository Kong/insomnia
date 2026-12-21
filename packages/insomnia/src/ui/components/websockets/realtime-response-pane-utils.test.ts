import { describe, expect, it } from 'vitest';

import { readWebSocketErrorMessage } from './realtime-response-pane-utils';

const entry = (name: 'DataOut' | 'HeaderIn', value: string) => ({ name, value, timestamp: 0 });

describe('readWebSocketErrorMessage', () => {
  it('reassembles the rejected upgrade body from DataOut entries', () => {
    const body = JSON.stringify({ message: 'You cannot consume this service' });
    const timeline = [entry('HeaderIn', 'HTTP/1.1 403 Forbidden'), entry('DataOut', body.slice(0, 12)), entry('DataOut', body.slice(12))];
    expect(readWebSocketErrorMessage(timeline, 403)).toBe(body);
  });

  it('returns null unless the upgrade failed with 401 or 403', () => {
    expect(readWebSocketErrorMessage([entry('DataOut', '{"message":"Unauthorized"}')], 101)).toBeNull();
    expect(readWebSocketErrorMessage([entry('DataOut', '{"message":"Unauthorized"}')], 429)).toBeNull();
  });

  it('returns null when the body exceeds the inspection limit', () => {
    const oversized = 'x'.repeat(64 * 1024 + 1);
    expect(readWebSocketErrorMessage([entry('DataOut', oversized)], 401)).toBeNull();
  });

  it('returns null when no body was recorded', () => {
    expect(readWebSocketErrorMessage([entry('HeaderIn', 'HTTP/1.1 403 Forbidden')], 403)).toBeNull();
  });
});
