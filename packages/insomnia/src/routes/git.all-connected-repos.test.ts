/**
 * Tests run against the in-memory NeDB initialized by setup-vitest.ts.
 * No user session exists, which is the Scratch Pad (logged out) case.
 */
import { initDatabase, models, services } from 'insomnia-data';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { mainDatabase } from '~/main/database.main';

import { getAllConnectedGitRepos } from './git.all-connected-repos';

describe('getAllConnectedGitRepos', () => {
  beforeEach(async () => {
    await initDatabase(mainDatabase, { inMemoryOnly: true }, true);
    vi.stubGlobal('localStorage', { getItem: vi.fn().mockReturnValue(null) });
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('includes Git projects in the Scratch Pad organization', async () => {
    const gitRepository = await services.gitRepository.create({ uri: 'https://github.com/kong/scratch.git' });
    await services.project.create({
      name: 'Scratch Git',
      parentId: models.organization.SCRATCHPAD_ORGANIZATION_ID,
      gitRepositoryId: gitRepository._id,
    });

    await expect(getAllConnectedGitRepos()).resolves.toEqual({
      'https://github.com/kong/scratch.git': { organizationName: 'Scratch Pad', projectName: 'Scratch Git' },
    });
  });
});
