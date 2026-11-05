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

export const untrackedProjectsKeys = {
  all: ['untracked-projects'],
  byTrackedOrganizationIds: (trackedOrganizationIds: string[]) => [
    ...untrackedProjectsKeys.all,
    ...trackedOrganizationIds,
  ],
};

export const settingsKeys = {
  all: ['insomnia-settings'],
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

// Git repositories connected to a local project in any organization.
export const connectedGitRepoKeys = {
  all: ['connectedGitRepos'],
};
