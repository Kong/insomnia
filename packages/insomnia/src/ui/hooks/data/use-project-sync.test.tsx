/**
 * @vitest-environment jsdom
 */
import { QueryClient, useMutation, useQuery } from '@tanstack/react-query';
import React, { act, StrictMode } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const queryClient = new QueryClient();

vi.mock('insomnia-data', () => ({
  services: { userSession: { get: vi.fn() }, organization: { clearFeaturesCache: vi.fn() } },
}));
vi.mock('~/common/project', () => ({ syncProjects: vi.fn() }));
vi.mock('~/ui/hooks/use-mutations', () => ({
  useServerMutation: (options: Parameters<typeof useMutation>[0]) => useMutation(options, queryClient),
}));
vi.mock('~/ui/context/app/server-data-context', () => ({ useServerDataQueryClient: () => queryClient }));
vi.mock('~/ui/hooks/use-query', () => ({
  useServerQuery: (options: Parameters<typeof useQuery>[0]) => useQuery(options, queryClient),
}));

import { services } from 'insomnia-data';

import { syncProjects } from '~/common/project';

import { useInvalidateLeftOrganizationServerData } from './use-organization-server-data';
import { useOrganizationProjectSync } from './use-project-sync';

let root: Root;
let container: HTMLDivElement;
const result: { current: ReturnType<typeof useOrganizationProjectSync> | null } = { current: null };

// Like the organization layout, which also marks the organization being left as stale.
const Harness = ({ organizationId }: { organizationId: string }) => {
  useInvalidateLeftOrganizationServerData(organizationId);
  result.current = useOrganizationProjectSync(organizationId);
  return null;
};

const render = async (organizationId: string) => {
  await act(async () => {
    root.render(
      <StrictMode>
        <Harness organizationId={organizationId} />
      </StrictMode>,
    );
  });
  await flush();
};

// TanStack Query delivers query results through its batched (setTimeout) notifier.
const flush = () => act(() => new Promise(resolve => setTimeout(resolve, 0)));

describe('useOrganizationProjectSync', () => {
  beforeEach(() => {
    vi.spyOn(console, 'log').mockImplementation(() => {});
    vi.mocked(services.userSession.get).mockResolvedValue({ id: 'sess_1', accountId: 'acct_1' } as any);
    vi.mocked(syncProjects).mockResolvedValue();
    container = document.createElement('div');
    root = createRoot(container);
  });

  afterEach(() => {
    act(() => root.unmount());
    queryClient.clear();
    vi.clearAllMocks();
    vi.restoreAllMocks();
  });

  it('syncs the projects once per organization, despite the StrictMode double effect', async () => {
    await render('org_1');

    expect(syncProjects).toHaveBeenCalledTimes(1);
    expect(syncProjects).toHaveBeenCalledWith('org_1');
    expect(result.current?.status).toBe('idle');
  });

  it('syncs an organization entered later, without syncing the one being left', async () => {
    await render('org_1');
    await render('org_2');

    expect(syncProjects).toHaveBeenCalledTimes(2);
    expect(syncProjects).toHaveBeenNthCalledWith(1, 'org_1');
    expect(syncProjects).toHaveBeenNthCalledWith(2, 'org_2');
  });

  it('does not sync again while the organization stays the current one, even on remount', async () => {
    await render('org_1');
    act(() => root.unmount());
    root = createRoot(container);
    await render('org_1');

    expect(syncProjects).toHaveBeenCalledTimes(1);
  });

  it('syncs an organization again when coming back to it after leaving it', async () => {
    await render('org_1');
    await render('org_2');
    await render('org_1');

    expect(syncProjects).toHaveBeenCalledTimes(3);
    expect(syncProjects).toHaveBeenLastCalledWith('org_1');
    expect(result.current?.status).toBe('idle');
  });

  it('does nothing when logged out', async () => {
    vi.mocked(services.userSession.get).mockResolvedValue({ id: '', accountId: '' } as any);

    await render('org_scratchpad');

    expect(syncProjects).not.toHaveBeenCalled();
    expect(result.current?.status).toBe('idle');
  });

  it('reports an error without retrying by itself, even on remount, and a retry syncs again', async () => {
    vi.mocked(syncProjects).mockRejectedValueOnce(new Error('network'));

    await render('org_1');
    expect(result.current?.status).toBe('error');

    await render('org_1');
    act(() => root.unmount());
    root = createRoot(container);
    await render('org_1');
    expect(syncProjects).toHaveBeenCalledTimes(1);
    expect(result.current?.status).toBe('error');

    await act(async () => result.current?.retry());
    await flush();

    expect(syncProjects).toHaveBeenCalledTimes(2);
    expect(syncProjects).toHaveBeenLastCalledWith('org_1');
    expect(result.current?.status).toBe('idle');
  });

  it('reports the status of the current organization only', async () => {
    vi.mocked(syncProjects).mockRejectedValueOnce(new Error('network'));

    await render('org_1');
    expect(result.current?.status).toBe('error');

    await render('org_2');
    expect(result.current?.status).toBe('idle');
  });
});
