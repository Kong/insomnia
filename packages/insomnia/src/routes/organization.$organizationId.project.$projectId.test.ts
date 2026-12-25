/**
 * Tests run against the in-memory NeDB initialized by setup-vitest.ts.
 * No user session exists, which is the Scratch Pad (logged out) case.
 */
import { initDatabase, models, services } from 'insomnia-data';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { mainDatabase } from '~/main/database.main';

import { clientLoader } from './organization.$organizationId.project.$projectId';

vi.mock('~/ui/account/session', () => ({ logout: vi.fn() }));

const SCRATCHPAD_ORG_ID = models.organization.SCRATCHPAD_ORGANIZATION_ID;

const buildArgs = (organizationId: string, projectId: string) =>
  ({
    params: { organizationId, projectId },
    request: new Request(`http://localhost/organization/${organizationId}/project/${projectId}`),
  }) as any;

describe('project clientLoader without a session', () => {
  beforeEach(async () => {
    await initDatabase(mainDatabase, { inMemoryOnly: true }, true);
  });

  it('opens a project of the Scratch Pad organization', async () => {
    const project = await services.project.create({ name: 'Local', parentId: SCRATCHPAD_ORG_ID });

    await expect(clientLoader(buildArgs(SCRATCHPAD_ORG_ID, project._id))).resolves.toMatchObject({
      activeProject: { _id: project._id },
    });
  });

  it('does not open a project of another organization through the Scratch Pad organization', async () => {
    const project = await services.project.create({ name: 'Other', parentId: 'org_1' });

    const response = await clientLoader(buildArgs(SCRATCHPAD_ORG_ID, project._id));

    expect(response).toBeInstanceOf(Response);
    expect((response as Response).headers.get('Location')).toBe(`/organization/${SCRATCHPAD_ORG_ID}`);
  });

  it('redirects to login outside the Scratch Pad organization', async () => {
    const project = await services.project.create({ name: 'Other', parentId: 'org_1' });

    const response = await clientLoader(buildArgs('org_1', project._id)).catch(error => error);

    expect(response).toBeInstanceOf(Response);
    expect((response as Response).headers.get('Location')).toBe('/auth/login');
  });
});
