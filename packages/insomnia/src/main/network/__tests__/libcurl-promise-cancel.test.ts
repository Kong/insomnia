import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { Curl } from '@getinsomnia/node-libcurl';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { cancelCurlRequest, curlRequest, type CurlRequestOptions } from '../libcurl-promise';

const baseOptions = (requestId: string): CurlRequestOptions => ({
  requestId,
  req: {
    headers: [],
    method: 'GET',
    body: {},
    authentication: {},
    settingFollowRedirects: 'global',
    settingRebuildPath: true,
    settingSendCookies: false,
    url: 'http://127.0.0.1:1/never-responds',
    cookieJar: { cookies: [] },
    cookies: [],
    suppressUserAgent: true,
  },
  finalUrl: 'http://127.0.0.1:1/never-responds',
  settings: {
    preferredHttpVersion: 'default',
    maxRedirects: 10,
    proxyEnabled: true,
    timeout: 10_000,
    validateSSL: true,
    followRedirects: false,
    maxTimelineDataSizeKB: 1,
    httpProxy: '',
    httpsProxy: '',
    noProxy: '',
    dataFolders: [],
  },
  certificates: [],
  caCertficatePath: null,
});

let dataPath: string;
let previousDataPath: string | undefined;

beforeEach(() => {
  previousDataPath = process.env.INSOMNIA_DATA_PATH;
  dataPath = fs.mkdtempSync(path.join(os.tmpdir(), 'insomnia-cancel-test-'));
  process.env.INSOMNIA_DATA_PATH = dataPath;
});

afterEach(() => {
  vi.restoreAllMocks();
  if (previousDataPath === undefined) {
    delete process.env.INSOMNIA_DATA_PATH;
  } else {
    process.env.INSOMNIA_DATA_PATH = previousDataPath;
  }
  fs.rmSync(dataPath, { recursive: true, force: true });
});

describe('cancelCurlRequest', () => {
  it('settles a pending request with the abort patch and cleans up its resources', async () => {
    const openCurls: Curl[] = [];
    const closeSpy = vi.spyOn(Curl.prototype, 'close').mockImplementation(function (this: Curl) {
      Object.defineProperty(this, 'isOpen', { value: false, writable: true, configurable: true });
    });
    const performSpy = vi.spyOn(Curl.prototype, 'perform').mockImplementation(function (this: Curl) {
      // The real addon never emits end/error after close() on a hung request.
      Object.defineProperty(this, 'isOpen', { value: true, writable: true, configurable: true });
      openCurls.push(this);
      return this;
    });

    const requestId = 'cancel-settles';
    const request = curlRequest(baseOptions(requestId));

    await vi.waitFor(() => expect(performSpy).toHaveBeenCalledTimes(1));
    cancelCurlRequest(requestId);

    const output = await request;

    expect(output.patch).toEqual({
      statusMessage: 'Abort',
      error: 'Request aborted',
      elapsedTime: 700 * 1000,
    });
    expect(output.headerResults).toEqual([{ version: '', code: 0, reason: '', headers: [] }]);
    expect(output.responseBodyPath).toBeUndefined();
    expect(output.debugTimeline.length).toBeGreaterThan(0);
    expect(closeSpy).toHaveBeenCalledTimes(1);
    expect(openCurls).toHaveLength(1);
    expect(fs.readdirSync(path.join(dataPath, 'responses'))).toEqual([]);

    const getInfoSpy = vi.spyOn(Curl.prototype, 'getInfo');
    cancelCurlRequest(requestId);
    expect(getInfoSpy).not.toHaveBeenCalled();

    // A late libcurl event must not settle the already-settled request a second time.
    openCurls[0].emit('end', 'NOT_USED', 'NOT_USED', Buffer.from('HTTP/1.1 200 OK\r\n\r\n'));
    expect(closeSpy).toHaveBeenCalledTimes(1);
  });
});
