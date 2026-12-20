/**
 * @vitest-environment jsdom
 */
import type { QueryClient } from '@tanstack/react-query';
import React, { act, type FC } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { ServerDataCacheProvider, useServerDataQueryClient } from '~/ui/context/app/server-data-context';
import { organizationServerKeys } from '~/ui/hooks/data/organization-server-keys';
import { useInvalidateLeftOrganizationServerData } from '~/ui/hooks/data/use-organization-server-data';
import { useServerQuery } from '~/ui/hooks/use-query';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const mocks = vi.hoisted(() => ({
  clearFeaturesCache: vi.fn(),
}));

vi.mock('insomnia-data', async importOriginal => ({
  ...(await importOriginal<Record<string, unknown>>()),
  services: { organization: { clearFeaturesCache: mocks.clearFeaturesCache } },
}));

// TanStack batches observer notifications with setTimeout(0); let them land before asserting.
const flush = () => act(() => new Promise<void>(resolve => setTimeout(resolve, 0)));

describe('organization server data', () => {
  let container: HTMLDivElement;
  let root: Root;
  // Written during render; a holder object, since hooks may not reassign outer variables.
  const captured = {
    queryClient: undefined as unknown as QueryClient,
  };
  const fetchFeatures = vi.fn(async (organizationId: string) => `features of ${organizationId}`);

  const FeaturesConsumer: FC<{ organizationId: string }> = ({ organizationId }) => {
    useServerQuery({
      queryKey: organizationServerKeys.features(organizationId),
      queryFn: () => fetchFeatures(organizationId),
    });
    return null;
  };

  const CaptureClient: FC = () => {
    captured.queryClient = useServerDataQueryClient();
    return null;
  };

  const render = async (children: React.ReactNode) => {
    await act(async () => {
      root.render(
        <ServerDataCacheProvider>
          <CaptureClient />
          {children}
        </ServerDataCacheProvider>,
      );
    });
    await flush();
  };

  const fetchCount = (organizationId: string) =>
    fetchFeatures.mock.calls.filter(([id]) => id === organizationId).length;

  beforeEach(() => {
    vi.clearAllMocks();
    container = document.createElement('div');
    document.body.append(container);
    root = createRoot(container);
  });

  afterEach(() => {
    act(() => root.unmount());
    container.remove();
  });

  describe('useInvalidateLeftOrganizationServerData', () => {
    const Organization: FC<{ organizationId: string }> = ({ organizationId }) => {
      useInvalidateLeftOrganizationServerData(organizationId);
      return <FeaturesConsumer organizationId={organizationId} />;
    };

    it('marks the left organization stale without fetching it, and refetches it on return', async () => {
      await render(<Organization organizationId="org_a" />);
      expect(fetchCount('org_a')).toBe(1);
      expect(mocks.clearFeaturesCache).not.toHaveBeenCalled();

      await render(<Organization organizationId="org_b" />);
      expect(fetchCount('org_b')).toBe(1);
      expect(fetchCount('org_a')).toBe(1);
      expect(captured.queryClient.getQueryState(organizationServerKeys.features('org_a'))?.isInvalidated).toBe(true);
      expect(captured.queryClient.getQueryState(organizationServerKeys.features('org_b'))?.isInvalidated).toBe(false);
      expect(mocks.clearFeaturesCache).toHaveBeenCalledTimes(1);

      // Well within the 60s staleTime, yet the left organization's data is refetched.
      await render(<Organization organizationId="org_a" />);
      expect(fetchCount('org_a')).toBe(2);
      expect(fetchCount('org_b')).toBe(1);
    });

    it('covers every query under the organization prefix', async () => {
      await render(<Organization organizationId="org_a" />);
      act(() => {
        captured.queryClient.setQueryData(organizationServerKeys.storageRule('org_a'), 'rule');
        captured.queryClient.setQueryData(organizationServerKeys.remoteBackendProjects('org_a'), []);
      });

      await render(<Organization organizationId="org_b" />);

      expect(captured.queryClient.getQueryState(organizationServerKeys.storageRule('org_a'))?.isInvalidated).toBe(true);
      expect(
        captured.queryClient.getQueryState(organizationServerKeys.remoteBackendProjects('org_a'))?.isInvalidated,
      ).toBe(true);
    });
  });
});
