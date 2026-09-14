import type {
  Request,
  RequestAuthentication,
  RequestGroup,
  RequestHeader,
  SocketIORequest,
  WebSocketRequest,
  Workspace,
} from 'insomnia-data';

import { SINGLE_VALUE_HEADERS } from '../common/common-headers';
import { ascendingFirstIndexStringSort } from '../common/sorting';
import { getAuthObjectOrNull, isAuthEnabled } from './authentication';

export const getOrInheritAuthentication = ({
  request,
  // requestGroups is supposed to be of order leaf to root
  requestGroups,
  workspace = {},
}: {
  request: Request | WebSocketRequest | SocketIORequest;
  requestGroups: RequestGroup[];
  workspace?: Pick<Workspace, 'authentication'>;
}): RequestAuthentication | {} => {
  const hasValidAuth = getAuthObjectOrNull(request.authentication) && isAuthEnabled(request.authentication);
  if (hasValidAuth) {
    return request.authentication;
  }
  const hasParentFolders = requestGroups.length > 0;
  const closestParentFolderWithAuth = requestGroups.find(
    ({ authentication }) => getAuthObjectOrNull(authentication) && isAuthEnabled(authentication),
  );
  const closestAuth = getAuthObjectOrNull(closestParentFolderWithAuth?.authentication);
  const shouldCheckFolderAuth = hasParentFolders && closestAuth;
  if (shouldCheckFolderAuth) {
    // override auth with closest parent folder that has one set
    return closestAuth;
  }
  // If workspace has authentication, use it as the next fallback
  const workspaceAuth = getAuthObjectOrNull(workspace?.authentication);
  const isWorkspaceAuthEnabled = workspaceAuth && isAuthEnabled(workspace?.authentication);
  if (isWorkspaceAuthEnabled) {
    return workspaceAuth;
  }
  // if no auth is specified on request or folders, default to none
  return { type: 'none' };
};
export function getOrInheritHeaders({
  request,
  requestGroups,
  workspace = {},
}: {
  request: Pick<Request, 'headers'>;
  requestGroups: Pick<RequestGroup, 'headers'>[];
  workspace?: Pick<Workspace, 'headers'>;
}): RequestHeader[] {
  const httpHeaders = new Map<string, string>();
  const originalCaseMap = new Map<string, string>();
  // workspace headers, then parent folder from furthest to nearest, then request
  const headerContexts = [workspace].concat([...requestGroups].reverse()).concat(request);
  const headers = headerContexts.flatMap(({ headers }) => headers || []);
  headers.forEach(({ name, value, disabled }) => {
    if (disabled || !name.trim()) {
      return;
    }
    const normalizedCase = name.toLowerCase();
    // preserves the casing of the last header with the same name
    originalCaseMap.set(normalizedCase, name);
    const isStrictValueHeader = SINGLE_VALUE_HEADERS.includes(normalizedCase);
    if (isStrictValueHeader) {
      httpHeaders.set(normalizedCase, value);
      return;
    }
    // appending will join matching header values with a comma
    if (httpHeaders.has(normalizedCase)) {
      httpHeaders.set(normalizedCase, `${httpHeaders.get(normalizedCase)}, ${value}`);
      return;
    }
    httpHeaders.set(normalizedCase, value);
  });
  return Array.from(httpHeaders.entries())
    .sort(ascendingFirstIndexStringSort)
    .map(([name, value]) => ({ name: originalCaseMap.get(name)!, value }));
}

// Determine whether the default User-Agent should be suppressed (explicitly disabled, or when all custom User-Agent headers are disabled).
export function shouldSuppressUserAgent({
  request,
  requestGroups = [],
  workspace = {},
}: {
  request: Pick<Request | WebSocketRequest | SocketIORequest, 'headers' | 'disableUserAgentHeader'>;
  requestGroups?: Pick<RequestGroup, 'headers'>[];
  workspace?: Pick<Workspace, 'headers'>;
}): boolean {
  const userAgentHeaders = [workspace, ...requestGroups, request]
    .flatMap(doc => doc.headers || [])
    .filter(h => h.name?.toLowerCase() === 'user-agent');
  return (
    Boolean(request.disableUserAgentHeader) || (userAgentHeaders.length > 0 && userAgentHeaders.every(h => h.disabled))
  );
}
