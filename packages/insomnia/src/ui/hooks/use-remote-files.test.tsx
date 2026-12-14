/**
 * @vitest-environment jsdom
 */
import { QueryClient } from '@tanstack/react-query';
import React, { act } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import uiEventBus, { CLOUD_SYNC_FILE_CHANGE } from '~/ui/event-bus';

import { useRemoteFiles } from './use-remote-files';

(globalThis as Record<string, unknown>).IS_REACT_ACT_ENVIRONMENT = true;

const roots: ReturnType<typeof createRoot>[] = [];

const renderHook = <T,>(useHook: () => T) => {
  const result = { current: undefined as unknown as T };
  const Harness = () => {
    result.current = useHook();
    return null;
  };
  const root = createRoot(document.createElement('div'));
  roots.push(root);
  act(() => {
    root.render(<Harness />);
  });
  return { result };
};

const mocks = vi.hoisted(() => ({
  queryClient: undefined as unknown as QueryClient,
  userSession: { get: vi.fn() },
  project: { list: vi.fn() },
  getUserFiles: vi.fn(),
}));

vi.mock('insomnia-data', async importOriginal => ({
  ...(await importOriginal<Record<string, unknown>>()),
  services: { userSession: mocks.userSession, project: mocks.project },
}));

vi.mock('insomnia-api', () => ({ getUserFiles: mocks.getUserFiles }));

vi.mock('~/ui/context/app/server-data-context', () => ({
  useServerDataQueryClient: () => mocks.queryClient,
}));

vi.mock('~/ui/hooks/use-root-loader-data', () => ({
  useRootLoaderData: () => ({ userSession: { id: 'sess_1', accountId: 'acct_1' } }),
}));

vi.mock('~/ui/hooks/use-organization-data', () => ({ useOrganizationData: vi.fn() }));
vi.mock('~/ui/utils/remote-projects', () => ({
  getAllRemoteBackendProjectsOfOrg: vi.fn(),
  groupRemoteFilesByProjectId: vi.fn(),
}));

const remoteFile = {
  id: 'wrk_1',
  name: 'Remote',
  organizationId: 'org_1',
  teamProjectId: 'proj_remote',
  projectId: 'bp_1',
};

const settle = async (result: { current: { isFetching: boolean } }) => {
  await vi.waitFor(async () => {
    await act(async () => {});
    expect(result.current.isFetching).toBe(false);
  });
};

describe('useRemoteFiles', () => {
  beforeEach(() => {
    vi.resetAllMocks();
    localStorage.clear();
    mocks.queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  });

  afterEach(() => {
    act(() => roots.splice(0).forEach(root => root.unmount()));
  });

  it('returns no files without a session', async () => {
    mocks.userSession.get.mockResolvedValue({ id: '', accountId: '' });
    const { result } = renderHook(() => useRemoteFiles());
    await settle(result);
    expect(result.current.data).toEqual({ files: [] });
    expect(mocks.getUserFiles).not.toHaveBeenCalled();
  });

  it('returns no files when the API call fails', async () => {
    mocks.userSession.get.mockResolvedValue({ id: 'sess_1', accountId: 'acct_1' });
    mocks.getUserFiles.mockRejectedValue(new Error('boom'));
    const { result } = renderHook(() => useRemoteFiles());
    await settle(result);
    expect(result.current.data).toEqual({ files: [] });
  });

  it('maps remote files with their local project and organization', async () => {
    localStorage.setItem('acct_1:spaces', JSON.stringify([{ id: 'org_1', name: 'Org' }]));
    mocks.userSession.get.mockResolvedValue({ id: 'sess_1', accountId: 'acct_1' });
    mocks.getUserFiles.mockResolvedValue([remoteFile]);
    mocks.project.list.mockResolvedValue([{ _id: 'proj_local', remoteId: 'proj_remote', name: 'Project' }]);
    const { result } = renderHook(() => useRemoteFiles());
    await settle(result);
    expect(result.current.data?.files).toEqual([
      expect.objectContaining({
        id: 'proj_remote:wrk_1',
        pullUrl: '/organization/org_1/project/proj_remote/remote-collections/pull',
        organizationName: 'Org',
        projectName: 'Project',
        item: expect.objectContaining({ teamProjectLocalId: 'proj_local', scope: 'unsynced' }),
      }),
    ]);
  });

  it('refetches when CLOUD_SYNC_FILE_CHANGE is emitted', async () => {
    mocks.userSession.get.mockResolvedValue({ id: 'sess_1', accountId: 'acct_1' });
    mocks.getUserFiles.mockResolvedValue([]);
    mocks.project.list.mockResolvedValue([]);
    const { result } = renderHook(() => useRemoteFiles());
    await settle(result);
    expect(mocks.getUserFiles).toHaveBeenCalledTimes(1);

    mocks.getUserFiles.mockResolvedValue([remoteFile]);
    await act(async () => {
      uiEventBus.emit(CLOUD_SYNC_FILE_CHANGE);
    });
    await vi.waitFor(async () => {
      await act(async () => {});
      expect(result.current.data?.files).toHaveLength(1);
    });

    expect(mocks.getUserFiles).toHaveBeenCalledTimes(2);
  });
});
