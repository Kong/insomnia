import { setDefaultProtocol } from 'insomnia-data/common';
import type { QuickJSContext, QuickJSDeferredPromise, QuickJSHandle } from 'quickjs-emscripten';

import { Console } from '../../../insomnia-scripting-environment/src/objects/console';
import type { RequestContext } from '../../../insomnia-scripting-environment/src/objects/interfaces';
import { getQuickJSModule } from '../templating/sandbox/quickjs-runtime';
import { CHAI_FACTORY_SOURCE } from '../templating/sandbox/vendored/chai.generated';

// The QuickJS runtime's memory limit. It is not an effective cap on large host-pushed strings (a
// script retained 8 x 10 MB response bodies under it, while one 40 MB body was rejected), so the
// sendRequest bridge enforces the explicit response limits below before pushing anything into the VM.
const SCRIPT_MEMORY_LIMIT_BYTES = 32 * 1024 * 1024;
// The runtime's stack cap (see the comment where it is applied). Measured: lowering it to 64 KB makes
// QuickJS's own overflow check win for a deeply nested JSON.parse, but cuts plain guest recursion
// from ~1480 to ~370 frames, so the nesting guard below is what protects `response.json()` instead.
const SCRIPT_MAX_STACK_BYTES = 256 * 1024;
// Deepest JSON nesting `response.json()` will hand to the native parser. Past roughly 8000 levels the
// native parse overflows the host WASM stack and can neither be interrupted by the script timeout
// nor fail cleanly, so deeper bodies are rejected by an iterative scan before any recursive parse.
const MAX_JSON_NESTING_DEPTH = 1000;

// Largest single response envelope (the JSON string handed to the guest) the bridge will push.
const MAX_RESPONSE_ENVELOPE_CHARS = SCRIPT_MEMORY_LIMIT_BYTES / 4;
// Total envelope size the bridge will push across all sendRequest calls of one script run.
const MAX_RESPONSE_TOTAL_CHARS = SCRIPT_MEMORY_LIMIT_BYTES / 2;

/**
 * The actual QuickJS execution engine — creates a fresh VM, bridges in the minimal API surface, runs
 * the script, and tears the VM down. Runs wherever it's called from (today: inside
 * `quickjs-script.worker.ts`, off the renderer's main thread — see `run-script-quickjs.ts` for the
 * client side of that boundary). Has no knowledge of workers/messaging; callers own that.
 *
 * PoC/experimental alternative to `run-script.ts`'s hidden-`BrowserWindow` execution path. Only a
 * minimal API surface is bridged in — enough to demonstrate the architecture, not enough to replace
 * the hidden-window sandbox yet. Gated behind `settings.useQuickJsScriptSandbox` (default off).
 *
 * insomnia.sendRequest() bridges to the real `network.sendRequestWithoutSideEffects` host handler
 * (the same one the template-tag sandbox uses) over the `insomnia-templating-worker-database://`
 * fetch-based protocol — see `installSendRequestBridge` below. It supports only a minimal request
 * shape (a URL string, or `{ url, method, headers, body }` with a plain string body) — no auth,
 * client certificates, cookies, or multipart/urlencoded bodies yet, and the response object exposes
 * only `code`/`status`/`headers`/`body`/`responseTime`/`json()`/`text()` (no `originalRequest`). Full
 * parity with the hidden-window `Response` class is deferred.
 *
 * insomnia.test() (there is no `pm` global and so no `pm.test()` here, matching the hidden-window
 * sandbox, which has none either) runs entirely inside the VM: `insomnia.expect` is the real `chai`
 * library
 * (vendored the same way as the template-tag sandbox's M3 npm libs — see
 * `../templating/sandbox/vendored/chai.generated.ts` — so assertion messages match the hidden-window
 * path byte-for-byte instead of a hand-rolled reimplementation), and `requestTestResults` is built up
 * in a VM-side array in the same `{testCase, status, executionTime, errorMessage, category}` shape
 * `insomnia-scripting-environment/src/objects/test.ts` produces, read back out after the task settles.
 * `executionTime` is measured with the host's `performance.now()`, as that file does (see
 * `installClock`).
 *
 * A script can register work it doesn't await — `insomnia.sendRequest(url, callback)` returns
 * `undefined`, so a script using it reaches the end of its body with the request still in flight.
 * `driveTaskToCompletion` keeps draining `BridgeCalls` after `__task` settles (bounded by the script
 * deadline), so the callback still runs instead of being silently dropped. Work still open when the
 * deadline passes fails the run with the script timeout, as the hidden-window path's
 * `__bridgeSettle__` does; its fetches are aborted at teardown.
 *
 * Not supported (throws inside the script if called): collectionVariables, vault, cookies, client
 * certificates, and mutating the request.
 */
export const runScriptInQuickJs = async ({
  script,
  context,
  authToken,
  onEngineFault,
}: {
  script: string;
  context: RequestContext;
  /** Auth token for the `insomnia-templating-worker-database://` bridge — required for sendRequest. */
  authToken?: string;
  /**
   * Called when tearing the VM down aborts the WASM module — see `ENGINE_FAULT_MESSAGE`. The script
   * itself already finished, so the run still returns its result; this is the signal to replace the
   * engine rather than keep using a module that has aborted. Always fires when it happens, including
   * on the error/timeout path.
   */
  onEngineFault?: (error: Error) => void;
}): Promise<RequestContext> => {
  const QuickJS = await getQuickJSModule();
  const vm = QuickJS.newContext();
  const scriptConsole = new Console();
  const timeoutMs = context.settings.timeout && context.settings.timeout > 0 ? context.settings.timeout : 30_000;

  // Copied in up front and mutated in place by the environment/variables bridges below; whatever
  // is left in these objects when the script finishes becomes the updated context.
  const environmentData: Record<string, unknown> = { ...context.environment.data };
  const variablesData: Record<string, unknown> = { ...context.transientVariables?.data };

  const bridgeCalls = createBridgeCalls();
  let requestTestResults: RequestContext['requestTestResults'];

  try {
    vm.runtime.setMemoryLimit(SCRIPT_MEMORY_LIMIT_BYTES);
    // Without an explicit cap, unbounded guest recursion overflows the *host* WASM call stack
    // before QuickJS's own bytecode-level depth check can catch it — that surfaces as an uncatchable
    // host RangeError instead of a normal script error, and leaves the runtime's GC state
    // inconsistent enough that the `vm.dispose()` below then aborts on a fatal internal assertion.
    // 256KB reliably lets QuickJS's own check win first (verified empirically) while still allowing
    // several hundred levels of legitimate recursion.
    vm.runtime.setMaxStackSize(SCRIPT_MAX_STACK_BYTES);

    installConsole(vm, scriptConsole);
    installKeyValueBridge(vm, '__envGet', '__envSet', environmentData);
    installKeyValueBridge(vm, '__varGet', '__varSet', variablesData);
    installSendRequestBridge(vm, bridgeCalls, authToken);
    installClock(vm);
    setGlobalString(vm, '__requestJSON', JSON.stringify(context.request ?? {}));

    evalOrThrow(vm, BOOTSTRAP, '<quickjs-script-bootstrap>');

    // The script's timeout covers the script, not the trusted bootstrap above, which evaluates the
    // vendored chai bundle (tens of milliseconds on a cold module), so the clock starts here.
    const deadline = Date.now() + timeoutMs;
    // Polled during synchronous execution so a tight sync loop in the script can't bypass the timeout.
    vm.runtime.setInterruptHandler(() => Date.now() > deadline);
    evalOrThrow(vm, wrapUserScript(script), '<user-script>');

    await driveTaskToCompletion(vm, bridgeCalls, deadline, timeoutMs);
    requestTestResults = readTestResults(vm);
  } finally {
    // Ordering matters: nothing may still own a VM handle when the runtime goes, or `JS_FreeRuntime`
    // aborts — see `abandonAll`.
    bridgeCalls.abandonAll();
    try {
      vm.dispose();
    } catch (err) {
      // A known defect in quickjs-emscripten's WASM build (upstream issue #269) aborts the module
      // here when the script allocated heavily after its first `await` — see ENGINE_FAULT_MESSAGE.
      // The script has already run and everything we return is plain host-side JS, so swallowing
      // this yields a complete result instead of destroying the run. Catching inside `finally` also
      // means a genuine script error or timeout from the `try` above still wins.
      const fault = err instanceof Error ? err : new Error(String(err));
      scriptConsole.warn(ENGINE_FAULT_MESSAGE, fault.message);
      onEngineFault?.(fault);
    }
  }

  return {
    ...context,
    environment: {
      id: context.environment.id,
      name: context.environment.name,
      data: environmentData,
    },
    transientVariables: {
      name: context.transientVariables?.name || 'transientVariables',
      data: variablesData,
    },
    requestTestResults,
    logs: scriptConsole.dumpLogsAsArray(),
  };
};

/**
 * Prefixes the warning a script sees when its run tripped the known WASM-build abort.
 *
 * Allocating ~100k+ objects after the script's first `await` — which a multi-megabyte
 * `insomnia.sendRequest()` response body does on its own — leaves QuickJS's runtime un-freeable, and
 * `JS_FreeRuntime` then aborts on `assert(list_empty(&rt->gc_obj_list))`. The same allocation done
 * synchronously is fine at several times the size. It is a defect in quickjs-emscripten's *WASM
 * build* rather than in QuickJS: the identical vendored engine source, built natively, is clean well
 * past the failing size at every optimization level. Tracked upstream as
 * https://github.com/justjake/quickjs-emscripten/issues/269.
 */
const ENGINE_FAULT_MESSAGE =
  'The QuickJS engine faulted while cleaning up after this script, a known issue with large amounts of data handled after an await. The script finished and its results are intact; the engine will be replaced before the next run.';

// Interpolated raw as code (not JSON-encoded as data) — see module-registry.ts's identical pattern
// for the template-tag sandbox's vendored libs. Trusted: it comes from a checked-in, generated file,
// never from user/script input.
const BOOTSTRAP = `
globalThis.insomnia = {
  environment: {
    get: (key) => JSON.parse(__envGet(key)),
    set: (key, value) => { __envSet(key, JSON.stringify(value === undefined ? null : value)); },
  },
  variables: {
    get: (key) => JSON.parse(__varGet(key)),
    set: (key, value) => { __varSet(key, JSON.stringify(value === undefined ? null : value)); },
  },
  request: (function deepFreeze(value) {
    if (value && typeof value === 'object') {
      Object.values(value).forEach(deepFreeze);
      return Object.freeze(value);
    }
    return value;
  })(JSON.parse(__requestJSON)),
  // The bridge function is captured in this closure and \`__sendRequest\` is deleted from globalThis
  // right after the insomnia object is built (below), so the user script cannot call it by name.
  sendRequest: ((rawSendRequest) => (request, callback) => {
    const normalizeHeaders = (raw) => {
      if (Array.isArray(raw)) {
        // Scripting-environment RequestOptions.header entries use {key, value}; accept {name, value}
        // too since that's the shape the bridge itself (and the hidden-window Response) already uses.
        return raw.map((h) => ({ name: h.name ?? h.key, value: String(h.value) }));
      }
      if (raw && typeof raw === 'object') {
        return Object.entries(raw).map(([name, value]) => ({ name, value: String(value) }));
      }
      return [];
    };
    const normalized = typeof request === 'string'
      ? { url: request, method: 'GET', headers: [] }
      : {
          // request.url may be a Url-like object (per RequestOptions); the host handler needs a string.
          url: String(request.url),
          method: request.method || 'GET',
          // RequestOptions calls this field "header" (singular); accept the plural too.
          headers: normalizeHeaders(request.headers ?? request.header),
          body: request.body !== undefined ? { mimeType: 'text/plain', text: String(request.body) } : undefined,
        };
    // Iterative (no recursion) scan of a JSON text's bracket nesting, skipping string contents.
    const assertJsonNestingWithinLimit = (text) => {
      let depth = 0;
      let inString = false;
      for (let i = 0; i < text.length; i++) {
        const c = text.charCodeAt(i);
        if (inString) {
          if (c === 92) { i++; } else if (c === 34) { inString = false; }
        } else if (c === 34) {
          inString = true;
        } else if (c === 91 || c === 123) {
          if (++depth > ${MAX_JSON_NESTING_DEPTH}) {
            throw new Error('Response JSON is nested too deeply (limit ${MAX_JSON_NESTING_DEPTH} levels)');
          }
        } else if (c === 93 || c === 125) {
          depth--;
        }
      }
    };
    const bodyJson = JSON.stringify({ options: { request: normalized } });
    const promise = rawSendRequest(bodyJson).then((envelopeJson) => {
      const envelope = JSON.parse(envelopeJson);
      if (!envelope.ok) {
        throw new Error(envelope.error);
      }
      const result = envelope.value;
      return {
        code: result.code,
        status: result.status,
        headers: result.headers,
        body: result.body,
        responseTime: result.responseTime,
        json: () => {
          assertJsonNestingWithinLimit(result.body);
          return JSON.parse(result.body);
        },
        text: () => result.body,
      };
    });
    if (typeof callback === 'function') {
      promise.then(
        (response) => callback(undefined, response),
        (err) => callback(err && err.message ? err.message : String(err)),
      );
      return undefined;
    }
    return promise;
  })(__sendRequest),
  // The chai instance lives only in this closure, not on globalThis — the hidden-window sandbox has
  // no \`chai\` global either. Only the first argument is forwarded, matching the hidden-window
  // InsomniaObject.expect wrapper, which drops chai's optional custom-message argument.
  expect: ((chai) => (value) => chai.expect(value))((${CHAI_FACTORY_SOURCE})()),
};
delete globalThis.__sendRequest;
globalThis.__testResults = [];
// Every promise started by insomnia.test() — awaited after the user script body
// finishes, mirroring insomnia-scripting-environment/src/objects/test.ts's waitForAllTestsDone(), so
// a script that calls insomnia.test() without awaiting it still has the result recorded before the
// run ends. There is no globalThis.pm alias here, matching the hidden-window sandbox — only
// insomnia and $ Postman-compat alias exist there too (see run-script.ts).
globalThis.__testPromises = [];
// Captured in a closure and then removed from globalThis, so the user script cannot reach it under
// that name. A top-level const would not do: it stays visible to the user script, which runs later
// in the same realm.
(() => {
const now = globalThis.__perfNow;
delete globalThis.__perfNow;
globalThis.insomnia.test = (msg, fn) => {
  const testPromise = (async () => {
    const started = now();
    try {
      await fn();
      globalThis.__testResults.push({ testCase: msg, status: 'passed', executionTime: now() - started, category: 'unknown' });
    } catch (e) {
      globalThis.__testResults.push({
        testCase: msg,
        status: 'failed',
        executionTime: now() - started,
        // Matches insomnia-scripting-environment/src/objects/test.ts's template. Unlike that template,
        // reading .actual/.expected is guarded: a script can throw anything, and while property access
        // on a string or number just yields undefined, on null/undefined it throws inside this catch,
        // which would reject the test's promise, and its result would be lost.
        errorMessage:
          'error: ' + e +
          ' | ACTUAL: ' + (e == null ? undefined : e.actual) +
          ' | EXPECTED: ' + (e == null ? undefined : e.expected),
        category: 'unknown',
      });
    }
  })();
  globalThis.__testPromises.push(testPromise);
  return testPromise;
};
})();
// Async so it returns a promise, like the hidden-window insomnia.test.skip(); the result is still
// recorded synchronously, and there is nothing to wait for, so it is not added to __testPromises.
globalThis.insomnia.test.skip = async (msg) => {
  globalThis.__testResults.push({ testCase: msg, status: 'skipped', executionTime: 0, category: 'unknown' });
};
globalThis.$ = globalThis.insomnia;
`;

const wrapUserScript = (script: string): string => `
globalThis.__task = (async () => {
  ${script}
  // allSettled, as in test.ts's waitForAllTestsDone(). A test's promise does not reject today, since
  // insomnia.test() records every failure, so this matches Promise.all in behavior.
  await Promise.allSettled(globalThis.__testPromises);
})();
`;

/** Reads back `requestTestResults` built up by insomnia.test() during the run. */
const readTestResults = (vm: QuickJSContext): RequestContext['requestTestResults'] => {
  // Serialized inside the VM, not with `vm.dump`: `__testResults` is an ordinary VM global a script
  // can replace with a value that cannot be serialized (e.g. a cycle). `vm.dump` throws on that after
  // leaving VM state allocated, so `vm.dispose()` then aborts on `JS_FreeRuntime`'s empty-GC-list
  // assertion. The guest-side try/catch turns it into `null`, which fails the shape check below.
  const handle = vm.unwrapResult(
    vm.evalCode(
      `(() => { try { const s = JSON.stringify(globalThis.__testResults); return typeof s === 'string' ? s : null; } catch { return null; } })()`,
      '<read-test-results>',
    ),
  );
  let results: unknown;
  try {
    results = vm.typeof(handle) === 'string' ? JSON.parse(vm.getString(handle)) : undefined;
  } finally {
    handle.dispose();
  }
  // `__testResults` is an ordinary VM global, so a script can overwrite it. Check the shape here, on
  // the host side, before it reaches network.ts (which maps over it) and the Test Results pane.
  // `testCase` must be a string: insomnia.test() records the name it is given unchanged, and the
  // Test Results pane and the confidential-value redaction call string methods on it.
  const isValidResult = (result: unknown): boolean => {
    if (result === null || typeof result !== 'object' || Array.isArray(result)) {
      return false;
    }
    const { testCase, status, executionTime, errorMessage, category } = result as Record<string, unknown>;
    return (
      typeof testCase === 'string' &&
      (status === 'passed' || status === 'failed' || status === 'skipped') &&
      typeof executionTime === 'number' &&
      (errorMessage === undefined || typeof errorMessage === 'string') &&
      (category === 'unknown' || category === 'pre-request' || category === 'after-response')
    );
  };
  if (!Array.isArray(results) || !results.every(isValidResult)) {
    throw new Error('The script overwrote the insomnia.test() results, so they cannot be reported.');
  }
  return results as RequestContext['requestTestResults'];
};

const installConsole = (vm: QuickJSContext, scriptConsole: Console): void => {
  const consoleHandle = vm.newObject();
  (['log', 'warn', 'error', 'info', 'debug'] as const).forEach(level => {
    const fn = vm.newFunction(level, (...argHandles: QuickJSHandle[]) => {
      const values = argHandles.map(handle => vm.dump(handle));
      scriptConsole[level](...values);
    });
    vm.setProp(consoleHandle, level, fn);
    fn.dispose();
  });
  vm.setProp(vm.global, 'console', consoleHandle);
  consoleHandle.dispose();
};

// Using one of these as a bracket-assignment key on a plain object rewires its prototype or
// shadows the name instead of setting an ordinary property.
const DANGEROUS_BRIDGE_KEYS = new Set(['__proto__', 'constructor', 'prototype']);

// The same fetch-based bridge the template-tag sandbox uses (`common/templating/liquid-extension-worker.ts`),
// reused here rather than adding a second protocol scheme — this endpoint already sends a real
// request via curl without persisting it to request/response history, which is exactly what an
// ad-hoc `insomnia.sendRequest()` call needs.
const SEND_REQUEST_ENDPOINT = 'insomnia-templating-worker-database://network.sendrequestwithoutsideeffects';
const TEMPLATING_DB_AUTH_HEADER = 'x-insomnia-templating-auth';

// The guest can reach the bridge even with the raw `__sendRequest` global hidden (BOOTSTRAP), so the
// wrapper's own limits are not a control. Everything the guest sends is validated here and rebuilt
// from the allowlist below, so only these fields ever reach `network.sendRequestWithoutSideEffects`
// (the shared host handler, also used by the template-tag and legacy sandboxes, which spreads the
// request over its defaults). To allow more later (e.g. a file-upload bridge), extend these lists
// together with a check for the new field.
const SEND_REQUEST_ALLOWED_OPTIONS_KEYS = ['request'];
const SEND_REQUEST_ALLOWED_REQUEST_KEYS = ['url', 'method', 'headers', 'body'];
const SEND_REQUEST_ALLOWED_BODY_KEYS = ['mimeType', 'text'];
const SEND_REQUEST_ALLOWED_PROTOCOLS = ['http:', 'https:'];
// Bodies that are not plain text with a Content-Type: file uploads and form encodings stay unsupported.
const SEND_REQUEST_UNSUPPORTED_BODY_MIME_TYPES = ['multipart/form-data', 'application/x-www-form-urlencoded'];
// RFC 7230 token, used for methods and header names.
const HTTP_TOKEN = /^[!#$%&'*+\-.^_`|~0-9A-Za-z]+$/;
// C0 controls, DEL, C1 controls and the Unicode line/paragraph separators.
// eslint-disable-next-line no-control-regex
const FORBIDDEN_CONTROL_CHARS = /[\u0000-\u001F\u007F-\u009F\u2028\u2029]/;
// Same set, but a horizontal tab is legal inside a header value.
// eslint-disable-next-line no-control-regex
const HEADER_VALUE_FORBIDDEN_CHARS = /[\u0000-\u0008\u000A-\u001F\u007F-\u009F\u2028\u2029]/;

const isPlainObject = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

const assertOnlyKeys = (value: Record<string, unknown>, allowed: string[], what: string): void => {
  const extra = Object.keys(value).filter(key => !allowed.includes(key));
  if (extra.length > 0) {
    throw new Error(`sendRequest: unsupported ${what} field(s): ${extra.join(', ')}`);
  }
};

const validateSendRequestUrl = (url: unknown): string => {
  if (typeof url !== 'string' || FORBIDDEN_CONTROL_CHARS.test(url)) {
    throw new Error('sendRequest: url must be a string without control characters');
  }
  // A scheme without "//" (e.g. `file:/x`) would get a default protocol prepended and read as a host.
  if (!url.includes('://') && /^[a-z][a-z0-9+.-]*:(?!\d)/i.test(url.trim())) {
    throw new Error('sendRequest: only http: and https: urls are supported');
  }
  // Scheme-less input gets the repo's default protocol so libcurl never guesses one (e.g. ftp. -> ftp://).
  const withProtocol = setDefaultProtocol(url);
  let protocol: string;
  try {
    protocol = new URL(withProtocol).protocol;
  } catch {
    throw new Error('sendRequest: invalid url');
  }
  if (!SEND_REQUEST_ALLOWED_PROTOCOLS.includes(protocol)) {
    throw new Error('sendRequest: only http: and https: urls are supported');
  }
  return withProtocol;
};

/** Parses the guest's payload and returns a JSON string rebuilt from the allowlist; throws if anything is off. */
export const validateSendRequestPayload = (requestBodyJson: string): string => {
  let parsed: unknown;
  try {
    parsed = JSON.parse(requestBodyJson);
  } catch {
    throw new Error('sendRequest: request is not valid JSON');
  }
  if (!isPlainObject(parsed) || !isPlainObject(parsed.options)) {
    throw new Error('sendRequest: malformed request');
  }
  assertOnlyKeys(parsed, ['options'], 'top-level');
  assertOnlyKeys(parsed.options, SEND_REQUEST_ALLOWED_OPTIONS_KEYS, 'option');
  const request = parsed.options.request;
  if (!isPlainObject(request)) {
    throw new Error('sendRequest: malformed request');
  }
  assertOnlyKeys(request, SEND_REQUEST_ALLOWED_REQUEST_KEYS, 'request');

  const url = validateSendRequestUrl(request.url);

  const { method } = request;
  if (typeof method !== 'string' || !HTTP_TOKEN.test(method)) {
    throw new Error('sendRequest: method must be a valid HTTP token');
  }

  if (!Array.isArray(request.headers)) {
    throw new TypeError('sendRequest: headers must be an array');
  }
  const headers = request.headers.map((header: unknown) => {
    if (!isPlainObject(header)) {
      throw new Error('sendRequest: each header must be { name, value }');
    }
    assertOnlyKeys(header, ['name', 'value'], 'header');
    const { name, value } = header;
    if (typeof name !== 'string' || !HTTP_TOKEN.test(name)) {
      throw new Error('sendRequest: header names must be valid HTTP tokens');
    }
    if (typeof value !== 'string' || HEADER_VALUE_FORBIDDEN_CHARS.test(value)) {
      throw new Error('sendRequest: header values must be strings without control characters');
    }
    return { name, value };
  });

  const rebuilt: { url: string; method: string; headers: typeof headers; body?: { mimeType?: string; text: string } } =
    {
      url,
      method,
      headers,
    };
  const { body } = request;
  if (body !== undefined && body !== null) {
    if (!isPlainObject(body)) {
      throw new Error('sendRequest: body must be { mimeType?, text }');
    }
    // Keeps the #10392 guard: file/multipart/urlencoded bodies are not supported in the QuickJS sandbox.
    const unsupportedMessage =
      'insomnia.sendRequest() only supports a text request body in the QuickJS sandbox — file uploads, multipart, and urlencoded form bodies are not supported.';
    if (Object.keys(body).some(key => !SEND_REQUEST_ALLOWED_BODY_KEYS.includes(key))) {
      throw new Error(unsupportedMessage);
    }
    const { mimeType, text } = body;
    if (mimeType !== undefined) {
      if (typeof mimeType !== 'string' || FORBIDDEN_CONTROL_CHARS.test(mimeType)) {
        throw new Error('sendRequest: body mimeType must be a string without control characters');
      }
      if (SEND_REQUEST_UNSUPPORTED_BODY_MIME_TYPES.includes(mimeType.split(';')[0].trim().toLowerCase())) {
        throw new Error(unsupportedMessage);
      }
    }
    if (typeof text !== 'string') {
      throw new TypeError('sendRequest: body text must be a string');
    }
    rebuilt.body = mimeType === undefined ? { text } : { mimeType, text };
  }

  return JSON.stringify({ options: { request: rebuilt } });
};

const sendRequestViaFetch = async (
  requestBodyJson: string,
  signal: AbortSignal,
  authToken?: string,
): Promise<Record<string, unknown>> => {
  const validatedBodyJson = validateSendRequestPayload(requestBodyJson);
  const resp = await fetch(SEND_REQUEST_ENDPOINT, {
    method: 'post',
    headers: authToken ? { [TEMPLATING_DB_AUTH_HEADER]: authToken } : undefined,
    body: validatedBodyJson,
    signal,
  });
  const text = await resp.text();
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch {
    // A non-JSON body (e.g. an empty response, or an HTML error page from something in front of the
    // protocol handler) would otherwise surface as an opaque SyntaxError that masks the real status.
    throw new Error(
      resp.ok
        ? `sendRequest received a non-JSON response: ${text.slice(0, 200)}`
        : `sendRequest failed with status ${resp.status}`,
    );
  }
  if (!resp.ok) {
    const errorMessage =
      typeof (parsed as { error?: unknown })?.error === 'string'
        ? (parsed as { error: string }).error
        : `sendRequest failed with status ${resp.status}`;
    throw new Error(errorMessage);
  }
  return parsed as Record<string, unknown>;
};

/** One in-flight `insomnia.sendRequest()`: the VM promise the script is holding, plus its fetch. */
interface BridgeCall {
  deferred: QuickJSDeferredPromise;
  controller: AbortController;
}

type BridgeCalls = ReturnType<typeof createBridgeCalls>;

/**
 * Owns every `insomnia.sendRequest()` still waiting on the host.
 *
 * This registry exists because of how `vm.newPromise()` allocates: each deferred holds THREE
 * JSValues — the promise plus its `resolve`/`reject` functions — and quickjs-emscripten frees the
 * two functions only from inside `resolve()`/`reject()`. A deferred that is never settled therefore
 * keeps two live function objects in the runtime, and `JS_FreeRuntime` aborts the whole WASM module
 * on `assert(list_empty(&rt->gc_obj_list))` — a native Emscripten abort rather than a catchable
 * error, so it takes the script worker down instead of surfacing as a script failure.
 *
 * Rather than leave that invariant to each callback, the run owns the set: `driveTaskToCompletion`
 * drains it before finishing (so a fire-and-forget `sendRequest(url, callback)` still gets its
 * callback called), and `abandonAll` guarantees it is empty before `vm.dispose()`.
 */
const createBridgeCalls = () => {
  const open = new Set<BridgeCall>();

  return {
    get size(): number {
      return open.size;
    },

    add(call: BridgeCall): void {
      open.add(call);
    },

    /** Called once a call has settled the VM promise itself; nothing left to clean up. */
    close(call: BridgeCall): void {
      open.delete(call);
    },

    /**
     * Abort the bridge fetch for every call still open and free its deferred, so the run can dispose
     * the context safely. Aborting only stops this worker waiting on the fetch: the protocol handler
     * does not watch the request's signal, so a curl request already started in the main process
     * still runs to completion. `dispose()` frees the resolve/reject functions without settling the
     * VM promise, which is all that has to have happened before the runtime goes.
     *
     * Calls are only still open here when the run failed or timed out — on success
     * `driveTaskToCompletion` has already drained them all — so the script is deliberately not
     * notified. Pumping the VM at this point could resume a still-pending `__task`, and
     * `vm.resolvePromise`'s reject callback would then `dup()` the error into a host promise nobody
     * is listening to — an undisposed handle, i.e. the same abort by another route.
     */
    abandonAll(): void {
      open.forEach(({ deferred, controller }) => {
        controller.abort();
        deferred.dispose();
      });
      open.clear();
    },
  };
};

/** Registers the async `__sendRequest(bodyJson)` bridge backing `insomnia.sendRequest()` in BOOTSTRAP. */
const installSendRequestBridge = (vm: QuickJSContext, calls: BridgeCalls, authToken?: string): void => {
  let totalResponseChars = 0;
  const fn = vm.newFunction('__sendRequest', bodyHandle => {
    const bodyJson = vm.getString(bodyHandle);
    const call: BridgeCall = { deferred: vm.newPromise(), controller: new AbortController() };
    calls.add(call);

    // `Promise.resolve().then(...)` defers the real fetch() call by one microtask tick so it never
    // runs while still nested inside this C-to-JS callback frame — matching plugin-tag-sandbox.ts's
    // installHostBridge, the proven-working equivalent for the template-tag sandbox.
    Promise.resolve()
      .then(() => sendRequestViaFetch(bodyJson, call.controller.signal, authToken))
      .then(value => {
        // Checked before anything is pushed into the VM; an over-limit response rejects the script's
        // promise instead, via the same `{ ok: false, error }` envelope as any other failure.
        const envelope = JSON.stringify({ ok: true, value });
        if (envelope.length > MAX_RESPONSE_ENVELOPE_CHARS) {
          throw new Error(`sendRequest: response is too large (limit ${MAX_RESPONSE_ENVELOPE_CHARS} characters)`);
        }
        if (totalResponseChars + envelope.length > MAX_RESPONSE_TOTAL_CHARS) {
          throw new Error(
            `sendRequest: the script's total response size exceeds the limit (${MAX_RESPONSE_TOTAL_CHARS} characters)`,
          );
        }
        totalResponseChars += envelope.length;
        return envelope;
      })
      .then(
        envelope => settleCall(vm, calls, call, envelope),
        err =>
          settleCall(
            vm,
            calls,
            call,
            JSON.stringify({ ok: false, error: err instanceof Error ? err.message : String(err) }),
          ),
      );

    // The settled VM promise schedules a job; pump it so the awaiting script resumes.
    call.deferred.settled.then(() => {
      if (vm.alive) {
        // executePendingJobs() returns a DisposableResult — on failure its `.error` is a live
        // QuickJSHandle that leaks if the result is discarded rather than disposed.
        vm.runtime.executePendingJobs().dispose();
      }
    });

    return call.deferred.handle;
  });
  setGlobal(vm, '__sendRequest', fn);
};

/**
 * Hand a host response back to the script, unless the run already abandoned this call.
 *
 * `abandonAll` aborts and frees anything outstanding, so by the time a cancelled fetch rejects
 * here the deferred is dead and there is nothing to do. Touching a disposed context would throw
 * `QuickJSUseAfterFree` synchronously inside this `.then`, i.e. an unhandled rejection in the
 * worker, so both guards matter.
 */
const settleCall = (vm: QuickJSContext, calls: BridgeCalls, call: BridgeCall, value: string): void => {
  if (!vm.alive || !call.deferred.alive) {
    return;
  }
  const handle = vm.newString(value);
  call.deferred.resolve(handle);
  handle.dispose();
  calls.close(call);
};

/** Registers `<getName>(key)`/`<setName>(key, jsonValue)` host functions backed by a plain object. */
const installKeyValueBridge = (
  vm: QuickJSContext,
  getName: string,
  setName: string,
  store: Record<string, unknown>,
): void => {
  const getFn = vm.newFunction(getName, keyHandle => {
    const key = vm.getString(keyHandle);
    const value = Object.prototype.hasOwnProperty.call(store, key) ? store[key] : null;
    return vm.newString(JSON.stringify(value));
  });
  setGlobal(vm, getName, getFn);

  const setFn = vm.newFunction(setName, (keyHandle, valueHandle) => {
    const key = vm.getString(keyHandle);
    if (DANGEROUS_BRIDGE_KEYS.has(key)) {
      return;
    }
    const rawValue = vm.getString(valueHandle);
    try {
      store[key] = JSON.parse(rawValue);
    } catch {
      store[key] = rawValue;
    }
  });
  setGlobal(vm, setName, setFn);
};

/**
 * Registers `__perfNow()`, the host's `performance.now()`, which BOOTSTRAP captures for timing
 * `insomnia.test()` and then removes from globalThis.
 *
 * The VM has no `performance` global. Its `Date.now()` only resolves whole milliseconds, so most
 * tests would report an `executionTime` of 0, which the Test Results pane renders as "< 0.1". The
 * hidden window's `test.ts` uses `performance.now()`, so this keeps the two engines' values
 * comparable. A call crosses the bridge in about 2 µs, well below the pane's 0.1 ms resolution.
 */
const installClock = (vm: QuickJSContext): void => {
  setGlobal(
    vm,
    '__perfNow',
    vm.newFunction('__perfNow', () => vm.newNumber(performance.now())),
  );
};

const setGlobal = (vm: QuickJSContext, name: string, handle: QuickJSHandle): void => {
  // setProp does NOT take ownership of handle — it must still be disposed here, or the VM leaks
  // it and asserts ("gc_obj_list" non-empty) when the runtime is later disposed.
  vm.setProp(vm.global, name, handle);
  handle.dispose();
};

const setGlobalString = (vm: QuickJSContext, name: string, value: string): void => {
  const handle = vm.newString(value);
  setGlobal(vm, name, handle);
};

const evalOrThrow = (vm: QuickJSContext, code: string, filename: string): void => {
  const result = vm.evalCode(code, filename);
  if (result.error) {
    const errData = vm.dump(result.error);
    result.error.dispose();
    throw toError(errData);
  }
  if ('value' in result) {
    result.value.dispose();
  }
};

/**
 * Drives `globalThis.__task` (a VM promise wrapping the user script) to completion, then drains any
 * bridge work the script left in flight.
 *
 * `__task` settling only means the script's top-level body finished. A script that calls an async
 * function without awaiting it (`testBridge();`), or uses the Postman-style
 * `insomnia.sendRequest(url, callback)` form (which returns `undefined`), settles `__task` while its
 * request is still outstanding. Tearing the VM down then would silently kill the continuation — no
 * code after the `await`, no `catch`, no callback. The hidden-window path avoids this with
 * `__bridgeSettle__`; the drain below is the equivalent, bounded by the same deadline.
 */
const driveTaskToCompletion = async (
  vm: QuickJSContext,
  calls: BridgeCalls,
  deadline: number,
  timeoutMs: number,
): Promise<void> => {
  const taskHandle = vm.getProp(vm.global, '__task');
  const resultPromise = vm.resolvePromise(taskHandle);
  taskHandle.dispose();

  let settled: Awaited<typeof resultPromise> | undefined;
  resultPromise.then(result => {
    settled = result;
  });

  while (!settled) {
    // See installSendRequestBridge's identical call for why the result must be disposed, not
    // discarded: on failure its `.error` is a live QuickJSHandle that otherwise leaks.
    vm.runtime.executePendingJobs().dispose();
    if (settled) {
      break;
    }
    if (Date.now() > deadline) {
      throw new Error(`Executing script timeout: ${timeoutMs}`);
    }
    await new Promise(resolve => setTimeout(resolve, 0));
  }

  if (settled.error) {
    const errData = vm.dump(settled.error);
    settled.error.dispose();
    throw toError(errData);
  }
  if ('value' in settled) {
    settled.value.dispose();
  }

  // Only reached on success: a script error above wins and skips the drain. A continuation that
  // issues another sendRequest re-populates `calls`, so chains are followed to the end. Every bridge
  // settle is followed by a full job pump (see installSendRequestBridge), so the job queue is
  // normally empty by the time this loop checks it; `hasPendingJob()` is a backstop, not the main
  // signal. Anything still open at the deadline fails the run, and `abandonAll` aborts it at teardown.
  while (calls.size > 0 || vm.runtime.hasPendingJob()) {
    vm.runtime.executePendingJobs().dispose();
    if (calls.size === 0 && !vm.runtime.hasPendingJob()) {
      break;
    }
    if (Date.now() > deadline) {
      throw new Error(`Executing script timeout: ${timeoutMs}`);
    }
    await new Promise(resolve => setTimeout(resolve, 0));
  }
};

const toError = (data: unknown): Error => {
  if (data && typeof data === 'object' && 'message' in data) {
    const { message, name, stack } = data as { message?: string; name?: string; stack?: string };
    const err = new Error(message ?? 'QuickJS sandbox error');
    if (name) {
      err.name = name;
    }
    if (stack) {
      err.stack = stack;
    }
    return err;
  }
  return new Error(typeof data === 'string' ? data : JSON.stringify(data));
};
