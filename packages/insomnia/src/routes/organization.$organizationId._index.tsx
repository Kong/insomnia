import { redirect } from 'react-router';

import { resolveOrganizationLandingRoute } from '~/ui/landing-route';

import type { Route } from './+types/organization.$organizationId._index';

// Lands from the projects already in the database: the organization layout syncs the team projects
// in the background (`useOrganizationProjectSync`). Only an organization without local projects
// waits for that sync first.
export async function clientLoader({ params }: Route.ClientLoaderArgs) {
  const { organizationId } = params;
  return redirect(await resolveOrganizationLandingRoute(organizationId));
}
