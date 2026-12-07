/**
 * @vitest-environment jsdom
 */
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import type * as InsomniaData from 'insomnia-data';
import React, { act, type FC } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import type * as ReactRouter from 'react-router';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const testState = vi.hoisted(() => ({
  redirect: vi.fn((url: string) => new Response(null, { status: 302, headers: { Location: url } })),
  showResourceNotFoundToast: vi.fn(),
  getExampleById: vi.fn(),
  getRequestById: vi.fn(),
  queryClient: null as QueryClient | null,
}));

vi.mock('react-router', async () => {
  const actual = await vi.importActual<typeof ReactRouter>('react-router');
  return {
    ...actual,
    href: (pattern: string, params: Record<string, string>) =>
      pattern.replace(/:([A-Za-z]+)/g, (_, key: string) => params[key]),
    redirect: testState.redirect,
  };
});

vi.mock('~/ui/components/modals', () => ({ showError: vi.fn() }));

vi.mock('~/ui/components/toast-notification', () => ({
  showResourceNotFoundToast: testState.showResourceNotFoundToast,
}));

vi.mock('~/ui/context/app/insomnia-app-data-context', () => ({
  get dbQueryClient() {
    return testState.queryClient;
  },
  useDBQueryClient: () => testState.queryClient,
}));
vi.mock('insomnia-data', async () => {
  const actual = await vi.importActual<typeof InsomniaData>('insomnia-data');
  return {
    ...actual,
    services: {
      ...actual.services,
      example: { ...actual.services.example, getById: testState.getExampleById },
      request: { ...actual.services.request, getById: testState.getRequestById },
    },
  };
});

import { exampleKeys, requestKeys } from '~/common/app-data';
import { clientLoader } from '~/routes/organization.$organizationId.project.$projectId.workspace.$workspaceId.debug_.request_.$requestId.example_.$exampleId';

import { useExampleQuery } from './use-example-data';

const PARAMS = {
  exampleId: 'exp_missing',
  requestId: 'req_1',
  organizationId: 'org_1',
  projectId: 'proj_1',
  workspaceId: 'wrk_1',
};

const PARENT_REQUEST_URL = '/organization/org_1/project/proj_1/workspace/wrk_1/debug/request/req_1';

const Harness: FC = () => {
  const exampleQuery = useExampleQuery(PARAMS.exampleId);
  return <div data-testid="status">{exampleQuery.data?._id ?? exampleQuery.status}</div>;
};

describe('example route clientLoader and useExampleQuery', () => {
  let root: Root | null = null;
  let container: HTMLDivElement | null = null;

  beforeEach(() => {
    testState.queryClient = new QueryClient({ defaultOptions: { queries: { staleTime: Infinity, retry: false } } });
    testState.getRequestById.mockResolvedValue({ _id: PARAMS.requestId, type: 'Request' });
  });

  afterEach(() => {
    if (root) {
      act(() => root?.unmount());
    }
    root = null;
    container = null;
    vi.clearAllMocks();
  });

  it('pre-warms the example and parent request in clientLoader so useExampleQuery renders synchronously', async () => {
    const example = { _id: PARAMS.exampleId, type: 'Example', parentId: PARAMS.requestId };
    testState.getExampleById.mockResolvedValue(example);

    await expect(clientLoader({ params: PARAMS } as never)).resolves.toBeNull();

    expect(testState.queryClient?.getQueryData(exampleKeys.byId(PARAMS.exampleId))).toEqual(example);
    expect(testState.queryClient?.getQueryData(requestKeys.byId(PARAMS.requestId))).toEqual({
      _id: PARAMS.requestId,
      type: 'Request',
    });

    container = document.createElement('div');
    root = createRoot(container);
    act(() => {
      root!.render(
        <QueryClientProvider client={testState.queryClient!}>
          <Harness />
        </QueryClientProvider>,
      );
    });

    expect(container.textContent).toBe(PARAMS.exampleId);
    expect(testState.showResourceNotFoundToast).not.toHaveBeenCalled();
  });

  it('redirects to the parent request with a toast when the example is missing', async () => {
    testState.getExampleById.mockImplementation(() => Promise.resolve());

    await expect(clientLoader({ params: PARAMS } as never)).rejects.toBeInstanceOf(Response);

    expect(testState.showResourceNotFoundToast).toHaveBeenCalledWith(`Example not found: ${PARAMS.exampleId}`);
    expect(testState.redirect).toHaveBeenCalledWith(PARENT_REQUEST_URL);
  });

  it('redirects to the parent request when the example belongs to a different request', async () => {
    testState.getExampleById.mockResolvedValue({ _id: PARAMS.exampleId, type: 'Example', parentId: 'req_other' });

    await expect(clientLoader({ params: PARAMS } as never)).rejects.toBeInstanceOf(Response);

    expect(testState.showResourceNotFoundToast).toHaveBeenCalledWith(`Example not found: ${PARAMS.exampleId}`);
    expect(testState.redirect).toHaveBeenCalledWith(PARENT_REQUEST_URL);
  });
});
