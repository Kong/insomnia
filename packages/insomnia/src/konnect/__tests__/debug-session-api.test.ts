import { afterEach, describe, expect, it, vi } from 'vitest';

import type { KonnectCredential } from '../auth';
import {
  createDebugSession,
  type DebugSessionApiContext,
  getDebugTrace,
  listDebugSessions,
  listDebugTraces,
  listNodeIds,
  stopDebugSession,
} from '../debug-session-api';

const oauth = (token: string): KonnectCredential => ({ token, source: 'oauth', expiresAt: null });
const pat = (token: string): KonnectCredential => ({ token, source: 'pat', expiresAt: null });

const ctx: DebugSessionApiContext = {
  getAccessToken: async () => pat('kpat_secret'),
  region: 'us',
  controlPlaneId: 'cp-1',
};

const json = (body: unknown, status = 200, headers: Record<string, string> = {}) =>
  new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json', ...headers } });

const mockFetch = (response: Response) => {
  const impl = vi.fn().mockImplementation(async () => response.clone());
  vi.stubGlobal('fetch', impl);
  return impl;
};

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('debug-api', () => {
  it('sends the PAT as a bearer token to the regional origin', async () => {
    const impl = mockFetch(json({ data: [] }));
    await listDebugSessions(ctx);
    const [url, init] = impl.mock.calls[0];
    expect(url).toMatch(/^https:\/\/us\..+\/v1\/control-planes\/cp-1\/o11y\/debug-sessions/);
    expect(init.headers.Authorization).toBe('Bearer kpat_secret');
    expect(init.headers['X-Session-Id']).toBeUndefined();
  });

  it('resolves the access token on every request', async () => {
    const impl = mockFetch(json({ data: [] }));
    const tokens = ['token-1', 'token-2'];
    const rotatingCtx: DebugSessionApiContext = { ...ctx, getAccessToken: async () => oauth(tokens.shift()!) };
    await listDebugSessions(rotatingCtx);
    await listDebugSessions(rotatingCtx);
    expect(impl.mock.calls.map(([, init]) => init.headers.Authorization)).toEqual(['Bearer token-1', 'Bearer token-2']);
  });

  it('retries once with a fresh token after a 401', async () => {
    const impl = vi
      .fn()
      .mockResolvedValueOnce(json({ title: 'expired' }, 401))
      .mockResolvedValueOnce(json({ data: [] }));
    vi.stubGlobal('fetch', impl);
    const tokens = ['stale', 'fresh'];
    const rotatingCtx: DebugSessionApiContext = { ...ctx, getAccessToken: async () => oauth(tokens.shift()!) };
    await expect(listDebugSessions(rotatingCtx)).resolves.toEqual([]);
    expect(impl.mock.calls.map(([, init]) => init.headers.Authorization)).toEqual(['Bearer stale', 'Bearer fresh']);
  });

  it('reports unauthorized without calling the API when there is no token', async () => {
    const impl = mockFetch(json({ data: [] }));
    await expect(listDebugSessions({ ...ctx, getAccessToken: async () => null })).rejects.toMatchObject({
      kind: 'unauthorized',
    });
    expect(impl).not.toHaveBeenCalled();
  });

  it('creates a session with duration, targets and trace capture', async () => {
    const impl = mockFetch(json({ id: 's1', duration_secs: 30, started_at: '2026-01-01T00:00:00Z', targets: ['n1'] }));
    const session = await createDebugSession(ctx, 30, ['n1']);
    const [url, init] = impl.mock.calls[0];
    expect(init.method).toBe('POST');
    expect(url).toContain('/v1/control-planes/cp-1/o11y/debug-sessions');
    expect(JSON.parse(init.body)).toMatchObject({ duration_secs: 30, targets: ['n1'], capture_traces: true });
    expect(session).toMatchObject({ id: 's1', durationSecs: 30, stoppedAt: null, timedOut: false });
  });

  it('posts to the stop endpoint', async () => {
    const impl = mockFetch(json({}));
    await stopDebugSession(ctx, 's1');
    const [url, init] = impl.mock.calls[0];
    expect(url).toContain('/debug-sessions/s1/stop');
    expect(init.method).toBe('POST');
  });

  it('requests span-scoped fields and reads the unprefixed attributes from the response', async () => {
    mockFetch(
      json({
        traces: [
          {
            trace_id: 't1',
            root_trace_name: 'kong',
            start_time_unix_nano: '10',
            duration_ms: 5,
            span_sets: [
              { spans: [{ attributes: { 'url.full': 'http://x/airports', 'http.request.method': 'GET' } }] },
              { spans: [{ attributes: { 'http.response.status_code': 200, 'http.route': '/airports' } }] },
            ],
          },
        ],
      }),
    );
    const [trace] = await listDebugTraces(ctx, 's1');
    expect(trace).toMatchObject({
      traceId: 't1',
      method: 'GET',
      url: 'http://x/airports',
      route: '/airports',
      statusCode: 200,
    });
  });

  it('flattens trace detail spans', async () => {
    mockFetch(
      json({
        resource_spans: [
          {
            scope_spans: [
              { spans: [{ span_id: 'a', name: 'kong', start_time_unix_nano: '1', end_time_unix_nano: '2' }] },
              { spans: [{ span_id: 'b', parent_span_id: 'a', name: 'rewrite', start_time_unix_nano: '1' }] },
            ],
          },
        ],
      }),
    );
    const detail = await getDebugTrace(ctx, 's1', 't1');
    expect(detail.spans.map(s => [s.spanId, s.parentSpanId])).toEqual([
      ['a', null],
      ['b', 'a'],
    ]);
  });

  it('reads node ids from either items or data', async () => {
    mockFetch(json({ items: [{ id: 'n1' }, { id: 'n2' }] }));
    expect(await listNodeIds(ctx)).toEqual(['n1', 'n2']);
  });

  it.each([
    [401, 'unauthorized'],
    [403, 'forbidden'],
    [404, 'not_found'],
    [500, 'unknown'],
  ])('maps HTTP %s to %s', async (status, kind) => {
    mockFetch(json({ title: 'x' }, status));
    await expect(listDebugSessions(ctx)).rejects.toMatchObject({ kind });
  });

  it('maps 429 to rate_limited and keeps Retry-After', async () => {
    mockFetch(json({}, 429, { 'Retry-After': '7' }));
    await expect(listDebugSessions(ctx)).rejects.toMatchObject({ kind: 'rate_limited', retryAfterMs: 7000 });
  });

  it('maps thrown fetch errors to network', async () => {
    vi.stubGlobal('fetch', vi.fn().mockRejectedValue(new TypeError('Failed to fetch')));
    await expect(listDebugSessions(ctx)).rejects.toMatchObject({ kind: 'network' });
  });

  it('passes the rejected token to the provider and does not resend an unchanged one', async () => {
    const impl = mockFetch(json({ title: 'expired' }, 401));
    const getAccessToken = vi.fn().mockResolvedValue(oauth('same'));

    await expect(listDebugSessions({ ...ctx, getAccessToken })).rejects.toMatchObject({ kind: 'unauthorized' });

    expect(getAccessToken.mock.calls).toEqual([[undefined], ['same']]);
    expect(impl).toHaveBeenCalledTimes(1);
  });

  it('does not ask for a replacement when a PAT gets a 401', async () => {
    const impl = mockFetch(json({ title: 'expired' }, 401));
    const getAccessToken = vi.fn().mockResolvedValue(pat('kpat_secret'));

    await expect(listDebugSessions({ ...ctx, getAccessToken })).rejects.toMatchObject({ kind: 'unauthorized' });

    expect(getAccessToken.mock.calls).toEqual([[undefined]]);
    expect(impl).toHaveBeenCalledTimes(1);
  });

  it('keeps the full error body so the pane can parse it', async () => {
    mockFetch(json({ title: 'Forbidden', detail: 'no access' }, 403));
    await expect(listDebugSessions(ctx)).rejects.toMatchObject({
      kind: 'forbidden',
      responseText: JSON.stringify({ title: 'Forbidden', detail: 'no access' }),
    });
  });

  it('maps a failing token provider to network instead of calling the API', async () => {
    const impl = mockFetch(json({ data: [] }));
    const getAccessToken = vi.fn().mockRejectedValue(new Error('Failed to refresh the Kong API Gateway token'));

    await expect(listDebugSessions({ ...ctx, getAccessToken })).rejects.toMatchObject({ kind: 'network' });
    expect(impl).not.toHaveBeenCalled();
  });

  it('hands a 429 to the caller without backing off', async () => {
    const impl = mockFetch(json({}, 429, { 'Retry-After': '30' }));
    await expect(listDebugSessions(ctx)).rejects.toMatchObject({ kind: 'rate_limited' });
    expect(impl).toHaveBeenCalledTimes(1);
  });

  it('sends a JSON content type with POST bodies only', async () => {
    const impl = mockFetch(json({ id: 's1' }));
    await createDebugSession(ctx, 30, ['n1']);
    await stopDebugSession(ctx, 's1');
    expect(impl.mock.calls[0][1].headers['Content-Type']).toBe('application/json');
    expect(impl.mock.calls[1][1].headers['Content-Type']).toBeUndefined();
  });
});
