import {
  createTeamProject,
  isApiError,
  recordDiscoverableGitProjectSync,
  registerDiscoverableGitProject,
  updateGitProjectCount,
} from 'insomnia-api';
import { models, services } from 'insomnia-data';
import { href, redirect } from 'react-router';

import { isNotNullOrUndefined } from '~/common/misc';
import { projectLock } from '~/common/project';
import { invariant } from '~/common/utils/invariant';
import { sanitizeGitRemoteUrl } from '~/sync/git/url-utils';
import { AnalyticsEvent } from '~/ui/analytics';
import { showToast } from '~/ui/components/toast-notification';
import uiEventBus, { DISCOVERABLE_GIT_PROJECTS_CHANGE } from '~/ui/event-bus';
import { createFetcherSubmitHook } from '~/ui/utils/router';

import type { Route } from './+types/organization.$organizationId.project.new';

export interface CreateProjectActionResult {
  id?: string;
  error?: string;
}

export interface CreateProjectData {
  name: string;
  storageType: 'local' | 'remote' | 'git';
  uri?: string;
  credentialsId?: string | null;
  connectRepositoryLater?: boolean;
  ref?: string;
  selectedAuthorEmail?: string | null;
  /** Optional absolute path to a user-chosen folder to clone the repo into. */
  directory?: string | null;
  /**
   * When set, adopt this existing local folder as a Git project instead of
   * cloning from a URL.
   */
  openExistingDirectory?: string;
  /** Share the cloned project with the organization so other members can discover it. */
  shareWithOrganization?: boolean;
  /** Set when cloning a Git project another member shared with the organization. */
  discoverableGitProjectId?: string;
}

export const reportGitProjectCount = async (organizationId: string, sessionId: string, maxRetries = 3) => {
  // Local-only organizations are not known to the backend, so there is nothing to report.
  if (models.organization.isLocalOrganizationId(organizationId)) {
    return;
  }
  const projects = await services.project.listByOrganizationIds(organizationId);
  const gitRepositoryIds = projects.map(p => p.gitRepositoryId).filter(isNotNullOrUndefined);
  const gitProjectsCount = gitRepositoryIds.length;
  for (let attempt = 1; attempt <= maxRetries; attempt++) {
    try {
      await updateGitProjectCount({
        organizationId,
        sessionId,
        gitProjectsCount,
      });
      return;
    } catch {
      if (attempt < maxRetries) {
        await new Promise(resolve => setTimeout(resolve, attempt * 1000));
      }
    }
  }

  console.warn('Report git project count failed');
};

// Runs after the clone succeeded; failures never undo or block the local project.
export const reportDiscoverableGitProject = async (
  organizationId: string,
  sessionId: string,
  {
    name,
    uri,
    shareWithOrganization,
    discoverableGitProjectId,
  }: Pick<CreateProjectData, 'name' | 'uri' | 'shareWithOrganization' | 'discoverableGitProjectId'>,
) => {
  // Never send a password or token embedded in the URL; the server strips it too.
  const remoteUrl = uri ? sanitizeGitRemoteUrl(uri) : null;
  try {
    if (discoverableGitProjectId) {
      await recordDiscoverableGitProjectSync({ sessionId, organizationId, discoverableGitProjectId });
    } else if (shareWithOrganization && remoteUrl) {
      await registerDiscoverableGitProject({ sessionId, organizationId, name, remoteUrl });
    } else {
      return;
    }
    uiEventBus.emit(DISCOVERABLE_GIT_PROJECTS_CHANGE, organizationId);
  } catch (err) {
    if (isApiError(err) && err.response.status === 409) {
      // Another member shared the same repository first.
      uiEventBus.emit(DISCOVERABLE_GIT_PROJECTS_CHANGE, organizationId);
      showToast({
        title: 'Repository already shared',
        status: 'warning',
        description: 'Another member already added this repository to the organization, so this project stays local.',
      });
      return;
    }
    console.warn('[git-discovery] Failed to report the Git project to the organization', err);
  }
};

const createProjectImpl = async (organizationId: string, newProjectData: CreateProjectData) => {
  const user = await services.userSession.get();
  const sessionId = user.id;
  const isScratchpad = models.organization.isScratchpadOrganizationId(organizationId);
  // Only the Scratch Pad can be used without an account, and it only allows local and Git projects
  invariant(sessionId || isScratchpad, 'User must be logged in to create a project');
  invariant(
    newProjectData.storageType === 'local' ||
      (newProjectData.storageType === 'git' && isScratchpad) ||
      !models.organization.isLocalOrganizationId(organizationId),
    'Only local projects can be created in this organization',
  );

  if (newProjectData.storageType === 'local') {
    const project = await services.project.create({
      name: newProjectData.name,
      parentId: organizationId,
    });

    return project._id;
  }

  if (newProjectData.storageType === 'git') {
    if (newProjectData.connectRepositoryLater) {
      const project = await services.project.create({
        name: newProjectData.name,
        parentId: organizationId,
        gitRepositoryId: models.project.EMPTY_GIT_PROJECT_ID,
      });
      reportGitProjectCount(organizationId, sessionId);

      return project._id;
    }

    // Adopt an existing local folder rather than cloning from a URL.
    if (newProjectData.openExistingDirectory) {
      const { projectId, errors } = await window.main.git.openGitRepo({
        organizationId,
        name: newProjectData.name,
        directory: newProjectData.openExistingDirectory,
        credentialsId: newProjectData.credentialsId,
      });

      if (errors) {
        throw new Error(errors.join(', '));
      }
      reportGitProjectCount(organizationId, sessionId);

      return projectId;
    }

    invariant(newProjectData.credentialsId, 'Credentials ID is required for Git project creation');
    const { projectId, errors } = await window.main.git.cloneGitRepo({
      organizationId,
      uri: newProjectData.uri || '',
      credentialsId: newProjectData.credentialsId,
      name: newProjectData.name,
      ref: newProjectData.ref || '',
      selectedAuthorEmail: newProjectData.selectedAuthorEmail,
      directory: newProjectData.directory,
    });

    if (errors) {
      throw new Error(errors.join(', '));
    }
    reportGitProjectCount(organizationId, sessionId);
    if (sessionId) {
      reportDiscoverableGitProject(organizationId, sessionId, newProjectData);
    }

    return projectId;
  }

  invariant(sessionId, 'User must be logged in to create a project');

  try {
    const newCloudProject = await createTeamProject({
      sessionId,
      organizationId,
      name: newProjectData.name,
    });

    const project = await services.project.create({
      _id: newCloudProject.id,
      name: newCloudProject.name,
      remoteId: newCloudProject.id,
      parentId: organizationId,
    });

    return project._id;
  } catch (error: unknown) {
    if (isApiError(error)) {
      let errMessage = 'An unexpected error occurred while creating the project. Please try again.';

      if (error.name === 'FORBIDDEN') {
        errMessage = 'You do not have permission to create a cloud project in this organization.';
      } else if (error.name === 'NEEDS_TO_UPGRADE') {
        errMessage = 'Upgrade your account in order to create new Cloud Projects.';
      } else if (error.name === 'PROJECT_STORAGE_RESTRICTION') {
        errMessage = error.message ?? 'The owner of the organization allows only Local Vault project creation.';
      }
      throw new Error(errMessage);
    }

    throw error;
  }
};

export const createProject = async (organizationId: string, newProjectData: CreateProjectData) => {
  const newProjectId = await projectLock.wrapWithLock(createProjectImpl)(organizationId, newProjectData);

  let git_provider = 'none';

  if (newProjectData.credentialsId) {
    const credentials = await services.gitCredentials.getById(newProjectData.credentialsId);
    if (credentials) {
      git_provider = credentials.provider;
    }
  }

  window.main.trackAnalyticsEvent({
    event: AnalyticsEvent.projectCreated,
    properties: {
      storage: newProjectData.storageType,
      git_provider,
      project_id: newProjectId,
    },
  });

  showToast({
    title: 'Project created',
    status: 'success',
  });
  return newProjectId;
};

export async function clientAction({ request, params }: Route.ClientActionArgs) {
  const { organizationId } = params;

  invariant(organizationId, 'Organization ID is required');
  const newProjectData = (await request.json()) as CreateProjectData;

  try {
    const newProjectId = await createProject(organizationId, newProjectData);
    return redirect(`/organization/${organizationId}/project/${newProjectId}`);
  } catch (err) {
    console.log(err);

    return {
      error:
        err instanceof Error
          ? err.message
          : `An unexpected error occurred while creating the project. Please try again. ${err}`,
    };
  }
}

export const useProjectNewActionFetcher = createFetcherSubmitHook(
  submit =>
    ({ organizationId, projectData }: { organizationId: string; projectData: CreateProjectData }) => {
      return submit(JSON.stringify(projectData), {
        method: 'POST',
        action: href('/organization/:organizationId/project/new', {
          organizationId,
        }),
        encType: 'application/json',
      });
    },
  clientAction,
);
