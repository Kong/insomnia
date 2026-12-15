import { services } from 'insomnia-data';
import { useCallback, useLayoutEffect } from 'react';
import { useParams } from 'react-router';
import { useLatest, usePrevious } from 'react-use';

import { useServerDataQueryClient } from '~/ui/context/app/server-data-context';
import { organizationServerKeys } from '~/ui/hooks/data/organization-server-keys';
import { useInvalidateAccountData } from '~/ui/hooks/use-account-server-data';

/**
 * On an actual organization switch, marks the organization being left as stale: both the features
 * cache kept in the main process and every renderer server query under its key prefix.
 *
 * Once the user leaves, the SSE stream for that organization is closed and some of its data (e.g.
 * features) has no events at all, so its cached data can no longer be trusted. Its queries are only
 * marked: they refetch when a component mounts on them again, regardless of `staleTime`. The
 * organization being entered needs nothing in the renderer: it is either new to the cache or was
 * marked when the user last left it.
 *
 * A layout effect, so the main-process cache is cleared before the children's passive effects ask
 * it for the entered organization's values. At that point the children's observers have not moved
 * to the new keys yet (they do in passive effects), so `refetchType: 'none'` keeps the left
 * organization from being refetched just as the user leaves it.
 *
 * Mount this once, in the route that owns the current organization.
 */
export function useInvalidateLeftOrganizationServerData(organizationId: string): void {
  const queryClient = useServerDataQueryClient();
  const previousOrganizationId = usePrevious(organizationId);

  useLayoutEffect(() => {
    // No previous organization means first entry, not a switch.
    if (!previousOrganizationId || previousOrganizationId === organizationId) {
      return;
    }
    services.organization.clearFeaturesCache();
    queryClient.invalidateQueries({
      queryKey: organizationServerKeys.all(previousOrganizationId),
      refetchType: 'none',
    });
  }, [queryClient, organizationId, previousOrganizationId]);
}

/**
 * Refreshes the server data that starting a trial changes. The server sends no event for it.
 *
 * Starting a trial changes the account's current plan and organizations, and the features of the
 * organizations it owns. This refreshes the account data and the current organization's features.
 * Other organizations need nothing: the ones the user left were marked on leaving, and the rest
 * have no cache yet.
 *
 * Deliberately not refreshed: the main-process features cache and the hide-secret-values query
 * that reads it. The enforcement follows when that cache expires, consistently for the editors and
 * the send path.
 *
 * Call it from every place that starts a trial.
 */
export function useRefreshAfterTrialStart() {
  const queryClient = useServerDataQueryClient();
  const invalidateAccountData = useInvalidateAccountData();
  const { organizationId } = useParams() as { organizationId?: string };
  // Read through a ref so the callback stays stable across organization switches; callers run it
  // from an effect that would otherwise fire again on every switch.
  const latestOrganizationId = useLatest(organizationId);

  return useCallback(() => {
    const currentOrganizationId = latestOrganizationId.current;
    return Promise.all([
      invalidateAccountData(),
      currentOrganizationId &&
        queryClient.invalidateQueries({ queryKey: organizationServerKeys.features(currentOrganizationId) }),
    ]);
  }, [queryClient, invalidateAccountData, latestOrganizationId]);
}
