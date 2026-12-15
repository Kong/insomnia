import { Text } from 'react-aria-components';

import { LearnMoreLink } from '~/basic-components/link';
import { docsGitAzureDevOps, docsGitCredentialManager } from '~/common/documentation';
import { isAzureDevOpsUrl } from '~/sync/git/url-utils';

/**
 * Shown under a credential picker when System Git Credentials is selected.
 * Rendered as the Select's description slot so it is announced with the field.
 */
export const NativeCredentialHint = () => (
  <Text slot="description" className="mt-1 text-xs text-(--color-font-muted)">
    Uses local git. Git Credential Manager recommended.{' '}
    <LearnMoreLink href={docsGitCredentialManager} className="text-xs" />
  </Text>
);

// SSH remotes (git@ssh.dev.azure.com:v3/...) are not parseable URLs, so match the host directly.
const looksLikeAzureDevOpsRemote = (uri: string) => isAzureDevOpsUrl(uri) || uri.includes('ssh.dev.azure.com');

export const AzureDevOpsUrlHint = ({ uri }: { uri: string }) => {
  if (!looksLikeAzureDevOpsRemote(uri)) {
    return null;
  }

  return (
    <p className="mt-1 text-xs text-(--color-font-muted)">
      Azure DevOps: use the HTTPS clone URL. <LearnMoreLink href={docsGitAzureDevOps} className="text-xs" />
    </p>
  );
};
