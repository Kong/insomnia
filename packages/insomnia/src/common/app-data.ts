import { type QueryClient, queryOptions } from '@tanstack/react-query';
import type {
  ApiSpec,
  BaseModel,
  ChangeBufferEvent,
  CollectionWorkspaceChildren,
  Example,
  ExamplePatch,
  OrganizationData,
  WorkspaceChildren,
  WorkspaceChildrenForScope,
  WorkspaceMeta,
  WorkspaceScope,
} from 'insomnia-data';
import { models, services } from 'insomnia-data';

import { getAllLocalFiles } from '~/common/project';

export const organizationDataKeys = {
  all: ['organization-data'],
  byOrganizationId: (organizationId: string) => [...organizationDataKeys.all, organizationId],
};

export const workspaceChildrenKeys = {
  all: ['workspaceChildrenAndMetas'],
  byWorkspaceId: (workspaceId: string) => [...workspaceChildrenKeys.all, workspaceId],
};

export const cloudCredentialKeys = {
  all: ['cloudCredentials'],
};

// Git repositories connected to a local project in any organization.
export const connectedGitRepoKeys = {
  all: ['connectedGitRepos'],
};

export const untrackedProjectsKeys = {
  all: ['untracked-projects'],
  byTrackedOrganizationIds: (trackedOrganizationIds: string[]) => [
    ...untrackedProjectsKeys.all,
    ...trackedOrganizationIds,
  ],
};

// A single request read by id. The database change listener keeps cached entries
// current, so a reader never has to refetch after the request is edited.
export const requestKeys = {
  all: ['request'],
  byId: (requestId: string) => [...requestKeys.all, requestId],
};

// One entry per open example editor. The full document (request/response
// bodies) lives here only, so workspace-wide reads never carry example bodies.
export const exampleKeys = {
  all: ['example'],
  byId: (exampleId: string) => [...exampleKeys.all, exampleId],
  // Edits already applied to the open example in cache but not yet written to
  // the database (debounced in the example route). A DB change echo from an
  // earlier write must not roll them back.
  pendingPatch: (exampleId: string) => [...exampleKeys.all, exampleId, 'pendingPatch'],
};

// In-memory Try-it state per example, so a send stays visible across the
// example editor's route changes. No DB document backs it: entries expire with
// the cache's gcTime, and their response files are deleted when they expire.
export const exampleTryKeys = {
  all: ['exampleTry'],
  byExample: (exampleId: string) => [...exampleTryKeys.all, exampleId],
};

export const mergeExamplePatch = <T extends Example | ExamplePatch>(base: T, patch: ExamplePatch): T => ({
  ...base,
  ...patch,
  ...(patch.request ? { request: { ...base.request, ...patch.request } } : {}),
  ...(patch.response ? { response: { ...base.response, ...patch.response } } : {}),
});

// Query options shared by hooks (`useDBQuery`) and route loaders (`dbQueryClient.ensureQueryData`),
// so both read and write the same cache entry.
export const organizationDataQuery = (organizationId: string) =>
  queryOptions({
    queryKey: organizationDataKeys.byOrganizationId(organizationId),
    queryFn: () => services.appData.getOrganizationData(organizationId),
  });

// `scope` only narrows which loader runs on the main process; a workspace's scope never changes, so
// the result is the same with or without it and the cache key intentionally omits it.
export const workspaceChildrenQuery = <S extends WorkspaceScope | undefined = undefined>(
  workspaceId: string,
  scope?: S,
) =>
  queryOptions({
    queryKey: workspaceChildrenKeys.byWorkspaceId(workspaceId),
    queryFn: async () => (await services.appData.getWorkspaceChildren([workspaceId], scope)).get(workspaceId),
  });

export const localFilesKeys = {
  all: ['local-files'],
  byProjectId: (projectId: string) => [...localFilesKeys.all, projectId],
};

// The workspace cards on the project page. A separate query rather than derived from organization
// data: it also needs api specs (parsed for version/format), mock servers and per-workspace git
// repositories, which organization data doesn't carry and shouldn't — spec edits would refetch it
// for every org-data consumer.
// Invalidated by `updateAppDataOnDbChanges` on any of LOCAL_FILES_DOC_TYPES.
export const localFilesQuery = (projectId: string) =>
  queryOptions({
    queryKey: localFilesKeys.byProjectId(projectId),
    queryFn: () => getAllLocalFiles({ projectId }),
  });

const COLLECTION_REQUEST_DOC_TYPES: string[] = [
  models.request.type,
  models.grpcRequest.type,
  models.webSocketRequest.type,
  models.socketIORequest.type,
  models.requestGroup.type,
  models.example.type,
];

const COLLECTION_REQUEST_META_DOC_TYPES: string[] = [
  models.requestMeta.type,
  models.grpcRequestMeta.type,
  models.webSocketRequestMeta.type,
  models.socketIORequestMeta.type,
];

const COLLECTION_CHILDREN_DOC_TYPES: string[] = [
  ...COLLECTION_REQUEST_DOC_TYPES,
  ...COLLECTION_REQUEST_META_DOC_TYPES,
  models.requestGroupMeta.type,
  models.apiSpec.type,
];

const WORKSPACE_CHILD_DOC_TYPES: string[] = [
  ...COLLECTION_CHILDREN_DOC_TYPES,
  models.mockServer.type,
  models.apiSpec.type,
  models.mcpRequest.type,
  models.environment.type,
];

// Doc types `getAllLocalFiles` reads from
const LOCAL_FILES_DOC_TYPES: string[] = [
  models.workspace.type,
  models.workspaceMeta.type,
  models.apiSpec.type,
  models.mockServer.type,
  models.gitRepository.type,
];

const MONITOR_DOC_TYPES: string[] = [
  models.project.type,
  models.workspace.type,
  models.gitRepository.type,
  models.workspaceMeta.type,
  ...WORKSPACE_CHILD_DOC_TYPES,
];

export async function prefetchUncachedWorkspaceChildren<S extends WorkspaceScope | undefined = undefined>(
  queryClient: QueryClient,
  workspaceIds: string[],
  scope?: S,
) {
  const uncachedWorkspaceIds = workspaceIds.filter(
    workspaceId => queryClient.getQueryData(workspaceChildrenKeys.byWorkspaceId(workspaceId)) === undefined,
  );
  if (uncachedWorkspaceIds.length === 0) {
    return;
  }

  const fetched = await services.appData.getWorkspaceChildren(uncachedWorkspaceIds, scope);
  const queryCache = queryClient.getQueryCache();
  uncachedWorkspaceIds.forEach(workspaceId => {
    const data = fetched.get(workspaceId) as WorkspaceChildrenForScope<S> | undefined;
    if (data === undefined) {
      return;
    }
    queryCache
      .build(queryClient, {
        queryKey: workspaceChildrenKeys.byWorkspaceId(workspaceId),
        queryFn: workspaceChildrenQuery(workspaceId, scope).queryFn,
      })
      .setData(data, { manual: true });
  });

  // One time re-fetch to ensure that the cache is up to date with any concurrent DB changes.
  // This is a cheap operation since it only runs once per workspace per session.
  uncachedWorkspaceIds.forEach(workspaceId =>
    queryClient.invalidateQueries({
      queryKey: workspaceChildrenKeys.byWorkspaceId(workspaceId),
      refetchType: 'active',
    }),
  );
}

function findOrganizationAndProjectIdForWorkspace(
  queryClient: QueryClient,
  doc: BaseModel,
): { organizationId: string; projectId: string } | undefined {
  const cached = queryClient.getQueriesData<OrganizationData>({ queryKey: organizationDataKeys.all });
  const { parentId } = doc;
  for (const [queryKey, data] of cached) {
    const project = data?.projects.find(p => p._id === parentId);
    if (project) {
      return { organizationId: queryKey[1] as string, projectId: project._id };
    }
  }
  return undefined;
}

function findOrganizationFromWorkspaceId(queryClient: QueryClient, workspaceId: string): string | undefined {
  const cached = queryClient.getQueriesData<OrganizationData>({ queryKey: organizationDataKeys.all });
  for (const [queryKey, data] of cached) {
    if (data?.workspaces.some(w => w._id === workspaceId)) {
      return queryKey[1] as string;
    }
  }
  return undefined;
}

// If the organization query has no data yet，invalidate instead. Once any in-flight fetch resolves, the query is marked stale so the next read will re-fetch
function invalidateIfOrganizationDataUncached(queryClient: QueryClient, organizationId: string): boolean {
  const queryKey = organizationDataKeys.byOrganizationId(organizationId);
  if (queryClient.getQueryData<OrganizationData>(queryKey) === undefined) {
    queryClient.invalidateQueries({ queryKey, refetchType: 'all' });
    return true;
  }
  return false;
}

function updateOrganizationDataWorkspaceMeta(
  queryClient: QueryClient,
  organizationId: string,
  workspaceMeta: BaseModel,
) {
  if (invalidateIfOrganizationDataUncached(queryClient, organizationId)) {
    return;
  }
  queryClient.setQueryData<OrganizationData>(organizationDataKeys.byOrganizationId(organizationId), previous => {
    if (previous) {
      const clonedWorkspaceMetas = [...previous.workspaceMetas];
      const workspaceMetaIdx = clonedWorkspaceMetas.findIndex(wm => wm._id === workspaceMeta._id);
      if (workspaceMetaIdx !== -1) {
        clonedWorkspaceMetas[workspaceMetaIdx] = workspaceMeta as WorkspaceMeta;
        return { ...previous, workspaceMetas: clonedWorkspaceMetas };
      }
    }
    return previous;
  });
}

function deleteOrganizationDataWorkspaceMeta(
  queryClient: QueryClient,
  organizationId: string,
  workspaceMeta: BaseModel,
) {
  if (invalidateIfOrganizationDataUncached(queryClient, organizationId)) {
    return;
  }
  queryClient.setQueryData<OrganizationData>(organizationDataKeys.byOrganizationId(organizationId), previous => {
    if (previous) {
      return { ...previous, workspaceMetas: previous.workspaceMetas.filter(wm => wm._id !== workspaceMeta._id) };
    }
    return previous;
  });
}

function addOrganizationDataWorkspaceMeta(queryClient: QueryClient, organizationId: string, workspaceMeta: BaseModel) {
  if (invalidateIfOrganizationDataUncached(queryClient, organizationId)) {
    return;
  }
  queryClient.setQueryData<OrganizationData>(organizationDataKeys.byOrganizationId(organizationId), previous => {
    if (previous) {
      return { ...previous, workspaceMetas: [...previous.workspaceMetas, workspaceMeta as WorkspaceMeta] };
    }
    return previous;
  });
}

function findWorkspaceIdForDoc(queryClient: QueryClient, doc: BaseModel): string | undefined {
  const cachedWorkspaces = queryClient.getQueriesData<WorkspaceChildren>({ queryKey: workspaceChildrenKeys.all });
  for (const [queryKey, workspaceData] of cachedWorkspaces) {
    const workspaceId = queryKey[1] as string;
    if (!workspaceData || !workspaceData.data || !('requestsAndGroups' in workspaceData.data)) {
      continue;
    }
    if (
      doc.parentId === workspaceId ||
      workspaceData.data.requestsAndGroups.some(r => r._id === doc._id || r._id === doc.parentId)
    ) {
      return workspaceId;
    }
  }
  return undefined;
}

function replaceById<T extends Pick<BaseModel, '_id' | 'parentId'>>(
  list: T[],
  doc: Pick<BaseModel, '_id' | 'parentId'>,
): T[] | null {
  const index = list.findIndex(item => item._id === doc._id);
  if (index === -1) {
    return null;
  }
  // Doc parent id has changed, so it is no longer a child of the same parent. Return null to indicate that the cache should be invalidated instead of updated in place.
  if (list[index].parentId !== doc.parentId) {
    return null;
  }
  const next = list.slice();
  next[index] = doc as unknown as T;
  return next;
}

function updateCollectionChildrenWithUpdatedDoc(
  collectionChildren: CollectionWorkspaceChildren,
  doc: BaseModel,
): CollectionWorkspaceChildren | null {
  if (doc.type === models.example.type) {
    // A DB change event carries the full document (bodies included); the
    // workspace cache holds summaries only. A document that no longer fits the
    // summary falls back to a refetch instead of throwing out of the listener.
    const summary = models.example.exampleSummarySchema.safeParse(doc);
    const examples = summary.success ? replaceById(collectionChildren.data.examples, summary.data) : null;
    return examples ? { ...collectionChildren, data: { ...collectionChildren.data, examples } } : null;
  }
  if (COLLECTION_REQUEST_DOC_TYPES.includes(doc.type)) {
    const requestsAndGroups = replaceById(collectionChildren.data.requestsAndGroups, doc);
    return requestsAndGroups
      ? { ...collectionChildren, data: { ...collectionChildren.data, requestsAndGroups } }
      : null;
  }
  if (COLLECTION_REQUEST_META_DOC_TYPES.includes(doc.type)) {
    const allRequestMetas = replaceById(collectionChildren.dataMetas.allRequestMetas, doc);
    return allRequestMetas
      ? { ...collectionChildren, dataMetas: { ...collectionChildren.dataMetas, allRequestMetas } }
      : null;
  }
  if (doc.type === models.requestGroupMeta.type) {
    const requestGroupMetas = replaceById(collectionChildren.dataMetas.requestGroupMetas, doc);
    return requestGroupMetas
      ? { ...collectionChildren, dataMetas: { ...collectionChildren.dataMetas, requestGroupMetas } }
      : null;
  }
  if (doc.type === models.apiSpec.type) {
    return { ...collectionChildren, data: { ...collectionChildren.data, apiSpec: doc as ApiSpec } };
  }
  return null;
}

// Invalidate or patch the cache for any organization-data or workspace-children queries that are affected by the given database changes.
export function updateAppDataOnDbChanges(queryClient: QueryClient, changes: ChangeBufferEvent[]) {
  const organizationIdsToRevalidate = new Set<string>();
  const workspaceIdsToRevalidate = new Set<string>();
  let shouldRevalidateCloudCredentials = false;
  let shouldRevalidateConnectedGitRepos = false;
  let shouldRevalidateUntrackedProjects = false;
  let shouldRevalidateLocalFiles = false;

  // We do not use the patches here because some db operations do not contain patches like git repo file watcher
  for (const [event, doc] of changes) {
    // Cloud credentials are also written by plugins, the templating worker and logout, outside any mutation hook.
    if (doc.type === models.cloudCredential.type) {
      shouldRevalidateCloudCredentials = true;
      continue;
    }

    if (!MONITOR_DOC_TYPES.includes(doc.type)) {
      continue;
    }

    if (doc.type === models.project.type || doc.type === models.gitRepository.type) {
      shouldRevalidateConnectedGitRepos = true;
    }

    // Only a Workspace points at its project directly; metas, specs and mock servers point at a
    // workspace whose project the cached organization data may not know yet (e.g. created in the
    // same change batch), and a GitRepository has no parent link at all. So mark every project's
    // list stale instead — only the mounted project page refetches, the rest on their next visit.
    if (LOCAL_FILES_DOC_TYPES.includes(doc.type)) {
      shouldRevalidateLocalFiles = true;
    }

    if (doc.type === models.project.type) {
      shouldRevalidateUntrackedProjects = true;
      organizationIdsToRevalidate.add(doc.parentId);
      // The project may have moved from a different, already-cached organization (e.g. the Konnect
      // migration re-parents projects across organizations) — find and revalidate its old one too,
      // since `doc.parentId` alone only ever points at the new one.
      for (const [queryKey, data] of queryClient.getQueriesData<OrganizationData>({
        queryKey: organizationDataKeys.all,
      })) {
        if (data?.projects.some(p => p._id === doc._id)) {
          organizationIdsToRevalidate.add(queryKey[1] as string);
        }
      }
      continue;
    }

    if (doc.type === models.workspace.type) {
      shouldRevalidateUntrackedProjects = true;
      const { organizationId } = findOrganizationAndProjectIdForWorkspace(queryClient, doc) || {};
      if (organizationId) {
        organizationIdsToRevalidate.add(organizationId);
      }
      continue;
    }

    if (doc.type === models.gitRepository.type) {
      for (const [queryKey, data] of queryClient.getQueriesData<OrganizationData>({
        queryKey: organizationDataKeys.all,
      })) {
        if (data?.projects.some(p => p.gitRepository?._id === doc._id)) {
          organizationIdsToRevalidate.add(queryKey[1] as string);
        }
      }
      continue;
    }

    if (doc.type === models.workspaceMeta.type) {
      // Meta changes very frequently, so patch the cache in place instead of invalidating it.
      const organizationId = findOrganizationFromWorkspaceId(queryClient, doc.parentId);
      if (organizationId) {
        if (event === 'insert') {
          addOrganizationDataWorkspaceMeta(queryClient, organizationId, doc);
        } else if (event === 'update') {
          updateOrganizationDataWorkspaceMeta(queryClient, organizationId, doc);
        } else if (event === 'remove') {
          deleteOrganizationDataWorkspaceMeta(queryClient, organizationId, doc);
        }
      }
      continue;
    }

    if (models.request.isRequest(doc) && queryClient.getQueryData(requestKeys.byId(doc._id)) !== undefined) {
      // A reader holds this request outside the workspace-wide payload. The
      // change carries the whole document, so patch the entry in place.
      if (event === 'remove') {
        queryClient.removeQueries({ queryKey: requestKeys.byId(doc._id) });
      } else {
        queryClient.setQueryData(requestKeys.byId(doc._id), doc);
      }
    }

    if (models.example.isExample(doc)) {
      // An open example editor keeps the full document (bodies included) in its
      // own query, which no workspace-wide refetch touches. The change carries
      // the whole document, so patch the cache in place (like requests above)
      // instead of refetching on every keystroke's write.
      if (event === 'remove') {
        queryClient.removeQueries({ queryKey: exampleKeys.byId(doc._id) });
        // The try entry has no DB document of its own; removing it here covers
        // every removal path and lets its eviction listener delete the files.
        queryClient.removeQueries({ queryKey: exampleTryKeys.byExample(doc._id) });
      } else {
        queryClient.setQueryData<Example>(exampleKeys.byId(doc._id), previous => {
          if (!previous) {
            return previous;
          }
          // The echo of an earlier write must not undo edits that are still
          // waiting for their own debounced write.
          const pendingPatch = queryClient.getQueryData<ExamplePatch>(exampleKeys.pendingPatch(doc._id));
          return pendingPatch ? mergeExamplePatch(doc, pendingPatch) : doc;
        });
      }
    }

    if (COLLECTION_CHILDREN_DOC_TYPES.includes(doc.type)) {
      if (event === 'update') {
        const docWorkspaceId = findWorkspaceIdForDoc(queryClient, doc);
        // update the cached collection children if the doc is already cached, otherwise invalidate the cache for the workspace
        let isUpdated = false;
        if (docWorkspaceId) {
          queryClient.setQueryData<CollectionWorkspaceChildren>(
            workspaceChildrenKeys.byWorkspaceId(docWorkspaceId),
            previous => {
              if (previous) {
                const updated = updateCollectionChildrenWithUpdatedDoc(previous, doc);
                if (updated) {
                  isUpdated = true;
                  return updated;
                }
              }
              return previous;
            },
          );
        }
        if (isUpdated) {
          continue;
        }

        // Handle either the doc isn't cached yet, or it moved to a different parent
        const docId = doc._id;
        const docNewParentId = doc.parentId;
        let originDocWorkspaceId: string | undefined;
        let newDocWorkspaceId: string | undefined;

        for (const [queryKey, workspaceData] of queryClient.getQueriesData<WorkspaceChildren>({
          queryKey: workspaceChildrenKeys.all,
        })) {
          const workspaceId = queryKey[1] as string;
          if (docNewParentId === workspaceId) {
            newDocWorkspaceId = workspaceId;
          }
          if (!workspaceData || !workspaceData.data || !('requestsAndGroups' in workspaceData.data)) {
            continue;
          }
          if (workspaceData.data.requestsAndGroups.some(r => r._id === docId)) {
            // find origin workspace id for doc by _id, since the parentId may have changed
            originDocWorkspaceId = workspaceId;
          }
          if (workspaceData.data.requestsAndGroups.some(r => r._id === docNewParentId)) {
            // find the new workspace id for doc by parentId
            newDocWorkspaceId = workspaceId;
          }
        }
        if (originDocWorkspaceId) {
          workspaceIdsToRevalidate.add(originDocWorkspaceId);
        }
        if (newDocWorkspaceId && newDocWorkspaceId !== originDocWorkspaceId) {
          workspaceIdsToRevalidate.add(newDocWorkspaceId);
        }
      } else {
        // add or remove requests, refresh the collection children
        const docWorkspaceId = findWorkspaceIdForDoc(queryClient, doc);
        docWorkspaceId && workspaceIdsToRevalidate.add(docWorkspaceId);
      }
    } else {
      // Other workspace child types (mock servers, api specs, mcp requests, environments), invalidate and refetch the workspace children
      const parentId = doc.parentId;
      if (models.workspace.isWorkspaceId(parentId)) {
        workspaceIdsToRevalidate.add(parentId);
      }
    }
  }

  // Must use refreshType: 'all' to trigger observers
  workspaceIdsToRevalidate.forEach(workspaceId =>
    queryClient.invalidateQueries({ queryKey: workspaceChildrenKeys.byWorkspaceId(workspaceId), refetchType: 'all' }),
  );
  organizationIdsToRevalidate.forEach(organizationId =>
    queryClient.invalidateQueries({
      queryKey: organizationDataKeys.byOrganizationId(organizationId),
      refetchType: 'all',
    }),
  );
  if (shouldRevalidateCloudCredentials) {
    queryClient.invalidateQueries({ queryKey: cloudCredentialKeys.all, refetchType: 'all' });
  }
  if (shouldRevalidateConnectedGitRepos) {
    queryClient.invalidateQueries({ queryKey: connectedGitRepoKeys.all, refetchType: 'all' });
  }
  if (shouldRevalidateUntrackedProjects) {
    queryClient.invalidateQueries({ queryKey: untrackedProjectsKeys.all });
  }
  if (shouldRevalidateLocalFiles) {
    queryClient.invalidateQueries({ queryKey: localFilesKeys.all });
  }
}
