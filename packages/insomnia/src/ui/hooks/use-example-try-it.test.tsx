/**
 * @vitest-environment jsdom
 */
import { QueryClient } from '@tanstack/react-query';
import type * as InsomniaData from 'insomnia-data';
import React, { type FC } from 'react';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

// React only allows act() for components when this host flag is set.
(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

interface ResponseOutcome {
  kind: 'response';
  responsePatch: Record<string, unknown>;
  timeline: string[];
}

const testState = vi.hoisted(() => ({
  showError: vi.fn(),
  fetchRequestData: vi.fn(),
  executeHttpRequest: vi.fn(),
  removeResponseFiles: vi.fn(),
  getResponseBodyBuffer: vi.fn(),
  incrementExecutedRequests: vi.fn(),
  getExample: vi.fn(),
  getRequest: vi.fn(),
  flush: vi.fn(),
  pendingSends: [] as ((outcome: unknown) => void)[],
  responseSequence: {} as Record<string, number>,
  queryClient: null as QueryClient | null,
}));

vi.mock('insomnia-data', async importOriginal => {
  const actual = await importOriginal<typeof InsomniaData>();
  return {
    ...actual,
    services: {
      example: { getById: testState.getExample },
      request: { getById: testState.getRequest },
      helpers: {
        removeResponseFiles: testState.removeResponseFiles,
        getResponseBodyBuffer: testState.getResponseBodyBuffer,
      },
      stats: { incrementExecutedRequests: testState.incrementExecutedRequests },
    },
  };
});

vi.mock('~/network/network', () => ({ fetchRequestData: testState.fetchRequestData }));
vi.mock('~/network/execute-http-request', () => ({ executeHttpRequest: testState.executeHttpRequest }));
vi.mock('~/ui/components/modals', () => ({ showError: testState.showError }));
vi.mock('~/ui/utils/example-telemetry', () => ({ trackExampleTryExecuted: vi.fn() }));
vi.mock('./use-example-mutations', () => ({ useFlushExamplePatch: () => testState.flush }));
vi.mock('~/ui/context/app/insomnia-app-data-context', () => ({
  useDBQueryClient: () => testState.queryClient,
}));

import { exampleTryKeys } from '~/common/app-data';
import { REQUEST_CANCELLED_MESSAGE } from '~/network/cancellation.renderer';

import { useTryExample } from './use-example-try-it';

// Minimal renderHook-style harness, matching use-example-mutations.test.tsx.
function renderHook<T>(useHook: () => T) {
  const container = document.createElement('div');
  let root: Root | null = createRoot(container);
  const resultRef: { current: T | null } = { current: null };

  const Consumer: FC = () => {
    resultRef.current = useHook();
    return null;
  };

  act(() => {
    root!.render(<Consumer />);
  });

  return {
    get result() {
      return resultRef.current as T;
    },
    unmount() {
      act(() => {
        root?.unmount();
      });
      root = null;
    },
  };
}

// Cache notifications are scheduled on a macrotask (TanStack's default
// scheduler), so each settle turn has to yield to the timer queue.
const settle = async () => {
  for (let i = 0; i < 10; i++) {
    await act(async () => {
      await new Promise(resolve => setTimeout(resolve, 0));
    });
  }
};

const responseOutcome = (): ResponseOutcome => ({
  kind: 'response',
  responsePatch: { statusCode: 200, statusMessage: 'OK', headers: [], bytesContent: 0, bytesRead: 0 },
  timeline: [],
});

const useTryHooks = () => ({
  a: useTryExample({ requestId: 'req_1', exampleId: 'ex_a' }),
  b: useTryExample({ requestId: 'req_1', exampleId: 'ex_b' }),
});

beforeEach(() => {
  vi.clearAllMocks();
  testState.pendingSends.length = 0;
  testState.responseSequence = {};
  testState.queryClient = new QueryClient();
  testState.fetchRequestData.mockImplementation(
    async (_requestId: string, _environmentId?: string, requestOverride?: { _id: string }) => ({
      timelinePath: 'timeline.ndjson',
      responseId: `res_${requestOverride?._id}_${(testState.responseSequence[requestOverride?._id ?? ''] = (testState.responseSequence[requestOverride?._id ?? ''] ?? 0) + 1)}`,
      environment: { _id: 'env_1' },
    }),
  );
  testState.executeHttpRequest.mockImplementation(
    () =>
      new Promise<unknown>(resolve => {
        testState.pendingSends.push(resolve);
      }),
  );
  testState.getResponseBodyBuffer.mockResolvedValue('');
  testState.removeResponseFiles.mockImplementation(() => Promise.resolve());
  testState.flush.mockResolvedValue(true);
  testState.getExample.mockImplementation(async (exampleId: string) => ({
    _id: exampleId,
    parentId: 'req_1',
    name: exampleId,
    description: '',
    created: 0,
    modified: 0,
    request: {},
  }));
  testState.getRequest.mockResolvedValue({ _id: 'req_1' });
});

afterEach(async () => {
  // Release anything a failed assertion left in flight so the module-level
  // single-flight set cannot leak into the next test.
  for (const resolve of testState.pendingSends.splice(0)) {
    resolve({ kind: 'error', error: 'Request was cancelled' });
  }
  await settle();
});

describe('useTryExample', () => {
  it('tracks sending state and result per example', async () => {
    const hook = renderHook(useTryHooks);
    expect(hook.result.a.state).toBeUndefined();
    expect(hook.result.b.state).toBeUndefined();

    let sendA: Promise<unknown> = Promise.resolve();
    act(() => {
      sendA = hook.result.a.run();
    });
    await settle();
    expect(hook.result.a.state?.isPending).toBe(true);
    expect(hook.result.b.state).toBeUndefined();

    let sendB: Promise<unknown> = Promise.resolve();
    act(() => {
      sendB = hook.result.b.run();
    });
    await settle();
    expect(hook.result.b.state?.isPending).toBe(true);
    expect(testState.executeHttpRequest).toHaveBeenCalledTimes(2);

    testState.pendingSends[0](responseOutcome());
    await sendA;
    await settle();
    expect(hook.result.a.state?.isPending).toBe(false);
    expect(hook.result.a.state?.result?.response._id).toBe('res_ex_a_1');
    // B is untouched by A's completion.
    expect(hook.result.b.state?.isPending).toBe(true);
    expect(hook.result.b.state?.result).toBeUndefined();

    testState.pendingSends[1](responseOutcome());
    await sendB;
    await settle();
    expect(hook.result.b.state?.isPending).toBe(false);
    expect(hook.result.b.state?.result?.response._id).toBe('res_ex_b_1');

    hook.unmount();
  });

  it('keeps state separate when the same hook instance switches examples', async () => {
    // The route component survives :exampleId changes, so one hook instance is
    // reused for every example. State must still follow the id.
    const container = document.createElement('div');
    const root = createRoot(container);
    let currentExampleId = 'ex_a';
    const resultRef: { current: ReturnType<typeof useTryExample> | null } = { current: null };
    const Consumer: FC = () => {
      resultRef.current = useTryExample({ requestId: 'req_1', exampleId: currentExampleId });
      return null;
    };
    act(() => root.render(<Consumer />));
    const render = () => resultRef.current!;

    let sendA: Promise<unknown> = Promise.resolve();
    act(() => {
      sendA = render().run();
    });
    await settle();
    testState.pendingSends[0](responseOutcome());
    await sendA;
    await settle();
    expect(render().state?.result?.response._id).toBe('res_ex_a_1');

    currentExampleId = 'ex_b';
    act(() => root.render(<Consumer />));
    expect(render().state).toBeUndefined();

    let sendB: Promise<unknown> = Promise.resolve();
    act(() => {
      sendB = render().run();
    });
    await settle();
    testState.pendingSends[1](responseOutcome());
    await sendB;
    await settle();
    expect(render().state?.result?.response._id).toBe('res_ex_b_1');

    currentExampleId = 'ex_a';
    act(() => root.render(<Consumer />));
    expect(render().state?.result?.response._id).toBe('res_ex_a_1');

    act(() => root.unmount());
  });

  it('ignores a second send for the same example while the first is in flight', async () => {
    const hook = renderHook(useTryHooks);

    let sendA: Promise<unknown> = Promise.resolve();
    act(() => {
      sendA = hook.result.a.run();
    });
    await settle();

    let duplicate: unknown;
    await act(async () => {
      duplicate = await hook.result.a.run();
    });
    expect(duplicate).toBeUndefined();
    expect(testState.executeHttpRequest).toHaveBeenCalledTimes(1);

    testState.pendingSends[0](responseOutcome());
    await sendA;
    await settle();
    hook.unmount();
  });

  it('does not send when the pending patch fails to flush', async () => {
    testState.flush.mockResolvedValueOnce(false);
    const hook = renderHook(useTryHooks);

    await act(async () => {
      await hook.result.a.run();
    });
    await settle();

    expect(testState.flush).toHaveBeenCalledTimes(1);
    expect(testState.executeHttpRequest).not.toHaveBeenCalled();
    expect(hook.result.a.state?.isPending).toBe(false);
    hook.unmount();
  });

  it('flushes the pending patch before sending', async () => {
    const hook = renderHook(useTryHooks);

    let sendA: Promise<unknown> = Promise.resolve();
    act(() => {
      sendA = hook.result.a.run();
    });
    await settle();
    expect(testState.flush).toHaveBeenCalledTimes(1);
    expect(testState.executeHttpRequest).toHaveBeenCalledTimes(1);

    testState.pendingSends[0](responseOutcome());
    await sendA;
    await settle();
    hook.unmount();
  });

  it('does not report cancelling as an error', async () => {
    const hook = renderHook(useTryHooks);
    testState.executeHttpRequest.mockImplementation(() =>
      Promise.resolve({ kind: 'error', error: REQUEST_CANCELLED_MESSAGE }),
    );

    await act(async () => {
      await hook.result.a.run();
    });
    await settle();

    expect(testState.showError).not.toHaveBeenCalled();
    expect(hook.result.a.state?.isPending).toBe(false);
    expect(hook.result.a.state?.result).toBeUndefined();
    hook.unmount();
  });

  it('drops the result when its entry is removed while sending', async () => {
    const hook = renderHook(useTryHooks);

    let sendA: Promise<unknown> = Promise.resolve();
    act(() => {
      sendA = hook.result.a.run();
    });
    await settle();

    act(() => {
      testState.queryClient!.removeQueries({ queryKey: exampleTryKeys.byExample('ex_a') });
    });

    testState.pendingSends[0](responseOutcome());
    await sendA;
    await settle();

    // The entry is gone, so the completed result is deleted instead of written
    // back into a re-created, never-collected entry.
    expect(testState.removeResponseFiles).toHaveBeenCalledTimes(1);
    expect(testState.queryClient!.getQueryData(exampleTryKeys.byExample('ex_a'))).toBeUndefined();
    hook.unmount();
  });

  it('clears pending and reports the error when the send fails', async () => {
    const hook = renderHook(useTryHooks);
    testState.executeHttpRequest.mockImplementation(() => Promise.reject(new Error('boom')));

    let sendA: Promise<unknown> = Promise.resolve();
    act(() => {
      sendA = hook.result.a.run();
    });
    await settle();
    await sendA;
    await settle();

    expect(testState.showError).toHaveBeenCalledTimes(1);
    expect(hook.result.a.state?.isPending).toBe(false);
    expect(hook.result.a.state?.result).toBeUndefined();
    hook.unmount();
  });

  it('keeps the result across unmount, replaces it, and deletes files when evicted', async () => {
    const hook = renderHook(useTryHooks);

    let firstSend: Promise<unknown> = Promise.resolve();
    act(() => {
      firstSend = hook.result.a.run();
    });
    await settle();
    testState.pendingSends[0](responseOutcome());
    await firstSend;
    await settle();
    const firstResult = hook.result.a.state?.result;
    expect(firstResult?.response._id).toBe('res_ex_a_1');

    // The cache outlives the editor: a remount reads the same entry.
    hook.unmount();
    expect(testState.removeResponseFiles).not.toHaveBeenCalled();
    const remounted = renderHook(useTryHooks);
    expect(remounted.result.a.state?.result).toBe(firstResult);

    let secondSend: Promise<unknown> = Promise.resolve();
    act(() => {
      secondSend = remounted.result.a.run();
    });
    await settle();
    testState.pendingSends[1](responseOutcome());
    await secondSend;
    await settle();
    expect(testState.removeResponseFiles).toHaveBeenCalledWith(firstResult?.response);

    const latestResult = remounted.result.a.state?.result;
    expect(latestResult).not.toBe(firstResult);
    act(() => {
      testState.queryClient!.removeQueries({ queryKey: exampleTryKeys.byExample('ex_a') });
    });
    expect(testState.removeResponseFiles).toHaveBeenCalledWith(latestResult?.response);

    remounted.unmount();
  });
});
