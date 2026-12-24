import { models, services } from 'insomnia-data';
import { describe, expect, it } from 'vitest';

import { hasNtlmAuth, listNtlmAuthResources } from './ntlm-auth';

describe('hasNtlmAuth', () => {
  it('returns false when no authentication configuration uses NTLM', async () => {
    await expect(hasNtlmAuth(['org_test_empty'])).resolves.toBe(false);
  });

  it('detects NTLM on requests, folders and workspaces, including disabled settings', async () => {
    const project = await services.project.create({
      name: 'NTLM test project',
      parentId: 'org_test_models',
      remoteId: null,
    });
    const workspace = await services.workspace.create({ name: 'NTLM workspace', parentId: project._id });

    try {
      const request = await services.request.create({
        name: 'NTLM request',
        parentId: workspace._id,
        authentication: { type: 'ntlm', disabled: true, username: 'u', password: 'p' },
      });
      await expect(hasNtlmAuth(['org_test_models'])).resolves.toBe(true);
      await services.request.remove(request);
      await expect(hasNtlmAuth(['org_test_models'])).resolves.toBe(false);

      const folder = await services.requestGroup.create({
        name: 'NTLM folder',
        parentId: workspace._id,
        authentication: { type: 'ntlm', username: 'u', password: 'p' },
      });
      await expect(hasNtlmAuth(['org_test_models'])).resolves.toBe(true);
      await services.requestGroup.remove(folder);
      await expect(hasNtlmAuth(['org_test_models'])).resolves.toBe(false);

      await services.workspace.update(workspace._id, {
        authentication: { type: 'ntlm', username: 'u', password: 'p' },
      });
      await expect(hasNtlmAuth(['org_test_models'])).resolves.toBe(true);
      await services.workspace.remove(workspace);
      await expect(hasNtlmAuth(['org_test_models'])).resolves.toBe(false);
    } finally {
      await services.project.remove(project);
    }
  });

  it('supports resources in the scratchpad organization', async () => {
    const project = await services.project.create({
      _id: models.project.SCRATCHPAD_PROJECT_ID,
      name: 'Scratch Pad',
      parentId: models.organization.SCRATCHPAD_ORGANIZATION_ID,
      remoteId: null,
    });
    const workspace = await services.workspace.create({
      _id: models.workspace.SCRATCHPAD_WORKSPACE_ID,
      name: 'Scratch Pad',
      parentId: models.project.SCRATCHPAD_PROJECT_ID,
      scope: 'collection',
    });
    const request = await services.request.create({
      name: 'Scratchpad NTLM request',
      parentId: models.workspace.SCRATCHPAD_WORKSPACE_ID,
      authentication: { type: 'ntlm', username: 'u', password: 'p' },
    });

    try {
      const resources = await listNtlmAuthResources([models.organization.SCRATCHPAD_ORGANIZATION_ID]);
      expect(resources).toEqual(
        expect.arrayContaining([
          expect.objectContaining({
            type: 'request',
            name: 'Scratchpad NTLM request',
            organizationId: models.organization.SCRATCHPAD_ORGANIZATION_ID,
            projectId: models.project.SCRATCHPAD_PROJECT_ID,
            workspaceId: models.workspace.SCRATCHPAD_WORKSPACE_ID,
          }),
        ]),
      );
    } finally {
      await services.request.remove(request);
      await services.workspace.remove(workspace);
      await services.project.remove(project);
    }
  });

  it('only lists resources from the requested organizations', async () => {
    const projectA = await services.project.create({
      name: 'Org A project',
      parentId: 'org_test_scope_a',
      remoteId: null,
    });
    const projectB = await services.project.create({
      name: 'Org B project',
      parentId: 'org_test_scope_b',
      remoteId: null,
    });
    const workspaceA = await services.workspace.create({ name: 'Org A workspace', parentId: projectA._id });
    const workspaceB = await services.workspace.create({ name: 'Org B workspace', parentId: projectB._id });
    const requestB = await services.request.create({
      name: 'Org B NTLM request',
      parentId: workspaceB._id,
      authentication: { type: 'ntlm', username: 'u', password: 'p' },
    });

    try {
      await expect(hasNtlmAuth(['org_test_scope_a'])).resolves.toBe(false);
      await expect(hasNtlmAuth(['org_test_scope_b'])).resolves.toBe(true);
      await expect(listNtlmAuthResources(['org_test_scope_a'])).resolves.toEqual([]);
      await expect(listNtlmAuthResources(['org_test_scope_b'])).resolves.toEqual(
        expect.arrayContaining([expect.objectContaining({ id: requestB._id, type: 'request' })]),
      );
    } finally {
      await services.request.remove(requestB);
      await services.workspace.remove(workspaceB);
      await services.workspace.remove(workspaceA);
      await services.project.remove(projectB);
      await services.project.remove(projectA);
    }
  });

  it('ignores models that do not support NTLM', async () => {
    const project = await services.project.create({
      name: 'Non-HTTP test project',
      parentId: 'org_test_non_http',
      remoteId: null,
    });
    const workspace = await services.workspace.create({ name: 'Non-HTTP workspace', parentId: project._id });

    try {
      await services.webSocketRequest.create({
        name: 'WebSocket request',
        parentId: workspace._id,
        authentication: { type: 'ntlm', username: 'u', password: 'p' },
      });
      await services.socketIORequest.create({
        name: 'Socket.IO request',
        parentId: workspace._id,
        authentication: { type: 'ntlm', username: 'u', password: 'p' },
      });
      await services.mcpRequest.create({
        name: 'MCP request',
        parentId: workspace._id,
        authentication: { type: 'ntlm', username: 'u', password: 'p' },
      });

      await expect(hasNtlmAuth(['org_test_non_http'])).resolves.toBe(false);
    } finally {
      await services.workspace.remove(workspace);
      await services.project.remove(project);
    }
  });
});
