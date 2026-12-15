import type { Project } from 'insomnia-data';
import { models } from 'insomnia-data';
import { useEffect, useMemo } from 'react';

import { type InsomniaFile } from '~/common/project';
import { useServerDataQueryClient } from '~/ui/context/app/server-data-context';
import uiEventBus, { CLOUD_SYNC_FILE_CHANGE } from '~/ui/event-bus';
import { organizationServerKeys } from '~/ui/hooks/data/organization-server-keys';
import { useOrganizationData } from '~/ui/hooks/use-organization-data';
import { useServerQuery } from '~/ui/hooks/use-query';
import { getAllRemoteBackendProjectsOfOrg, groupRemoteFilesByProjectId } from '~/ui/utils/remote-projects';

/**
 * Installs the one and only CLOUD_SYNC_FILE_CHANGE -> invalidate subscription for an organization's
 * remote backend projects. Mount this once at the org-scoped route that hosts every consumer (the
 * project route, parent of both the sidebar and the project view) — never per consumer.
 *
 * Centralizing it there (instead of inside useRemoteBackendProjects) buys a single subscription
 * regardless of how many components read the data. A consumer that stays mounted won't refetch on
 * its own, so this invalidation is what refreshes it. Any flow that changes which remote files are
 * missing locally (SSE FileChanged/FileDeleted, pulling or deleting a remote file, ...) must emit
 * CLOUD_SYNC_FILE_CHANGE.
 */
export function useRemoteBackendProjectsInvalidation(organizationId: string): void {
  const queryClient = useServerDataQueryClient();

  useEffect(() => {
    return uiEventBus.on(CLOUD_SYNC_FILE_CHANGE, () => {
      queryClient.invalidateQueries({ queryKey: organizationServerKeys.remoteBackendProjects(organizationId) });
    });
  }, [queryClient, organizationId]);
}

/**
 * The single source of truth for an organization's remote backend projects.
 *
 * This is server-backed (a network GraphQL query lives behind the IPC call), so it binds to the
 * server-data query client. The org-level key is shared by every consumer (project view + sidebar),
 * so TanStack Query dedupes them into one request and one cache entry. Refresh is event-driven and
 * owned by useRemoteBackendProjectsInvalidation, which invalidates the query on
 * CLOUD_SYNC_FILE_CHANGE.
 */
export function useRemoteBackendProjects(organizationId: string) {
  // Local-only organizations (Scratchpad, Konnect) never have remote/cloud-backed projects.
  const isEnabled = !!organizationId && !models.organization.isLocalOrganizationId(organizationId);

  const { data, error } = useServerQuery({
    queryKey: organizationServerKeys.remoteBackendProjects(organizationId),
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
