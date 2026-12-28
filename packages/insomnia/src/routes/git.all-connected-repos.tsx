import type { Organization } from 'insomnia-api';
import { models, services } from 'insomnia-data';
import { href } from 'react-router';

import { createFetcherLoadHook } from '~/ui/utils/router';

// Repositories connected to a local Git project in any of the account's organizations, keyed by URI.
export async function getAllConnectedGitRepos() {
  const { accountId } = await services.userSession.get();
  const organizations = JSON.parse(localStorage.getItem(`${accountId}:spaces`) || '[]') as Organization[];
  // The Scratch Pad is never in the cached organizations, but it can hold Git projects too
  const allProjects = await services.project.listByOrganizationIds([
    ...organizations.map(o => o.id),
    models.organization.SCRATCHPAD_ORGANIZATION_ID,
  ]);

  const organizationMap: Record<string, Pick<Organization, 'name'>> = {
    ...Object.fromEntries(organizations.map(o => [o.id, o])),
    [models.organization.SCRATCHPAD_ORGANIZATION_ID]: { name: 'Scratch Pad' },
  };

  const allConnectedGitProjects = allProjects.filter(project => models.project.isConnectedGitProject(project));
  const gitRepoURIInfoMap: Record<string, { organizationName: string; projectName: string }> = {};
  await Promise.all(
    allConnectedGitProjects.map(async project => {
      const gitRepositoryId = models.project.isGitProject(project) ? models.project.getEffectiveRepoId(project) : null;
      if (gitRepositoryId) {
        const gitRepository = await services.gitRepository.getById(gitRepositoryId);
        if (gitRepository) {
          gitRepoURIInfoMap[gitRepository.uri] = {
            organizationName: organizationMap[project.parentId]?.name || '',
            projectName: project.name,
          };
        }
      }
    }),
  );
  return gitRepoURIInfoMap;
}

export async function clientLoader() {
  return getAllConnectedGitRepos();
}

export const useAllConnectedReposLoaderFetcher = createFetcherLoadHook(
  load => () => {
    return load(`${href('/git/all-connected-repos')}`);
  },
  clientLoader,
);
