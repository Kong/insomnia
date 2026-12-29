import { href, useParams } from 'react-router';

import { organizationDataQuery } from '~/common/app-data';
import { ErrorBoundary } from '~/ui/components/error-boundary';
import { DelayedLoadingIndicator, MissingEntityRedirect } from '~/ui/components/missing-entity-redirect';
import { NoProjectView } from '~/ui/components/panes/no-project-view';
import { organizationProjectSyncQuery } from '~/ui/hooks/data/use-project-sync';
import { useOrganizationStorageRule } from '~/ui/hooks/use-organization-storage-rule';
import { useDBQuery, useServerQuery } from '~/ui/hooks/use-query';

/**
 * Default pane when no project is selected — typically an organization with no projects at all.
 * The sidebar and surrounding panels come from the parent
 * `organization.$organizationId.project` layout, which stays mounted when the first project
 * appears and this route hands over to `project.$projectId`.
 *
 * The organization landing waits for the project sync of an organization with no local projects
 * (`syncProjectsIfOrganizationIsEmpty`), so this view is usually reached once it is done. When the
 * view is opened while the first sync of the session still runs, it waits for it before deciding:
 * the sync may bring projects in, or create the "Drafts" project of the account's first landing.
 *
 * Leaves once the cached organization data has projects: the project sync, or a
 * `TeamProjectChanged` event syncing in a project created elsewhere. Both run in the background and
 * their results only arrive through `db.changes`. It leaves through `MissingEntityRedirect`, whose
 * re-read confirms the projects first: a cache that still holds a just-deleted last project turns
 * empty and shows the form instead of bouncing back to it. The target is the "Drafts" project when
 * the sync just created it, otherwise `/organization/:organizationId`, which picks the project like
 * every other landing.
 */
const Component = () => {
  const { organizationId } = useParams() as {
    organizationId: string;
  };

  const storageRules = useOrganizationStorageRule(organizationId);
  const { data: projectSync, isPending: isSyncing } = useServerQuery(organizationProjectSyncQuery(organizationId));
  const { data: organizationData } = useDBQuery(organizationDataQuery(organizationId));

  const getLandingRoute = ({ projects }: { projects: { _id: string }[] }) => {
    const initialProjectId = projectSync?.initialProjectId;
    if (initialProjectId && projects.some(project => project._id === initialProjectId)) {
      return `${href('/organization/:organizationId/project/:projectId', { organizationId, projectId: initialProjectId })}?isExpanded=true`;
    }
    return href('/organization/:organizationId', { organizationId });
  };

  return (
    <ErrorBoundary>
      {isSyncing || !organizationData ? (
        <DelayedLoadingIndicator />
      ) : organizationData.projects.length > 0 ? (
        <MissingEntityRedirect queryOptions={organizationDataQuery(organizationId)} getRedirectTo={getLandingRoute} />
      ) : (
        <NoProjectView storageRules={storageRules} />
      )}
    </ErrorBoundary>
  );
};

export default Component;
