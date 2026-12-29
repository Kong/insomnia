import type * as InsomniaData from 'insomnia-data';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('insomnia-data', async importOriginal => {
  const actual = await importOriginal<typeof InsomniaData>();
  return {
    ...actual,
    services: {
      ...actual.services,
      userSession: { ...actual.services.userSession, get: vi.fn() },
      project: { ...actual.services.project, list: vi.fn(), get: vi.fn(), getById: vi.fn() },
    },
  };
});

import { models, services } from 'insomnia-data';

import { HAS_SEEN_ONBOARDING_KEY } from '~/common/constants';

import { getInitialEntry, getInitialRouteForOrganization } from './router';

const SCRATCHPAD_ROUTE = `/organization/${models.organization.SCRATCHPAD_ORGANIZATION_ID}/project/${models.project.SCRATCHPAD_PROJECT_ID}/workspace/${models.workspace.SCRATCHPAD_WORKSPACE_ID}/debug`;

function stubLocalStorage(initial: Record<string, string>) {
  const storage = new Map(Object.entries(initial));
  const localStorage = { getItem: (key: string) => storage.get(key) ?? null };
  // `getInitialEntry` reads `window.localStorage`, `getInitialRouteForOrganization` the bare global.
  vi.stubGlobal('localStorage', localStorage);
  vi.stubGlobal('window', { localStorage });
}

describe('getInitialEntry', () => {
  beforeEach(() => {
    vi.mocked(services.userSession.get).mockResolvedValue({ id: 'sess_1', accountId: 'acct_1' } as any);
    vi.mocked(services.project.list).mockResolvedValue([]);
    stubLocalStorage({ [HAS_SEEN_ONBOARDING_KEY]: 'true' });
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('leaves picking the organization to the organization index route when signed in', async () => {
    // Even without a cached organization list: the organization layout's middleware loads it.
    expect(await getInitialEntry()).toBe('/organization');
  });

  it('shows the onboarding first', async () => {
    stubLocalStorage({});

    expect(await getInitialEntry()).toBe('/onboarding/');
  });

  it('sends a signed-out user who signed in before to the login page', async () => {
    vi.mocked(services.userSession.get).mockResolvedValue({ id: '', accountId: '' } as any);
    stubLocalStorage({ [HAS_SEEN_ONBOARDING_KEY]: 'true', hasUserLoggedInBefore: 'true' });

    expect(await getInitialEntry()).toBe('/auth/login');
  });

  it('opens the scratchpad for a user who never signed in', async () => {
    vi.mocked(services.userSession.get).mockResolvedValue({ id: '', accountId: '' } as any);

    expect(await getInitialEntry()).toBe(SCRATCHPAD_ROUTE);
  });
});

describe('getInitialRouteForOrganization', () => {
  const REAL_ORGANIZATION_ID = 'org_real_1';
  const OTHER_ORGANIZATION_ID = 'org_other_1';
  const PROJECT_ID = 'proj_1';

  beforeEach(() => {
    vi.mocked(services.project.get).mockResolvedValue(undefined as any);
    stubLocalStorage({
      [`locationHistoryEntry:${REAL_ORGANIZATION_ID}`]: `/organization/${REAL_ORGANIZATION_ID}/project/${PROJECT_ID}`,
    });
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('restores the last visited project of the organization', async () => {
    vi.mocked(services.project.getById).mockResolvedValue({ _id: PROJECT_ID, parentId: REAL_ORGANIZATION_ID } as any);

    const route = await getInitialRouteForOrganization({ organizationId: REAL_ORGANIZATION_ID });

    expect(route).toBe(`/organization/${REAL_ORGANIZATION_ID}/project/${PROJECT_ID}`);
  });

  it('does not restore a last visited project that now belongs to another organization', async () => {
    vi.mocked(services.project.getById).mockResolvedValue({ _id: PROJECT_ID, parentId: OTHER_ORGANIZATION_ID } as any);

    const route = await getInitialRouteForOrganization({ organizationId: REAL_ORGANIZATION_ID });

    // Restoring it would loop: the project route falls back to the organization index route, which
    // resolves its landing route here again.
    expect(route).toBe(`/organization/${REAL_ORGANIZATION_ID}/project`);
  });
});
