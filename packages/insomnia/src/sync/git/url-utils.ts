/**
 * Pure git URL helpers.
 *
 * Kept free of any Electron/provider-registry imports so this module is safe to
 * import from the renderer (e.g. the create-project form) without pulling the
 * main-process-only provider graph into the renderer bundle.
 */

export const addDotGit = (url: string): string => (url.endsWith('.git') ? url : `${url}.git`);

/**
 * Azure DevOps repositories are addressed via a `/_git/<repo>` path segment and
 * must NOT have a `.git` suffix appended, unlike GitHub/GitLab/Bitbucket.
 * Detects the modern (dev.azure.com) and legacy (*.visualstudio.com) hosts as
 * well as the `/_git/` path marker for self-hosted Azure DevOps Server.
 */
export const isAzureDevOpsUrl = (url: string): boolean => {
  try {
    const { hostname, pathname } = new URL(url);
    return hostname === 'dev.azure.com' || hostname.endsWith('.visualstudio.com') || pathname.includes('/_git/');
  } catch {
    return false;
  }
};

/**
 * Normalize a remote repo URL entered by the user: trim trailing slashes and
 * append a `.git` suffix when the provider expects one (Azure DevOps does not).
 */
export const ensureGitRepoUrlSuffix = (url: string): string => {
  const trimmed = url.trim().replace(/\/+$/, '');
  if (!trimmed || isAzureDevOpsUrl(trimmed)) {
    return trimmed;
  }
  return addDotGit(trimmed);
};

const SCP_LIKE_GIT_REMOTE = /^(?:([^@/:\s]+)(?::[^@/\s]*)?@)?([^@/:\s]+):([^/\s].*)$/;

const normalizeGitRepoPath = (path: string): string | null => {
  const trimmed = path
    .replace(/^\/+|\/+$/g, '')
    .replace(/\.git$/, '')
    .replace(/^\/+|\/+$/g, '')
    .toLowerCase();
  const segments = trimmed.split('/');
  if (segments.length < 2 || segments.some(s => s === '' || s === '.' || s === '..')) {
    return null;
  }
  return trimmed;
};

/**
 * The identity of a git remote as `host/path` (e.g. `github.com/kong/insomnia`), or null when the
 * URL is not a supported remote. https, http, ssh and scp-style (`git@host:owner/repo.git`) forms
 * of the same repository map to the same key. Must stay in sync with the server's
 * `NormalizeGitRemote`, which computes the `repo` field of discoverable Git projects.
 */
export const getGitRepoKey = (raw: string): string | null => {
  const value = raw.trim();
  if (!value) {
    return null;
  }

  if (value.includes('://')) {
    // An empty port or an empty first path segment means the authority was misread, as in ssh://user@https://host/a/b.
    const authority = value.slice(value.indexOf('://') + 3).split(/[/?#]/, 1)[0];
    if (authority.endsWith(':')) {
      return null;
    }
    let url: URL;
    try {
      url = new URL(value);
    } catch {
      return null;
    }
    if (!['https:', 'http:', 'ssh:'].includes(url.protocol.toLowerCase())) {
      return null;
    }
    if (url.pathname.startsWith('//')) {
      return null;
    }
    const host = url.hostname.toLowerCase().replace(/^\[|\]$/g, '');
    const path = normalizeGitRepoPath(url.pathname);
    return host && path ? `${host}/${path}` : null;
  }

  const match = SCP_LIKE_GIT_REMOTE.exec(value);
  // user:token@host/owner/repo matches with "user" as the host and the token in the path; reject it so the token is never sent.
  if (!match || match[3].split('/', 1)[0].includes('@')) {
    return null;
  }
  const path = normalizeGitRepoPath(match[3]);
  return path ? `${match[2].toLowerCase()}/${path}` : null;
};

/**
 * The remote URL with any password or token removed, or null when it is not a supported remote.
 * https/http drop the whole user info plus query and fragment; ssh keeps the user name, which it
 * needs to authenticate; scp-style remotes keep the user name and drop any password.
 * Mirrors the server's `NormalizeGitRemote` SanitizedURL.
 */
export const sanitizeGitRemoteUrl = (raw: string): string | null => {
  const value = raw.trim();
  if (!getGitRepoKey(value)) {
    return null;
  }
  if (!value.includes('://')) {
    const [, user, host, path] = SCP_LIKE_GIT_REMOTE.exec(value)!;
    return user ? `${user}@${host}:${path}` : `${host}:${path}`;
  }

  const url = new URL(value);
  if (url.protocol.toLowerCase() !== 'ssh:') {
    url.username = '';
  }
  url.password = '';
  url.search = '';
  url.hash = '';
  return url.toString();
};
