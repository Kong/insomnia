import { describe, expect, it } from 'vitest';

import { readGrpcAclObservation, readGrpcResponsePluginEntries } from '../grpc';

const headers = (...entries: [string, string][]) => entries.map(([name, value]) => ({ name, value }));

describe('readGrpcResponsePluginEntries', () => {
  it('reports rate limiting from the initial metadata of a successful call', () => {
    const entries = readGrpcResponsePluginEntries(
      0,
      '',
      headers(['X-RateLimit-Limit-Minute', '20'], ['X-RateLimit-Remaining-Minute', '16']),
    );

    expect(entries).toEqual([
      {
        id: 'rate-limiting',
        title: 'Rate Limiting',
        detail: '16 of 20 left this minute',
        warning: undefined,
        source: 'headers',
        headersUsed: ['X-RateLimit-Limit-Minute', 'X-RateLimit-Remaining-Minute'],
        supportedPlugins: ['rate-limiting', 'rate-limiting-advanced'],
      },
    ]);
  });

  it('marks an exhausted quota from a RESOURCE_EXHAUSTED status', () => {
    const entries = readGrpcResponsePluginEntries(
      8,
      'ResourceExhausted',
      headers(['X-RateLimit-Limit-Minute', '20'], ['X-RateLimit-Remaining-Minute', '0'], ['Retry-After', '30']),
    );

    expect(entries[0]).toMatchObject({
      id: 'rate-limiting',
      detail: '0 of 20 left this minute',
      warning: 'Quota exhausted, retry after 30s.',
    });
  });

  it('reports CORS from the initial metadata and keeps pane order', () => {
    const entries = readGrpcResponsePluginEntries(
      7,
      'PermissionDenied',
      headers(
        ['X-RateLimit-Limit-Minute', '20'],
        ['X-RateLimit-Remaining-Minute', '16'],
        ['Access-Control-Allow-Origin', 'https://app.example.com'],
        ['Access-Control-Allow-Credentials', 'true'],
      ),
    );

    expect(entries.map(entry => entry.id)).toEqual(['rate-limiting', 'cors', 'acl']);
    expect(entries[1]).toMatchObject({
      title: 'CORS',
      detail: 'Allows: https://app.example.com, credentials',
      source: 'headers',
    });
  });

  it('reports the PERMISSION_DENIED rejection as an access restriction with candidates', () => {
    const entries = readGrpcResponsePluginEntries(
      7,
      'PermissionDenied',
      headers(['X-RateLimit-Limit-Minute', '20'], ['X-RateLimit-Remaining-Minute', '16']),
    );

    expect(entries).toEqual([
      {
        id: 'rate-limiting',
        title: 'Rate Limiting',
        detail: '16 of 20 left this minute',
        warning: undefined,
        source: 'headers',
        headersUsed: ['X-RateLimit-Limit-Minute', 'X-RateLimit-Remaining-Minute'],
        supportedPlugins: ['rate-limiting', 'rate-limiting-advanced'],
      },
      {
        id: 'acl',
        title: 'Access restriction',
        detail:
          'Access restricted: PermissionDenied (gRPC status 7) — acl, another plugin, or the upstream service may have produced it',
        source: 'status-and-trailers',
        headersUsed: ['gRPC status 7 (PERMISSION_DENIED)', 'gRPC message ("PermissionDenied")'],
        supportedPlugins: ['acl', 'other access plugins'],
      },
    ]);
  });

  it('reports an UNAUTHENTICATED rejection without WWW-Authenticate as an access restriction', () => {
    const entries = readGrpcResponsePluginEntries(16, 'Unauthenticated');

    expect(entries).toEqual([
      {
        id: 'acl',
        title: 'Access restriction',
        detail:
          'Access restricted: Unauthenticated (gRPC status 16, no WWW-Authenticate) — acl, another plugin, or the upstream service may have produced it',
        source: 'status-and-trailers',
        headersUsed: [
          'gRPC status 16 (UNAUTHENTICATED, no WWW-Authenticate header)',
          'gRPC message ("Unauthenticated")',
        ],
        supportedPlugins: ['acl', 'other access plugins'],
      },
    ]);
  });
});

describe('readGrpcAclObservation legacy messages', () => {
  it('still accepts the HTTP messages used by custom gateways and keeps the ACL claim', () => {
    expect(readGrpcAclObservation(7, 'You cannot consume this service')).toMatchObject({
      code: 7,
      message: 'You cannot consume this service',
      genericMessage: false,
    });
    expect(readGrpcAclObservation(16, 'Unauthorized')).toMatchObject({
      code: 16,
      message: 'Unauthorized',
      genericMessage: false,
    });
  });

  it('keeps the message Kong actually sent, marked as generic', () => {
    expect(readGrpcAclObservation(7, 'PermissionDenied')).toMatchObject({
      message: 'PermissionDenied',
      genericMessage: true,
    });
    expect(readGrpcAclObservation(16, 'Unauthenticated')).toMatchObject({
      message: 'Unauthenticated',
      genericMessage: true,
    });
  });

  it('ignores UNAUTHENTICATED responses with WWW-Authenticate for the canonical message too', () => {
    expect(
      readGrpcAclObservation(16, 'Unauthenticated', headers(['WWW-Authenticate', 'Key realm="kong"'])),
    ).toBeNull();
  });
});

describe('readGrpcAclObservation', () => {
  it('ignores UNAUTHENTICATED responses from authentication plugins', () => {
    expect(
      readGrpcAclObservation(16, 'Unauthorized', headers(['WWW-Authenticate', 'Key realm="kong"'])),
    ).toBeNull();
  });

  it('ignores a PERMISSION_DENIED returned by the upstream gRPC service', () => {
    expect(readGrpcAclObservation(7, 'permission denied by policy')).toBeNull();
  });

  it('ignores non-ACL statuses and missing details', () => {
    expect(readGrpcAclObservation(7)).toBeNull();
    expect(readGrpcAclObservation(0, 'OK')).toBeNull();
    expect(readGrpcAclObservation(13, 'You cannot consume this service')).toBeNull();
  });
});
