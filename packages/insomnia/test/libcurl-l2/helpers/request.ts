import { readFile } from 'node:fs/promises';

import { HttpVersions } from 'insomnia-data/common';

import { curlRequest, type CurlRequestOptions, type CurlRequestOutput } from '~/main/network/libcurl-promise';

// Shapes mirrored from `libcurl-promise.ts` (its interfaces are internal to that module). Keeping the
// copies small and explicit means a change on the production side shows up here as a type error
// rather than as a silently different request in a snapshot.
interface SettingsLike {
  preferredHttpVersion: string;
  maxRedirects: number;
  proxyEnabled: boolean;
  timeout: number;
  validateSSL: boolean;
  followRedirects: boolean;
  maxTimelineDataSizeKB: number;
  httpProxy: string;
  httpsProxy: string;
  noProxy: string;
  dataFolders: string[];
}

interface RequestLike {
  headers: { name: string; value: string }[];
  method: string;
  body: { mimeType?: string | null };
  authentication: Record<string, never>;
  settingFollowRedirects: 'global' | 'on' | 'off';
  settingRebuildPath: boolean;
  settingSendCookies: boolean;
  url: string;
  cookieJar: { cookies: { name: string; value: string }[] };
  cookies: { name: string; value: string }[];
  suppressUserAgent: boolean;
}

// Defaults chosen so that nothing environmental can leak into a snapshot:
// - `proxyEnabled: true` keeps the request on a manual (empty) proxy, i.e. direct. With it false the
//   code calls `electron.session.resolveProxy`, which does not exist under ELECTRON_RUN_AS_NODE.
// - no data folders, no certificates, no CA path: the suite talks plain HTTP to loopback only.
// - `timeout` is generous but finite so a hung connection fails the test instead of the run.
export const baseSettings = (overrides: Partial<SettingsLike> = {}): SettingsLike => ({
  preferredHttpVersion: HttpVersions.default,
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
  ...overrides,
});

let sequence = 0;

export const request = (
  url: string,
  overrides: { settings?: Partial<SettingsLike>; method?: string } = {},
): CurlRequestOptions => {
  sequence += 1;

  const req: RequestLike = {
    headers: [],
    method: overrides.method ?? 'GET',
    body: {},
    authentication: {},
    settingFollowRedirects: 'global',
    // Leave curl's default path handling in place; `false` would switch on PATH_AS_IS.
    settingRebuildPath: true,
    settingSendCookies: false,
    url,
    cookieJar: { cookies: [] },
    cookies: [],
    suppressUserAgent: true,
  };

  return {
    // Unique per call so a stray cancellation cannot affect the next case.
    requestId: `l2-${sequence}`,
    req,
    finalUrl: url,
    settings: baseSettings(overrides.settings),
    certificates: [],
    caCertficatePath: null,
  };
};

export const send = (url: string, overrides?: Parameters<typeof request>[1]) => curlRequest(request(url, overrides));

// `curlRequest` streams the body to a file instead of returning it; every case needs the bytes.
export const readBody = async (output: CurlRequestOutput): Promise<Buffer> =>
  output.responseBodyPath ? readFile(output.responseBodyPath) : Buffer.alloc(0);
