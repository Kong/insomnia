import { afterEach, describe, expect, it, vi } from 'vitest';

import { insomniaFetch, setFetchImplementation } from '../insomnia-fetch';

const jsonResponse = (body: unknown) =>
  new Response(JSON.stringify(body), { status: 200, headers: { 'content-type': 'application/json' } });

afterEach(() => {
  setFetchImplementation((input, init) => globalThis.fetch(input, init));
  vi.unstubAllEnvs();
});

describe('insomniaFetch', () => {
  it('uses the injected fetch implementation', async () => {
    const impl = vi.fn().mockResolvedValue(jsonResponse({ ok: true }));
    setFetchImplementation(impl);

    const result = await insomniaFetch<{ ok: boolean }>({
      method: 'GET',
      path: '/v1/test',
      sessionId: 'ses_123',
      origin: 'https://api.test',
    });

    expect(result).toEqual({ ok: true });
    expect(impl).toHaveBeenCalledTimes(1);
    const [url, init] = impl.mock.calls[0];
    expect(url).toBe('https://api.test/v1/test');
    expect(init.headers['X-Session-Id']).toBe('ses_123');
  });

  it('JSON-encodes plain data and sets the JSON content type', async () => {
    const impl = vi.fn().mockResolvedValue(jsonResponse({}));
    setFetchImplementation(impl);

    await insomniaFetch({
      method: 'POST',
      path: '/v1/test',
      sessionId: null,
      origin: 'https://api.test',
      data: { a: 1 },
    });

    const [, init] = impl.mock.calls[0];
    expect(init.body).toBe('{"a":1}');
    expect(init.headers['Content-Type']).toBe('application/json');
  });

  it('sends raw bodies untouched and does not force the JSON content type', async () => {
    const impl = vi.fn().mockResolvedValue(jsonResponse({}));
    setFetchImplementation(impl);
    const data = new URLSearchParams({ grant_type: 'refresh_token' });

    await insomniaFetch({ method: 'POST', path: '/token', sessionId: null, origin: 'https://auth.test', data });

    const [, init] = impl.mock.calls[0];
    expect(init.body).toBe(data);
    expect(init.headers).not.toHaveProperty('Content-Type');
  });

  it.each([
    ['FormData', () => new FormData()],
    ['Blob', () => new Blob(['hello'])],
    ['ArrayBuffer', () => new ArrayBuffer(8)],
  ])('treats %s as a raw body', async (_name, create) => {
    const impl = vi.fn().mockResolvedValue(jsonResponse({}));
    setFetchImplementation(impl);
    const data = create();

    await insomniaFetch({ method: 'POST', path: '/upload', sessionId: null, origin: 'https://api.test', data });

    const [, init] = impl.mock.calls[0];
    expect(init.body).toBe(data);
    expect(init.headers).not.toHaveProperty('Content-Type');
  });

  it('keeps the caller-provided content type for a raw body', async () => {
    const impl = vi.fn().mockResolvedValue(jsonResponse({}));
    setFetchImplementation(impl);
    const data = new URLSearchParams({ a: '1' });

    await insomniaFetch({
      method: 'POST',
      path: '/token',
      sessionId: null,
      origin: 'https://auth.test',
      data,
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    });

    const [, init] = impl.mock.calls[0];
    expect(init.body).toBe(data);
    expect(init.headers['Content-Type']).toBe('application/x-www-form-urlencoded');
  });

  it('does not send a body or content type when there is no data', async () => {
    const impl = vi.fn().mockResolvedValue(jsonResponse({}));
    setFetchImplementation(impl);

    await insomniaFetch({ method: 'GET', path: '/v1/test', sessionId: null, origin: 'https://api.test' });

    const [, init] = impl.mock.calls[0];
    expect(init).not.toHaveProperty('body');
    expect(init.headers).not.toHaveProperty('Content-Type');
  });

  it('keeps a caller-provided content type', async () => {
    const impl = vi.fn().mockResolvedValue(jsonResponse({}));
    setFetchImplementation(impl);

    await insomniaFetch({
      method: 'POST',
      path: '/x',
      sessionId: null,
      origin: 'https://api.test',
      data: { a: 1 },
      headers: { 'content-type': 'application/vnd.api+json' },
    });

    const [, init] = impl.mock.calls[0];
    expect(init.headers['content-type']).toBe('application/vnd.api+json');
    expect(init.headers).not.toHaveProperty('Content-Type');
  });

  describe('parseErrorBody', () => {
    const errorResponse = () =>
      new Response(JSON.stringify({ error: 'invalid_grant', message: 'The grant is expired' }), {
        status: 400,
        statusText: 'Bad Request',
        headers: { 'content-type': 'application/json' },
      });

    it('uses the error and message from a JSON error body by default', async () => {
      setFetchImplementation(() => Promise.resolve(errorResponse()));

      await expect(
        insomniaFetch({ method: 'GET', path: '/v1/test', sessionId: null, origin: 'https://api.test' }),
      ).rejects.toMatchObject({ name: 'invalid_grant', message: 'The grant is expired' });
    });

    it('uses the error and message from a JSON error body when enabled explicitly', async () => {
      setFetchImplementation(() => Promise.resolve(errorResponse()));

      await expect(
        insomniaFetch({
          method: 'GET',
          path: '/v1/test',
          sessionId: null,
          origin: 'https://api.test',
          parseErrorBody: true,
        }),
      ).rejects.toMatchObject({ name: 'invalid_grant', message: 'The grant is expired' });
    });

    it('falls back to the status code and text and leaves the body unread when disabled', async () => {
      const response = errorResponse();
      setFetchImplementation(() => Promise.resolve(response));

      await expect(
        insomniaFetch({
          method: 'GET',
          path: '/v1/test',
          sessionId: null,
          origin: 'https://api.test',
          parseErrorBody: false,
        }),
      ).rejects.toMatchObject({ name: 'CODE-400', message: 'Bad Request', response });
      expect(response.bodyUsed).toBe(false);
    });

    it('falls back to the status code and text when the JSON error body is invalid', async () => {
      setFetchImplementation(() =>
        Promise.resolve(
          new Response('not json', {
            status: 500,
            statusText: 'Internal Server Error',
            headers: { 'content-type': 'application/json' },
          }),
        ),
      );

      await expect(
        insomniaFetch({ method: 'GET', path: '/v1/test', sessionId: null, origin: 'https://api.test' }),
      ).rejects.toMatchObject({ name: 'CODE-500', message: 'Internal Server Error' });
    });
  });

  it('appends the error cause to opaque fetch failures', async () => {
    setFetchImplementation(() => {
      const err = new TypeError('fetch failed');
      (err as Error & { cause?: unknown }).cause = { code: 'UNABLE_TO_GET_ISSUER_CERT_LOCALLY' };
      return Promise.reject(err);
    });

    await expect(insomniaFetch({ method: 'GET', path: '/v1/test', sessionId: 'ses_123' })).rejects.toThrow(
      'fetch failed (UNABLE_TO_GET_ISSUER_CERT_LOCALLY)',
    );
  });

  it('falls back to the cause message when there is no code', async () => {
    setFetchImplementation(() => {
      const err = new TypeError('fetch failed');
      (err as Error & { cause?: unknown }).cause = { message: 'proxy connection refused' };
      return Promise.reject(err);
    });

    await expect(insomniaFetch({ method: 'GET', path: '/v1/test', sessionId: 'ses_123' })).rejects.toThrow(
      'fetch failed (proxy connection refused)',
    );
  });

  it('surfaces the code from an AggregateError cause with an empty message', async () => {
    setFetchImplementation(() => {
      const err = new TypeError('fetch failed');
      const connectError = Object.assign(new Error('connect ECONNREFUSED ::1:443'), { code: 'ECONNREFUSED' });
      // eslint-disable-next-line unicorn/error-message -- empty message is the point
      (err as Error & { cause?: unknown }).cause = new AggregateError([connectError], '');
      return Promise.reject(err);
    });

    await expect(insomniaFetch({ method: 'GET', path: '/v1/test', sessionId: 'ses_123' })).rejects.toThrow(
      'fetch failed (ECONNREFUSED)',
    );
  });

  it('appends a string cause', async () => {
    setFetchImplementation(() => {
      const err = new TypeError('fetch failed');
      (err as Error & { cause?: unknown }).cause = 'certificate has expired';
      return Promise.reject(err);
    });

    await expect(insomniaFetch({ method: 'GET', path: '/v1/test', sessionId: 'ses_123' })).rejects.toThrow(
      'fetch failed (certificate has expired)',
    );
  });

  it('rethrows errors without a cause unchanged', async () => {
    setFetchImplementation(() => Promise.reject(new TypeError('fetch failed')));

    await expect(insomniaFetch({ method: 'GET', path: '/v1/test', sessionId: 'ses_123' })).rejects.toThrow(
      /^fetch failed$/,
    );
  });

  it('passes non-Error rejections through untouched', async () => {
    setFetchImplementation(() => Promise.reject('boom'));

    await expect(insomniaFetch({ method: 'GET', path: '/v1/test', sessionId: 'ses_123' })).rejects.toBe('boom');
  });

  it('reports timeouts with method and path', async () => {
    setFetchImplementation(() => Promise.reject(new DOMException('The operation timed out.', 'TimeoutError')));

    await expect(insomniaFetch({ method: 'POST', path: '/v1/slow', sessionId: 'ses_123' })).rejects.toThrow(
      'insomniaFetch timed out: POST /v1/slow',
    );
  });

  it('reports aborts as timeouts', async () => {
    setFetchImplementation(() => Promise.reject(new DOMException('The operation was aborted.', 'AbortError')));

    await expect(insomniaFetch({ method: 'GET', path: '/v1/test', sessionId: 'ses_123' })).rejects.toThrow(
      'insomniaFetch timed out: GET /v1/test',
    );
  });

  describe('X-Insomnia-Lane', () => {
    const sendAndGetHeaders = async (origin?: string) => {
      const impl = vi.fn().mockResolvedValue(jsonResponse({ ok: true }));
      setFetchImplementation(impl);
      await insomniaFetch({ method: 'GET', path: '/v1/test', sessionId: 'ses_123', origin });
      return impl.mock.calls[0][1].headers;
    };

    it('is sent to the API base URL when INSOMNIA_API_LANE is set', async () => {
      vi.stubEnv('INSOMNIA_API_URL', 'https://api.dev.example.test');
      vi.stubEnv('INSOMNIA_API_LANE', 'sl');

      expect((await sendAndGetHeaders())['X-Insomnia-Lane']).toBe('sl');
      expect((await sendAndGetHeaders('https://api.dev.example.test'))['X-Insomnia-Lane']).toBe('sl');
    });

    it('is not sent to a custom origin', async () => {
      vi.stubEnv('INSOMNIA_API_URL', 'https://api.dev.example.test');
      vi.stubEnv('INSOMNIA_API_LANE', 'sl');

      expect(await sendAndGetHeaders('https://storage.googleapis.com')).not.toHaveProperty('X-Insomnia-Lane');
    });

    it('is not sent when the API host is not a dev host', async () => {
      vi.stubEnv('INSOMNIA_API_LANE', 'sl');
      vi.stubEnv('INSOMNIA_API_URL', 'https://api.example.test/');
      expect(await sendAndGetHeaders()).not.toHaveProperty('X-Insomnia-Lane');

      vi.stubEnv('INSOMNIA_API_URL', 'https://api.example.test/dev');
      expect(await sendAndGetHeaders()).not.toHaveProperty('X-Insomnia-Lane');
    });

    it('is not sent when INSOMNIA_API_LANE is unset', async () => {
      vi.stubEnv('INSOMNIA_API_URL', 'https://api.dev.example.test');
      vi.stubEnv('INSOMNIA_API_LANE', '');

      expect(await sendAndGetHeaders()).not.toHaveProperty('X-Insomnia-Lane');
    });

    it('is not sent when INSOMNIA_API_LANE is not a valid lane name', async () => {
      vi.stubEnv('INSOMNIA_API_URL', 'https://api.dev.example.test');
      vi.stubEnv('INSOMNIA_API_LANE', 'dev\nx');

      expect(await sendAndGetHeaders()).not.toHaveProperty('X-Insomnia-Lane');
    });
  });
});
