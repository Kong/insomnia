import { queryOptions } from '@tanstack/react-query';
import { services } from 'insomnia-data';
import { useCallback } from 'react';

import { syncProjects } from '~/common/project';
import { organizationServerKeys } from '~/ui/hooks/data/organization-server-keys';
import { useServerMutation } from '~/ui/hooks/use-mutations';
import { useServerQuery } from '~/ui/hooks/use-query';

// Syncs the team projects of the given organization. The account-wide project migration has already
// run in the organization layout's middleware (`prepareAccount`), which every route inside an
// organization passes through first. Results reach the UI through `db.changes` only: the project /
// workspace views derive their project data from the organization data query, and the empty project
// view moves on by itself once projects appear, so nothing needs to revalidate or redirect here.
async function runProjectSync(organizationId: string) {
  const { id: sessionId } = await services.userSession.get();
  // Logged out (the scratchpad): there is nothing to sync.
  if (!sessionId) {
    return;
  }
  await syncProjects(organizationId);
}

/**
 * The project sync of one organization as a query, shared by every component that reads it. Its data
 * is only a "done" marker, so it does not go stale by itself and is kept for the session; signing
 * out reloads the renderer, so the next session syncs again. A failed run is not retried by itself,
 * not even when a component mounts again: the sync indicator offers the retry.
 *
 * Its key is organization-scoped, so leaving the organization marks it stale
 * (`useInvalidateLeftOrganizationServerData`): the event stream only listens to the current
 * organization, so changes made to its team projects while it was not the current one would be
 * missed. Coming back to it syncs again in the background.
 */
export const organizationProjectSyncQuery = (organizationId: string) =>
  queryOptions({
    queryKey: organizationServerKeys.projectSync(organizationId),
    queryFn: async () => {
      try {
        await runProjectSync(organizationId);
      } catch (error) {
        console.log('[sync] Failed to sync projects', error);
        throw error;
      }
      return null;
    },
    staleTime: Infinity,
    gcTime: Infinity,
    retry: false,
    retryOnMount: false,
  });

/**
 * Syncs the organization's team projects in the background when it is entered, whichever way the app
 * got there (restored on launch, after signing in, switching organizations, a deep link): the first
 * time in this session, and again after the user left it. A retry syncs the current organization
 * again.
 */
export function useOrganizationProjectSync(organizationId: string) {
  const { isFetching, isError, refetch } = useServerQuery(organizationProjectSyncQuery(organizationId));
  const retry = useCallback(() => refetch(), [refetch]);

  return {
    status: isFetching ? 'pending' : isError ? 'error' : 'idle',
    retry,
  } as const;
}

/** Syncs an organization's team projects, e.g. when another member changes them. */
export function useSyncProjects() {
  return useServerMutation({
    mutationFn: syncProjects,
    onError: error => console.log('[sync] Failed to sync projects', error),
  });
}
