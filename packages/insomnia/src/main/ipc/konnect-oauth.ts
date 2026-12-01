import { getAccessToken, getTokenStatus, login, logout } from '../konnect/oauth';
import { ipcMainHandle } from './electron';

export interface konnectOAuthBridgeAPI {
  login: (organizationId: string) => ReturnType<typeof login>;
  getAccessToken: (organizationId: string) => ReturnType<typeof getAccessToken>;
  getTokenStatus: (organizationId: string) => ReturnType<typeof getTokenStatus>;
  logout: (organizationId: string) => ReturnType<typeof logout>;
}

export function registerKonnectOAuthHandlers() {
  ipcMainHandle('konnectOAuth.login', (_, organizationId: string) => login(organizationId));
  ipcMainHandle('konnectOAuth.getAccessToken', (_, organizationId: string) => getAccessToken(organizationId));
  ipcMainHandle('konnectOAuth.getTokenStatus', (_, organizationId: string) => getTokenStatus(organizationId));
  ipcMainHandle('konnectOAuth.logout', (_, organizationId: string) => logout(organizationId));
}
