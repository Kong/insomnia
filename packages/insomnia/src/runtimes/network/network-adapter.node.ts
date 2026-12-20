import fs from 'node:fs';
import nodePath from 'node:path';

import clone from 'clone';
import type { Cookie, RequestHeader, ResponseTimelineEntry } from 'insomnia-data';

import { shouldSandboxPlugin } from '~/common/plugins/sandbox-mode';
import type { RenderedRequest } from '~/common/templating/types';

import type { RequestContext } from '../../../../insomnia-scripting-environment/src/objects';
import { getAuthHeader as getAuthHeaderFromMain } from '../../main/network/get-auth-header';
import type { CurlRequestOptions, CurlRequestOutput, ResponsePatch } from '../../main/network/libcurl-promise';
import { curlRequest } from '../../main/network/libcurl-promise';
import { applyDefaultHeaders } from '../../network/apply-default-headers';
import { addSetCookiesToToughCookieJar } from '../../network/set-cookie-util';
import * as pluginApp from '../../plugins/context/app';
import * as pluginData from '../../plugins/context/data';
import * as pluginNetwork from '../../plugins/context/network';
import * as pluginRequest from '../../plugins/context/request';
import * as pluginResponse from '../../plugins/context/response';
import * as pluginStore from '../../plugins/context/store';
import { runScript as executeScript } from '../../script-executor';

// Uses defineProperty, not assignment, so a plugin-thrown error can't define its own `plugin` setter
// to intercept the write and grab a live, mutable reference to its own cached registry entry.
const attachPluginToError = (error: Error, plugin: unknown): void => {
  try {
    Object.defineProperty(error, 'plugin', { value: plugin, enumerable: true, configurable: true });
  } catch {
    // Best-effort annotation only; nothing downstream depends on this property.
  }
};

export const getTimelinePath = async (responseId: string): Promise<string> => {
  let dataDir = process.env['INSOMNIA_DATA_PATH'];
  if (!dataDir) {
    // Required lazily: loading electron outside the Electron runtime can trigger a binary download.
    const electron = require('electron') as { app: { getPath: (name: string) => string } };
    dataDir = electron.app.getPath('userData');
  }
  const base = nodePath.resolve(dataDir, 'responses');
  const target = nodePath.resolve(base, responseId + '.timeline');
  const relative = nodePath.relative(base, target);
  if (relative.startsWith('..') || nodePath.isAbsolute(relative)) {
    throw new Error('Invalid response ID');
  }
  return target;
};

export const appendToTimelineOnError = (timelinePath: string, data: string): Promise<void> =>
  fs.promises.appendFile(timelinePath, data);

export const appendTimelineLines = (timelinePath: string, logs: string[]): Promise<void> =>
  fs.promises.appendFile(timelinePath, logs.join('\n'));

export const getAuthHeader = (r: RenderedRequest, u: string): Promise<{ header?: RequestHeader; timeline?: ResponseTimelineEntry[] }> =>
  getAuthHeaderFromMain(r, u);

export const executeCurlRequest = (options: CurlRequestOptions): Promise<CurlRequestOutput> => curlRequest(options);

export async function extractCookies({
  setCookieStrings,
  currentUrl,
  cookieJar,
  settingStoreCookies,
}: {
  setCookieStrings: string[];
  currentUrl: string;
  cookieJar: { cookies: Cookie[] };
  settingStoreCookies: boolean;
}) {
  if (!settingStoreCookies || !setCookieStrings.length) {
    return { cookies: [], rejectedCookies: [], totalSetCookies: 0 };
  }

  const { cookies, rejectedCookies } = await addSetCookiesToToughCookieJar({
    setCookieStrings,
    currentUrl,
    cookieJar,
  });

  return { cookies, rejectedCookies, totalSetCookies: setCookieStrings.length };
}

export const runScript = (options: {
  script: string;
  context: RequestContext;
}): Promise<RequestContext | { error: string }> => executeScript(options);

export async function applyRequestHooks(
  renderedRequest: RenderedRequest,
  renderedContext: Record<string, any>,
): Promise<RenderedRequest> {
  const newRenderedRequest = applyDefaultHeaders(renderedRequest, renderedContext['DEFAULT_HEADERS']);
  const pluginIndex = await import('../../plugins/index');
  const { services } = await import('insomnia-data');
  // H1: with the sandbox on, a user plugin's hook runs in QuickJS (its `hook` here is a throw-stub
  // from discovery); bundle plugins and the flag-off path run in-process as before.
  // The sandbox host (templating-worker-database) statically imports `electron`, so it can only be
  // reached from an Electron process. This node runtime also backs the pure-Node inso CLI, which has
  // no `electron` — there the sandbox is unavailable, so hooks run in-process as they always have.
  const canSandbox = !!process.type;
  // Only fetch settings when a sandbox host is reachable — the pure-Node inso CLI (process.type
  // falsy) can never sandbox, so skip the read entirely; shouldSandboxPlugin treats undefined as off.
  const settings = canSandbox ? await services.settings.get() : undefined;
  // getRequestHooks flattens each plugin's requestHooks in order, so a per-plugin running counter
  // recovers the hook's index within its own array (what the sandbox loads by).
  const hookIndexByPlugin: Record<string, number> = {};
  for (const { plugin, hook } of await pluginIndex.getRequestHooks()) {
    const hookIndex = (hookIndexByPlugin[plugin.name] = (hookIndexByPlugin[plugin.name] ?? -1) + 1);
    try {
      // T1: sandbox a user plugin unless it's elevated; bundle + flag-off run in-process. canSandbox
      // stays gated on process.type because the inso CLI has no Electron sandbox host.
      if (canSandbox && shouldSandboxPlugin(settings, plugin)) {
        const { runRequestHookInSandbox } = await import('../../main/templating-worker-database');
        const { mergeHookRequestMutation } = await import('../../templating/sandbox/marshal');
        // The hook mutates the request in the sandbox; merge the returned fields back so the next
        // hook (and the send pipeline) sees the mutation, exactly like the in-place path below.
        // Only copies the allowlisted request fields a hook is permitted to touch.
        const mutated = await runRequestHookInSandbox(plugin, hookIndex, newRenderedRequest, renderedContext);
        mergeHookRequestMutation(newRenderedRequest, mutated);
        continue;
      }
      const context = {
        ...(pluginApp.init() as Record<string, any>),
        ...pluginData.init(renderedContext.getProjectId()),
        ...(pluginStore.init(plugin) as Record<string, any>),
        ...(pluginRequest.init(newRenderedRequest, renderedContext) as Record<string, any>),
        ...(pluginNetwork.init() as Record<string, any>),
      };
      await hook(context);
    } catch (err) {
      const error = err instanceof Error ? err : new Error(String(err));
      attachPluginToError(error, plugin);
      throw error;
    }
  }
  return newRenderedRequest;
}

export async function applyResponseHooks(
  response: ResponsePatch,
  renderedRequest: RenderedRequest,
  renderedContext: Record<string, any>,
): Promise<ResponsePatch> {
  const newResponse = clone(response);
  const newRequest = clone(renderedRequest);
  const pluginIndex = await import('../../plugins/index');
  const { services } = await import('insomnia-data');
  // The sandbox host (templating-worker-database) statically imports `electron`, so it's reachable
  // only from an Electron process. This node runtime also backs the pure-Node inso CLI (no electron),
  // where the sandbox is unavailable and hooks run in-process — gate on process.type accordingly.
  const canSandbox = !!process.type;
  // Only fetch settings when a sandbox host is reachable — the pure-Node inso CLI (process.type
  // falsy) can never sandbox, so skip the read entirely; shouldSandboxPlugin treats undefined as off.
  const settings = canSandbox ? await services.settings.get() : undefined;
  const hookIndexByPlugin: Record<string, number> = {};
  for (const { plugin, hook } of await pluginIndex.getResponseHooks()) {
    const hookIndex = (hookIndexByPlugin[plugin.name] = (hookIndexByPlugin[plugin.name] ?? -1) + 1);
    try {
      // T1: sandbox a user plugin unless it's elevated; bundle + flag-off run in-process.
      if (canSandbox && shouldSandboxPlugin(settings, plugin)) {
        const { runResponseHookInSandbox } = await import('../../main/templating-worker-database');
        // The hook rewrites the body via the response.setBody bridge (on-disk) and returns the
        // mutated response fields (e.g. bytesContent); merge them so downstream sees the change.
        const mutated = await runResponseHookInSandbox(plugin, hookIndex, newResponse, newRequest, renderedContext);
        Object.assign(newResponse, mutated);
        continue;
      }
      const context = {
        ...(pluginApp.init() as Record<string, any>),
        ...pluginData.init(renderedContext.getProjectId()),
        ...(pluginStore.init(plugin) as Record<string, any>),
        ...(pluginResponse.init(newResponse) as Record<string, any>),
        ...(pluginRequest.init(newRequest, renderedContext, true) as Record<string, any>),
        ...(pluginNetwork.init() as Record<string, any>),
      };
      await hook(context);
    } catch (err) {
      const error = err instanceof Error ? err : new Error(String(err));
      attachPluginToError(error, plugin);
      throw error;
    }
  }
  return newResponse;
}
