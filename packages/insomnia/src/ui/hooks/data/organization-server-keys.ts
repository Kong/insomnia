/**
 * Query keys for organization-scoped server data. Every key starts with `['organization', orgId]`,
 * so `all(orgId)` matches all of an organization's server queries: switching organizations
 * invalidates that prefix (see `useInvalidateLeftOrganizationServerData`). New organization-scoped
 * server queries must use this factory so they are covered too.
 *
 * Kept free of other imports so any hook can use it without creating an import cycle.
 */
export const organizationServerKeys = {
  all: (organizationId: string) => ['organization', organizationId] as const,
  features: (organizationId: string) => ['organization', organizationId, 'features'] as const,
  hideSecretValues: (organizationId: string) => ['organization', organizationId, 'hide-secret-values'] as const,
  storageRule: (organizationId: string) => ['organization', organizationId, 'storage-rule'] as const,
  remoteBackendProjects: (organizationId: string) =>
    ['organization', organizationId, 'remote-backend-projects'] as const,
  projectSync: (organizationId: string) => ['organization', organizationId, 'project-sync'] as const,
};
