/**
 * Tests run against the in-memory NeDB initialized by setup-vitest.ts.
 * No user session exists, which is the Scratch Pad (logged out) case.
 */
import { initDatabase, models, services } from 'insomnia-data';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { mainDatabase } from '~/main/database.main';

import { clientAction } from './organization.$organizationId.project.$projectId.delete';

vi.mock('~/ui/utils/router', async importOriginal => ({
  ...(await importOriginal<object>()),
  getInitialRouteForOrganization: vi.fn(async () => '/organization/org_scratchpad/project/proj_scratchpad'),
}));

const SCRATCHPAD_ORG_ID = models.organization.SCRATCHPAD_ORGANIZATION_ID;

const buildArgs = (projectId: string, organizationId: string = SCRATCHPAD_ORG_ID) =>
  ({
    params: { organizationId, projectId },
    request: new Request(`http://localhost/organization/${organizationId}/project/${projectId}/delete`, {
      method: 'POST',
    }),
  }) as any;

describe('project delete clientAction without a session', () => {
  beforeEach(async () => {
    await initDatabase(mainDatabase, { inMemoryOnly: true }, true);
    vi.stubGlobal('window', { main: { trackAnalyticsEvent: vi.fn(), deleteCompiledRuleset: vi.fn() } });
  });

  afterEach(() => {
    vi.unstubAllGlobals();
    vi.clearAllMocks();
  });

  it('deletes a local project', async () => {
    const project = await services.project.create({ name: 'Local', parentId: SCRATCHPAD_ORG_ID });

    const response = await clientAction(buildArgs(project._id));

    expect(response).toBeInstanceOf(Response);
    await expect(services.project.getById(project._id)).resolves.toBeUndefined();
  });

  it('does not delete the built-in Scratch Pad project', async () => {
    const project = await services.project.create({
      _id: models.project.SCRATCHPAD_PROJECT_ID,
      name: 'Scratch Pad',
      parentId: SCRATCHPAD_ORG_ID,
      remoteId: null,
    });

    await expect(clientAction(buildArgs(project._id))).rejects.toThrow('User must be logged in to delete a project');
    await expect(services.project.getById(project._id)).resolves.toBeDefined();
  });

  it('still requires a session for local projects outside the Scratch Pad organization', async () => {
    const project = await services.project.create({ name: 'Local', parentId: 'org_1' });

    await expect(clientAction(buildArgs(project._id, 'org_1'))).rejects.toThrow(
      'User must be logged in to delete a project',
    );
    await expect(services.project.getById(project._id)).resolves.toBeDefined();
  });

  it('still requires a session for cloud projects in the Scratch Pad organization', async () => {
    const project = await services.project.create({
      name: 'Cloud',
      parentId: SCRATCHPAD_ORG_ID,
      remoteId: 'proj_remote',
    });

    await expect(clientAction(buildArgs(project._id))).rejects.toThrow('User must be logged in to delete a project');
    await expect(services.project.getById(project._id)).resolves.toBeDefined();
  });

  it('still requires a session when the organization does not match the project', async () => {
    const project = await services.project.create({ name: 'Local', parentId: 'org_1' });

    await expect(clientAction(buildArgs(project._id, SCRATCHPAD_ORG_ID))).rejects.toThrow(
      'User must be logged in to delete a project',
    );
    await expect(services.project.getById(project._id)).resolves.toBeDefined();
  });
});
