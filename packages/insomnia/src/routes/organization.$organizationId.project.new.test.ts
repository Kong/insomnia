/**
 * Tests run against the in-memory NeDB initialized by setup-vitest.ts.
 * No user session exists, which is the Scratch Pad (logged out) case.
 */
import { initDatabase, models, services } from 'insomnia-data';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { mainDatabase } from '~/main/database.main';

import { createProject } from './organization.$organizationId.project.new';

vi.mock('~/ui/components/toast-notification', () => ({ showToast: vi.fn() }));

const SCRATCHPAD_ORG_ID = models.organization.SCRATCHPAD_ORGANIZATION_ID;

describe('createProject without a session', () => {
  beforeEach(async () => {
    await initDatabase(mainDatabase, { inMemoryOnly: true }, true);
    vi.stubGlobal('window', { main: { trackAnalyticsEvent: vi.fn() } });
  });

  afterEach(() => {
    vi.unstubAllGlobals();
    vi.clearAllMocks();
  });

  it('creates a local project in the Scratch Pad organization', async () => {
    const projectId = await createProject(SCRATCHPAD_ORG_ID, { name: 'Local', storageType: 'local' });

    expect(projectId).toEqual(expect.any(String));
    await expect(services.project.getById(projectId as string)).resolves.toMatchObject({
      name: 'Local',
      parentId: SCRATCHPAD_ORG_ID,
      remoteId: null,
    });
  });

  it('still requires a session for cloud projects', async () => {
    await expect(createProject('org_1', { name: 'Cloud', storageType: 'remote' })).rejects.toThrow(
      'User must be logged in to create a project',
    );
  });

  it('still requires a session for local projects outside the Scratch Pad organization', async () => {
    await expect(createProject('org_1', { name: 'Local', storageType: 'local' })).rejects.toThrow(
      'User must be logged in to create a project',
    );
  });

  it('rejects non-local projects in the Scratch Pad organization', async () => {
    await expect(createProject(SCRATCHPAD_ORG_ID, { name: 'Cloud', storageType: 'remote' })).rejects.toThrow(
      'Only local projects can be created in this organization',
    );
  });
});
