import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import zlib from 'node:zlib';

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import type { RequestContext } from '../../../insomnia-scripting-environment/src/objects/interfaces';

// Only the curl layer is stubbed: it "downloads" a gzip file into the temp dir. The host handler and
// the response read path (readCurlResponse -> gunzip) run for real.
const curlState = vi.hoisted(() => ({ bodyPath: '' }));
vi.mock('./../main/network/libcurl-promise', () => ({
  curlRequest: vi.fn(async () => ({
    headerResults: [{ code: 200, reason: 'OK', headers: [] }],
    patch: { bodyCompression: 'zip', elapsedTime: 1 },
    responseBodyPath: curlState.bodyPath,
  })),
}));

import { database as db } from '../common/database';
import { resolveDbByKey } from '../main/templating-worker-database';
import { getOrCreateTemplatingDbAuthToken } from '../main/templating-worker-database-auth';
import { runScriptInQuickJs } from './quickjs-script-engine';

const baseContext = (): RequestContext => ({
  request: { _id: 'req_1', name: 'Test request', url: 'https://example.com' } as any,
  timelinePath: '',
  environment: { id: 'env_1', name: 'Base Environment', data: {} },
  baseEnvironment: { id: 'env_1', name: 'Base Environment', data: {} },
  timeout: 30_000,
  settings: { timeout: 30_000 } as any,
  clientCertificates: [],
  cookieJar: { cookies: [] } as any,
  requestInfo: {} as any,
  execution: {} as any,
  logs: [],
  transientVariables: { name: 'transientVariables', data: {} },
  parentFolders: [],
});

// The VM's own memory limit is 32 MB, so a body the host hands over above that is outside any VM limit.
const CAP_BYTES = 32 * 1024 * 1024;

describe('QuickJS sendRequest response body size handling in the host', () => {
  let dir: string;
  let bytesHandedToVm: number;

  beforeEach(async () => {
    await db.init({ inMemoryOnly: true }, true);
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'body-size-'));
    bytesHandedToVm = 0;
    // Route the engine's bridge fetch into the real host handler and measure what it returns.
    vi.stubGlobal('fetch', async (url: string, init: RequestInit) => {
      const resp = await resolveDbByKey(new Request(url, init));
      const text = await resp.text();
      bytesHandedToVm = text.length;
      return new Response(text, { status: resp.status });
    });
  });

  afterEach(() => {
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
    fs.rmSync(dir, { recursive: true, force: true });
  });

  const gzipFile = (decompressedBytes: number) => {
    curlState.bodyPath = path.join(dir, 'body.gz');
    fs.writeFileSync(curlState.bodyPath, zlib.gzipSync(Buffer.alloc(decompressedBytes, 'a')));
  };

  const run = () =>
    runScriptInQuickJs({
      script: `
        try {
          const response = await insomnia.sendRequest('https://example.com/data');
          insomnia.environment.set('length', response.text().length);
        } catch (e) { insomnia.environment.set('failed', true); }
      `,
      context: baseContext(),
      authToken: getOrCreateTemplatingDbAuthToken(),
    });

  it('returns a small compressed body to the script (control)', async () => {
    gzipFile(1024);

    const result = await run();

    expect(result.environment.data).toEqual({ length: 1024 });
  });

  // A script could call insomnia.sendRequest against a server that returns a small gzip bomb, which would allow the host to inflate and stringify the whole body in memory before any VM limit applies, resulting in host memory exhaustion in the main process.
  it('does not inflate a gzip body past the size cap before handing it to the VM', async () => {
    gzipFile(40 * 1024 * 1024);

    await run();

    expect(bytesHandedToVm).toBeLessThanOrEqual(CAP_BYTES);
  });
});
