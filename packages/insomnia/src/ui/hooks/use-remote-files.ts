import { getUserFiles, type Organization, type RemoteFile } from 'insomnia-api';
import type { Project } from 'insomnia-data';
import { models, services } from 'insomnia-data';
import { useEffect, useMemo } from 'react';
import { href } from 'react-router';

import { type InsomniaFile } from '~/common/project';
import { useServerDataQueryClient } from '~/ui/context/app/server-data-context';
import uiEventBus, { CLOUD_SYNC_FILE_CHANGE } from '~/ui/event-bus';
import { useOrganizationData } from '~/ui/hooks/use-organization-data';
import { useServerQuery } from '~/ui/hooks/use-query';
import { useRootLoaderData } from '~/ui/hooks/use-root-loader-data';
import { getAllRemoteBackendProjectsOfOrg, groupRemoteFilesByProjectId } from '~/ui/utils/remote-projects';

const remoteBackendProjectsKey = (organizationId: string) => ['remote-backend-projects', organizationId] as const;

const remoteFilesKey = (accountId: string) => ['remote-files', accountId] as const;

export interface CommandRemoteItem<TItem> {
  id: string;
  url: string;
  pullUrl: string;
  name: string;
  organizationName: string;
  projectName: string;
  workspaceName?: string;
  item: TItem;
}

async function fetchRemoteFiles() {
  const { id: sessionId, accountId } = await services.userSession.get();

  if (!sessionId) {
    return { files: [] };
  }

  try {
    const remoteFiles = await getUserFiles({ sessionId });

    const allOrganizations = JSON.parse(localStorage.getItem(`${accountId}:spaces`) || '[]') as Organization[];

    const allRemoteFilesOrganizationIds = remoteFiles.map(file => file.organizationId);
    const allRemoteFilesProjectIds = remoteFiles.map(file => file.teamProjectId);

    const organizations = allOrganizations.filter(org => allRemoteFilesOrganizationIds.includes(org.id));

    const projects = await services.project.list({
      remoteId: {
        $in: allRemoteFilesProjectIds,
      },
    });

    const files: CommandRemoteItem<RemoteFile & { teamProjectLocalId: string; scope: 'unsynced' }>[] = remoteFiles.map(
      file => {
        const parentProject = projects.find(project => project.remoteId === file.teamProjectId);
        return {
          // Use a composite ID to ensure uniqueness. Otherwise, some dirty remote files might collide with each other or with local db.
          id: `${file.teamProjectId}:${file.id}`,
          workspaceId: file.id,
          url: href('/organization/:organizationId', {
            organizationId: file.organizationId,
          }),
          pullUrl: parentProject
            ? `/organization/${file.organizationId}/project/${file.teamProjectId}/remote-collections/pull`
            : '',
          name: file.name,
          item: { ...file, teamProjectLocalId: parentProject?._id || '', scope: 'unsynced' as const },
          organizationName: organizations.find(org => org.id === file.organizationId)?.name || '',
          projectName: parentProject?.name || '',
        };
      },
    );

    return { files };
  } catch {
    return { files: [] };
  }
}

export function useRemoteFiles() {
  const queryClient = useServerDataQueryClient();
  const { userSession } = useRootLoaderData()!;
  const accountId = userSession.accountId;

  useEffect(() => {
    // CLOUD_SYNC_FILE_CHANGE emitted by the pull-remote-file / delete-remote-file sync actions and by remote SSE changes) invalidates it.
    // The subscription lives here because the palette is the only consumer.
    return uiEventBus.on(CLOUD_SYNC_FILE_CHANGE, () => {
      queryClient.invalidateQueries({ queryKey: remoteFilesKey(accountId) });
    });
  }, [queryClient, accountId]);

  return useServerQuery({
    queryKey: remoteFilesKey(accountId),
    queryFn: fetchRemoteFiles,
    // Re-fetch each time the palette opens.
    staleTime: 0,
  });
}

/**
 * Installs the one and only CLOUD_SYNC_FILE_CHANGE -> invalidate subscription for an organization's
 * remote backend projects. Mount this once at the org-scoped route that hosts every consumer (the
 * project route, parent of both the sidebar and the project view) — never per consumer.
 *
 * Centralizing it there (instead of inside useRemoteBackendProjects) buys a single subscription
 * regardless of how many components read the data. The default staleTime refetches on mount once
 * the data is older than it, but a consumer that stays mounted won't refetch on its own when the data changes remotely
 * (SSE) or after a local pull; this invalidation is what forces those live consumers to refresh.
 */
export function useRemoteBackendProjectsInvalidation(organizationId: string): void {
  const queryClient = useServerDataQueryClient();

  useEffect(() => {
    return uiEventBus.on(CLOUD_SYNC_FILE_CHANGE, () => {
      queryClient.invalidateQueries({ queryKey: remoteBackendProjectsKey(organizationId) });
    });
  }, [queryClient, organizationId]);
}

/**
 * The single source of truth for an organization's remote backend projects.
 *
 * This is server-backed (a network GraphQL query lives behind the IPC call), so it binds to the
 * server-data query client. The org-level key is shared by every consumer (project view + sidebar),
 * so TanStack Query dedupes them into one request and one cache entry. Refresh is event-driven and
 * owned by useRemoteBackendProjectsInvalidation — both remote changes (SSE) and local pulls emit
 * CLOUD_SYNC_FILE_CHANGE, which invalidates the query.
 */
export function useRemoteBackendProjects(organizationId: string) {
  // Local-only organizations (Scratchpad, Konnect) never have remote/cloud-backed projects.
  const isEnabled = !!organizationId && !models.organization.isLocalOrganizationId(organizationId);

  const { data, error } = useServerQuery({
    queryKey: remoteBackendProjectsKey(organizationId),
    queryFn: () => getAllRemoteBackendProjectsOfOrg({ organizationId }),
    enabled: isEnabled,
  });

  useEffect(() => {
    if (error) {
      console.error(`[remote-files] Failed to fetch remote backend projects for organization ${organizationId}`, error);
    }
  }, [error, organizationId]);

  return data ?? [];
}

/**
 * Remote files grouped by local projectId. Does not diff against local workspaces —
 * callers apply `getUnsyncedRemoteWorkspaces` against the relevant project's workspaces.
 */
export function useRemoteFilesByProjectId(organizationId: string, projects: Project[]): Map<string, InsomniaFile[]> {
  const remoteBackendProjects = useRemoteBackendProjects(organizationId);
  return useMemo(() => groupRemoteFilesByProjectId(remoteBackendProjects, projects), [remoteBackendProjects, projects]);
}

/**
 * The unsynced remote files for a single project, diffed against the caller's own `localFiles`.
 *
 * The diff is computed against the exact list the component renders — not a separate snapshot such
 * as db.changes-backed useOrganizationData — so a workspace can never appear as both a local and an
 * unsynced entry. That would otherwise produce duplicate ids in the merged list and crash the
 * GridList when the two sources are momentarily out of sync (e.g. right after a pull).
 */
export function useUnsyncedFilesForProject(
  organizationId: string,
  projectId: string,
  localFiles: InsomniaFile[],
): InsomniaFile[] {
  const { projects } = useOrganizationData(organizationId);
  const filesByProjectId = useRemoteFilesByProjectId(organizationId, projects);

  const { unsyncedFiles, localFileCount, remoteFileCount } = useMemo(() => {
    const remoteFiles = filesByProjectId.get(projectId) ?? [];
    const localIds = new Set(localFiles.map(f => f.id));
    return {
      unsyncedFiles: remoteFiles.filter(file => !localIds.has(file.id)),
      localFileCount: localFiles.length,
      remoteFileCount: remoteFiles.length,
    };
  }, [filesByProjectId, projectId, localFiles]);

  useEffect(() => {
    console.log(
      `[remote-files] project ${projectId}: ${localFileCount} local file(s), ` +
        `${remoteFileCount} remote backend project(s), ${unsyncedFiles.length} unsynced`,
    );
  }, [projectId, localFileCount, remoteFileCount, unsyncedFiles.length]);

  return unsyncedFiles;
}
