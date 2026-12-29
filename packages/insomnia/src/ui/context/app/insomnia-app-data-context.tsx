import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import type { ChangeBufferEvent } from 'insomnia-data';
import React, { createContext, type PropsWithChildren, useContext } from 'react';

import { updateAppDataOnDbChanges } from '~/common/app-data';

const createAppDataQueryClient = () =>
  new QueryClient({
    defaultOptions: {
      queries: {
        staleTime: Infinity,
        gcTime: Infinity,
        retry: false,
        // Local database queries should always be fetched regardless of network connectivity.
        networkMode: 'always',
        refetchOnWindowFocus: false,
      },
      mutations: {
        // Local database mutations should run regardless of network connectivity.
        networkMode: 'always',
      },
    },
  });

export const dbQueryClient = createAppDataQueryClient();

// Subscribed at module level, not in the provider: route loaders prefetch into this cache during
// the first navigation, before the provider mounts, and a write in that window (e.g. the workspace
// loader creating a missing workspace meta) would otherwise never reach the cached data, which is
// never considered stale.
if (typeof window !== 'undefined' && window.main?.on) {
  const unsubscribe = window.main.on('db.changes', (_, changes: ChangeBufferEvent[]) => {
    updateAppDataOnDbChanges(dbQueryClient, changes);
  });
  import.meta.hot?.dispose(unsubscribe);
}

const DBQueryClientContext = createContext<QueryClient | null>(null);

export const AppDataCacheProvider = ({ children }: PropsWithChildren) => {
  return (
    <DBQueryClientContext.Provider value={dbQueryClient}>
      <QueryClientProvider client={dbQueryClient}>{children}</QueryClientProvider>
    </DBQueryClientContext.Provider>
  );
};

// Returns the local db query client
export const useDBQueryClient = () => {
  const queryClient = useContext(DBQueryClientContext);
  if (!queryClient) {
    throw new Error('useDBQueryClient must be used within an AppDataCacheProvider');
  }
  return queryClient;
};
