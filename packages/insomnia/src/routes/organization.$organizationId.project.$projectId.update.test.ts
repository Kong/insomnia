/**
 * Tests run against the in-memory NeDB initialized by setup-vitest.ts.
 * No user session exists, which is the Scratch Pad (logged out) case.
 */
import { initDatabase, models, services } from 'insomnia-data';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { mainDatabase } from '~/main/database.main';

import { clientAction } from './organization.$organizationId.project.$projectId.update';

vi.mock('~/ui/components/toast-notification', () => ({ showToast: vi.fn() }));

const SCRATCHPAD_ORG_ID = models.organization.SCRATCHPAD_ORGANIZATION_ID;

const buildArgs = (projectId: string, body: object, organizationId: string = SCRATCHPAD_ORG_ID) =>
  ({
    params: { organizationId, projectId },
    request: new Request(`http://localhost/organization/${organizationId}/project/${projectId}/update`, {
      method: 'POST',
      body: JSON.stringify(body),
    }),
  }) as any;

describe('project update clientAction without a session', () => {
  beforeEach(async () => {
    await initDatabase(mainDatabase, { inMemoryOnly: true }, true);
    vi.stubGlobal('window', { main: { trackAnalyticsEvent: vi.fn() } });
  });

  afterEach(() => {
    vi.unstubAllGlobals();
    vi.clearAllMocks();
  });

  it('renames a Git project in the Scratch Pad organization', async () => {
    const project = await services.project.create({
      name: 'Git',
      parentId: SCRATCHPAD_ORG_ID,
      gitRepositoryId: models.project.EMPTY_GIT_PROJECT_ID,
    });

    const response = await clientAction(
      buildArgs(project._id, { name: 'Renamed', storageType: 'git', connectRepositoryLater: true }),
    );

    expect(response).toEqual({ success: true });
    await expect(services.project.getById(project._id)).resolves.toMatchObject({ name: 'Renamed' });
  });

  it('converts a local project to a Git project in the Scratch Pad organization', async () => {
    const project = await services.project.create({ name: 'Local', parentId: SCRATCHPAD_ORG_ID });

    const response = await clientAction(
      buildArgs(project._id, { name: 'Local', storageType: 'git', connectRepositoryLater: true }),
    );

    expect(response).toEqual({ success: true });
    await expect(services.project.getById(project._id)).resolves.toMatchObject({
      gitRepositoryId: models.project.EMPTY_GIT_PROJECT_ID,
    });
  });

  it('rejects cloud projects in the Scratch Pad organization', async () => {
    const project = await services.project.create({ name: 'Local', parentId: SCRATCHPAD_ORG_ID });

    await expect(clientAction(buildArgs(project._id, { name: 'Local', storageType: 'remote' }))).rejects.toThrow(
      'Projects in this organization can only be stored locally',
    );
  });

  it('rejects Git projects in a Konnect organization', async () => {
    const organizationId = models.organization.getKonnectOrganizationId('acct_1');
    const project = await services.project.create({ name: 'Local', parentId: organizationId });

    await expect(
      clientAction(buildArgs(project._id, { name: 'Local', storageType: 'git' }, organizationId)),
    ).rejects.toThrow('Projects in this organization can only be stored locally');
  });
});
