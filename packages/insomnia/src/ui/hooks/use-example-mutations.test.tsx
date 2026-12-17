/**
 * @vitest-environment jsdom
 */
import { QueryClient } from '@tanstack/react-query';
import type { Request } from 'insomnia-data';
import { services } from 'insomnia-data';
import React, { type FC } from 'react';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { beforeEach, describe, expect, it, vi } from 'vitest';

// React only allows act() for components when this host flag is set.
(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const testState = vi.hoisted(() => ({
  showError: vi.fn(),
  trackAnalyticsEvent: vi.fn(),
  queryClient: null as QueryClient | null,
}));

window.main = { trackAnalyticsEvent: testState.trackAnalyticsEvent } as unknown as typeof window.main;

vi.mock('~/ui/components/modals', () => ({
  showError: testState.showError,
}));

vi.mock('~/ui/context/app/insomnia-app-data-context', () => ({
  useDBQueryClient: () => testState.queryClient,
}));

import { useCreateExample, useDeleteExample, useUpdateExample } from './use-example-mutations';

// Minimal renderHook-style harness so this test doesn't need to pull in
// @testing-library/react's DOM utilities just to observe hook values.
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

const settle = async () => {
  for (let i = 0; i < 20; i++) {
    await act(async () => {
      await Promise.resolve();
    });
  }
};

describe('use-example-mutations', () => {
  let requestId: string;

  beforeEach(async () => {
    await services.settings.getOrCreate();
    const project = await services.project.create({ name: 'Test Project' });
    const workspace = await services.workspace.create({
      name: 'Test Workspace',
      parentId: project._id,
      scope: 'collection',
    });
    const request = (await services.request.create({
      name: 'Test Request',
      parentId: workspace._id,
      url: 'https://api.example.com/test',
      method: 'GET',
      metaSortKey: 0,
    })) as Request;

    requestId = request._id;

    testState.queryClient = new QueryClient();
    testState.showError.mockClear();
    testState.trackAnalyticsEvent.mockClear();
  });

  it('names the example after its status', async () => {
    const hook = renderHook(useCreateExample);

    act(() => {
      hook.result.mutate({ requestId, response: { statusCode: 404 } });
    });
    await settle();

    const [created] = await services.example.listByParentIds(requestId);
    expect(created.name).toBe('404 Not Found');
    hook.unmount();
  });

  it('deletes the example', async () => {
    const example = await services.example.create({ parentId: requestId, name: '200 OK' });
    const hook = renderHook(useDeleteExample);

    act(() => {
      hook.result.mutate({
        exampleId: example._id,
        analytics: { projectId: 'prj_test', collectionId: 'wrk_test', requestId },
      });
    });
    await settle();

    expect(testState.trackAnalyticsEvent).toHaveBeenCalledWith({
      event: 'Example Deleted',
      properties: {
        project_id: 'prj_test',
        collection_id: 'wrk_test',
        request_id: requestId,
        example_id: example._id,
      },
    });
    expect(await services.example.getById(example._id)).toBeUndefined();
    hook.unmount();
  });

  it('reports an invalid patch instead of writing it', async () => {
    const example = await services.example.create({ parentId: requestId, name: '200 OK' });
    const hook = renderHook(useUpdateExample);

    act(() => {
      hook.result.mutate({ exampleId: example._id, patch: { response: { statusCode: Number.NaN } } });
    });
    await settle();

    expect(testState.showError).toHaveBeenCalledTimes(1);
    expect((await services.example.getById(example._id))?.response.statusCode).toBe(200);
    hook.unmount();
  });
});
