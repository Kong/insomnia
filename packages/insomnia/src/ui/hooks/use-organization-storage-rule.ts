import type { StorageRules } from 'insomnia-api';
import { useCallback } from 'react';
import { useParams } from 'react-router';

import { DEFAULT_STORAGE_RULES, fetchAndCacheOrganizationStorageRule } from '~/common/organization-storage-rules';
import { useServerDataQueryClient } from '~/ui/context/app/server-data-context';
import { organizationServerKeys } from '~/ui/hooks/data/organization-server-keys';
import { useServerQuery } from '~/ui/hooks/use-query';

/**
 * @param organizationIdParam optional explicit organization ID; defaults to the
 * `organizationId` route param.
 *
 * Delegates to `fetchAndCacheOrganizationStorageRule`, which already short-circuits local-only
 * organizations (Scratchpad, Konnect) with the correct hardcoded rules and no network call — do
 * not reimplement that check here as an `enabled` gate, since falling back to
 * `DEFAULT_STORAGE_RULES` on a disabled query would surface Cloud Sync (and, for Konnect, Git
 * Sync) options inside those organizations (the opposite of their hardcoded rules).
 */
export function useOrganizationStorageRule(organizationIdParam?: string): StorageRules {
  const params = useParams() as { organizationId?: string };
  const organizationId = organizationIdParam ?? params.organizationId ?? '';

  const { data } = useServerQuery({
    queryKey: organizationServerKeys.storageRule(organizationId),
    queryFn: () => fetchAndCacheOrganizationStorageRule(organizationId, true),
    enabled: !!organizationId,
  });

  // Fall back to safe defaults while loading or on error.
  return data ?? DEFAULT_STORAGE_RULES;
}

export function useInvalidateOrganizationStorageRule() {
  const queryClient = useServerDataQueryClient();
  return useCallback(
    (organizationId: string) =>
      queryClient.invalidateQueries({ queryKey: organizationServerKeys.storageRule(organizationId) }),
    [queryClient],
  );
}
