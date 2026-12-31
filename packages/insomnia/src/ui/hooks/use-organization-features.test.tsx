/**
 * @vitest-environment jsdom
 */
import { models } from 'insomnia-data';
import React, { act, type FC } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { ServerDataCacheProvider } from '~/ui/context/app/server-data-context';
import { useHideSecretValues, useIsGitSyncEnabled } from '~/ui/hooks/use-organization-features';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const mocks = vi.hoisted(() => ({
  resolveHideSecretValuesAndOrgEnforced: vi.fn(),
}));

vi.mock('insomnia-data', async importOriginal => ({
  ...(await importOriginal<Record<string, unknown>>()),
  services: {
    organization: { resolveHideSecretValuesAndOrgEnforced: mocks.resolveHideSecretValuesAndOrgEnforced },
  },
}));

vi.mock('react-router', async importOriginal => ({
  ...(await importOriginal<Record<string, unknown>>()),
  useParams: () => ({ organizationId: 'org_a' }),
}));

vi.mock('~/ui/hooks/use-root-loader-data', () => ({
  useRootLoaderData: () => ({ settings: { hideSecretValuesInPreviewAndConsole: false } }),
}));

// TanStack batches observer notifications with setTimeout(0); let them land before asserting.
const flush = () => act(() => new Promise<void>(resolve => setTimeout(resolve, 0)));

describe('useHideSecretValues', () => {
  let container: HTMLDivElement;
  let root: Root;

  beforeEach(() => {
    vi.clearAllMocks();
    container = document.createElement('div');
    document.body.append(container);
    root = createRoot(container);
  });

  afterEach(() => {
    act(() => root.unmount());
    container.remove();
  });

  const Consumer: FC = () => {
    const { isEnforcedByOrganization } = useHideSecretValues();
    return <span data-testid="value">{String(isEnforcedByOrganization)}</span>;
  };

  const render = async (count: number) => {
    await act(async () => {
      root.render(
        <ServerDataCacheProvider>
          {Array.from({ length: count }, (_, i) => (
            <Consumer key={i} />
          ))}
        </ServerDataCacheProvider>,
      );
    });
    await flush();
  };

  const values = () => Array.from(container.querySelectorAll('[data-testid="value"]'), el => el.textContent);

  it('asks the main process again when another consumer mounts', async () => {
    mocks.resolveHideSecretValuesAndOrgEnforced.mockResolvedValue({ orgEnforced: false });
    await render(1);
    expect(mocks.resolveHideSecretValuesAndOrgEnforced).toHaveBeenCalledTimes(1);
    expect(values()).toEqual(['false']);

    // The main-process cache now enforces the setting; a newly mounted editor must not reuse the old value.
    mocks.resolveHideSecretValuesAndOrgEnforced.mockResolvedValue({ orgEnforced: true });
    await render(2);

    expect(mocks.resolveHideSecretValuesAndOrgEnforced).toHaveBeenCalledTimes(2);
    expect(mocks.resolveHideSecretValuesAndOrgEnforced).toHaveBeenLastCalledWith('org_a');
    expect(values()).toEqual(['true', 'true']);
  });
});

describe('useIsGitSyncEnabled', () => {
  let container: HTMLDivElement;
  let root: Root;

  beforeEach(() => {
    container = document.createElement('div');
    document.body.append(container);
    root = createRoot(container);
  });

  afterEach(() => {
    act(() => root.unmount());
    container.remove();
  });

  const Consumer: FC<{ organizationId: string }> = ({ organizationId }) => (
    <span data-testid="value">{String(useIsGitSyncEnabled(organizationId))}</span>
  );

  const valueFor = async (organizationId: string) => {
    await act(async () => {
      root.render(
        <ServerDataCacheProvider>
          <Consumer organizationId={organizationId} />
        </ServerDataCacheProvider>,
      );
    });
    return container.querySelector('[data-testid="value"]')?.textContent;
  };

  it('enables Git Sync in the Scratch Pad', async () => {
    expect(await valueFor(models.organization.SCRATCHPAD_ORGANIZATION_ID)).toBe('true');
  });

  it('keeps Git Sync disabled in the Konnect organization', async () => {
    expect(await valueFor(`${models.organization.KONNECT_ORGANIZATION_ID_PREFIX}acct`)).toBe('false');
  });
});
