import electron from 'electron';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { backupIfNewerVersionAvailable } from '../backup';

vi.mock('electron-updater', () => ({ autoUpdater: {} }));

describe('backupIfNewerVersionAvailable', () => {
  afterEach(() => {
    vi.unstubAllEnvs();
    vi.restoreAllMocks();
    Reflect.deleteProperty(electron.net, 'fetch');
  });

  it('does not hit the network in development', async () => {
    vi.stubEnv('INSOMNIA_ENV', 'development');
    vi.stubEnv('ALLOW_UPDATES_IN_DEV', '');
    const log = vi.spyOn(console, 'log');
    const fetchMock = vi.fn();
    Object.defineProperty(electron.net, 'fetch', { value: fetchMock, configurable: true });

    await backupIfNewerVersionAvailable();

    expect(fetchMock).not.toHaveBeenCalled();
    expect(log.mock.calls.some(([message]) => String(message).includes('Error checking'))).toBe(false);
  });

  it('hits the network in development when updates are explicitly allowed', async () => {
    vi.stubEnv('INSOMNIA_ENV', 'development');
    vi.stubEnv('ALLOW_UPDATES_IN_DEV', '1');
    const fetchMock = vi.fn().mockResolvedValue(null);
    Object.defineProperty(electron.net, 'fetch', { value: fetchMock, configurable: true });

    await backupIfNewerVersionAvailable();

    expect(fetchMock).toHaveBeenCalledTimes(1);
  });
});
