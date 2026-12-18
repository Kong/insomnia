import fs from 'node:fs';

import { BrowserWindow } from 'electron/main';
import { checkGitRepoPolicy, isApiError } from 'insomnia-api';
import { models, services } from 'insomnia-data';
import * as git from 'isomorphic-git';

const CHECK_TIMEOUT_MS = 5000;
const CHECK_ATTEMPTS = 2;

const NOT_ALLOWED_MESSAGE = "Your organization's policy does not allow connecting to this repository.";
const INVALID_URL_MESSAGE = 'The repository URL is not valid.';

export interface GitRepoPolicyResult {
  /** Set when the repository must not be connected. */
  errors?: string[];
  /** Set when the policy could not be checked and the connection is allowed anyway. */
  unverified?: boolean;
}

const toBlockingErrors = (error: unknown) => {
  if (!isApiError(error)) {
    return null;
  }
  if (error.response.status === 400 && error.message === 'invalid_url') {
    return [INVALID_URL_MESSAGE];
  }
  return null;
};

/**
 * Asks the backend whether the organization's git repository policy allows connecting to `uri`.
 * Only an explicit denial or an invalid url blocks the connection.
 * Any other API error response is allowed without retrying, and a check that cannot reach the backend (network
 * error, timeout) is retried once and then allowed, since the policy is a best-effort compliance control.
 */
export const enforceGitRepoPolicy = async ({
  organizationId,
  uri,
}: {
  organizationId: string;
  uri: string;
}): Promise<GitRepoPolicyResult> => {
  if (!uri || models.organization.isLocalOrganizationId(organizationId)) {
    return {};
  }

  const { id: sessionId } = await services.userSession.get();
  if (!sessionId) {
    return {};
  }

  for (let attempt = 1; attempt <= CHECK_ATTEMPTS; attempt++) {
    try {
      const { allowed } = await checkGitRepoPolicy({
        sessionId,
        organizationId,
        url: uri,
        timeout: CHECK_TIMEOUT_MS,
      });
      return allowed ? {} : { errors: [NOT_ALLOWED_MESSAGE] };
    } catch (error) {
      const blockingErrors = toBlockingErrors(error);
      if (blockingErrors) {
        return { errors: blockingErrors };
      }
      // The backend answered with some other error (e.g. 403, 429, 5xx): retrying right away won't help, so allow without retrying.
      if (isApiError(error)) {
        console.warn('[git-repo-policy] check failed with status %d', error.response.status);
        return { unverified: true };
      }
      console.warn('[git-repo-policy] check failed (attempt %d/%d)', attempt, CHECK_ATTEMPTS, error);
    }
  }

  return { unverified: true };
};

export const notifyGitRepoPolicyUnverified = () => {
  for (const window of BrowserWindow.getAllWindows()) {
    window.webContents.send('show-toast', {
      content: {
        title: 'Could not verify repository',
        description: "The repository could not be checked against your organization's git policy.",
        status: 'warning',
      },
    });
  }
};

/** Reads the `origin` remote of a folder without initializing or modifying it. */
export const readGitOriginUrl = async (directory: string) => {
  try {
    const url = await git.getConfig({ fs, dir: directory, path: 'remote.origin.url' });
    return typeof url === 'string' ? url : '';
  } catch {
    return '';
  }
};
