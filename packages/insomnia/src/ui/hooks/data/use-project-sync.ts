import { queryOptions } from '@tanstack/react-query';
import { services } from 'insomnia-data';
import { useCallback } from 'react';

import { syncProjects } from '~/common/project';
import { organizationServerKeys } from '~/ui/hooks/data/organization-server-keys';
import { useServerMutation } from '~/ui/hooks/use-mutations';
import { useServerQuery } from '~/ui/hooks/use-query';

const isFirstAccountLanding = (accountId: string) => {
  try {
    const firstAccountLandingKey = `firstAccountLandingHandled:${accountId}`;
    const legacyFirstPersonalOrgLandingKey = `firstPersonalOrgLandingHandled:${accountId}`;

    return (
      !window.localStorage.getItem(firstAccountLandingKey) &&
      !window.localStorage.getItem(legacyFirstPersonalOrgLandingKey)
    );
  } catch (error) {
    console.warn('[project] Failed to evaluate first account landing state', error);
    return false;
  }
};

// Creates the "Drafts" project with a first collection when an account lands for the first time in
// an organization that still has no projects once its team projects are synced. Checks the
// database rather than the cache, which may not have heard about the synced projects yet. A failure
// only leaves the organization empty.
async function createInitialProjectIfNeeded(organizationId: string, accountId: string) {
  if (!isFirstAccountLanding(accountId)) {
    return;
  }
  try {
    if ((await services.project.count({ parentId: organizationId })) > 0) {
      return;
    }
    const project = await services.project.create({ name: 'Drafts', parentId: organizationId });
    await services.workspace.create({ name: 'My first collection', scope: 'collection', parentId: project._id });
    return project._id;
  } catch (error) {
    console.warn('[project] Failed to auto-create initial local project', error);
    return;
  }
}

export interface ProjectSyncResult {
  /** The "Drafts" project created for the account's first landing, if any. */
  initialProjectId?: string;
}

// Syncs the team projects of the given organization, then creates the first-landing project if it
// is still empty. The account-wide project migration has already run in the organization layout's
// middleware (`prepareAccount`), which every route inside an organization passes through first.
// The synced projects reach the UI through `db.changes`: the project / workspace views derive their
// project data from the organization data query, so nothing needs to revalidate here. The returned
// "Drafts" id lets the landing (`syncProjectsIfOrganizationIsEmpty`) and the empty project view
// open the new project directly.
async function runProjectSync(organizationId: string): Promise<ProjectSyncResult> {
  const { id: sessionId, accountId } = await services.userSession.get();
  // Logged out (the scratchpad): there is nothing to sync.
  if (!sessionId) {
    return {};
  }
  await syncProjects(organizationId);
  return { initialProjectId: await createInitialProjectIfNeeded(organizationId, accountId) };
}

/**
 * The project sync of one organization as a query, shared by everything that reads it: the
 * organization layout; the organization landing, which waits for it when the organization has no
 * local projects yet (`syncProjectsIfOrganizationIsEmpty`); and the empty project view, which waits
 * for a run still in flight before deciding between the empty form and a project. Its result does not go stale by itself and is kept for the session;
 * signing out reloads the renderer, so the next session syncs again. A failed run is not retried by
 * itself, not even when a component mounts again: the sync indicator offers the retry.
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
        return await runProjectSync(organizationId);
      } catch (error) {
        console.log('[sync] Failed to sync projects', error);
        throw error;
      }
    },
    staleTime: Infinity,
    gcTime: Infinity,
    retry: false,
    retryOnMount: false,
    // Runs even when TanStack Query believes the app is offline, rather than pausing until it is
    // back online: the landing and the empty project view wait for this query, and a sync without a
    // network simply fails, which they handle.
    networkMode: 'always',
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
