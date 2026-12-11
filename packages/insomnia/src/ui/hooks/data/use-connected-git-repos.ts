import { connectedGitRepoKeys } from '~/common/app-data';
import { getAllConnectedGitRepos } from '~/routes/git.all-connected-repos';
import { useDBQuery } from '~/ui/hooks/use-query';

const EMPTY_CONNECTED_GIT_REPO_URIS: string[] = [];

/**
 * URIs of the Git repositories connected to a local project in any of the account's organizations.
 * Refreshed by updateAppDataOnDbChanges when projects or Git repositories change.
 */
export const useConnectedGitRepoUris = (): string[] => {
  const { data } = useDBQuery({
    queryKey: connectedGitRepoKeys.all,
    queryFn: async () => Object.keys(await getAllConnectedGitRepos()),
  });
  return data ?? EMPTY_CONNECTED_GIT_REPO_URIS;
};
