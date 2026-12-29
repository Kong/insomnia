import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import React, { createContext, type PropsWithChildren, useContext } from 'react';

// Cache client dedicated to server-backed (network) queries. Unlike AppDataCacheProvider, which
// db.changes keeps up to date, this cache is refreshed by explicit invalidation (SSE handlers and
// mutations call invalidateQueries). The default `staleTime` keeps a hook read by many components
// from refetching on each mount. See "Server data freshness" in AGENTS.md.
const SERVER_DATA_DEFAULT_STALE_TIME_MS = 60 * 1000;

const createServerDataQueryClient = () =>
  new QueryClient({
    defaultOptions: {
      queries: {
        retry: 2,
        staleTime: SERVER_DATA_DEFAULT_STALE_TIME_MS,
        refetchOnWindowFocus: false,
      },
    },
  });

// Module-level singleton so non-React code (route middleware and actions) shares the cache with
// the hooks, e.g. `serverQueryClient.ensureQueryData(...)`.
export const serverQueryClient = createServerDataQueryClient();

const ServerDataQueryClientContext = createContext<QueryClient | null>(null);

export const ServerDataCacheProvider = ({ children }: PropsWithChildren) => {
  return (
    <ServerDataQueryClientContext.Provider value={serverQueryClient}>
      {/*
        Server-data queries bind to this client explicitly via useServerQuery (which resolves
        useServerDataQueryClient internally), so this provider's context is intentionally shadowed
        by AppDataCacheProvider (nested directly inside this one in root.tsx) and never used for resolution. We keep it
        purely for the client mount()/unmount() lifecycle it runs — Devtools registration, plus
        focus/reconnect refetch and paused-mutation resume for any future finite-staleTime query —
        which is the documented alternative to calling the undocumented client.mount() ourselves.
      */}
      <QueryClientProvider client={serverQueryClient}>{children}</QueryClientProvider>
    </ServerDataQueryClientContext.Provider>
  );
};

// Returns the server-data query client so callers can bind a query to it
// explicitly (`useQuery(options, client)`), rather than relying on the nearest
// QueryClientProvider — which, inside the organization subtree, is the local
// database cache client.
export const useServerDataQueryClient = () => {
  const queryClient = useContext(ServerDataQueryClientContext);
  if (!queryClient) {
    throw new Error('useServerDataQueryClient must be used within a ServerDataCacheProvider');
  }
  return queryClient;
};
