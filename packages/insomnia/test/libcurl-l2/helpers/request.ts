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

interface BodyLike {
  mimeType?: string | null;
  text?: string;
  params?: { name: string; value: string; type?: string; fileName?: string }[];
  fileName?: string;
}

// `curlRequest` reads two different cookie shapes: per-request cookies go through `COOKIE` lines and
// use `name`, while jar entries become `COOKIELIST` lines and use `key` (plus the fields that line
// encodes). `expires` is formatted into that line, so it stays fixed per case instead of "now".
interface RequestCookieLike {
  name: string;
  value: string;
}

interface JarCookieLike {
  key: string;
  value: string;
  domain: string;
  hostOnly: boolean;
  path: string;
  secure: boolean;
  httpOnly: boolean;
  expires?: Date | string | number;
}

interface RequestLike {
  headers: { name: string; value: string }[];
  method: string;
  body: BodyLike;
  authentication: Record<string, never>;
  settingFollowRedirects: 'global' | 'on' | 'off';
  settingRebuildPath: boolean;
  settingSendCookies: boolean;
  url: string;
  cookieJar: { cookies: JarCookieLike[] };
  cookies: RequestCookieLike[];
  suppressUserAgent: boolean;
}

// `body` and `cookieJar` are replaced wholesale rather than merged: a case that supplies a file body
// must not inherit the empty default shape field by field. `url` and `method` are excluded because
// `request(url, { method })` already owns them; two ways to set the same field would silently disagree.
export type RequestOverrides = Partial<Omit<RequestLike, 'body' | 'cookieJar' | 'url' | 'method'>> & {
  body?: BodyLike;
  cookieJar?: { cookies: JarCookieLike[] };
};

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
  overrides: { settings?: Partial<SettingsLike>; method?: string; req?: RequestOverrides } = {},
): CurlRequestOptions => {
  sequence += 1;

  const defaults: RequestLike = {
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

  const merged = { ...defaults, ...overrides.req };

  const req: RequestLike = {
    ...merged,
    body: merged.body ?? {},
    cookieJar: merged.cookieJar ?? { cookies: [] },
    // Kept in sync with `finalUrl` below even if a caller passes `req.url`.
    url,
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
