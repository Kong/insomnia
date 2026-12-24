import type { ChangeBufferEvent, Request } from 'insomnia-data';
import { models, services } from 'insomnia-data';
import { useCallback, useEffect, useRef, useState } from 'react';
import { useLocalStorage } from 'react-use';

import { getAuthObjectOrNull, isAuthEnabled } from '~/network/authentication';
import { AnalyticsEvent } from '~/ui/analytics';

export const NTLM_WARNING_MESSAGE =
  'NTLM will not be supported beyond Insomnia 13.6 for security reasons. Switch to a different authentication type before upgrading.';

export const NTLM_GLOBAL_WARNING_MESSAGE =
  'Some requests in your projects use NTLM, which will not be supported beyond Insomnia 13.6 for security reasons. Switch them to a different authentication type before upgrading.';

export const NTLM_WARNING_DISMISSED_KEY = 'ntlm-13.6-global-warning-dismissed';
export const NTLM_WARNING_SHOWN_TRACKED_KEY = 'ntlm-13.6-global-warning-shown';

export const isNtlmAuthentication = (authentication?: unknown): boolean =>
  Boolean(
    authentication && typeof authentication === 'object' && 'type' in authentication && authentication.type === 'ntlm',
  );

export interface NtlmRequestWarningSource {
  type: 'requestGroup' | 'workspace';
  id: string;
}

export interface NtlmRequestWarning {
  show: boolean;
  source?: NtlmRequestWarningSource;
}

export const getNtlmWarningForRequest = async (
  request: Partial<Pick<Request, 'parentId' | 'authentication'>>,
): Promise<NtlmRequestWarning> => {
  const ownAuth = getAuthObjectOrNull(request.authentication);
  if (isNtlmAuthentication(ownAuth)) {
    return { show: true };
  }
  if (ownAuth && request.authentication && isAuthEnabled(request.authentication)) {
    return { show: false };
  }

  let parentId = request.parentId;
  while (parentId) {
    const requestGroup = await services.requestGroup.getById(parentId);
    if (requestGroup) {
      const auth = getAuthObjectOrNull(requestGroup.authentication);
      if (auth && requestGroup.authentication && isAuthEnabled(requestGroup.authentication)) {
        return isNtlmAuthentication(auth)
          ? { show: true, source: { type: 'requestGroup', id: requestGroup._id } }
          : { show: false };
      }
      parentId = requestGroup.parentId;
      continue;
    }

    const workspace = await services.workspace.getById(parentId);
    const workspaceAuth = getAuthObjectOrNull(workspace?.authentication);
    if (
      workspaceAuth &&
      workspace?.authentication &&
      isAuthEnabled(workspace.authentication) &&
      isNtlmAuthentication(workspaceAuth)
    ) {
      return { show: true, source: { type: 'workspace', id: workspace._id } };
    }
    return { show: false };
  }

  return { show: false };
};

export const shouldShowNtlmWarningForRequest = async (
  request: Partial<Pick<Request, 'parentId' | 'authentication'>>,
): Promise<boolean> => (await getNtlmWarningForRequest(request)).show;

const NTLM_AUTH_MODEL_TYPES = new Set([
  models.request.type,
  models.requestGroup.type,
  models.workspace.type,
  models.project.type,
]);
const REFRESH_INTERVAL_MS = 30 * 60 * 1000;
const REQUEST_WARNING_REFRESH_DEBOUNCE_MS = 100;

const affectsNtlmAuth = (changes: ChangeBufferEvent[]) =>
  changes.some(([event, doc, patches]) => {
    if (!NTLM_AUTH_MODEL_TYPES.has(doc.type)) {
      return false;
    }
    if (doc.type === models.project.type) {
      return event === 'update' && (patches.length === 0 || patches.some(patch => 'parentId' in patch));
    }
    if ('authentication' in doc && isNtlmAuthentication(doc.authentication)) {
      return true;
    }
    return (
      event === 'update' &&
      (patches.length === 0 || patches.some(patch => 'authentication' in patch || 'parentId' in patch))
    );
  });
export const useShowNtlmWarning = (organizationIds: string[]) => {
  const [isDismissed, setIsDismissed] = useLocalStorage<boolean>(NTLM_WARNING_DISMISSED_KEY, false);
  const [hasNtlmAuth, setHasNtlmAuth] = useState(false);
  const hasNtlmAuthRef = useRef(false);
  const refreshRef = useRef<(() => Promise<boolean>) | null>(null);
  const dismissed = Boolean(isDismissed);
  const organizationIdsKey = organizationIds.join(',');

  useEffect(() => {
    if (dismissed) {
      hasNtlmAuthRef.current = false;
      setHasNtlmAuth(false);
      return;
    }
    let active = true;
    let requestId = 0;

    const refresh = async (): Promise<boolean> => {
      const currentRequestId = ++requestId;
      try {
        const nextHasNtlmAuth = await services.helpers.hasNtlmAuth(
          organizationIdsKey ? organizationIdsKey.split(',') : [],
        );
        if (active && currentRequestId === requestId) {
          hasNtlmAuthRef.current = nextHasNtlmAuth;
          setHasNtlmAuth(nextHasNtlmAuth);
        }
        return nextHasNtlmAuth;
      } catch (error) {
        console.warn('Failed to check for NTLM authentication', error);
        return hasNtlmAuthRef.current;
      }
    };

    refreshRef.current = refresh;
    void refresh();
    const interval = window.setInterval(() => {
      void refresh();
    }, REFRESH_INTERVAL_MS);

    return () => {
      active = false;
      refreshRef.current = null;
      window.clearInterval(interval);
    };
  }, [dismissed, organizationIdsKey]);

  const showNtlmWarning = !dismissed && hasNtlmAuth;

  useEffect(() => {
    if (!showNtlmWarning || localStorage.getItem(NTLM_WARNING_SHOWN_TRACKED_KEY)) {
      return;
    }
    localStorage.setItem(NTLM_WARNING_SHOWN_TRACKED_KEY, 'true');
    window.main.trackAnalyticsEvent({ event: AnalyticsEvent.ntlmWarningShown });
  }, [showNtlmWarning]);

  const dismissNtlmWarning = useCallback(() => {
    setIsDismissed(true);
    window.main.trackAnalyticsEvent({ event: AnalyticsEvent.ntlmWarningDismissed });
  }, [setIsDismissed]);

  const refreshNtlmWarning = useCallback(async () => {
    return (await refreshRef.current?.()) ?? false;
  }, []);

  return { showNtlmWarning, dismissNtlmWarning, refreshNtlmWarning };
};

export const useShowNtlmWarningForRequest = (request?: Request): NtlmRequestWarning => {
  const requestId = request?._id;
  const authenticationType = request?.authentication?.type;
  const authenticationDisabled = request?.authentication?.disabled;
  const parentId = request?.parentId;
  const [warning, setWarning] = useState<NtlmRequestWarning>({ show: false });

  useEffect(() => {
    setWarning({ show: false });
    if (!requestId) {
      return;
    }
    let active = true;
    let refreshTimer: number | undefined;
    let requestSequence = 0;
    let inFlight = false;
    let pendingRefresh = false;

    const refresh = async () => {
      if (inFlight) {
        pendingRefresh = true;
        return;
      }
      inFlight = true;
      const currentRequestId = ++requestSequence;
      try {
        const nextWarning = await getNtlmWarningForRequest({
          parentId,
          authentication: authenticationType
            ? ({ type: authenticationType, disabled: authenticationDisabled } as Request['authentication'])
            : undefined,
        });
        if (active && currentRequestId === requestSequence) {
          setWarning(nextWarning);
        }
      } catch (error) {
        console.warn('Failed to check request for NTLM authentication', error);
      } finally {
        inFlight = false;
        if (active && pendingRefresh) {
          pendingRefresh = false;
          void refresh();
        }
      }
    };

    void refresh();
    const unsubscribe = window.main.on('db.changes', (_, changes: ChangeBufferEvent[]) => {
      if (!affectsNtlmAuth(changes)) {
        return;
      }
      window.clearTimeout(refreshTimer);
      refreshTimer = window.setTimeout(() => {
        void refresh();
      }, REQUEST_WARNING_REFRESH_DEBOUNCE_MS);
    });

    return () => {
      active = false;
      unsubscribe();
      window.clearTimeout(refreshTimer);
    };
  }, [requestId, authenticationType, authenticationDisabled, parentId]);

  return warning;
};
