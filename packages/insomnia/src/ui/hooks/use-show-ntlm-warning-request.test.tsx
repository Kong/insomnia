import type { Request } from 'insomnia-data';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { shouldShowNtlmWarningForRequest } from './use-show-ntlm-warning';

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

describe('shouldShowNtlmWarningForRequest', () => {
  beforeEach(() => {
    vi.resetAllMocks();
    mocks.getRequestGroup.mockResolvedValue(null);
    mocks.getWorkspace.mockResolvedValue({ _id: 'wrk_1', authentication: {} });
  });

  it('shows when the request itself uses NTLM, including disabled settings', async () => {
    await expect(shouldShowNtlmWarningForRequest(makeRequest(ntlmAuth))).resolves.toBe(true);
    await expect(shouldShowNtlmWarningForRequest(makeRequest({ ...ntlmAuth, disabled: true }))).resolves.toBe(true);
  });

  it('walks request groups and workspace and warns on any NTLM config, including disabled', async () => {
    mocks.getRequestGroup.mockImplementation(async (id: string) => {
      if (id === 'fld_inner') {
        return { _id: 'fld_inner', parentId: 'fld_outer', authentication: { ...ntlmAuth, disabled: true } };
      }
      if (id === 'fld_outer') {
        return { _id: 'fld_outer', parentId: 'wrk_1', authentication: {} };
      }
      return null;
    });

    await expect(shouldShowNtlmWarningForRequest(makeRequest({}, 'fld_inner'))).resolves.toBe(true);
    expect(mocks.getRequestGroup).toHaveBeenCalledWith('fld_inner');
    expect(mocks.getRequestGroup).not.toHaveBeenCalledWith('wrk_1');
  });

  it('continues through non-NTLM configs and checks the workspace', async () => {
    mocks.getRequestGroup.mockImplementation(async (id: string) =>
      id === 'fld_1' ? { _id: 'fld_1', parentId: 'wrk_1', authentication: basicAuth } : null,
    );
    mocks.getWorkspace.mockResolvedValue({ _id: 'wrk_1', authentication: ntlmAuth });

    await expect(shouldShowNtlmWarningForRequest(makeRequest({}, 'fld_1'))).resolves.toBe(true);
    expect(mocks.getWorkspace).toHaveBeenCalledWith('wrk_1');
  });

  it('warns when an NTLM folder contains a request with an explicit non-NTLM auth', async () => {
    mocks.getRequestGroup.mockImplementation(async (id: string) =>
      id === 'fld_1' ? { _id: 'fld_1', parentId: 'wrk_1', authentication: ntlmAuth } : null,
    );

    await expect(
      shouldShowNtlmWarningForRequest(makeRequest({ type: 'none', disabled: false }, 'fld_1')),
    ).resolves.toBe(true);
  });

  it('does not show when no NTLM authentication exists in the request hierarchy', async () => {
    mocks.getRequestGroup.mockImplementation(async (id: string) =>
      id === 'fld_1' ? { _id: 'fld_1', parentId: 'wrk_1', authentication: basicAuth } : null,
    );
    mocks.getWorkspace.mockResolvedValue({ _id: 'wrk_1', authentication: { type: 'none' } });

    await expect(shouldShowNtlmWarningForRequest(makeRequest({}, 'fld_1'))).resolves.toBe(false);
  });
});
