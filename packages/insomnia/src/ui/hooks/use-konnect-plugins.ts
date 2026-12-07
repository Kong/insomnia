import { useCallback } from 'react';

import { useServerQuery } from '~/ui/hooks/use-query';
import { useRootLoaderData } from '~/ui/hooks/use-root-loader-data';

import { fetchAllPlugins, fetchAvailablePluginNames, type KonnectPlugin } from '../../konnect/api';
import { createKonnectTokenProvider, getKonnectCredential } from '../../konnect/auth';
import type { KonnectSyncedRoute } from '../../konnect/plugin-scope';

export interface KonnectPluginsState {
  status: 'not-linked' | 'loading' | 'error' | 'ready';
  plugins: KonnectPlugin[];
  availableSuggestionNames: string[] | null;
  availabilityStatus: 'loading' | 'ready' | 'error';
  error: string | null;
  missingAuth: boolean;
  isRefreshing: boolean;
  refresh: () => void;
}

class MissingKonnectAuthError extends Error {
  constructor() {
    super('No Kong API Gateway credential is configured.');
    this.name = 'MissingKonnectAuthError';
  }
}

const PLUGINS_STALE_TIME_MS = 60 * 1000;
const PLUGINS_GC_TIME_MS = 30 * 60 * 1000;
const AVAILABLE_PLUGINS_STALE_TIME_MS = 30 * 60 * 1000;
const AVAILABLE_PLUGINS_GC_TIME_MS = 60 * 60 * 1000;

/**
 * Shares one plugin list per control plane across every request and tab mount.
 * The tab unmounts when it is not selected, so TanStack Query is what keeps
 * switching tabs from refetching the same control plane plugins.
 */
export function useKonnectPlugins(syncedRoute: KonnectSyncedRoute | null): KonnectPluginsState {
  const controlPlaneId = syncedRoute?.controlPlaneId;
  const region = syncedRoute?.region;
  const { userSession } = useRootLoaderData()!;
  const accountId = userSession.accountId;

  const pluginsQuery = useServerQuery({
    queryKey: ['konnect-plugins', 'v3', controlPlaneId, region],
    queryFn: async ({ signal }) => {
      const credential = await getKonnectCredential(accountId);
      if (!credential) {
        throw new MissingKonnectAuthError();
      }
      return fetchAllPlugins(createKonnectTokenProvider(accountId), controlPlaneId!, region!, signal);
    },
    enabled: Boolean(controlPlaneId && region),
    staleTime: PLUGINS_STALE_TIME_MS,
    gcTime: PLUGINS_GC_TIME_MS,
    retry: false,
  });

  const availabilityQuery = useServerQuery({
    queryKey: ['konnect-available-plugins', 'v1', controlPlaneId, region],
    queryFn: async ({ signal }) => {
      const credential = await getKonnectCredential(accountId);
      if (!credential) {
        throw new MissingKonnectAuthError();
      }
      try {
        return await fetchAvailablePluginNames(createKonnectTokenProvider(accountId), controlPlaneId!, region!, signal);
      } catch (error) {
        console.warn(`[konnect] Failed to check available plugins for control plane ${controlPlaneId}`, error);
        throw error;
      }
    },
    enabled: Boolean(controlPlaneId && region),
    staleTime: AVAILABLE_PLUGINS_STALE_TIME_MS,
    gcTime: AVAILABLE_PLUGINS_GC_TIME_MS,
    retry: false,
  });

  const status: KonnectPluginsState['status'] = !syncedRoute
    ? 'not-linked'
    : pluginsQuery.isPending
      ? 'loading'
      : pluginsQuery.isError && pluginsQuery.data === undefined
        ? 'error'
        : 'ready';

  const refetchPlugins = pluginsQuery.refetch;
  const refetchAvailability = availabilityQuery.refetch;
  const refresh = useCallback(() => {
    void refetchPlugins();
    void refetchAvailability();
  }, [refetchPlugins, refetchAvailability]);

  return {
    status,
    plugins: pluginsQuery.data ?? [],
    availableSuggestionNames: availabilityQuery.data ?? null,
    availabilityStatus: availabilityQuery.isPending ? 'loading' : availabilityQuery.isError ? 'error' : 'ready',
    error: pluginsQuery.error instanceof Error ? pluginsQuery.error.message : null,
    missingAuth: pluginsQuery.error instanceof MissingKonnectAuthError,
    isRefreshing: pluginsQuery.isFetching || availabilityQuery.isFetching,
    refresh,
  };
}
