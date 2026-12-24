import type { Request } from 'insomnia-data';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { getNtlmWarningForRequest, shouldShowNtlmWarningForRequest } from './use-show-ntlm-warning';

const mocks = vi.hoisted(() => ({
  getRequestGroup: vi.fn(),
  getWorkspace: vi.fn(),
}));

vi.mock('insomnia-data', async importOriginal => ({
  ...(await importOriginal<Record<string, unknown>>()),
  services: {
    requestGroup: { getById: mocks.getRequestGroup },
    workspace: { getById: mocks.getWorkspace },
  },
}));

const ntlmAuth = { type: 'ntlm' as const, disabled: false, username: 'u', password: 'p' };
const basicAuth = { type: 'basic' as const, disabled: false, username: 'u', password: 'p' };

const makeRequest = (authentication: Request['authentication'] = {}, parentId = 'wrk_1') =>
  ({ _id: 'req_1', parentId, authentication }) as Request;

describe('NTLM warning for request', () => {
  beforeEach(() => {
    vi.resetAllMocks();
    mocks.getRequestGroup.mockResolvedValue(null);
    mocks.getWorkspace.mockResolvedValue({ _id: 'wrk_1', authentication: {} });
  });

  it('shows when the request itself uses NTLM, including disabled settings', async () => {
    await expect(getNtlmWarningForRequest(makeRequest(ntlmAuth))).resolves.toEqual({ show: true });
    await expect(getNtlmWarningForRequest(makeRequest({ ...ntlmAuth, disabled: true }))).resolves.toEqual({
      show: true,
    });
  });

  it('shows inherited NTLM from a folder and returns its source', async () => {
    mocks.getRequestGroup.mockImplementation(async (id: string) => {
      if (id === 'fld_inner') {
        return { _id: 'fld_inner', parentId: 'wrk_1', authentication: ntlmAuth };
      }
      return null;
    });

    await expect(getNtlmWarningForRequest(makeRequest({}, 'fld_inner'))).resolves.toEqual({
      show: true,
      source: { type: 'requestGroup', id: 'fld_inner' },
    });
    expect(mocks.getRequestGroup).toHaveBeenCalledWith('fld_inner');
  });

  it('skips a disabled NTLM folder and points to the nearest enabled NTLM ancestor', async () => {
    mocks.getRequestGroup.mockImplementation(async (id: string) => {
      if (id === 'fld_inner') {
        return { _id: 'fld_inner', parentId: 'fld_outer', authentication: { ...ntlmAuth, disabled: true } };
      }
      if (id === 'fld_outer') {
        return { _id: 'fld_outer', parentId: 'wrk_1', authentication: ntlmAuth };
      }
      return null;
    });

    await expect(getNtlmWarningForRequest(makeRequest({}, 'fld_inner'))).resolves.toEqual({
      show: true,
      source: { type: 'requestGroup', id: 'fld_outer' },
    });
  });

  it('does not show when the only inherited NTLM auth is disabled', async () => {
    mocks.getRequestGroup.mockImplementation(async (id: string) =>
      id === 'fld_inner' ? { _id: 'fld_inner', parentId: 'wrk_1', authentication: { ...ntlmAuth, disabled: true } } : null,
    );

    await expect(getNtlmWarningForRequest(makeRequest({}, 'fld_inner'))).resolves.toEqual({ show: false });
  });

  it('shows inherited NTLM from the workspace and returns its source', async () => {
    mocks.getRequestGroup.mockImplementation(async (id: string) =>
      id === 'fld_1' ? { _id: 'fld_1', parentId: 'wrk_1', authentication: {} } : null,
    );
    mocks.getWorkspace.mockResolvedValue({ _id: 'wrk_1', authentication: ntlmAuth });

    await expect(getNtlmWarningForRequest(makeRequest({}, 'fld_1'))).resolves.toEqual({
      show: true,
      source: { type: 'workspace', id: 'wrk_1' },
    });
    expect(mocks.getWorkspace).toHaveBeenCalledWith('wrk_1');
  });

  it('does not show when a nearer non-NTLM auth overrides NTLM in an ancestor', async () => {
    mocks.getRequestGroup.mockImplementation(async (id: string) =>
      id === 'fld_1' ? { _id: 'fld_1', parentId: 'wrk_1', authentication: basicAuth } : null,
    );
    mocks.getWorkspace.mockResolvedValue({ _id: 'wrk_1', authentication: ntlmAuth });

    await expect(shouldShowNtlmWarningForRequest(makeRequest({}, 'fld_1'))).resolves.toBe(false);
  });

  it('does not show when an NTLM folder contains a request with explicit non-NTLM auth', async () => {
    mocks.getRequestGroup.mockImplementation(async (id: string) =>
      id === 'fld_1' ? { _id: 'fld_1', parentId: 'wrk_1', authentication: ntlmAuth } : null,
    );

    await expect(
      shouldShowNtlmWarningForRequest(makeRequest({ type: 'none', disabled: false }, 'fld_1')),
    ).resolves.toBe(false);
  });

  it('falls back to inherited NTLM when the request has disabled non-NTLM auth', async () => {
    mocks.getRequestGroup.mockImplementation(async (id: string) =>
      id === 'fld_1' ? { _id: 'fld_1', parentId: 'wrk_1', authentication: ntlmAuth } : null,
    );

    await expect(
      getNtlmWarningForRequest(makeRequest({ ...basicAuth, disabled: true }, 'fld_1')),
    ).resolves.toEqual({
      show: true,
      source: { type: 'requestGroup', id: 'fld_1' },
    });
  });

  it('does not show when no NTLM authentication exists in the request hierarchy', async () => {
    mocks.getRequestGroup.mockImplementation(async (id: string) =>
      id === 'fld_1' ? { _id: 'fld_1', parentId: 'wrk_1', authentication: basicAuth } : null,
    );
    mocks.getWorkspace.mockResolvedValue({ _id: 'wrk_1', authentication: { type: 'none' } });

    await expect(shouldShowNtlmWarningForRequest(makeRequest({}, 'fld_1'))).resolves.toBe(false);
  });
});
