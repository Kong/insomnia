import type { Project, Request, RequestGroup, Workspace } from 'insomnia-data';
import { database as db, models } from 'insomnia-data';

const NTLM_AUTH_QUERY = { 'authentication.type': 'ntlm' } as never;

export interface NtlmAuthResource {
  id: string;
  type: 'request' | 'requestGroup' | 'workspace';
  name: string;
  method?: string;
  organizationId: string;
  organizationName: string;
  projectId: string;
  projectName: string;
  workspaceId: string;
  workspaceName: string;
  workspaceScope: Workspace['scope'];
}

const isNtlm = (authentication: unknown) =>
  Boolean(
    authentication &&
      typeof authentication === 'object' &&
      'type' in authentication &&
      authentication.type === 'ntlm',
  );

const createWorkspaceResolver = (workspaceById: Map<string, Workspace>) => {
  const groupCache = new Map<string, RequestGroup | null>();
  return async (parentId: string | undefined) => {
    let currentId = parentId;
    const visited = new Set<string>();
    while (currentId && !visited.has(currentId)) {
      visited.add(currentId);
      const workspace = workspaceById.get(currentId);
      if (workspace) {
        return workspace;
      }
      let group = groupCache.get(currentId);
      if (group === undefined) {
        group = (await db.findOne<RequestGroup>(models.requestGroup.type, { _id: currentId })) ?? null;
        groupCache.set(currentId, group);
      }
      if (!group) {
        return;
      }
      currentId = group.parentId;
    }
    return;
  };
};

const getScopedProjectsAndWorkspaces = async (organizationIds: string[]) => {
  const projects = await db.find<Project>(models.project.type, { parentId: { $in: organizationIds } });
  const projectIds = projects.map(project => project._id);
  const workspaces = projectIds.length
    ? await db.find<Workspace>(models.workspace.type, { parentId: { $in: projectIds } })
    : [];
  return { projects, workspaces };
};

export const listNtlmAuthResources = async (
  organizationIds: string[],
  organizationNames: Record<string, string> = {},
): Promise<NtlmAuthResource[]> => {
  if (organizationIds.length === 0) {
    return [];
  }
  const { projects, workspaces } = await getScopedProjectsAndWorkspaces(organizationIds);
  const projectById = new Map(projects.map(project => [project._id, project]));
  const workspaceById = new Map(workspaces.map(workspace => [workspace._id, workspace]));
  const resolveWorkspace = createWorkspaceResolver(workspaceById);
  const resources: NtlmAuthResource[] = [];

  const addResource = (
    id: string,
    type: NtlmAuthResource['type'],
    name: string,
    workspace: Workspace,
    method?: string,
  ) => {
    const project = projectById.get(workspace.parentId);
    if (!project) {
      return;
    }
    resources.push({
      id,
      type,
      name: name || '(unnamed)',
      method,
      organizationId: project.parentId,
      organizationName:
        organizationNames[project.parentId] ||
        (models.organization.isScratchpadOrganizationId(project.parentId)
          ? 'Scratch Pad'
          : models.organization.isKonnectOrganizationId(project.parentId)
            ? models.organization.KONNECT_ORGANIZATION_NAME
            : project.parentId),
      projectId: project._id,
      projectName: project.name || '(untitled project)',
      workspaceId: workspace._id,
      workspaceName: workspace.name || '(untitled workspace)',
      workspaceScope: workspace.scope,
    });
  };

  for (const workspace of workspaces) {
    if (isNtlm(workspace.authentication)) {
      addResource(workspace._id, 'workspace', workspace.name, workspace);
    }
  }

  const groups = await db.find<RequestGroup>(models.requestGroup.type, NTLM_AUTH_QUERY);
  for (const group of groups) {
    const workspace = await resolveWorkspace(group.parentId);
    if (workspace) {
      addResource(group._id, 'requestGroup', group.name, workspace);
    }
  }

  const requests = await db.find<Request>(models.request.type, NTLM_AUTH_QUERY);
  for (const request of requests) {
    const workspace = await resolveWorkspace(request.parentId);
    if (workspace) {
      addResource(request._id, 'request', request.name, workspace, request.method);
    }
  }

  return resources;
};

const NTLM_AUTH_MODEL_TYPES = [models.request.type, models.requestGroup.type, models.workspace.type] as const;

const hasAnyGlobalNtlmAuth = async () => {
  for (const type of NTLM_AUTH_MODEL_TYPES) {
    if ((await db.count(type, NTLM_AUTH_QUERY)) > 0) {
      return true;
    }
  }
  return false;
};

export const hasNtlmAuth = async (organizationIds: string[]): Promise<boolean> => {
  if (organizationIds.length === 0) {
    return false;
  }
  if (!(await hasAnyGlobalNtlmAuth())) {
    return false;
  }
  const { projects, workspaces } = await getScopedProjectsAndWorkspaces(organizationIds);
  if (projects.length === 0 || workspaces.length === 0) {
    return false;
  }
  if (workspaces.some(workspace => isNtlm(workspace.authentication))) {
    return true;
  }
  const workspaceById = new Map(workspaces.map(workspace => [workspace._id, workspace]));
  const resolveWorkspace = createWorkspaceResolver(workspaceById);
  const groups = await db.find<RequestGroup>(models.requestGroup.type, NTLM_AUTH_QUERY);
  for (const group of groups) {
    if (await resolveWorkspace(group.parentId)) {
      return true;
    }
  }
  const requests = await db.find<Request>(models.request.type, NTLM_AUTH_QUERY);
  for (const request of requests) {
    if (await resolveWorkspace(request.parentId)) {
      return true;
    }
  }
  return false;
};
