import { getOrRefreshAccessToken, getTokenStatus, login, logout } from '../konnect/oauth';
import { ipcMainHandle } from './electron';

export interface konnectOAuthBridgeAPI {
  login: (organizationId: string) => ReturnType<typeof login>;
  getOrRefreshAccessToken: (
    organizationId: string,
    rejectedToken?: string,
  ) => ReturnType<typeof getOrRefreshAccessToken>;
  getTokenStatus: (organizationId: string) => ReturnType<typeof getTokenStatus>;
  logout: (organizationId: string) => ReturnType<typeof logout>;
}

export function registerKonnectOAuthHandlers() {
  ipcMainHandle('konnectOAuth.login', (_, organizationId: string) => login(organizationId));
  ipcMainHandle('konnectOAuth.getOrRefreshAccessToken', (_, organizationId: string, rejectedToken?: string) =>
    getOrRefreshAccessToken(organizationId, rejectedToken),
  );
  ipcMainHandle('konnectOAuth.getTokenStatus', (_, organizationId: string) => getTokenStatus(organizationId));
  ipcMainHandle('konnectOAuth.logout', (_, organizationId: string) => logout(organizationId));
}
