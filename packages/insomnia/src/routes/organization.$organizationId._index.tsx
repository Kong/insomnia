import { redirect } from 'react-router';

import { resolveOrganizationLandingRoute } from '~/ui/landing-route';

import type { Route } from './+types/organization.$organizationId._index';

// Lands from the projects already in the database: the organization layout syncs the team projects
// in the background (`useOrganizationProjectSync`), and the empty project view waits for that sync
// before showing the empty form.
export async function clientLoader({ params }: Route.ClientLoaderArgs) {
  return redirect(await resolveOrganizationLandingRoute(params.organizationId));
}
