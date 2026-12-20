import { services } from 'insomnia-data';
import { useEffect, useState } from 'react';

import { getKonnectOrganizationIdForAccount } from '~/konnect/auth';
import uiEventBus, { KONNECT_AUTH_CHANGE } from '~/ui/event-bus';

import { useRootLoaderData } from './use-root-loader-data';

// Check whether a Konnect OAuth token exists, updated on KONNECT_AUTH_CHANGE event.
export function useKonnectOAuthConnected(): boolean {
  const { userSession } = useRootLoaderData()!;
  const accountId = userSession.accountId;
  const [connected, setConnected] = useState(false);

  useEffect(() => {
    if (!accountId) {
      setConnected(false);
      return;
    }
    let cancelled = false;
    const getOAuthTokenForKonnect = async () => {
      const token = await services.oAuth2Token.getByParentId(getKonnectOrganizationIdForAccount(accountId));
      if (!cancelled) {
        setConnected(Boolean(token?.refreshToken || token?.accessToken));
      }
    };
    getOAuthTokenForKonnect();
    const unsubscribe = uiEventBus.on(KONNECT_AUTH_CHANGE, getOAuthTokenForKonnect);
    return () => {
      cancelled = true;
      unsubscribe();
    };
  }, [accountId]);

  return connected;
}
