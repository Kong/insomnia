import { models } from 'insomnia-data';
import { afterEach, describe, expect, it, vi } from 'vitest';

import type { RequestContext } from '../../../insomnia-scripting-environment/src/objects/interfaces';
import { getQuickJSModule } from '../templating/sandbox/quickjs-runtime';
import { RESERVED_ENVIRONMENT_KEYS, runScriptInQuickJs } from './quickjs-script-engine';

const baseContext = (): RequestContext => ({
  request: { _id: 'req_1', name: 'Test request', url: 'https://example.com' } as any,
  timelinePath: '',
  environment: { id: 'env_1', name: 'Base Environment', data: { foo: 'bar' } },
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

describe('runScriptInQuickJs', () => {
  it('reads and writes environment variables', async () => {
    const context = baseContext();

    const result = await runScriptInQuickJs({
      script: `
        const current = insomnia.environment.get('foo');
        insomnia.environment.set('foo', current + '-updated');
        insomnia.environment.set('newKey', 42);
      `,
      context,
    });

    expect(result.environment.data).toEqual({ foo: 'bar-updated', newKey: 42 });
  });

  it('unsets an environment variable, like the hidden-window Environment.unset', async () => {
    const context = baseContext();

    const result = await runScriptInQuickJs({
      script: `
        insomnia.environment.set('temp', 1);
        insomnia.environment.unset('temp');
        insomnia.environment.unset('foo');
        insomnia.environment.unset('never-set');
      `,
      context,
    });

    expect(result.environment.data).toEqual({});
  });

  it('writes to the base environment and logs the hidden-window warning when no sub-environment is selected', async () => {
    // baseContext() selects no sub-environment: environment and baseEnvironment are both env_1.
    const result = await runScriptInQuickJs({ script: `insomnia.environment.set('added', 1);`, context: baseContext() });

    expect(result.baseEnvironment).toEqual({ id: 'env_1', name: 'Base Environment', data: { foo: 'bar', added: 1 } });
    expect(result.logs[0]).toContain('No environment is selected');
  });

  it('leaves the base environment alone when a sub-environment is selected', async () => {
    const context = baseContext();
    context.environment = { id: 'env_sub', name: 'Sub Environment', data: { foo: 'bar' } };

    const result = await runScriptInQuickJs({ script: `insomnia.environment.set('added', 1);`, context });

    expect(result.environment.data).toEqual({ foo: 'bar', added: 1 });
    expect(result.baseEnvironment).toEqual({ id: 'env_1', name: 'Base Environment', data: {} });
    expect(context.baseEnvironment.data).toEqual({});
    expect(result.logs.some(row => row.includes('No environment is selected'))).toBe(false);
  });

  it('reads and writes transient variables', async () => {
    const context = baseContext();

    const result = await runScriptInQuickJs({
      script: `insomnia.variables.set('count', (insomnia.variables.get('count') ?? 0) + 1);`,
      context,
    });

    expect(result.transientVariables?.data).toEqual({ count: 1 });
  });

  it('exposes a read-only insomnia.request', async () => {
    const context = baseContext();

    const result = await runScriptInQuickJs({
      script: `insomnia.environment.set('requestName', insomnia.request.name);`,
      context,
    });

    expect((result.environment.data as Record<string, unknown>).requestName).toBe('Test request');
  });

  it('silently ignores attempts to mutate insomnia.request instead of faking success', async () => {
    const context = baseContext();

    const result = await runScriptInQuickJs({
      script: `
        insomnia.request.name = 'mutated';
        insomnia.environment.set('nameAfterMutationAttempt', insomnia.request.name);
      `,
      context,
    });

    expect((result.environment.data as Record<string, unknown>).nameAfterMutationAttempt).toBe('Test request');
  });

  it('captures console output into logs', async () => {
    const context = baseContext();

    const result = await runScriptInQuickJs({
      script: `console.log('hello from quickjs');`,
      context,
    });

    expect(result.logs.some(row => row.includes('hello from quickjs'))).toBe(true);
  });

  it('propagates script errors with a useful message', async () => {
    const context = baseContext();

    await expect(runScriptInQuickJs({ script: 'throw new Error("boom");', context })).rejects.toThrow('boom');
  });

  it('does not let a "__proto__" key rewire the returned environment data\'s own prototype', async () => {
    const context = baseContext();

    const result = await runScriptInQuickJs({
      script: `
        insomnia.environment.set('__proto__', { polluted: true });
        insomnia.environment.set('after', 'marker');
      `,
      context,
    });

    expect(Object.getPrototypeOf(result.environment.data)).toBe(Object.prototype);
    expect((result.environment.data as Record<string, unknown>).polluted).toBeUndefined();
    expect((result.environment.data as Record<string, unknown>).after).toBe('marker');
    // The shared Object.prototype itself stays untouched.
    expect(({} as Record<string, unknown>).polluted).toBeUndefined();
  });

  it('does not let a "constructor"/"prototype" key rewire the returned environment data', async () => {
    const context = baseContext();

    const result = await runScriptInQuickJs({
      script: `
        insomnia.environment.set('constructor', { polluted: true });
        insomnia.environment.set('prototype', { polluted: true });
      `,
      context,
    });

    expect(typeof result.environment.data.constructor).not.toBe('object');
    expect((result.environment.data as Record<string, unknown>).prototype).toBeUndefined();
  });

  it("keeps globalThis limited to standard intrinsics and this sandbox's own bridged names", async () => {
    const context = baseContext();

    // Reports host globals and the full globalThis property list back through
    // insomnia.environment.set — the only channel available — for the assertions below.
    const result = await runScriptInQuickJs({
      script: `
        const hostGlobals = [
          'require', 'process', 'module', 'exports', '__dirname', '__filename',
          'Deno', 'Bun', 'window', 'document', 'fetch', 'XMLHttpRequest', 'WebSocket',
          'Buffer', 'setTimeout', 'setInterval', 'setImmediate', 'WebAssembly',
          'importScripts', 'postMessage',
        ];
        const leaked = hostGlobals.filter(name => typeof globalThis[name] !== 'undefined');
        insomnia.environment.set('leakedHostGlobals', leaked);
        insomnia.environment.set('sandboxGlobalNames', Object.getOwnPropertyNames(globalThis));
      `,
      context,
    });

    const data = result.environment.data as Record<string, unknown>;
    expect(data.leakedHostGlobals).toEqual([]);

    // Baseline: what a bare QuickJS context exposes on globalThis with no bootstrap, derived
    // dynamically so it can't go stale as the vendored QuickJS version changes.
    const QuickJS = await getQuickJSModule();
    const bareVm = QuickJS.newContext();
    let bareGlobalNames: string[];
    try {
      const dumped = bareVm.evalCode('Object.getOwnPropertyNames(globalThis)');
      if (dumped.error) {
        dumped.error.dispose();
        throw new Error("failed to enumerate a bare QuickJS context's globals");
      }
      bareGlobalNames = bareVm.dump(dumped.value) as string[];
      dumped.value.dispose();
    } finally {
      bareVm.dispose();
    }
    const baseline = new Set(bareGlobalNames);

    // Anything else reachable on globalThis fails this assertion instead of shipping silently.
    const ALLOWED_EXTRA_GLOBALS = new Set([
      'console',
      '__sendRequest',
      '__task',
      'insomnia',
      '$',
      '__testResults',
      '__testPromises',
    ]);
    const unexpectedGlobals = (data.sandboxGlobalNames as string[]).filter(
      name => !baseline.has(name) && !ALLOWED_EXTRA_GLOBALS.has(name),
    );
    expect(unexpectedGlobals).toEqual([]);
  });

  it('produces the intended timeout error, not a crash, when a script awaits a promise that never resolves', async () => {
    const context = baseContext();
    context.settings = { timeout: 30 } as any;

    await expect(runScriptInQuickJs({ script: 'await new Promise(() => {});', context })).rejects.toThrow(
      /Executing script timeout: 30/,
    );

    // A later, unrelated run must still complete normally afterward.
    const laterContext = baseContext();
    const laterResult = await runScriptInQuickJs({
      script: `insomnia.environment.set('ranCleanly', true);`,
      context: laterContext,
    });
    expect((laterResult.environment.data as Record<string, unknown>).ranCleanly).toBe(true);
  });
});

describe('runScriptInQuickJs environment and variable bridges', () => {
  const VAULT_KEY = models.environment.vaultEnvironmentPath;
  const contextWithVault = (): RequestContext => {
    const context = baseContext();
    context.environment = { ...context.environment, data: { foo: 'bar', [VAULT_KEY]: { token: 'encrypted' } } };
    return context;
  };

  it('reserves the key vault secrets are stored under', () => {
    expect(RESERVED_ENVIRONMENT_KEYS).toEqual(new Set([VAULT_KEY]));
  });

  it('keeps the raw bridge functions out of reach of the script', async () => {
    const result = await runScriptInQuickJs({
      script: `
        const names = ['__envGet', '__envSet', '__envUnset', '__varGet', '__varSet'];
        insomnia.environment.set('reachable', names.filter(name => typeof globalThis[name] !== 'undefined'));
      `,
      context: baseContext(),
    });

    expect((result.environment.data as Record<string, unknown>).reachable).toEqual([]);
  });

  it('lets a script read the vault key but not set or unset it, and says so in the console', async () => {
    const result = await runScriptInQuickJs({
      script: `
        insomnia.environment.set('readVault', insomnia.environment.get('${VAULT_KEY}'));
        insomnia.environment.set('${VAULT_KEY}', { token: 'replaced' });
        insomnia.environment.unset('${VAULT_KEY}');
        insomnia.environment.unset('foo');
      `,
      context: contextWithVault(),
    });

    expect(result.environment.data).toEqual({ readVault: { token: 'encrypted' }, [VAULT_KEY]: { token: 'encrypted' } });
    // Each log row is a JSON line whose `value` is the logged text.
    const messages = result.logs.map(row => JSON.parse(row).value as string);
    expect(messages).toContain(`warn: insomnia.environment.set: "${VAULT_KEY}" is reserved and was not changed.`);
    expect(messages).toContain(`warn: insomnia.environment.unset: "${VAULT_KEY}" is reserved and was not removed.`);
  });

  it('throws in the script for an environment value over 1 MiB of JSON, which the script can catch', async () => {
    const result = await runScriptInQuickJs({
      script: `
        try {
          insomnia.environment.set('big', 'x'.repeat(1024 * 1024));
        } catch (e) {
          insomnia.environment.set('error', e.message);
        }
        // Exactly 1 MiB of JSON once quoted.
        insomnia.environment.set('fits', 'x'.repeat(1024 * 1024 - 2));
      `,
      context: baseContext(),
    });

    const data = result.environment.data as Record<string, unknown>;
    expect(data.big).toBeUndefined();
    expect(data.error).toBe('insomnia.environment.set: the value for "big" is too large (limit 1 MiB).');
    expect((data.fits as string).length).toBe(1024 * 1024 - 2);
  });
});

describe('runScriptInQuickJs sendRequest bridge', () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  const stubFetchOnce = (response: { ok: boolean; status?: number; body: unknown }) => {
    const fetchMock = vi.fn().mockResolvedValue({
      ok: response.ok,
      status: response.status ?? (response.ok ? 200 : 500),
      text: () => Promise.resolve(JSON.stringify(response.body)),
    });
    vi.stubGlobal('fetch', fetchMock);
    return fetchMock;
  };

  it('sends a real request through the bridge and resolves with a response object', async () => {
    stubFetchOnce({
      ok: true,
      body: {
        code: 200,
        status: 'OK',
        headers: [{ name: 'content-type', value: 'application/json' }],
        body: '{"hello":"world"}',
        responseTime: 12,
      },
    });
    const context = baseContext();

    const result = await runScriptInQuickJs({
      script: `
        const response = await insomnia.sendRequest('https://example.com');
        insomnia.environment.set('code', response.code);
        insomnia.environment.set('parsedBody', response.json());
      `,
      context,
    });

    expect(result.environment.data).toMatchObject({ code: 200, parsedBody: { hello: 'world' } });
  });

  it('sends the auth token as a header on the bridge fetch call', async () => {
    const fetchMock = stubFetchOnce({
      ok: true,
      body: { code: 204, status: 'No Content', headers: [], body: '', responseTime: 1 },
    });
    const context = baseContext();

    await runScriptInQuickJs({
      script: `await insomnia.sendRequest('https://example.com');`,
      context,
      authToken: 'super-secret-token',
    });

    expect(fetchMock).toHaveBeenCalledWith(
      'insomnia-templating-worker-database://network.sendrequestwithoutsideeffects',
      expect.objectContaining({ headers: { 'x-insomnia-templating-auth': 'super-secret-token' } }),
    );
  });

  it('normalizes a bare URL string request with an explicit empty headers array', async () => {
    // Regression: the host handler (network.sendRequestWithoutSideEffects) does not default
    // `headers` itself — omitting it here crashes createConfiguredCurlInstance's
    // `headers.find(...)` user-agent lookup with "Cannot read properties of undefined".
    const fetchMock = stubFetchOnce({
      ok: true,
      body: { code: 200, status: 'OK', headers: [], body: '', responseTime: 1 },
    });
    const context = baseContext();

    await runScriptInQuickJs({ script: `await insomnia.sendRequest('https://example.com');`, context });

    const sentBody = JSON.parse(fetchMock.mock.calls[0][1].body);
    expect(sentBody.options.request).toEqual({ url: 'https://example.com', method: 'GET', headers: [] });
  });

  it('normalizes a plain-object request with headers and a string body', async () => {
    const fetchMock = stubFetchOnce({
      ok: true,
      body: { code: 200, status: 'OK', headers: [], body: '', responseTime: 1 },
    });
    const context = baseContext();

    await runScriptInQuickJs({
      script: `
        await insomnia.sendRequest({
          url: 'https://example.com/items',
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: '{"a":1}',
        });
      `,
      context,
    });

    const sentBody = JSON.parse(fetchMock.mock.calls[0][1].body);
    expect(sentBody).toEqual({
      options: {
        request: {
          url: 'https://example.com/items',
          method: 'POST',
          headers: [{ name: 'Content-Type', value: 'application/json' }],
          body: { mimeType: 'text/plain', text: '{"a":1}' },
        },
        caCertficatePath: null,
      },
    });
  });

  it('normalizes RequestOptions-shaped input: singular "header" with {key, value} entries and a Url-like object', async () => {
    const fetchMock = stubFetchOnce({
      ok: true,
      body: { code: 200, status: 'OK', headers: [], body: '', responseTime: 1 },
    });
    const context = baseContext();

    await runScriptInQuickJs({
      script: `
        await insomnia.sendRequest({
          url: { toString: () => 'https://example.com/items' },
          method: 'POST',
          header: [{ key: 'Content-Type', value: 'application/json' }],
        });
      `,
      context,
    });

    const sentBody = JSON.parse(fetchMock.mock.calls[0][1].body);
    expect(sentBody.options.request).toEqual({
      url: 'https://example.com/items',
      method: 'POST',
      headers: [{ name: 'Content-Type', value: 'application/json' }],
      body: undefined,
    });
  });

  it('rejects with a clear error, not a raw SyntaxError, when the bridge returns a non-JSON body', async () => {
    const fetchMock = vi.fn().mockResolvedValue({ ok: true, status: 200, text: () => Promise.resolve('not json') });
    vi.stubGlobal('fetch', fetchMock);
    const context = baseContext();

    await expect(
      runScriptInQuickJs({ script: `await insomnia.sendRequest('https://example.com');`, context }),
    ).rejects.toThrow(/non-JSON response/);
  });

  it('rejects with a status-based error, not a raw SyntaxError, when a failed response has a non-JSON body', async () => {
    const fetchMock = vi
      .fn()
      .mockResolvedValue({ ok: false, status: 502, text: () => Promise.resolve('<html>Bad Gateway</html>') });
    vi.stubGlobal('fetch', fetchMock);
    const context = baseContext();

    await expect(
      runScriptInQuickJs({ script: `await insomnia.sendRequest('https://example.com');`, context }),
    ).rejects.toThrow(/sendRequest failed with status 502/);
  });

  it("reports a usable callback error message even when the rejection is a raw SyntaxError, not the bridge's own Error", async () => {
    // The callback handler's `err && err.message` guard should hold for any thrown error shape, not
    // just the bridge's own `throw new Error(envelope.error)` — exercise it via a JSON.parse failure
    // on the envelope itself, a different error-generation path than the "bridge-reported error" test.
    const fetchMock = vi.fn().mockResolvedValue({ ok: true, status: 200, text: () => Promise.resolve('not json') });
    vi.stubGlobal('fetch', fetchMock);
    const context = baseContext();

    const result = await runScriptInQuickJs({
      script: `
        await new Promise((resolve) => {
          insomnia.sendRequest('https://example.com', (error) => {
            insomnia.environment.set('callbackErrorIsNonEmptyString', typeof error === 'string' && error.length > 0);
            resolve();
          });
        });
      `,
      context,
    });

    expect((result.environment.data as Record<string, unknown>).callbackErrorIsNonEmptyString).toBe(true);
  });

  it('supports the Postman-style (error, response) callback signature', async () => {
    stubFetchOnce({ ok: true, body: { code: 200, status: 'OK', headers: [], body: 'ok', responseTime: 1 } });
    const context = baseContext();

    const result = await runScriptInQuickJs({
      script: `
        await new Promise((resolve) => {
          insomnia.sendRequest('https://example.com', (error, response) => {
            insomnia.environment.set('callbackError', error ?? null);
            insomnia.environment.set('callbackBody', response ? response.body : null);
            resolve();
          });
        });
      `,
      context,
    });

    expect(result.environment.data).toMatchObject({ callbackError: null, callbackBody: 'ok' });
  });

  it('rejects with the bridge-reported error when the host handler fails', async () => {
    stubFetchOnce({ ok: false, status: 500, body: { error: 'DNS resolution failed' } });
    const context = baseContext();

    await expect(
      runScriptInQuickJs({ script: `await insomnia.sendRequest('https://unreachable.invalid');`, context }),
    ).rejects.toThrow('DNS resolution failed');
  });

  it('reports the bridge error to the callback instead of throwing when a callback is given', async () => {
    stubFetchOnce({ ok: false, status: 500, body: { error: 'DNS resolution failed' } });
    const context = baseContext();

    const result = await runScriptInQuickJs({
      script: `
        await new Promise((resolve) => {
          insomnia.sendRequest('https://unreachable.invalid', (error) => {
            insomnia.environment.set('callbackError', error);
            resolve();
          });
        });
      `,
      context,
    });

    expect((result.environment.data as Record<string, unknown>).callbackError).toBe('DNS resolution failed');
  });
});

describe('runScriptInQuickJs insomnia.test()', () => {
  // Both forms are common in real scripts: awaiting each test, or registering them and letting the
  // run wait for them at the end. Results are recorded as tests complete, so without awaits the two
  // failing tests come first: a test body that throws synchronously is caught straight away, while a
  // passing one is recorded a microtask later. The hidden window's test.ts produces the same order.
  it.each([
    ['awaited', 'await ', ['passes', 'fails with a message', 'throws']],
    ['not awaited', '', ['fails with a message', 'throws', 'passes']],
  ])('records pass, fail-with-message, and throw in one requestTestResults array (%s)', async (_, maybeAwait, order) => {
    const context = baseContext();

    const result = await runScriptInQuickJs({
      script: `
        ${maybeAwait}insomnia.test('passes', () => {
          insomnia.expect(200).to.eql(200);
        });
        ${maybeAwait}insomnia.test('fails with a message', () => {
          insomnia.expect(199).to.eql(200);
        });
        ${maybeAwait}insomnia.test('throws', () => {
          throw new Error('boom');
        });
      `,
      context,
    });

    expect(result.requestTestResults?.map(r => r.testCase)).toEqual(order);
    const byName = Object.fromEntries((result.requestTestResults ?? []).map(r => [r.testCase, r]));
    expect(byName.passes).toMatchObject({ status: 'passed' });
    expect(byName['fails with a message']).toMatchObject({
      status: 'failed',
      errorMessage: expect.stringContaining('expected 199 to deeply equal 200'),
    });
    expect(byName.throws).toMatchObject({
      status: 'failed',
      errorMessage: expect.stringContaining('boom'),
    });
  });

  it('records results in completion order, like the hidden-window test.ts', async () => {
    const result = await runScriptInQuickJs({
      script: `
        insomnia.test('registered first, finishes last', async () => {
          await Promise.resolve();
          await Promise.resolve();
        });
        insomnia.test('registered second, finishes first', () => {});
      `,
      context: baseContext(),
    });

    expect(result.requestTestResults?.map(r => r.testCase)).toEqual([
      'registered second, finishes first',
      'registered first, finishes last',
    ]);
  });

  it('records an async test that fails after an await', async () => {
    const result = await runScriptInQuickJs({
      script: `
        insomnia.test('fails after an await', async () => {
          await Promise.resolve();
          insomnia.expect(1).to.equal(2);
        });
      `,
      context: baseContext(),
    });

    expect(result.requestTestResults).toEqual([
      expect.objectContaining({
        testCase: 'fails after an await',
        status: 'failed',
        errorMessage: expect.stringContaining('expected 1 to equal 2'),
      }),
    ]);
  });

  it('records tests from every level of a script joined from collection, folder and request scripts', async () => {
    // The shape network.ts builds: each ancestor's script wrapped in its own async function, awaited
    // in order, from the collection down to the request.
    const levelScripts = [
      `insomnia.test('collection', () => {});`,
      `insomnia.test('folder', () => {});`,
      `await insomnia.test('request', () => {});`,
    ];
    const script = levelScripts
      .map(
        (levelScript, i) => `const fn${i} = async ()=>{
        ${levelScript}
      }
      await fn${i}();
  `,
      )
      .join('\n');

    const result = await runScriptInQuickJs({ script, context: baseContext() });

    expect(result.requestTestResults?.map(r => r.testCase)).toEqual(['collection', 'folder', 'request']);
  });

  it('records a test registered from inside another test', async () => {
    const result = await runScriptInQuickJs({
      script: `
        insomnia.test('outer', () => {
          insomnia.test('inner', () => {});
        });
      `,
      context: baseContext(),
    });

    expect(result.requestTestResults?.map(r => r.testCase).sort()).toEqual(['inner', 'outer']);
    expect(result.requestTestResults?.every(r => r.status === 'passed')).toBe(true);
  });

  it('records a test whose second argument is not a function as failed', async () => {
    const result = await runScriptInQuickJs({
      script: `insomnia.test('no body', 'not a function');`,
      context: baseContext(),
    });

    // The TypeError text comes from the engine, so it differs from V8's in the hidden window; only
    // the error type is asserted.
    expect(result.requestTestResults).toEqual([
      expect.objectContaining({ testCase: 'no body', status: 'failed', errorMessage: expect.stringMatching(/TypeError/) }),
    ]);
  });

  it('fails the run without reporting results when the script throws after registering tests', async () => {
    // The hidden window does the same: a script error fails the run, and its test results are not
    // reported.
    await expect(
      runScriptInQuickJs({
        script: `
          await insomnia.test('registered before the error', () => {});
          throw new Error('after the test');
        `,
        context: baseContext(),
      }),
    ).rejects.toThrow('after the test');
  });

  it('$ is a Postman-compat alias, and chai chains work: type/length/include/oneOf/below/keys/property', async () => {
    const context = baseContext();

    const result = await runScriptInQuickJs({
      script: `
        $.test('happy tests', () => {
          $.expect(200).to.eql(200);
          $.expect('uname').to.be.a('string');
          $.expect('a').to.have.lengthOf(1);
          $.expect('xxx_customer_id_yyy').to.include('customer_id');
          $.expect(201).to.be.oneOf([201, 202]);
          $.expect(199).to.be.below(200);
          $.expect({ a: 1, b: 2 }).to.have.all.keys('a', 'b');
          $.expect({ a: 1, b: 2 }).to.have.any.keys('a', 'b');
          $.expect({ a: 1, b: 2 }).to.not.have.any.keys('c', 'd');
          $.expect({ a: 1 }).to.have.property('a');
          $.expect({ a: 1, b: 2 }).to.be.a('object').that.has.all.keys('a', 'b');
        });
      `,
      context,
    });

    expect(result.requestTestResults).toEqual([
      expect.objectContaining({ testCase: 'happy tests', status: 'passed' }),
    ]);
  });

  it('waits for a test the script body did not await before considering the run done', async () => {
    const context = baseContext();

    const result = await runScriptInQuickJs({
      script: `
        insomnia.test('not awaited', async () => {
          // QuickJS has no timers bridged in; a few microtask hops stand in for "still pending
          // when the script body returns" without depending on one.
          await Promise.resolve().then(() => Promise.resolve()).then(() => Promise.resolve());
          insomnia.expect(1).to.eql(1);
        });
        insomnia.environment.set('reachedEnd', true);
      `,
      context,
    });

    expect((result.environment.data as Record<string, unknown>).reachedEnd).toBe(true);
    expect(result.requestTestResults).toEqual([expect.objectContaining({ testCase: 'not awaited', status: 'passed' })]);
  });

  it('records a skipped test without running its body', async () => {
    const context = baseContext();

    const result = await runScriptInQuickJs({
      script: `insomnia.test.skip('not run', () => { throw new Error('should never execute'); });`,
      context,
    });

    expect(result.requestTestResults).toEqual([
      expect.objectContaining({ testCase: 'not run', status: 'skipped' }),
    ]);
  });

  it('is caught by the script timeout, not a silent hang, when a test never resolves', async () => {
    const context = baseContext();
    context.settings = { timeout: 30 } as any;

    await expect(
      runScriptInQuickJs({
        script: `insomnia.test('never resolves', () => new Promise(() => {}));`,
        context,
      }),
    ).rejects.toThrow(/Executing script timeout: 30/);

    const laterResult = await runScriptInQuickJs({
      script: 'insomnia.environment.set("ranCleanly", true);',
      context: baseContext(),
    });
    expect((laterResult.environment.data as Record<string, unknown>).ranCleanly).toBe(true);
  });

  it('fails the run when the script throws before registering any test', async () => {
    const context = baseContext();

    await expect(
      runScriptInQuickJs({
        script: `
          throw new Error('top-level failure');
          insomnia.test('unreachable', () => {});
        `,
        context,
      }),
    ).rejects.toThrow('top-level failure');
  });

  it('drops expect()\'s custom-message argument, matching the hidden-window insomnia.expect wrapper', async () => {
    const result = await runScriptInQuickJs({
      script: `await insomnia.test('t', () => { insomnia.expect(1, 'custom msg').to.equal(2); });`,
      context: baseContext(),
    });

    expect(result.requestTestResults).toEqual([
      expect.objectContaining({
        status: 'failed',
        errorMessage: 'error: AssertionError: expected 1 to equal 2 | ACTUAL: 1 | EXPECTED: 2',
      }),
    ]);
  });

  it('records a test that throws null or undefined as failed instead of failing the run', async () => {
    const result = await runScriptInQuickJs({
      script: `
        insomnia.test('throws null', () => { throw null; });
        insomnia.test('throws undefined', () => { throw undefined; });
      `,
      context: baseContext(),
    });

    expect(result.requestTestResults).toEqual([
      expect.objectContaining({
        testCase: 'throws null',
        status: 'failed',
        errorMessage: 'error: null | ACTUAL: undefined | EXPECTED: undefined',
      }),
      expect.objectContaining({
        testCase: 'throws undefined',
        status: 'failed',
        errorMessage: 'error: undefined | ACTUAL: undefined | EXPECTED: undefined',
      }),
    ]);
  });

  it('returns a promise from insomnia.test.skip(), like the hidden-window path', async () => {
    const result = await runScriptInQuickJs({
      script: `insomnia.environment.set('skipReturnsPromise', insomnia.test.skip('s') instanceof Promise);`,
      context: baseContext(),
    });

    expect((result.environment.data as Record<string, unknown>).skipReturnsPromise).toBe(true);
  });

  it("times a test with the host's performance.now(), like the hidden-window test.ts", async () => {
    // Each host call advances the clock by a fraction of a millisecond. Date.now() could only ever
    // report whole milliseconds, so an exact fractional result shows the bridged clock is used.
    let clock = 1000;
    const nowSpy = vi.spyOn(performance, 'now').mockImplementation(() => (clock += 0.25));
    try {
      const result = await runScriptInQuickJs({
        script: `await insomnia.test('timed', () => {});`,
        context: baseContext(),
      });

      expect(result.requestTestResults).toEqual([
        expect.objectContaining({ testCase: 'timed', status: 'passed', executionTime: 0.25 }),
      ]);
    } finally {
      nowSpy.mockRestore();
    }
  });

  it.each([
    ['a non-array', `globalThis.__testResults = 'oops';`],
    ['an array of non-objects', `globalThis.__testResults = [1, 'two'];`],
    ['an array of empty objects', `globalThis.__testResults = [{}];`],
    [
      'a result with an unknown status',
      `globalThis.__testResults = [{ testCase: 't', status: 'ok', executionTime: 0, category: 'unknown' }];`,
    ],
    [
      'a result with a non-string errorMessage',
      `globalThis.__testResults = [{ testCase: 't', status: 'failed', executionTime: 0, errorMessage: {}, category: 'unknown' }];`,
    ],
  ])('fails the run with a clear error when the script overwrites the test results with %s', async (_, script) => {
    await expect(runScriptInQuickJs({ script, context: baseContext() })).rejects.toThrow(
      'The script overwrote the insomnia.test() results, so they cannot be reported.',
    );
  });
});

/**
 * `vm.newPromise()` allocates three JSValues — the promise plus its `resolve`/`reject` functions —
 * and quickjs-emscripten frees the latter two only from inside `resolve()`/`reject()`. Disposing the
 * runtime while a bridge promise is still pending therefore leaks two live function objects and
 * trips QuickJS's `assert(list_empty(&rt->gc_obj_list))` in `JS_FreeRuntime`. That is a native
 * Emscripten `abort()`, not a normal exception, so it takes down the whole script worker rather than
 * surfacing as a script error.
 *
 * The earlier bridge tests can't catch it because a `mockResolvedValue` fetch settles inside the
 * same microtask checkpoint as the call, so the deferred is always settled before teardown. These
 * tests deliberately settle the fetch on a *later macrotask* — the only thing real Electron `fetch()`
 * timing adds — and each one aborts the module without the teardown fix in `runScriptInQuickJs`.
 *
 * `runScriptInQuickJs` contains that abort — it catches the faulted `vm.dispose()`, still returns
 * (or rethrows the script's own error), and reports the fault through `onEngineFault` — and a fresh
 * context on the same module keeps working afterwards. So neither the run's outcome nor a later
 * run can detect a leaked handle; every run here goes through `run`, which records faults, and
 * `afterEach` fails the test if any were reported.
 */
describe('runScriptInQuickJs sendRequest bridge teardown', () => {
  const faults: Error[] = [];
  const run = (args: Parameters<typeof runScriptInQuickJs>[0]) =>
    runScriptInQuickJs({ ...args, onEngineFault: err => faults.push(err) });

  afterEach(() => {
    vi.unstubAllGlobals();
    expect(faults.splice(0)).toEqual([]);
  });

  const stubSlowFetch = (delayMs: number) => {
    const fetchMock = vi.fn().mockImplementation(
      () =>
        new Promise(resolve =>
          setTimeout(
            () =>
              resolve({
                ok: true,
                status: 200,
                text: () =>
                  Promise.resolve(
                    JSON.stringify({ code: 200, status: 'OK', headers: [], body: 'late', responseTime: delayMs }),
                  ),
              }),
            delayMs,
          ),
        ),
    );
    vi.stubGlobal('fetch', fetchMock);
    return fetchMock;
  };

  it('waits for a sendRequest the script never awaits, and runs its callback', async () => {
    stubSlowFetch(120);
    const context = baseContext();

    // Postman-style fire-and-forget: the callback form returns undefined, so the script body returns
    // while the request is in flight, but the run must still wait for it (matching the hidden-window
    // path's `__bridgeSettle__`) and deliver the response to the callback.
    const result = await run({
      script: `
        insomnia.sendRequest('https://example.com', (error, response) => {
          insomnia.environment.set('callbackBody', response.body);
        });
        insomnia.environment.set('finished', true);
      `,
      context,
    });

    expect(result.environment.data).toMatchObject({ finished: true, callbackBody: 'late' });

    // A later run still works on the same module.
    const laterResult = await run({
      script: 'insomnia.environment.set("ranCleanly", true);',
      context: baseContext(),
    });
    expect((laterResult.environment.data as Record<string, unknown>).ranCleanly).toBe(true);
  });

  it('waits for a test that awaits a sendRequest in its body', async () => {
    stubSlowFetch(50);

    const result = await run({
      script: `
        insomnia.test('awaits a request', async () => {
          const response = await insomnia.sendRequest('https://example.com');
          insomnia.expect(response.body).to.equal('late');
        });
      `,
      context: baseContext(),
    });

    expect(result.requestTestResults).toEqual([
      expect.objectContaining({ testCase: 'awaits a request', status: 'passed' }),
    ]);
  });

  it('records a test registered from a sendRequest callback, after the script body finished', async () => {
    stubSlowFetch(60);

    // The test is registered only once the response lands, long after the `Promise.all` over
    // `__testPromises` at the end of the script body has resolved, and its body suspends at an
    // `await`. The drain loop is still running because the request was open, and the job pump that
    // follows each bridge settle runs the callback and the test body to completion.
    const result = await run({
      script: `
        insomnia.sendRequest('https://example.com', (error, response) => {
          insomnia.test('late', async () => {
            await Promise.resolve();
            insomnia.expect(response.body).to.equal('late');
          });
        });
      `,
      context: baseContext(),
    });

    expect(result.requestTestResults).toEqual([expect.objectContaining({ testCase: 'late', status: 'passed' })]);
  });

  // INS-3869: an un-awaited async function that awaits sendRequest used to stall forever — the VM
  // was torn down at the first `await`, so neither the continuation nor the `catch` ever ran.
  it('runs the continuation of an un-awaited async function that awaits sendRequest', async () => {
    stubSlowFetch(60);
    const context = baseContext();

    const result = await run({
      script: `
        async function testBridge() {
          try {
            insomnia.environment.set('before', true);
            const res = await insomnia.sendRequest('https://example.com');
            insomnia.environment.set('body', res.body);
            insomnia.environment.set('end', true);
          } catch (e) {
            insomnia.environment.set('caught', e.message);
          }
        }
        testBridge();
      `,
      context,
    });

    expect(result.environment.data).toMatchObject({ before: true, body: 'late', end: true });
  });

  it('runs the catch block of an un-awaited async function when the request fails', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn().mockImplementation(
        () =>
          new Promise((_, reject) => {
            setTimeout(() => reject(new Error('DNS resolution failed')), 40);
          }),
      ),
    );
    const context = baseContext();

    const result = await run({
      script: `
        (async () => {
          try {
            await insomnia.sendRequest('https://unreachable.invalid');
            insomnia.environment.set('end', true);
          } catch (e) {
            insomnia.environment.set('caught', e.message);
          }
        })();
      `,
      context,
    });

    expect(result.environment.data).toMatchObject({ caught: 'DNS resolution failed' });
    expect((result.environment.data as Record<string, unknown>).end).toBeUndefined();
  });

  it('follows a chain of sendRequests issued from an un-awaited continuation', async () => {
    stubSlowFetch(30);
    const context = baseContext();

    const result = await run({
      script: `
        (async () => {
          await insomnia.sendRequest('https://example.com/one');
          await insomnia.sendRequest('https://example.com/two');
          insomnia.environment.set('chainDone', true);
        })();
      `,
      context,
    });

    expect(result.environment.data).toMatchObject({ chainDone: true });
  });

  it('times out while draining an un-awaited sendRequest that never lands in time', async () => {
    stubSlowFetch(2000);
    const context = baseContext();
    context.settings = { timeout: 100 } as any;

    await expect(
      run({
        script: `(async () => { await insomnia.sendRequest('https://example.com'); })();`,
        context,
      }),
    ).rejects.toThrow(/Executing script timeout: 100/);

    const laterResult = await run({
      script: 'insomnia.environment.set("ranCleanly", true);',
      context: baseContext(),
    });
    expect((laterResult.environment.data as Record<string, unknown>).ranCleanly).toBe(true);
  });

  it('aborts the fetch of a sendRequest still outstanding when the run times out', async () => {
    const fetchMock = stubSlowFetch(5000);
    const context = baseContext();
    context.settings = { timeout: 100 } as any;

    await expect(
      run({
        script: `insomnia.sendRequest('https://example.com', () => {});`,
        context,
      }),
    ).rejects.toThrow(/Executing script timeout: 100/);

    // The run failed, but the host request it left behind must not keep running unattended.
    const init = fetchMock.mock.calls[0][1] as RequestInit;
    expect(init.signal?.aborted).toBe(true);
  });

  it('tears down cleanly when the deadline fires while a sendRequest is in flight', async () => {
    stubSlowFetch(2000);
    const context = baseContext();
    context.settings = { timeout: 100 } as any;

    await expect(
      run({ script: `await insomnia.sendRequest('https://example.com');`, context }),
    ).rejects.toThrow(/Executing script timeout: 100/);

    const laterResult = await run({
      script: 'insomnia.environment.set("ranCleanly", true);',
      context: baseContext(),
    });
    expect((laterResult.environment.data as Record<string, unknown>).ranCleanly).toBe(true);
  });

  it('tears down cleanly when the deadline fires with only some of several sendRequests settled', async () => {
    let call = 0;
    vi.stubGlobal(
      'fetch',
      vi.fn().mockImplementation(
        () =>
          new Promise(resolve =>
            // First call answers immediately, second is still outstanding at the deadline.
            setTimeout(
              () =>
                resolve({
                  ok: true,
                  status: 200,
                  text: () =>
                    Promise.resolve(
                      JSON.stringify({ code: 200, status: 'OK', headers: [], body: 'x', responseTime: 1 }),
                    ),
                }),
              call++ === 0 ? 0 : 2000,
            ),
          ),
      ),
    );
    const context = baseContext();
    context.settings = { timeout: 100 } as any;

    await expect(
      run({
        script: `
          const first = await insomnia.sendRequest('https://example.com/one');
          insomnia.sendRequest('https://example.com/two', () => {});
          insomnia.environment.set('firstBody', first.body);
        `,
        context,
      }),
    ).rejects.toThrow(/Executing script timeout: 100/);

    const laterResult = await run({
      script: 'insomnia.environment.set("ranCleanly", true);',
      context: baseContext(),
    });
    expect((laterResult.environment.data as Record<string, unknown>).ranCleanly).toBe(true);
  });
});

/**
 * Allocation-heavy work performed *inside* `runtime.executePendingJobs()` — i.e. anything after the
 * script's first `await` — leaves QuickJS's runtime un-freeable, and `JS_FreeRuntime` then aborts the
 * WASM module on `assert(list_empty(&rt->gc_obj_list))`. A multi-megabyte `insomnia.sendRequest()`
 * response body reaches that size on its own, so it is ordinary usage, not a synthetic case.
 *
 * This is a defect in quickjs-emscripten's **WASM build**, not in QuickJS: the identical vendored
 * engine source built natively is clean well past the failing size at `-O1`/`-O2`/`-Oz`, with and
 * without `-fwrapv`, with `CONFIG_STACK_CHECK`, and with the same raw-context intrinsic subset the
 * shim installs. The WASM builds abort on both the `quickjs` and `quickjs-ng` variants and at both
 * optimization levels. Tracked upstream at
 * https://github.com/justjake/quickjs-emscripten/issues/269. Reproducer, for reference:
 *
 *   const vm = QuickJS.newContext();
 *   vm.evalCode(`Promise.resolve().then(()=>{` +
 *     `const a=[];for(let i=0;i<200000;i++){a.push({i});}globalThis.__n=a.length;});`);
 *   vm.runtime.executePendingJobs().dispose();
 *   vm.dispose();   // Aborted(Assertion failed: list_empty(&rt->gc_obj_list) …)
 *
 * Until it is fixed upstream, the engine contains the damage rather than dying to it: the abort is
 * caught at teardown, the run returns its (already complete, host-side) result, and the caller is
 * told to replace the engine. These tests pin that behaviour.
 */
describe('runScriptInQuickJs large-allocation engine fault', () => {
  it('returns the script result and reports the fault instead of crashing', async () => {
    const faults: Error[] = [];

    const result = await runScriptInQuickJs({
      script: `
        await Promise.resolve();
        const arr = [];
        for (let i = 0; i < 200000; i++) { arr.push({ i }); }
        insomnia.environment.set('len', JSON.parse(JSON.stringify(arr)).length);
      `,
      context: baseContext(),
      onEngineFault: err => faults.push(err),
    });

    // The script's own output is intact — it had already finished before teardown.
    expect((result.environment.data as Record<string, unknown>).len).toBe(200_000);

    // If upstream #269 is fixed, `faults` is empty and this test should be simplified to assert only
    // the result above. Until then the fault must be reported, and explained in the script's logs.
    if (faults.length > 0) {
      expect(faults[0].message).toMatch(/gc_obj_list|Aborted/);
      expect(result.logs.some(row => row.includes('QuickJS engine faulted'))).toBe(true);
    }
  });

  it('runs a later script correctly after a fault', async () => {
    const result = await runScriptInQuickJs({
      script: `
        insomnia.environment.set('sum', [1, 2, 3].reduce((a, b) => a + b, 0));
        insomnia.environment.set('parsed', JSON.parse('{"a":[1,"two"]}'));
      `,
      context: baseContext(),
    });

    expect(result.environment.data).toMatchObject({ sum: 6, parsed: { a: [1, 'two'] } });
  });

  it('is specific to the job context — the same work before any await is fine', async () => {
    const faults: Error[] = [];

    const result = await runScriptInQuickJs({
      script: `
        const arr = [];
        for (let i = 0; i < 300000; i++) { arr.push({ i }); }
        insomnia.environment.set('len', JSON.parse(JSON.stringify(arr)).length);
      `,
      context: baseContext(),
      onEngineFault: err => faults.push(err),
    });

    expect((result.environment.data as Record<string, unknown>).len).toBe(300_000);
    expect(faults).toEqual([]);
  });
});

/**
 * A second, distinct way to trip the same `gc_obj_list` engine assertion as the large-allocation
 * bug above — this one via ordinary unbounded recursion rather than allocation volume, needing no
 * `await` at all, and (unlike that one) fixable from the embedding side: `setMaxStackSize` is a
 * knob `quickjs-emscripten` already exposes for exactly this case.
 *
 * Before the fix: with no explicit stack limit, unbounded recursion overflows the *host* WASM call
 * stack before QuickJS's own bytecode-level stack check can fire. `vm.evalCode()` then throws a
 * plain `RangeError: Maximum call stack size exceeded` synchronously — bypassing both the guest
 * script's own `try/catch` and `evalOrThrow`'s normal `result.error` handling — leaving the
 * runtime's GC object list non-empty. The `finally` block's `vm.dispose()` then throws its own
 * `Aborted(Assertion failed: list_empty(&rt->gc_obj_list) ...)`, which (per ordinary `try/finally`
 * semantics) replaces the original error, so every caller only ever saw the internal engine
 * assertion string, never the real cause.
 */
describe('runScriptInQuickJs deep-recursion handling (runtime stack-size limit)', () => {
  it('surfaces a normal recursion error instead of a raw engine assertion when a script recurses without bound', async () => {
    await expect(
      runScriptInQuickJs({
        script: `
          function recurse(n) { return recurse(n + 1); }
          recurse(0);
        `,
        context: baseContext(),
      }),
    ).rejects.toThrow(/stack overflow/i);
  });

  it('still allows several hundred levels of ordinary, bounded recursion', async () => {
    const result = await runScriptInQuickJs({
      script: `
        function sum(n) { return n <= 0 ? 0 : n + sum(n - 1); }
        insomnia.environment.set('total', sum(500));
      `,
      context: baseContext(),
    });

    expect((result.environment.data as Record<string, unknown>).total).toBe(125_250);
  });

  it('does not corrupt the shared QuickJS module for a later, unrelated script run', async () => {
    await expect(
      runScriptInQuickJs({
        script: `function recurse(n) { return recurse(n + 1); } recurse(0);`,
        context: baseContext(),
      }),
    ).rejects.toThrow();

    const result = await runScriptInQuickJs({
      script: `insomnia.environment.set('ok', 1 + 1);`,
      context: baseContext(),
    });
    expect((result.environment.data as Record<string, unknown>).ok).toBe(2);
  });
});

describe('runScriptInQuickJs repeated runs', () => {
  // The collection runner executes the script once per iteration, each in a fresh VM on the same WASM
  // module, so state must not leak or accumulate from one run to the next.
  it('stays correct and fault-free across 100 consecutive runs', async () => {
    const faults: Error[] = [];

    for (let i = 0; i < 100; i++) {
      const result = await runScriptInQuickJs({
        script: `
          insomnia.test('passes', () => { insomnia.expect(${i}).to.equal(${i}); });
          insomnia.test('fails', () => { insomnia.expect(${i}).to.equal(-1); });
          await insomnia.test('async', async () => { await Promise.resolve(); });
          insomnia.environment.set('iteration', ${i});
        `,
        context: baseContext(),
        onEngineFault: err => faults.push(err),
      });

      // Completion order, as in the hidden window: the synchronous failure is recorded first.
      expect(result.requestTestResults?.map(r => `${r.testCase}:${r.status}`)).toEqual([
        'fails:failed',
        'passes:passed',
        'async:passed',
      ]);
      expect((result.environment.data as Record<string, unknown>).iteration).toBe(i);
    }

    expect(faults).toEqual([]);
  }, 60_000);
});
