import { queryOptions } from '@tanstack/react-query';
import type { Organization } from 'insomnia-api';
import type { Project, Workspace } from 'insomnia-data';
import { models, services } from 'insomnia-data';
import { useMemo } from 'react';

import { untrackedProjectsKeys } from '~/common/app-data';
import { useDBQuery } from '~/ui/hooks/use-query';

export interface UntrackedProjectsData {
  untrackedProjects: (Project & { workspacesCount: number })[];
  untrackedWorkspaces: Workspace[];
}

// Projects whose parent is none of the tracked organizations, and workspaces with no project.
// Invalidated by `updateAppDataOnDbChanges` on any project / workspace change.
export const untrackedProjectsQuery = (trackedOrganizationIds: string[]) =>
  queryOptions({
    queryKey: untrackedProjectsKeys.byTrackedOrganizationIds(trackedOrganizationIds),
    queryFn: async (): Promise<UntrackedProjectsData> => {
      const [projects, untrackedWorkspaces] = await Promise.all([
        services.project.list({ parentId: { $nin: trackedOrganizationIds } }),
        services.workspace.list({ parentId: null }),
      ]);
      const untrackedProjects = await Promise.all(
        projects.map(async project => ({
          ...project,
          workspacesCount: await services.workspace.count({ parentId: project._id }),
        })),
      );
      return { untrackedProjects, untrackedWorkspaces };
    },
  });

const emptyData: UntrackedProjectsData = { untrackedProjects: [], untrackedWorkspaces: [] };

/**
 * Projects that belong to none of the account's organizations, and workspaces that belong to no project.
 * Takes the organizations and account id from the caller; importing `~/root` here would cycle
 * through the settings modal, which renders this hook.
 */
export function useUntrackedProjects(organizations: Organization[], accountId: string): UntrackedProjectsData {
  const trackedOrganizationIds = useMemo(
    () =>
      [
        ...new Set([
          ...organizations.map(organization => organization.id),
          models.organization.SCRATCHPAD_ORGANIZATION_ID,
          models.organization.getKonnectOrganizationId(accountId),
        ]),
      ].sort(),
    [organizations, accountId],
  );

  const { data } = useDBQuery(untrackedProjectsQuery(trackedOrganizationIds));
  return data ?? emptyData;
}
