import { models, services } from 'insomnia-data';

export interface KonnectCredential {
  token: string;
  source: 'oauth' | 'pat';
  /** Epoch milliseconds; null when the credential does not expire. */
  expiresAt: number | null;
}

export const getKonnectOrganizationIdForAccount = (accountId: string) =>
  models.organization.getKonnectOrganizationId(accountId);

// Use OAuth token if available, otherwise fall back to PAT
export async function getKonnectCredential(accountId: string): Promise<KonnectCredential | null> {
  let oauthError: unknown;
  try {
    const oauth = await window.main.konnectOAuth.getAccessToken(getKonnectOrganizationIdForAccount(accountId));
    if (oauth) {
      return { token: oauth.accessToken, source: 'oauth', expiresAt: oauth.expiresAt };
    }
  } catch (err) {
    oauthError = err;
  }

  const settings = await services.settings.get();
  if (settings.hasKonnectPat) {
    const pat = await window.main.secretStorage.getSecret('konnectPat');
    if (pat) {
      return { token: pat, source: 'pat', expiresAt: null };
    }
  }

  if (oauthError) {
    throw oauthError;
  }
  return null;
}
