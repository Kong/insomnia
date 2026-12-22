import { models, services } from 'insomnia-data';
import { href, redirect } from 'react-router';

import type { OrganizationData } from '~/common/organization';
import { invariant } from '~/common/utils/invariant';
import { migrateKonnectProjectsIfUnambiguous } from '~/konnect/migrate-konnect-organization';
import { logout } from '~/ui/account/session';
import { serverQueryClient } from '~/ui/context/app/server-data-context';
import { organizationProjectSyncQuery } from '~/ui/hooks/data/use-project-sync';
import { accountServerDataKey, accountServerDataQuery } from '~/ui/hooks/use-account-server-data';
import {
  findMigrationTargetSpaceId,
  getKonnectOrganizationEscapeRoute,
  migrateProjectsUnderOrganization,
  refreshKonnectAccess,
} from '~/ui/organization-utils';
import { getInitialRouteForOrganization } from '~/ui/utils/router';

// Loads the organization list cache first: the persisted one when there is one, otherwise fetched,
// since nothing could be picked without it; the organization layout refreshes it in the background
// either way. Then runs the account-wide migrations, which only touch local data: the landing
// depends on where they put the projects, and Konnect access is resolved after its migration so
// render-time readers of it can stay synchronous. The ambiguous Konnect migration is left for the
// organization layout to surface.
async function runAccountPreparation(sessionId: string, accountId: string) {
  const { organizations } = await serverQueryClient.ensureQueryData(accountServerDataQuery(accountId, sessionId));
  invariant(organizations.length, 'Failed to fetch organizations. Check your network connection and try again.');

  // Failures are logged rather than thrown: a failed migration leaves the data as it was, which is
  // still usable, while throwing would keep every organization route behind the error boundary.
  try {
    await migrateKonnectProjectsIfUnambiguous(accountId);
  } catch (e) {
    console.log('[konnect] Failed to migrate Konnect projects', e);
  }
  try {
    await refreshKonnectAccess(sessionId, accountId);
  } catch (e) {
    console.log('[konnect] Failed to resolve Konnect access', e);
  }
  // Before any project sync: the sync matches team projects by `remoteId`, which this migration
  // rewrites for legacy remote projects.
  try {
    await migrateProjectsUnderOrganization(findMigrationTargetSpaceId(organizations), sessionId);
  } catch (e) {
    console.log('[organization] Failed to migrate projects into the organization', e);
  }
}

// The current session's run. Keyed by session, so every new session prepares again (signing in does
// not reload the renderer).
let accountPreparation: { sessionId: string; promise: Promise<void> } | null = null;

/**
 * Prepares the signed-in account once per session, before anything in an organization runs (see
 * `enterOrganization`). Covers entries that skip `/organization` too, such as deep links opened
 * while the app is still on the onboarding or git migration screen.
 */
export async function prepareAccount(sessionId: string, accountId: string) {
  // Concurrent callers share the run.
  if (accountPreparation?.sessionId !== sessionId) {
    const promise = runAccountPreparation(sessionId, accountId).catch(error => {
      // A failed run is not kept, so the next request retries it.
      if (accountPreparation?.promise === promise) {
        accountPreparation = null;
      }
      throw error;
    });
    accountPreparation = { sessionId, promise };
  }
  await accountPreparation.promise;
}

/**
 * The organization layout's middleware: runs before the loaders and actions of every route inside
 * an organization — `/organization` itself included — however it was entered. Signed out, only the
 * scratchpad is reachable; signed in, the account is prepared (a no-op after the first time in a
 * session).
 */
export async function enterOrganization(organizationId: string | undefined) {
  const { id: sessionId, accountId } = await services.userSession.get();
  if (!sessionId) {
    if (organizationId && models.organization.isScratchpadOrganizationId(organizationId)) {
      return;
    }
    await logout();
    throw redirect(href('/auth/login'));
  }
  await prepareAccount(sessionId, accountId);
}

/**
 * Where to land when entering the given organization (`/organization/:organizationId`): escapes a
 * Konnect organization that just became invisible, otherwise picks the project — or, with
 * `navigateToWorkspace`, the workspace — from local data. Waits for the network only when the
 * organization has no local projects yet (`syncProjectsIfOrganizationIsEmpty`); otherwise its
 * projects sync in the background once it is entered.
 */
export async function resolveOrganizationLandingRoute(
  organizationId: string,
  { navigateToWorkspace = false }: { navigateToWorkspace?: boolean } = {},
) {
  // Every "no reachable project in this organization" fallback lands here (deleting the last
  // Konnect project one at a time, or the bulk Disconnect action) — this is where it's decided
  // whether to land inside the organization normally or escape it because it just became invisible.
  const escapeRoute = await getKonnectOrganizationEscapeRoute(organizationId);
  if (escapeRoute) {
    return escapeRoute;
  }

  const initialProjectId = await syncProjectsIfOrganizationIsEmpty(organizationId);
  if (initialProjectId) {
    return `${href('/organization/:organizationId/project/:projectId', { organizationId, projectId: initialProjectId })}?isExpanded=true`;
  }
  return getInitialRouteForOrganization({ organizationId, navigateToWorkspace });
}

/**
 * Where a signed-in user lands without a target organization (`/organization`): on launch, after
 * signing in, and every other "take me somewhere sensible" entry. The account is already prepared
 * by the organization layout's middleware (`enterOrganization`), so the organization list is loaded
 * and the projects are where they belong.
 */
export async function resolveLandingRoute(accountId: string) {
  // The organization list as last loaded into the shared query, which the organization layout keeps
  // refreshing in the background.
  const organizations =
    serverQueryClient.getQueryData<OrganizationData>(accountServerDataKey(accountId))?.organizations ?? [];
  invariant(organizations.length, 'Failed to fetch organizations. Check your network connection and try again.');

  const specificOrgRedirectAfterAuthorize = window.localStorage.getItem('specificOrgRedirectAfterAuthorize');
  if (specificOrgRedirectAfterAuthorize) {
    window.localStorage.removeItem('specificOrgRedirectAfterAuthorize');
    return resolveOrganizationLandingRoute(specificOrgRedirectAfterAuthorize);
  }

  let organizationId = organizations[0].id;
  const lastVisitedOrganizationId = window.localStorage.getItem('lastVisitedOrganizationId');
  // The Konnect organization is local-only, so it is never in the cached organization list.
  const isKnownOrganization =
    lastVisitedOrganizationId === models.organization.getKonnectOrganizationId(accountId) ||
    organizations.some(o => o.id === lastVisitedOrganizationId);
  if (lastVisitedOrganizationId && isKnownOrganization) {
    organizationId = lastVisitedOrganizationId;
  }

  return resolveOrganizationLandingRoute(organizationId, { navigateToWorkspace: true });
}

/**
 * Waits for the organization's project sync when the organization has no projects in the database
 * yet (the first sign-in, or an organization never opened on this machine). There is nothing to land
 * on before it, and landing on the empty project view first would leave it as soon as the sync
 * brings projects in, closing whatever the user opened there meanwhile (e.g. the new project modal).
 * An organization with local projects lands right away and syncs in the background, and a failed
 * sync does not hold up landing.
 *
 * Returns the "Drafts" project the sync created for the account's first landing, while it still
 * exists: the sync's result is kept for the session.
 */
export async function syncProjectsIfOrganizationIsEmpty(organizationId: string) {
  if ((await services.project.count({ parentId: organizationId })) > 0) {
    return;
  }
  try {
    const { initialProjectId } = await serverQueryClient.fetchQuery(organizationProjectSyncQuery(organizationId));
    if (!initialProjectId) {
      return;
    }
    const initialProject = await services.project.getById(initialProjectId);
    return initialProject?.parentId === organizationId ? initialProject._id : undefined;
  } catch {
    // Logged by the query; the sync indicator offers the retry.
    return;
  }
}
