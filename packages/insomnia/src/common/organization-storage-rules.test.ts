import type * as InsomniaApi from 'insomnia-api';
import { getOrganizationStorageRule } from 'insomnia-api';
import { models } from 'insomnia-data';
import { describe, expect, it, vi } from 'vitest';

import { fetchAndCacheOrganizationStorageRule } from './organization-storage-rules';

vi.mock('insomnia-api', async importOriginal => ({
  ...(await importOriginal<typeof InsomniaApi>()),
  getOrganizationStorageRule: vi.fn(),
}));

describe('fetchAndCacheOrganizationStorageRule', () => {
  it('enables Local Vault and Git Sync in the Scratch Pad organization', async () => {
    await expect(
      fetchAndCacheOrganizationStorageRule(models.organization.SCRATCHPAD_ORGANIZATION_ID),
    ).resolves.toEqual({
      enableCloudSync: false,
      enableLocalVault: true,
      enableGitSync: true,
      isOverridden: false,
    });
    expect(getOrganizationStorageRule).not.toHaveBeenCalled();
  });

  it('only enables Local Vault in a Konnect organization', async () => {
    await expect(
      fetchAndCacheOrganizationStorageRule(models.organization.getKonnectOrganizationId('acct_1')),
    ).resolves.toEqual({
      enableCloudSync: false,
      enableLocalVault: true,
      enableGitSync: false,
      isOverridden: false,
    });
    expect(getOrganizationStorageRule).not.toHaveBeenCalled();
  });
});
