import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { getKonnectCredential } from '../auth';

const getAccessToken = vi.fn();
const getSecret = vi.fn();
const getSettings = vi.hoisted(() => vi.fn());

vi.mock('insomnia-data', async importOriginal => ({
  ...(await importOriginal<Record<string, unknown>>()),
  services: { settings: { get: getSettings } },
}));

beforeEach(() => {
  getSettings.mockResolvedValue({ hasKonnectPat: true });
  vi.stubGlobal('window', { main: { konnectOAuth: { getAccessToken }, secretStorage: { getSecret } } });
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.resetAllMocks();
});

describe('getKonnectCredential', () => {
  it('prefers the OAuth access token over the PAT', async () => {
    getAccessToken.mockResolvedValue({ accessToken: 'oauth-token', expiresAt: 123 });
    getSecret.mockResolvedValue('pat-token');

    expect(await getKonnectCredential('acc_1')).toEqual({ token: 'oauth-token', source: 'oauth', expiresAt: 123 });
    expect(getAccessToken).toHaveBeenCalledWith('org_konnect_acc_1');
  });

  it('falls back to the PAT when OAuth is not configured', async () => {
    getAccessToken.mockResolvedValue(null);
    getSecret.mockResolvedValue('pat-token');

    expect(await getKonnectCredential('acc_1')).toEqual({ token: 'pat-token', source: 'pat', expiresAt: null });
  });

  it('falls back to the PAT when the OAuth refresh fails', async () => {
    getAccessToken.mockRejectedValue(new Error('network down'));
    getSecret.mockResolvedValue('pat-token');

    expect((await getKonnectCredential('acc_1'))?.source).toBe('pat');
  });

  it('surfaces the OAuth error when there is no PAT to fall back to', async () => {
    getAccessToken.mockRejectedValue(new Error('network down'));
    getSecret.mockResolvedValue(null);

    await expect(getKonnectCredential('acc_1')).rejects.toThrow('network down');
  });

  it('ignores a stored PAT secret when no PAT is configured in settings', async () => {
    getSettings.mockResolvedValue({ hasKonnectPat: false });
    getAccessToken.mockResolvedValue(null);
    getSecret.mockResolvedValue('pat-token');

    expect(await getKonnectCredential('acc_1')).toBeNull();
    expect(getSecret).not.toHaveBeenCalled();
  });

  it('returns null when nothing is configured', async () => {
    getAccessToken.mockResolvedValue(null);
    getSecret.mockResolvedValue(null);

    expect(await getKonnectCredential('acc_1')).toBeNull();
  });
});
