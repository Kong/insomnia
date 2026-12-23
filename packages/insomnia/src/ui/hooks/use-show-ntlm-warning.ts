import type { ChangeBufferEvent, Request } from 'insomnia-data';
import { models, services } from 'insomnia-data';
import { useCallback, useEffect, useRef, useState } from 'react';
import { useLocalStorage } from 'react-use';

import { getAuthObjectOrNull } from '~/network/authentication';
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

export const shouldShowNtlmWarningForRequest = async (
  request: Partial<Pick<Request, 'parentId' | 'authentication'>>,
): Promise<boolean> => {
  if (isNtlmAuthentication(getAuthObjectOrNull(request.authentication))) {
    return true;
  }

  let parentId = request.parentId;
  while (parentId) {
    const requestGroup = await services.requestGroup.getById(parentId);
    if (requestGroup) {
      if (isNtlmAuthentication(getAuthObjectOrNull(requestGroup.authentication))) {
        return true;
      }
      parentId = requestGroup.parentId;
      continue;
    }

    const workspace = await services.workspace.getById(parentId);
    return isNtlmAuthentication(getAuthObjectOrNull(workspace?.authentication));
  }

  return false;
};

const NTLM_AUTH_MODEL_TYPES = new Set([models.request.type, models.requestGroup.type, models.workspace.type]);
const REFRESH_INTERVAL_MS = 30 * 60 * 1000;

const affectsNtlmAuth = (changes: ChangeBufferEvent[]) =>
  changes.some(([event, doc, patches]) => {
    if (!NTLM_AUTH_MODEL_TYPES.has(doc.type)) {
      return false;
    }
    if ('authentication' in doc && isNtlmAuthentication(doc.authentication)) {
      return true;
    }
    return (
      event === 'update' &&
      (patches.length === 0 || patches.some(patch => 'authentication' in patch || 'parentId' in patch))
    );
  });
const INITIAL_REFRESH_DEBOUNCE_MS = 100;

export const useShowNtlmWarning = () => {
  const [isDismissed, setIsDismissed] = useLocalStorage<boolean>(NTLM_WARNING_DISMISSED_KEY, false);
  const [hasNtlmAuth, setHasNtlmAuth] = useState(false);
  const hasNtlmAuthRef = useRef(false);
  const dismissed = Boolean(isDismissed);

  useEffect(() => {
    if (dismissed) {
      hasNtlmAuthRef.current = false;
      setHasNtlmAuth(false);
      return;
    }
    let active = true;
    let requestId = 0;
    let refreshTimer: number | undefined;
    let lastRefreshAt = 0;
    let inFlight = false;
    let pendingRefresh = false;

    const clearScheduledRefresh = () => {
      if (refreshTimer !== undefined) {
        window.clearTimeout(refreshTimer);
        refreshTimer = undefined;
      }
    };

    const refresh = async () => {
      if (inFlight) {
        pendingRefresh = true;
        return;
      }
      inFlight = true;
      lastRefreshAt = Date.now();
      const currentRequestId = ++requestId;
      try {
        const nextHasNtlmAuth = await services.helpers.hasNtlmAuth();
        if (active && currentRequestId === requestId) {
          const visibilityChanged = hasNtlmAuthRef.current !== nextHasNtlmAuth;
          hasNtlmAuthRef.current = nextHasNtlmAuth;
          setHasNtlmAuth(nextHasNtlmAuth);
          if (visibilityChanged) {
            clearScheduledRefresh();
          }
        }
      } catch (error) {
        console.warn('Failed to check for NTLM authentication', error);
      } finally {
        inFlight = false;
        if (active && pendingRefresh) {
          pendingRefresh = false;
          scheduleRefresh();
        }
      }
    };

    const scheduleRefresh = () => {
      if (inFlight) {
        pendingRefresh = true;
        return;
      }
      if (hasNtlmAuthRef.current) {
        // While visible, coalesce removals into one refresh at the end of the 30-minute window.
        if (refreshTimer !== undefined) {
          return;
        }
        const delay = Math.max(0, REFRESH_INTERVAL_MS - (Date.now() - lastRefreshAt));
        if (delay === 0) {
          void refresh();
          return;
        }
        refreshTimer = window.setTimeout(() => {
          refreshTimer = undefined;
          void refresh();
        }, delay);
        return;
      }
      // While hidden, debounce so newly introduced NTLM appears promptly once edits settle.
      clearScheduledRefresh();
      refreshTimer = window.setTimeout(() => {
        refreshTimer = undefined;
        void refresh();
      }, INITIAL_REFRESH_DEBOUNCE_MS);
    };

    void refresh();
    const unsubscribe = window.main.on('db.changes', (_, changes: ChangeBufferEvent[]) => {
      if (affectsNtlmAuth(changes)) {
        scheduleRefresh();
      }
    });

    return () => {
      active = false;
      unsubscribe();
      clearScheduledRefresh();
    };
  }, [dismissed]);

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

  return { showNtlmWarning, dismissNtlmWarning };
};

export const useShowNtlmWarningForRequest = (request?: Request) => {
  const requestId = request?._id;
  const authenticationType = request?.authentication?.type;
  const parentId = request?.parentId;
  const [showNtlmWarning, setShowNtlmWarning] = useState(false);

  useEffect(() => {
    setShowNtlmWarning(false);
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
        const nextShowNtlmWarning = await shouldShowNtlmWarningForRequest({
          parentId,
          authentication: authenticationType ? ({ type: authenticationType } as Request['authentication']) : undefined,
        });
        if (active && currentRequestId === requestSequence) {
          setShowNtlmWarning(nextShowNtlmWarning);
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
      }, INITIAL_REFRESH_DEBOUNCE_MS);
    });

    return () => {
      active = false;
      unsubscribe();
      window.clearTimeout(refreshTimer);
    };
  }, [requestId, authenticationType, parentId]);

  return showNtlmWarning;
};
