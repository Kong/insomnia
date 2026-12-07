import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { createKonnectTokenProvider, getKonnectCredential } from '../auth';

const getOrRefreshAccessToken = vi.fn();
const getSecret = vi.fn();
const getSettings = vi.hoisted(() => vi.fn());

vi.mock('insomnia-data', async importOriginal => ({
  ...(await importOriginal<Record<string, unknown>>()),
  services: { settings: { get: getSettings } },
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
  it('prefers the OAuth access token over the PAT', async () => {
    getOrRefreshAccessToken.mockResolvedValue({ accessToken: 'oauth-token', expiresAt: 123 });
    getSecret.mockResolvedValue('pat-token');

    expect(await getKonnectCredential('acc_1')).toEqual({ token: 'oauth-token', source: 'oauth', expiresAt: 123 });
    expect(getOrRefreshAccessToken).toHaveBeenCalledWith('org_konnect_acc_1', undefined);
  });

  it('falls back to the PAT when OAuth is not configured', async () => {
    getOrRefreshAccessToken.mockResolvedValue(null);
    getSecret.mockResolvedValue('pat-token');

    expect(await getKonnectCredential('acc_1')).toEqual({ token: 'pat-token', source: 'pat', expiresAt: null });
  });

  it('falls back to the PAT when the OAuth refresh fails', async () => {
    getOrRefreshAccessToken.mockRejectedValue(new Error('network down'));
    getSecret.mockResolvedValue('pat-token');

    expect((await getKonnectCredential('acc_1'))?.source).toBe('pat');
  });

  it('surfaces the OAuth error when there is no PAT to fall back to', async () => {
    getOrRefreshAccessToken.mockRejectedValue(new Error('network down'));
    getSecret.mockResolvedValue(null);

    await expect(getKonnectCredential('acc_1')).rejects.toThrow('network down');
  });

  it('ignores a stored PAT secret when no PAT is configured in settings', async () => {
    getSettings.mockResolvedValue({ hasKonnectPat: false });
    getOrRefreshAccessToken.mockResolvedValue(null);
    getSecret.mockResolvedValue('pat-token');

    expect(await getKonnectCredential('acc_1')).toBeNull();
    expect(getSecret).not.toHaveBeenCalled();
  });

  it('returns null when nothing is configured', async () => {
    getOrRefreshAccessToken.mockResolvedValue(null);
    getSecret.mockResolvedValue(null);

    expect(await getKonnectCredential('acc_1')).toBeNull();
  });
});

describe('rejected tokens', () => {
  it('forwards the rejected token so a replacement is fetched', async () => {
    getOrRefreshAccessToken.mockResolvedValue({ accessToken: 'new', expiresAt: null });

    await getKonnectCredential('acc_1', 'stale');

    expect(getOrRefreshAccessToken).toHaveBeenCalledWith('org_konnect_acc_1', 'stale');
  });
});

describe('createKonnectTokenProvider', () => {
  it('returns the current credential and forwards the rejected token', async () => {
    getOrRefreshAccessToken.mockResolvedValue({ accessToken: 'oauth-token', expiresAt: null });
    const provider = createKonnectTokenProvider('acc_1');
    const credential = { token: 'oauth-token', source: 'oauth', expiresAt: null };

    expect(await provider()).toEqual(credential);
    expect(await provider('stale')).toEqual(credential);
    expect(getOrRefreshAccessToken).toHaveBeenLastCalledWith('org_konnect_acc_1', 'stale');
  });

  it('returns null when no credential is configured', async () => {
    getOrRefreshAccessToken.mockResolvedValue(null);
    getSettings.mockResolvedValue({ hasKonnectPat: false });

    expect(await createKonnectTokenProvider('acc_1')()).toBeNull();
  });
});
