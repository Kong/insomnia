import { fetch } from './fetch';

export const GIT_PROJECT_DISCOVERABILITY_VALUES = ['disabled', 'creator_choice', 'all_new'] as const;
export type GitProjectDiscoverability = (typeof GIT_PROJECT_DISCOVERABILITY_VALUES)[number];

export interface DiscoverableGitProject {
  id: string;
  name: string;
  remoteUrl: string;
  // Normalized `host/path`, e.g. `github.com/kong/insomnia`
  repo: string;
  creator: { id: string; name: string } | null;
  syncCount: number;
  lastSyncedAt: string | null;
  created: string;
}

// Values this version does not know yet are treated as disabled, so older clients ignore new tiers.
export const toGitProjectDiscoverability = (value: unknown): GitProjectDiscoverability =>
  GIT_PROJECT_DISCOVERABILITY_VALUES.includes(value as GitProjectDiscoverability)
    ? (value as GitProjectDiscoverability)
    : 'disabled';

export const getGitProjectDiscoverability = async ({
  sessionId,
  organizationId,
}: {
  sessionId: string;
  organizationId: string;
}): Promise<GitProjectDiscoverability> => {
  const { projectDiscoverability } = await fetch<{ projectDiscoverability: string }>({
    method: 'GET',
    path: `/v1/organizations/${organizationId}/git-discoverability`,
    sessionId,
  });
  return toGitProjectDiscoverability(projectDiscoverability);
};

export const listDiscoverableGitProjects = async ({
  sessionId,
  organizationId,
}: {
  sessionId: string;
  organizationId: string;
}) => {
  const { projects } = await fetch<{ projects: DiscoverableGitProject[] }>({
    method: 'GET',
    path: `/v1/organizations/${organizationId}/discoverable-git-projects`,
    sessionId,
  });
  return projects;
};

export const registerDiscoverableGitProject = ({
  sessionId,
  organizationId,
  name,
  remoteUrl,
}: {
  sessionId: string;
  organizationId: string;
  name: string;
  remoteUrl: string;
}) => {
  return fetch<DiscoverableGitProject>({
    method: 'POST',
    path: `/v1/organizations/${organizationId}/discoverable-git-projects`,
    sessionId,
    data: { name, remoteUrl },
  });
};

export const recordDiscoverableGitProjectSync = ({
  sessionId,
  organizationId,
  discoverableGitProjectId,
}: {
  sessionId: string;
  organizationId: string;
  discoverableGitProjectId: string;
}) => {
  return fetch({
    method: 'POST',
    path: `/v1/organizations/${organizationId}/discoverable-git-projects/${discoverableGitProjectId}/syncs`,
    sessionId,
  });
};
