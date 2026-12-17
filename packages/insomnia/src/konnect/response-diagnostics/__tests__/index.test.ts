import { describe, expect, it } from 'vitest';

import { readResponsePluginEntries } from '../index';

const headers = (...entries: [string, string][]) => entries.map(([name, value]) => ({ name, value }));

describe('readResponsePluginEntries', () => {
  it('returns both Rate Limiting and CORS entries when both header sets are present', () => {
    const entries = readResponsePluginEntries(
      headers(
        ['X-RateLimit-Limit-Minute', '20'],
        ['X-RateLimit-Remaining-Minute', '0'],
        ['Retry-After', '30'],
        ['Access-Control-Allow-Origin', 'https://app.example.com'],
        ['Access-Control-Allow-Credentials', 'true'],
      ),
      429,
    );

    expect(entries).toEqual([
      {
        id: 'rate-limiting',
        title: 'Rate Limiting',
        detail: '0 of 20 left this minute',
        warning: 'Quota exhausted, retry after 30s.',
        source: 'headers',
        headersUsed: ['X-RateLimit-Limit-Minute', 'X-RateLimit-Remaining-Minute', 'Retry-After'],
        supportedPlugins: ['rate-limiting', 'rate-limiting-advanced'],
      },
      {
        id: 'cors',
        title: 'CORS',
        detail: 'Allows: https://app.example.com, credentials',
        source: 'headers',
        headersUsed: ['Access-Control-Allow-Origin', 'Access-Control-Allow-Credentials'],
        supportedPlugins: ['cors'],
      },
    ]);
  });

  it('includes an ACL entry when a 403 response carries the Kong ACL rejection message', () => {
    const entries = readResponsePluginEntries(
      headers(['Content-Type', 'application/json']),
      403,
      JSON.stringify({ message: 'You cannot consume this service' }),
    );

    expect(entries).toEqual([
      {
        id: 'acl',
        title: 'ACL',
        detail: 'Access restricted: You cannot consume this service (HTTP 403)',
        source: 'status-and-body',
        headersUsed: ['HTTP 403 status', 'Response body ("You cannot consume this service")'],
        supportedPlugins: ['acl'],
      },
    ]);
  });

  it('returns an empty list when no supported plugin headers exist', () => {
    expect(readResponsePluginEntries(headers(['Content-Type', 'application/json']), 200)).toEqual([]);
  });

  it('only reads the plugins allowed for the request protocol', () => {
    const entries = readResponsePluginEntries(
      headers(
        ['X-RateLimit-Limit-Minute', '20'],
        ['X-RateLimit-Remaining-Minute', '0'],
        ['Access-Control-Allow-Origin', 'https://app.example.com'],
      ),
      403,
      JSON.stringify({ message: 'You cannot consume this service' }),
      ['acl'],
    );

    expect(entries.map(entry => entry.id)).toEqual(['acl']);
  });
});
