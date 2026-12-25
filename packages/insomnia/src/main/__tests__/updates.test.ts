import { afterEach, describe, expect, it, vi } from 'vitest';

import { getUpdateUrl } from '../updates';

vi.mock('electron-updater', () => ({ autoUpdater: {} }));

describe('getUpdateUrl', () => {
  afterEach(() => vi.unstubAllEnvs());

  it('returns null in development', () => {
    vi.stubEnv('INSOMNIA_ENV', 'development');
    vi.stubEnv('ALLOW_UPDATES_IN_DEV', '');

    expect(getUpdateUrl('stable')).toBeNull();
  });

  it('returns a url in development when updates are explicitly allowed', () => {
    vi.stubEnv('INSOMNIA_ENV', 'development');
    vi.stubEnv('ALLOW_UPDATES_IN_DEV', '1');

    const url = getUpdateUrl('beta');

    expect(url).not.toBeNull();
    expect(new URL(url!).searchParams.get('channel')).toBe('beta');
  });

  it('returns a url outside development', () => {
    vi.stubEnv('INSOMNIA_ENV', 'production');

    expect(getUpdateUrl('stable')).not.toBeNull();
  });
});
