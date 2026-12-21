import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { services } from 'insomnia-data';
import * as git from 'isomorphic-git';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { database as db } from '~/common/database';
import type * as GitRepoPolicy from '~/main/git-repo-policy';

vi.mock('~/main/analytics', async () => {
  const { AnalyticsEvent } = await import('insomnia-analytics');
  return {
    AnalyticsEvent,
    trackAnalyticsEvent: vi.fn(),
    setCurrentOrganizationId: vi.fn(),
    trackPageView: vi.fn(),
  };
});

const { mockEnforceGitRepoPolicy, mockNotifyUnverified } = vi.hoisted(() => ({
  mockEnforceGitRepoPolicy: vi.fn(),
  mockNotifyUnverified: vi.fn(),
}));

vi.mock('~/main/git-repo-policy', async importOriginal => ({
  ...(await importOriginal<typeof GitRepoPolicy>()),
  enforceGitRepoPolicy: mockEnforceGitRepoPolicy,
  notifyGitRepoPolicyUnverified: mockNotifyUnverified,
}));

const { checkGitRepoPolicyAction, cloneGitRepoAction, initGitRepoCloneAction, openGitRepoAction } = await import('~/main/git-service');

const ORGANIZATION_ID = 'org_test';
const DENIED = ['denied by policy'];

describe('git repo policy enforcement', () => {
  let folder: string;

  beforeEach(async () => {
    vi.clearAllMocks();
    mockEnforceGitRepoPolicy.mockResolvedValue({});
    await db.init({ inMemoryOnly: true }, true);
    folder = await fs.promises.mkdtemp(path.join(os.tmpdir(), 'insomnia-policy-'));
  });

  it('refuses to scan a denied repository', async () => {
    mockEnforceGitRepoPolicy.mockResolvedValue({ errors: DENIED });

    const result = await initGitRepoCloneAction({
      organizationId: ORGANIZATION_ID,
      uri: 'https://github.com/acme/api.git',
    });

    expect(result).toEqual({ errors: DENIED });
    expect(mockEnforceGitRepoPolicy).toHaveBeenCalledWith({
      organizationId: ORGANIZATION_ID,
      uri: 'https://github.com/acme/api.git',
    });
  });

  it('refuses to clone a denied repository and creates no project', async () => {
    mockEnforceGitRepoPolicy.mockResolvedValue({ errors: DENIED });

    const result = await cloneGitRepoAction({
      organizationId: ORGANIZATION_ID,
      credentialsId: null,
      uri: 'https://github.com/acme/api.git',
    });

    expect(result).toEqual({ errors: DENIED });
    expect(await services.project.listByOrganizationIds(ORGANIZATION_ID)).toHaveLength(0);
  });

  it('notifies the user when the clone could not be verified', async () => {
    mockEnforceGitRepoPolicy.mockResolvedValue({ unverified: true });

    await cloneGitRepoAction({
      organizationId: ORGANIZATION_ID,
      credentialsId: null,
      uri: 'https://example.com/my-repo.git',
      directory: path.join(folder, 'repo'),
    });

    expect(mockNotifyUnverified).toHaveBeenCalledTimes(1);
  });

  it('checks the origin of a local folder and leaves a denied folder untouched', async () => {
    await git.init({ fs, dir: folder, defaultBranch: 'main' });
    await git.addRemote({ fs, dir: folder, remote: 'origin', url: 'git@github.com:acme/api.git' });
    const before = await fs.promises.readdir(folder);
    mockEnforceGitRepoPolicy.mockResolvedValue({ errors: DENIED });

    const result = await openGitRepoAction({ organizationId: ORGANIZATION_ID, directory: folder });

    expect(result).toEqual({ errors: DENIED });
    expect(mockEnforceGitRepoPolicy).toHaveBeenCalledWith({
      organizationId: ORGANIZATION_ID,
      uri: 'git@github.com:acme/api.git',
    });
    expect(await fs.promises.readdir(folder)).toEqual(before);
    expect(await services.project.listByOrganizationIds(ORGANIZATION_ID)).toHaveLength(0);
  });

  it('opens a local folder that has no origin', async () => {
    const result = await openGitRepoAction({ organizationId: ORGANIZATION_ID, directory: folder });

    expect(result.errors).toBeUndefined();
    expect(mockEnforceGitRepoPolicy).toHaveBeenCalledWith({ organizationId: ORGANIZATION_ID, uri: '' });
  });
});

describe('checkGitRepoPolicyAction', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('returns the policy errors for a denied repository', async () => {
    mockEnforceGitRepoPolicy.mockResolvedValue({ errors: DENIED });

    const result = await checkGitRepoPolicyAction({
      organizationId: ORGANIZATION_ID,
      uri: 'https://github.com/acme/api.git',
    });

    expect(result).toEqual({ errors: DENIED });
    expect(mockEnforceGitRepoPolicy).toHaveBeenCalledWith({
      organizationId: ORGANIZATION_ID,
      uri: 'https://github.com/acme/api.git',
    });
  });

  it('returns no errors for an allowed repository', async () => {
    mockEnforceGitRepoPolicy.mockResolvedValue({});

    const result = await checkGitRepoPolicyAction({
      organizationId: ORGANIZATION_ID,
      uri: 'https://github.com/acme/api.git',
    });

    expect(result).toEqual({ errors: null });
  });

  it('does not notify the user when the policy could not be verified', async () => {
    mockEnforceGitRepoPolicy.mockResolvedValue({ unverified: true });

    const result = await checkGitRepoPolicyAction({
      organizationId: ORGANIZATION_ID,
      uri: 'https://github.com/acme/api.git',
    });

    expect(result).toEqual({ errors: null });
    expect(mockNotifyUnverified).not.toHaveBeenCalled();
  });
});
