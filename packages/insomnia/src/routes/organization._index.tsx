import { services } from 'insomnia-data';
import { redirect } from 'react-router';

import type { OrganizationData } from '~/common/organization';
import { invariant } from '~/common/utils/invariant';
import { serverQueryClient } from '~/ui/context/app/server-data-context';
import { accountServerDataKey } from '~/ui/hooks/use-account-server-data';

import type { Route } from './+types/organization._index';

// Signed in, with the account prepared: the organization layout's middleware (`enterOrganization`)
// sends a signed-out user to the login page and loads the organization list first.
export async function clientLoader(_args: Route.ClientLoaderArgs) {
  const { accountId } = await services.userSession.get();
  const organizations =
    serverQueryClient.getQueryData<OrganizationData>(accountServerDataKey(accountId))?.organizations ?? [];
  invariant(organizations.length, 'Failed to fetch organizations. Check your network connection and try again.');

  const specificOrgRedirectAfterAuthorize = window.localStorage.getItem('specificOrgRedirectAfterAuthorize');
  if (specificOrgRedirectAfterAuthorize) {
    window.localStorage.removeItem('specificOrgRedirectAfterAuthorize');
    return redirect(`/organization/${specificOrgRedirectAfterAuthorize}`);
  }

  return redirect(`/organization/${organizations[0].id}`);
}
