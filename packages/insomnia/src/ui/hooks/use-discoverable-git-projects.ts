import {
  type DiscoverableGitProject,
  getGitProjectDiscoverability,
  type GitProjectDiscoverability,
  listDiscoverableGitProjects,
} from 'insomnia-api';
import { models, services } from 'insomnia-data';
import { useEffect } from 'react';

import { useServerDataQueryClient } from '~/ui/context/app/server-data-context';
import uiEventBus, { DISCOVERABLE_GIT_PROJECTS_CHANGE } from '~/ui/event-bus';
import { useIsGitSyncEnabled } from '~/ui/hooks/use-organization-features';
import { useOrganizationStorageRule } from '~/ui/hooks/use-organization-storage-rule';
import { useServerQuery } from '~/ui/hooks/use-query';

export interface DiscoverableGitProjects {
  discoverability: GitProjectDiscoverability;
  projects: DiscoverableGitProject[];
}

const DISABLED: DiscoverableGitProjects = { discoverability: 'disabled', projects: [] };

const discoverableGitProjectsKey = (organizationId: string) => ['discoverable-git-projects', organizationId] as const;

export const fetchDiscoverableGitProjects = async (organizationId: string): Promise<DiscoverableGitProjects> => {
  const { id: sessionId } = await services.userSession.get();
  if (!sessionId) {
    return DISABLED;
  }
  const [discoverability, projects] = await Promise.all([
    getGitProjectDiscoverability({ sessionId, organizationId }),
    listDiscoverableGitProjects({ sessionId, organizationId }),
  ]);
  return { discoverability, projects };
};

/**
 * The organization's Git project discovery tier and its shared Git projects.
 *
 * Any failure (including servers that do not have the endpoints yet) is treated as disabled, so
 * project creation and the sidebar behave exactly as they did before the feature existed.
 */
export function useDiscoverableGitProjects(organizationId: string): DiscoverableGitProjects {
  // Git projects need both the plan feature and the organization's storage rule; without either
  // there is nothing to discover or clone.
  const isGitSyncFeatureEnabled = useIsGitSyncEnabled(organizationId);
  const { enableGitSync: isGitSyncAllowedByStorageRule } = useOrganizationStorageRule(organizationId);
  const isEnabled =
    !!organizationId &&
    !models.organization.isLocalOrganizationId(organizationId) &&
    isGitSyncFeatureEnabled &&
    isGitSyncAllowedByStorageRule;

  const { data, error } = useServerQuery({
    queryKey: discoverableGitProjectsKey(organizationId),
    queryFn: () => fetchDiscoverableGitProjects(organizationId),
    enabled: isEnabled,
    retry: false,
  });

  useEffect(() => {
    if (error) {
      console.warn('[git-discovery] Failed to load discoverable Git projects for', organizationId, error);
    }
  }, [error, organizationId]);

  return (isEnabled && data) || DISABLED;
}

/**
 * Refreshes the organization's discoverable Git projects after this client shares or clones one.
 * Mount once at the org-scoped project route, next to useRemoteBackendProjectsInvalidation.
 */
export function useDiscoverableGitProjectsInvalidation(organizationId: string): void {
  const queryClient = useServerDataQueryClient();

  useEffect(() => {
    return uiEventBus.on(DISCOVERABLE_GIT_PROJECTS_CHANGE, (changedOrganizationId: string) => {
      if (changedOrganizationId === organizationId) {
        queryClient.invalidateQueries({ queryKey: discoverableGitProjectsKey(organizationId) });
      }
    });
  }, [queryClient, organizationId]);
}
