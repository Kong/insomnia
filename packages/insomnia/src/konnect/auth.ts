import { models, services } from 'insomnia-data';

// Resolves the current credential. Given a token the API just rejected (401), resolves a replacement. null means no credential.
export type AccessTokenProvider = (rejectedToken?: string) => Promise<KonnectCredential | null>;

// PAT or a provider that hands out fresh tokens for long-running work.
export type TokenSource = string | AccessTokenProvider;

export interface KonnectCredential {
  token: string;
  source: 'oauth' | 'pat';
  /** Epoch milliseconds; null when the credential does not expire. */
  expiresAt: number | null;
}

export const getKonnectOrganizationIdForAccount = (accountId: string) =>
  models.organization.getKonnectOrganizationId(accountId);

// Use OAuth token if available, otherwise fall back to PAT.
// `rejectedToken` is a token the API just rejected (401): a replacement is fetched even if it has not expired.
export async function getKonnectCredential(
  accountId: string,
  rejectedToken?: string,
): Promise<KonnectCredential | null> {
  let oauthError: unknown;
  const organizationId = getKonnectOrganizationIdForAccount(accountId);
  const existingToken = await services.oAuth2Token.getByParentId(organizationId);
  // Use OAuth token if available
  if (existingToken) {
    try {
      const oauth = await window.main.konnectOAuth.getOrRefreshAccessToken(existingToken, rejectedToken);
      if (oauth) {
        return { token: oauth.accessToken, source: 'oauth', expiresAt: oauth.expiresAt };
      }
    } catch (err) {
      oauthError = err;
    }
  } else {
    // Use PAT if OAuth token is not available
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

export const createKonnectTokenProvider =
  (accountId: string): AccessTokenProvider =>
  rejectedToken =>
    getKonnectCredential(accountId, rejectedToken);
