import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

// By leaving the curl response body file on disk after the sendRequestWithoutSideEffects handler has
// read it, a script issuing many or very large requests could keep accumulating files, resulting in
// unbounded disk usage that outlives the request.

vi.mock('electron', () => ({
  app: { getVersion: () => '1.0.0', getPath: () => '/fake/userData' },
  clipboard: { readText: vi.fn(), writeText: vi.fn(), clear: vi.fn() },
  dialog: { showMessageBox: vi.fn() },
  shell: { openExternal: vi.fn() },
  BrowserWindow: { getAllWindows: () => [] },
}));
vi.mock('insomnia-data', () => ({
  services: {
    request: { getById: vi.fn() },
    workspace: { getById: vi.fn() },
    oAuth2Token: { getByParentId: vi.fn() },
    cookieJar: { getOrCreateForParentId: vi.fn() },
    response: { getLatestForRequestId: vi.fn(), getByBodyPath: vi.fn() },
    helpers: {
      getResponseBodyBuffer: vi.fn(),
      readCurlResponse: vi.fn().mockResolvedValue({ body: '{}' }),
    },
    pluginData: { getByKey: vi.fn(), upsertByKey: vi.fn(), removeByKey: vi.fn(), removeAll: vi.fn(), all: vi.fn() },
    cloudCredential: { getById: vi.fn(), update: vi.fn() },
    settings: { get: vi.fn().mockResolvedValue({}) },
  },
}));
vi.mock('~/plugins', () => ({
  getPluginCommonContext: vi.fn(),
  getTemplateTags: vi.fn().mockResolvedValue([]),
  getPlugins: vi.fn().mockResolvedValue([]),
}));
vi.mock('~/common/cookies', () => ({ jarFromCookies: vi.fn() }));
vi.mock('../common/database', () => ({ database: {} }));
vi.mock('../network/network', () => ({
  fetchRequestData: vi.fn(),
  sendCurlAndWriteTimeline: vi.fn(),
  tryToInterpolateRequest: vi.fn(),
}));
vi.mock('../network/libcurl-promise', () => ({ curlRequest: vi.fn() }));
vi.mock('../prompt-bridge', () => ({ requestPromptFromRenderer: vi.fn() }));
vi.mock('../secure-read-file', () => ({ secureReadFile: vi.fn() }));

import {
  _testOnlyResetTemplatingDbAuthToken,
  getOrCreateTemplatingDbAuthToken,
  TEMPLATING_DB_AUTH_HEADER,
} from '../templating-worker-database-auth';

describe('network.sendRequestWithoutSideEffects removes the curl response body file', () => {
  let bodyPath: string;

  beforeEach(async () => {
    _testOnlyResetTemplatingDbAuthToken();
    bodyPath = path.join(os.tmpdir(), `insomnia-cleanup-test-${process.pid}-${Date.now()}.response`);
    fs.writeFileSync(bodyPath, 'hello');
    const { services } = await import('insomnia-data');
    (services.helpers.readCurlResponse as any).mockImplementation(async (opts: { bodyPath: string }) => ({
      body: fs.readFileSync(opts.bodyPath, 'utf8'),
    }));
    const { curlRequest } = await import('../network/libcurl-promise');
    (curlRequest as any).mockResolvedValue({
      headerResults: [{ code: 200, reason: 'OK', headers: [] }],
      patch: { elapsedTime: 1, bodyCompression: null },
      responseBodyPath: bodyPath,
    });
  });

  afterEach(() => {
    fs.rmSync(bodyPath, { force: true });
    vi.clearAllMocks();
  });

  const call = async () => {
    const { resolveDbByKey } = await import('../templating-worker-database');
    return resolveDbByKey(
      new Request('insomnia-templating-worker-database://network.sendrequestwithoutsideeffects', {
        method: 'POST',
        headers: { [TEMPLATING_DB_AUTH_HEADER]: getOrCreateTemplatingDbAuthToken() },
        body: JSON.stringify({ options: { request: { url: 'https://example.com', method: 'GET', headers: [] } } }),
      }),
    );
  };

  it('deletes the file after a successful request', async () => {
    const res = await call();
    expect(JSON.parse(await res.text()).body).toBe('hello');
    expect(fs.existsSync(bodyPath)).toBe(false);
  });

  it('deletes the file when reading the body fails', async () => {
    const { services } = await import('insomnia-data');
    (services.helpers.readCurlResponse as any).mockRejectedValue(new Error('read failed'));
    await call();
    expect(fs.existsSync(bodyPath)).toBe(false);
  });

  it('deletes the file when curl reports an error in the patch', async () => {
    const { curlRequest } = await import('../network/libcurl-promise');
    (curlRequest as any).mockResolvedValue({
      headerResults: [],
      patch: { error: 'boom' },
      responseBodyPath: bodyPath,
    });
    await call();
    expect(fs.existsSync(bodyPath)).toBe(false);
  });

  it('tolerates the file already being gone', async () => {
    const { services } = await import('insomnia-data');
    (services.helpers.readCurlResponse as any).mockImplementation(async () => {
      fs.rmSync(bodyPath, { force: true });
      return { body: 'x' };
    });
    const res = await call();
    expect(res.status).toBe(200);
  });
});
