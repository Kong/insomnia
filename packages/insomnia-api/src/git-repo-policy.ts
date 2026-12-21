import { fetch } from './fetch';

export interface GitRepoPolicyCheckResult {
  allowed: boolean;
  /** Stable reason code for a denial, such as `not_allowed`. Omitted when allowed. */
  reason?: string;
}

export const checkGitRepoPolicy = ({
  sessionId,
  organizationId,
  url,
  timeout,
}: {
  sessionId: string;
  organizationId: string;
  url: string;
  timeout?: number;
}) => {
  return fetch<GitRepoPolicyCheckResult>({
    method: 'POST',
    path: `/v1/organizations/${organizationId}/git-repo-policy/check`,
    sessionId,
    data: { url },
    timeout,
  });
};
