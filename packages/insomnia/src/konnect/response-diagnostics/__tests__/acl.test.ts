import { describe, expect, it } from 'vitest';

import {
  ACL_RESTRICTED_MESSAGE,
  ACL_UNAUTHORIZED_MESSAGE,
  formatAclObservation,
  MAX_ACL_ERROR_BODY_BYTES,
  readAclObservation,
} from '../acl';

const headers = (...entries: [string, string][]) => entries.map(([name, value]) => ({ name, value }));

describe('readAclObservation and formatAclObservation', () => {
  it('detects an ACL 403 JSON error response from Kong', () => {
    const observation = readAclObservation(
      403,
      JSON.stringify({ message: 'You cannot consume this service' }),
    );

    expect(observation).toEqual({
      statusCode: 403,
      message: ACL_RESTRICTED_MESSAGE,
      headersUsed: ['HTTP 403 status', 'Response body ("You cannot consume this service")'],
    });
    expect(formatAclObservation(observation!)).toBe(
      'Access restricted: You cannot consume this service (HTTP 403)',
    );
  });

  it('detects an ACL 401 JSON error response when no WWW-Authenticate header is present', () => {
    const observation = readAclObservation(
      401,
      JSON.stringify({
        message: 'Unauthorized',
        request_id: 'ae83bb002ec93b0afdedaa1f17ecb856',
      }),
      headers(['Content-Type', 'application/json; charset=utf-8']),
    );

    expect(observation).toEqual({
      statusCode: 401,
      message: ACL_UNAUTHORIZED_MESSAGE,
      headersUsed: [
        'HTTP 401 status (no WWW-Authenticate header)',
        'Response body ("Unauthorized")',
      ],
    });
    expect(formatAclObservation(observation!)).toBe(
      'Access restricted: Unauthorized — ACL requires an authenticated consumer (HTTP 401)',
    );
  });

  it('ignores 401 responses emitted by authentication plugins that carry WWW-Authenticate', () => {
    expect(
      readAclObservation(
        401,
        JSON.stringify({ message: 'Unauthorized' }),
        headers(['WWW-Authenticate', 'Key realm="kong"']),
      ),
    ).toBeNull();
  });

  it('detects an ACL 403 plain-text or XML error response negotiated via Accept', () => {
    const observation = readAclObservation(
      403,
      '<error><message>You cannot consume this service</message></error>',
    );

    expect(observation?.message).toBe(ACL_RESTRICTED_MESSAGE);
  });

  it('ignores 403 responses from other plugins or upstream services', () => {
    expect(
      readAclObservation(403, JSON.stringify({ message: 'IP address not allowed: 127.0.0.1' })),
    ).toBeNull();
    expect(
      readAclObservation(
        403,
        JSON.stringify({ error: 'Forbidden', detail: 'You cannot consume this service' }),
      ),
    ).toBeNull();
  });

  it('ignores non-401/403 responses even if the body contains the ACL message', () => {
    expect(
      readAclObservation(200, JSON.stringify({ message: 'You cannot consume this service' })),
    ).toBeNull();
  });

  it('ignores responses whose body exceeds MAX_ACL_ERROR_BODY_BYTES', () => {
    const oversized = `${ACL_RESTRICTED_MESSAGE}${' '.repeat(MAX_ACL_ERROR_BODY_BYTES)}`;
    expect(readAclObservation(403, oversized)).toBeNull();
  });
});
