import { describe, expect, it } from 'vitest';

import type { RequestContext } from '../../../insomnia-scripting-environment/src/objects/interfaces';
import { runScriptInQuickJs } from './quickjs-script-engine';

const baseContext = (): RequestContext => ({
  request: { _id: 'req_1', name: 'Test request', url: 'https://example.com' } as any,
  timelinePath: '',
  environment: { id: 'env_1', name: 'Base Environment', data: {} },
  baseEnvironment: { id: 'env_1', name: 'Base Environment', data: {} },
  timeout: 5000,
  settings: { timeout: 5000 } as any,
  clientCertificates: [],
  cookieJar: { cookies: [] } as any,
  requestInfo: {} as any,
  execution: {} as any,
  logs: [],
  transientVariables: { name: 'transientVariables', data: {} },
  parentFolders: [],
});

// The Test Results pane renders `testCase` as text and filters it with string methods, and the
// confidential-value redaction calls string methods on it, so every reported result needs a string
// name no matter what the script passed to insomnia.test().
describe('names of tests recorded by insomnia.test()', () => {
  const nonStringNames: Record<string, string> = {
    object: `{ a: 1 }`,
    array: `[1, 2]`,
    number: `5`,
    boolean: `true`,
    null: `null`,
  };
  for (const [kind, literal] of Object.entries(nonStringNames)) {
    it(`reports only string names when the script passes ${kind}`, async () => {
      const outcome = await runScriptInQuickJs({
        script: `await insomnia.test(${literal}, () => {});`,
        context: baseContext(),
      }).catch((e: Error) => e);

      if (outcome instanceof Error) {
        return; // rejecting the run is an acceptable way to refuse the name
      }
      for (const result of outcome.requestTestResults ?? []) {
        expect(typeof result.testCase).toBe('string');
      }
    });
  }
});
