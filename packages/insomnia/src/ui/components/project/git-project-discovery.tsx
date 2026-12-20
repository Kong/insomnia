import type { DiscoverableGitProject } from 'insomnia-api';
import type { GitCredentials } from 'insomnia-data';
import { Switch } from 'react-aria-components';

import { getGitRepoKey } from '~/sync/git/url-utils';
import type { DiscoverableGitProjects } from '~/ui/hooks/use-discoverable-git-projects';

import { Icon } from '../icon';

export type GitProjectShareMode = 'none' | 'ask' | 'auto';

/**
 * How a new Git project for `uri` is shared with the organization:
 * - `ask`: the creator decides (creator_choice tier).
 * - `auto`: always shared (all_new tier).
 * - `none`: discovery is off, the URL is not a supported remote, the project is a clone of a shared
 *   project, or the repository is already shared (hand-typed URLs may still create such a project,
 *   it just stays local).
 */
export const getGitProjectShareMode = (
  { discoverability, projects }: DiscoverableGitProjects,
  uri: string | undefined,
  isCloningSharedProject: boolean,
): GitProjectShareMode => {
  if (discoverability === 'disabled' || isCloningSharedProject || !uri) {
    return 'none';
  }
  const repoKey = getGitRepoKey(uri);
  if (!repoKey || projects.some(p => p.repo === repoKey)) {
    return 'none';
  }
  return discoverability === 'all_new' ? 'auto' : 'ask';
};

export const shouldShareWithOrganization = (mode: GitProjectShareMode, shareWithOrganization?: boolean) =>
  mode === 'auto' || (mode === 'ask' && shareWithOrganization !== false);

/** Projects shared with the organization that have no local Git project for the same repository yet. */
export const getUnclonedDiscoverableGitProjects = (
  projects: DiscoverableGitProject[],
  localRepoUris: string[],
): DiscoverableGitProject[] => {
  const localRepoKeys = new Set(localRepoUris.map(getGitRepoKey).filter(Boolean));
  return projects
    .filter(p => !localRepoKeys.has(p.repo))
    .sort((a, b) => a.name.localeCompare(b.name, undefined, { sensitivity: 'base' }));
};

/**
 * The default credential for cloning a shared project, whose repository is fixed. A GitHub or GitLab
 * credential only works on its own host, so it is picked only for that host; every other repository
 * (Azure DevOps, self-hosted, or no matching OAuth credential) uses the system credential, which
 * always exists. `credentials[0]`, the default elsewhere, is only a fallback in case it does not.
 */
export const pickCredentialForRepo = (credentials: GitCredentials[], repo: string): GitCredentials | undefined => {
  const host = repo.split('/')[0];
  const providerForHost = host === 'github.com' ? 'github' : host === 'gitlab.com' ? 'gitlab' : undefined;
  return (
    (providerForHost && credentials.find(c => c.provider === providerForHost)) ||
    credentials.find(c => c.provider === 'native') ||
    credentials[0]
  );
};

export const GitProjectShareOption = ({
  mode,
  organizationName,
  isSelected,
  onChange,
}: {
  mode: GitProjectShareMode;
  organizationName: string;
  isSelected: boolean;
  onChange: (isSelected: boolean) => void;
}) => {
  const organization = <strong className="font-semibold">{organizationName || 'this'}</strong>;

  if (mode === 'ask') {
    // Same toggle as the AI and scripting settings.
    return (
      <Switch
        isSelected={isSelected}
        onChange={onChange}
        className="group/share flex cursor-pointer items-center gap-3 text-left text-sm"
      >
        <div className="flex h-6 w-11 shrink-0 items-center rounded-full border-2 border-solid border-transparent bg-(--hl-md) transition-colors group-data-selected/share:bg-(--color-surprise)">
          <span className="h-5 w-5 translate-x-0 rounded-full bg-white transition-transform group-data-selected/share:translate-x-5" />
        </div>
        <span>
          Add this project to the {organization} organization so other members can automatically connect to it with
          their own credentials.
        </span>
      </Switch>
    );
  }

  if (mode === 'auto') {
    return (
      <div className="flex items-start gap-3 rounded-md bg-(--hl-xs) px-4 py-3 text-sm">
        <Icon icon="users" className="mt-0.5 text-(--color-surprise)" />
        <p>
          This project will be added to the {organization} organization, other members can automatically connect to it
          with their own credentials.
        </p>
      </div>
    );
  }

  return null;
};
