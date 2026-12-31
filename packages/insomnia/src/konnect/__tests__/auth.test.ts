import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { createKonnectTokenProvider, getKonnectCredential } from '../auth';

const getOrRefreshAccessToken = vi.fn();
const getSecret = vi.fn();
const getSettings = vi.hoisted(() => vi.fn());
const getStoredToken = vi.hoisted(() => vi.fn());
const storedToken = { _id: 'oau_1', parentId: 'org_konnect_acc_1', refreshToken: 'refresh-1' };

vi.mock('insomnia-data', async importOriginal => ({
  ...(await importOriginal<Record<string, unknown>>()),
  services: { settings: { get: getSettings }, oAuth2Token: { getByParentId: getStoredToken } },
}));

beforeEach(() => {
  getSettings.mockResolvedValue({ hasKonnectPat: true });
  vi.stubGlobal('window', { main: { konnectOAuth: { getOrRefreshAccessToken }, secretStorage: { getSecret } } });
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.resetAllMocks();
});

describe('getKonnectCredential', () => {
  it('prefers the OAuth access token over the PAT when an OAuth token is stored', async () => {
    getStoredToken.mockResolvedValue(storedToken);
    getOrRefreshAccessToken.mockResolvedValue({ accessToken: 'oauth-token', expiresAt: 123 });
    getSecret.mockResolvedValue('pat-token');

    expect(await getKonnectCredential('acc_1')).toEqual({ token: 'oauth-token', source: 'oauth', expiresAt: 123 });
    expect(getStoredToken).toHaveBeenCalledWith('org_konnect_acc_1');
    expect(getOrRefreshAccessToken).toHaveBeenCalledWith(storedToken, undefined);
    expect(getSecret).not.toHaveBeenCalled();
  });

  it('uses the PAT when no OAuth token is stored', async () => {
    getStoredToken.mockResolvedValue(null);
    getSecret.mockResolvedValue('pat-token');

    expect(await getKonnectCredential('acc_1')).toEqual({ token: 'pat-token', source: 'pat', expiresAt: null });
    expect(getOrRefreshAccessToken).not.toHaveBeenCalled();
  });

  it('does not fall back to the PAT when the OAuth refresh fails', async () => {
    getStoredToken.mockResolvedValue(storedToken);
    getOrRefreshAccessToken.mockRejectedValue(new Error('network down'));
    getSecret.mockResolvedValue('pat-token');

    await expect(getKonnectCredential('acc_1')).rejects.toThrow('network down');
    expect(getSecret).not.toHaveBeenCalled();
  });

  it('does not fall back to the PAT when OAuth is configured but yields no access token', async () => {
    getStoredToken.mockResolvedValue(storedToken);
    getOrRefreshAccessToken.mockResolvedValue(null);
    getSecret.mockResolvedValue('pat-token');

    expect(await getKonnectCredential('acc_1')).toBeNull();
    expect(getSecret).not.toHaveBeenCalled();
  });

  it('returns null when nothing is configured', async () => {
    getStoredToken.mockResolvedValue(null);
    getSecret.mockResolvedValue(null);

    expect(await getKonnectCredential('acc_1')).toBeNull();
  });
});

describe('rejected tokens', () => {
  it('forwards the rejected token so a replacement is fetched', async () => {
    getStoredToken.mockResolvedValue(storedToken);
    getOrRefreshAccessToken.mockResolvedValue({ accessToken: 'new', expiresAt: null });

    await getKonnectCredential('acc_1', 'stale');

    expect(getOrRefreshAccessToken).toHaveBeenCalledWith(storedToken, 'stale');
  });
});

describe('createKonnectTokenProvider', () => {
  it('returns the current credential and forwards the rejected token', async () => {
    getStoredToken.mockResolvedValue(storedToken);
    getOrRefreshAccessToken.mockResolvedValue({ accessToken: 'oauth-token', expiresAt: null });
    const provider = createKonnectTokenProvider('acc_1');
    const credential = { token: 'oauth-token', source: 'oauth', expiresAt: null };

    expect(await provider()).toEqual(credential);
    expect(await provider('stale')).toEqual(credential);
    expect(getOrRefreshAccessToken).toHaveBeenLastCalledWith(storedToken, 'stale');
  });

  it('returns null when no credential is configured', async () => {
    getStoredToken.mockResolvedValue(null);
    getSecret.mockResolvedValue(null);
    getSettings.mockResolvedValue({ hasKonnectPat: false });

    expect(await createKonnectTokenProvider('acc_1')()).toBeNull();
  });
});
