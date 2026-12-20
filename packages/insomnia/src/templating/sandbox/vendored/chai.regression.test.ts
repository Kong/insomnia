import { expect as hostChaiExpect } from 'chai';
import { describe, expect, it } from 'vitest';

import type { RequestContext } from '../../../../../insomnia-scripting-environment/src/objects/interfaces';
import { runScriptInQuickJs } from '../../../scripting/quickjs-script-engine';

// Per-lib regression suite (M3) for the sandbox-vendored "chai" bundle. Unlike uuid and ajv, chai is
// not registered in the template-tag sandbox: its only consumer is quickjs-script-engine.ts, which
// binds the bundle's `.expect` as `insomnia.expect`. So this suite runs it through runScriptInQuickJs
// rather than runTagInSandbox.
//
// The point of the bundle is that insomnia.test() failures read the same as in the hidden window,
// which uses the app's own `chai` dependency. So each failing case compares the QuickJS result with
// the same assertion run against that host chai, rather than with a hard-coded string: an upgrade
// that changes a message, or breaks the bundle, fails here.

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

// Each entry is the body of a test, written against `expect`.
const FAILING_ASSERTIONS = [
  'expect(1).to.equal(2)',
  'expect(1).to.not.equal(1)',
  "expect({ a: 1, b: [1, 2] }).to.deep.equal({ a: 1, b: [1, 3] })",
  "expect('abc').to.include('z')",
  'expect([1, 2]).to.have.lengthOf(3)',
  'expect(5).to.be.below(3)',
  'expect(5).to.be.within(1, 3)',
  'expect(1.5).to.be.closeTo(2, 0.1)',
  "expect(null).to.be.a('string')",
  'expect(true).to.be.false',
  'expect(undefined).to.exist',
  'expect([]).to.not.be.empty',
  "expect({ a: 1 }).to.have.property('b')",
  "expect({ a: 1 }).to.have.property('a', 2)",
  "expect({ a: { b: 1 } }).to.have.nested.property('a.c')",
  "expect({ a: 1, b: 2 }).to.have.all.keys('a')",
  'expect(3).to.be.oneOf([1, 2])',
  'expect([1, 2, 3]).to.include.members([4])',
  "expect('hello').to.match(/^bye/)",
  'expect(() => {}).to.throw()',
  "expect(() => { throw new TypeError('boom'); }).to.throw(RangeError)",
  'expect(4).to.satisfy(n => n % 2 === 1)',
];

const PASSING_ASSERTIONS = [
  'expect(1).to.equal(1)',
  "expect({ a: [1, { b: 2 }] }).to.deep.equal({ a: [1, { b: 2 }] })",
  "expect('abc').to.be.a('string').and.include('b')",
  'expect([1, 2, 3]).to.have.lengthOf(3).and.include(2)',
  "expect({ a: 1, b: 2 }).to.have.all.keys('a', 'b')",
  "expect({ a: { b: 1 } }).to.have.nested.property('a.b', 1)",
  'expect(2).to.be.oneOf([1, 2]).and.within(1, 3)',
  "expect(() => { throw new TypeError('boom'); }).to.throw(TypeError, 'boom')",
  'expect(null).to.be.null',
  'expect(undefined).to.be.undefined',
  'expect(NaN).to.be.NaN',
];

/** The hidden-window errorMessage (test.ts's template) for an assertion run against the host's chai. */
const hostErrorMessage = (assertion: string): string => {
  try {
    new Function('expect', assertion)(hostChaiExpect);
  } catch (e: any) {
    return `error: ${e} | ACTUAL: ${e.actual} | EXPECTED: ${e.expected}`;
  }
  throw new Error(`expected the host chai to fail: ${assertion}`);
};

const runInQuickJs = async (assertions: string[]) => {
  const script = assertions
    .map((assertion, i) => `insomnia.test(${JSON.stringify(String(i))}, () => { const expect = insomnia.expect; ${assertion}; });`)
    .join('\n');
  const { requestTestResults } = await runScriptInQuickJs({ script, context: baseContext() });
  return new Map((requestTestResults ?? []).map(result => [result.testCase, result]));
};

describe('chai regression suite (M3 vendored, consumed by the QuickJS script engine)', () => {
  it.each(FAILING_ASSERTIONS)('fails with the same message as the host chai: %s', async assertion => {
    const results = await runInQuickJs([assertion]);

    expect(results.get('0')).toMatchObject({ status: 'failed', errorMessage: hostErrorMessage(assertion) });
  });

  it('passes the assertions the host chai passes', async () => {
    PASSING_ASSERTIONS.forEach(assertion => new Function('expect', assertion)(hostChaiExpect));

    const results = await runInQuickJs(PASSING_ASSERTIONS);

    expect(results.size).toBe(PASSING_ASSERTIONS.length);
    PASSING_ASSERTIONS.forEach((assertion, i) => {
      expect(results.get(String(i)), assertion).toMatchObject({ status: 'passed' });
    });
  });
});
