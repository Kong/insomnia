import { queryOptions } from '@tanstack/react-query';
import type { CurrentPlan, Organization, User } from 'insomnia-api';
import { useCallback } from 'react';

import {
  fetchOrganizationData,
  type OrganizationData,
  readOrganizationDataFromLocalStorage,
  writeOrganizationDataToLocalStorage,
} from '~/common/organization';
import { useServerDataQueryClient } from '~/ui/context/app/server-data-context';
import { useServerQuery } from '~/ui/hooks/use-query';
import { useRootLoaderData } from '~/ui/hooks/use-root-loader-data';
import { useKonnectOrganization } from '~/ui/organization-utils';

// Account-scoped server data (organizations / user / current plan).
export const accountServerDataKey = (accountId: string) => ['account-server-data', accountId] as const;

const ACCOUNT_DATA_STALE_TIME_MS = 5 * 60 * 1000;

/**
 * Shared by the hooks below and non-React callers (the organization middleware, the authorize
 * action: `serverQueryClient.ensureQueryData(...)` / `fetchQuery(...)`), so both read and refresh one
 * cache. localStorage is its persistence layer: it seeds the query when there is a persisted
 * organization list (cache first, so landing never waits for the network then), and every fetch
 * writes back to it for the remaining non-React readers. Without a persisted list there is no seed,
 * so the first read fetches.
 */
export const accountServerDataQuery = (accountId: string, sessionId: string) =>
  queryOptions({
    queryKey: accountServerDataKey(accountId),
    queryFn: async () => {
      const result = await fetchOrganizationData(sessionId);
      writeOrganizationDataToLocalStorage(accountId, result);
      return result;
    },
    initialData: () => {
      const persisted = readOrganizationDataFromLocalStorage(accountId);
      return persisted.organizations.length ? persisted : undefined;
    },
    // The seed is treated as stale so the first hook mount (and the authorize action) still fetch.
    initialDataUpdatedAt: 0,
    staleTime: ACCOUNT_DATA_STALE_TIME_MS,
  });

const loggedOutData: OrganizationData = { organizations: [], user: undefined, currentPlan: undefined };

// Stable selector references so TanStack doesn't re-run them every render.
const selectOrganizations = (data: OrganizationData) => data.organizations;
const selectUser = (data: OrganizationData) => data.user;
const selectCurrentPlan = (data: OrganizationData) => data.currentPlan;

/**
 * The single source of truth (for React consumers) of the current account's organizations,
 * user and current plan.
 * Freshness: the localStorage seed is marked stale (`initialDataUpdatedAt: 0`), so the first mount
 * refetches and the value is authoritative regardless of what localStorage held; after that,
 * `staleTime` stops every later observer mount from refetching. The queryFn writes the result through to
 * localStorage — a bridge that keeps the remaining non-React readers (`getInitialEntry`, various
 * loaders, event-stream handlers) working while their migration is done in a later phase.
 *
 * Refresh is event-driven and owned by `useInvalidateAccountData` (SSE `OrganizationChanged`,
 * trial start, etc.).
 *
 * Prefer the slice hooks below (`useOrganizations` / `useCurrentUser` / `useCurrentPlan`) at call
 * sites; each subscribes to only its slice.
 */
function useAccountServerData<TData>(select: (data: OrganizationData) => TData): TData | undefined {
  const { userSession } = useRootLoaderData()!;
  const sessionId = userSession.id;
  const accountId = userSession.accountId;
  const isLoggedIn = !!sessionId;

  const { data } = useServerQuery({
    ...accountServerDataQuery(accountId, sessionId),
    // When logged out we intentionally keep `user`/`currentPlan` undefined so consumers can
    // distinguish "no user".
    ...(isLoggedIn ? {} : { initialData: loggedOutData }),
    enabled: isLoggedIn,
    select,
  });

  return data;
}

/** The current account's organizations, with the local-only Konnect organization prepended when visible. */
export function useOrganizations(): Organization[] {
  const { userSession } = useRootLoaderData()!;
  const organizations = useAccountServerData(selectOrganizations) ?? [];
  const konnectOrganization = useKonnectOrganization(userSession.accountId);
  return konnectOrganization ? [konnectOrganization, ...organizations] : organizations;
}

/** The signed-in user, or undefined when logged out / not yet loaded. */
export function useCurrentUser(): User | undefined {
  return useAccountServerData(selectUser);
}

/** The account's current plan, or undefined when logged out / not yet loaded. */
export function useCurrentPlan(): CurrentPlan | undefined {
  return useAccountServerData(selectCurrentPlan);
}

export function useInvalidateAccountData() {
  const queryClient = useServerDataQueryClient();
  const { userSession } = useRootLoaderData()!;
  const accountId = userSession.accountId;

  return useCallback(
    () => queryClient.invalidateQueries({ queryKey: accountServerDataKey(accountId) }),
    [queryClient, accountId],
  );
}
