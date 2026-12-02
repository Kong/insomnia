import { login } from '../konnect/oauth';
import { ipcMainHandle } from './electron';

export interface konnectOAuthBridgeAPI {
  login: (organizationId: string) => ReturnType<typeof login>;
}

export function registerKonnectOAuthHandlers() {
  ipcMainHandle('konnectOAuth.login', (_, organizationId: string) => login(organizationId));
}
