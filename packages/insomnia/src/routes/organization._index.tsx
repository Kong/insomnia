import { services } from 'insomnia-data';
import { redirect } from 'react-router';

import { resolveLandingRoute } from '~/ui/landing-route';

import type { Route } from './+types/organization._index';

// Signed in, with the account prepared: the organization layout's middleware (`enterOrganization`)
// sends a signed-out user to the login page and loads the organization list first.
export async function clientLoader(_args: Route.ClientLoaderArgs) {
  const { accountId } = await services.userSession.get();
  return redirect(await resolveLandingRoute(accountId));
}
