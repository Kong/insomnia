import { deleteTeamProject, isApiError } from 'insomnia-api';
import { models, services } from 'insomnia-data';
import { href, redirect } from 'react-router';

import { database } from '~/common/database';
import { projectLock } from '~/common/project';
import { invariant } from '~/common/utils/invariant';
import { reportGitProjectCount } from '~/routes/organization.$organizationId.project.new';
import { getKonnectOrganizationEscapeRoute } from '~/ui/organization-utils';
import { createFetcherSubmitHook, getInitialRouteForOrganization } from '~/ui/utils/router';

import type { Route } from './+types/organization.$organizationId.project.$projectId.delete';

export async function clientAction({ params }: Route.ClientActionArgs) {
  const { organizationId, projectId } = params;
  invariant(organizationId, 'Organization ID is required');
  invariant(projectId, 'Project ID is required');
  const project = await services.project.getById(projectId);
  invariant(project, 'Project not found');

  const user = await services.userSession.get();
  const sessionId = user.id;
  // Without an account, only local projects of the Scratch Pad organization can be deleted,
  // and never the built-in Scratch Pad project itself
  const isScratchpadLocalProject =
    models.organization.isScratchpadOrganizationId(organizationId) &&
    !models.project.isScratchpadProject(project) &&
    project.parentId === organizationId &&
    models.project.isLocalProject(project);
  invariant(sessionId || isScratchpadLocalProject, 'User must be logged in to delete a project');

  try {
    await projectLock.lock();
    const bufferId = await database.bufferChanges();
    if (project.remoteId && sessionId) {
      await deleteTeamProject({
        organizationId,
        projectRemoteId: project.remoteId,
        sessionId,
      });
    }

    if (models.project.isConnectedGitProject(project)) {
      const effectiveRepoId = models.project.isGitProject(project) ? models.project.getEffectiveRepoId(project) : null;
      const gitRepository = effectiveRepoId ? await services.gitRepository.getById(effectiveRepoId) : null;
      if (gitRepository) {
        // Stop the watcher and delete the on-disk folder only if Insomnia owns it.
        // User-chosen folders are left untouched.
        await window.main.git.cleanupGitRepoStorage({ gitRepositoryId: gitRepository._id });
        await services.gitRepository.remove(gitRepository);
      }
    }

    await services.stats.incrementDeletedRequestsForDescendents(project);
    await services.projectLintRuleset.remove(projectId);
    await services.project.remove(project);

    await database.flushChanges(bufferId);

    await window.main.deleteCompiledRuleset({ projectId });

    project.gitRepositoryId && sessionId && reportGitProjectCount(organizationId, sessionId);

    // If the deleted project is a Konnect project, navigate to another Konnect project
    if (project.konnectControlPlaneId) {
      const remainingKonnectProjects = (await services.project.listByOrganizationIds(organizationId)).filter(
        p => p.konnectControlPlaneId != null && p._id !== projectId,
      );

      if (remainingKonnectProjects.length > 0) {
        const targetProject = remainingKonnectProjects[0];
        return redirect(
          href('/organization/:organizationId/project/:projectId', {
            organizationId,
            projectId: targetProject._id,
          }),
        );
      }

      // That was the last Konnect project — check whether the organization just became invisible
      // (no entitlement to fall back on) before falling through to the generic redirect below,
      // which would otherwise land back inside it via `getInitialRouteForOrganization`.
      const escapeRoute = await getKonnectOrganizationEscapeRoute(organizationId);
      if (escapeRoute) {
        return redirect(escapeRoute);
      }
    }

    // When redirect to `/organizations/:organizationId`, it sometimes doesn't reload the index loader, so manually redirect to the initial route for the organization
    const initialOrganizationRoute = await getInitialRouteForOrganization({ organizationId });
    return redirect(initialOrganizationRoute);
  } catch (err: unknown) {
    console.log(err);
    if (isApiError(err)) {
      return {
        error:
          err.name === 'FORBIDDEN'
            ? 'You do not have permission to delete this project.'
            : 'An unexpected error occurred while deleting the project. Please try again.',
      };
    }
    return {
      error:
        err instanceof Error
          ? err.message
          : `An unexpected error occurred while deleting the project. Please try again. ${err}`,
    };
  } finally {
    await projectLock.unlock();
  }
}

export const useProjectDeleteActionFetcher = createFetcherSubmitHook(
  submit =>
    ({ organizationId, projectId }: { organizationId: string; projectId: string }) => {
      const url = href('/organization/:organizationId/project/:projectId/delete', {
        organizationId,
        projectId,
      });

      return submit(
        {},
        {
          action: url,
          method: 'POST',
        },
      );
    },
  clientAction,
);
