import type { OAuth2Token } from 'insomnia-data';

import { getOrRefreshAccessToken, getTokenStatus, login, logout } from '../konnect/oauth';
import { ipcMainHandle } from './electron';

export interface konnectOAuthBridgeAPI {
  login: (organizationId: string) => ReturnType<typeof login>;
  getOrRefreshAccessToken: (
    existingToken: OAuth2Token,
    rejectedToken?: string,
  ) => ReturnType<typeof getOrRefreshAccessToken>;
  getTokenStatus: (organizationId: string) => ReturnType<typeof getTokenStatus>;
  logout: (organizationId: string) => ReturnType<typeof logout>;
}

export function registerKonnectOAuthHandlers() {
  ipcMainHandle('konnectOAuth.login', (_, organizationId: string) => login(organizationId));
  ipcMainHandle('konnectOAuth.getOrRefreshAccessToken', (_, existingToken: OAuth2Token, rejectedToken?: string) =>
    getOrRefreshAccessToken(existingToken, rejectedToken),
  );
  ipcMainHandle('konnectOAuth.getTokenStatus', (_, organizationId: string) => getTokenStatus(organizationId));
  ipcMainHandle('konnectOAuth.logout', (_, organizationId: string) => logout(organizationId));
}
