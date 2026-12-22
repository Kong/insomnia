import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import type * as InsomniaApi from 'insomnia-api';
import { ResponseFailError } from 'insomnia-api';
import { services } from 'insomnia-data';
import * as git from 'isomorphic-git';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const { mockCheckGitRepoPolicy } = vi.hoisted(() => ({
  mockCheckGitRepoPolicy: vi.fn(),
}));

vi.mock('insomnia-data', () => ({
  services: {
    userSession: {
      get: vi.fn(),
    },
  },
  models: {
    organization: {
      isLocalOrganizationId: (organizationId: string) => organizationId === 'org_scratchpad',
    },
  },
}));

vi.mock('insomnia-api', async importOriginal => ({
  ...(await importOriginal<typeof InsomniaApi>()),
  checkGitRepoPolicy: mockCheckGitRepoPolicy,
}));

const { enforceGitRepoPolicy, readGitOriginUrl } = await import('../git-repo-policy');

const apiError = (status: number, message = 'error') =>
  new ResponseFailError(`CODE-${status}`, message, new Response(null, { status }));

describe('enforceGitRepoPolicy', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    vi.mocked(services.userSession.get).mockResolvedValue({ id: 'sess_123' } as never);
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  const enforce = (uri = 'https://github.com/acme/api.git') => enforceGitRepoPolicy({ organizationId: 'org_123', uri });

  it('allows the repository when the backend allows it', async () => {
    mockCheckGitRepoPolicy.mockResolvedValue({ allowed: true });

    expect(await enforce()).toEqual({});
    expect(mockCheckGitRepoPolicy).toHaveBeenCalledWith(
      expect.objectContaining({
        sessionId: 'sess_123',
        organizationId: 'org_123',
        url: 'https://github.com/acme/api.git',
      }),
    );
  });

  it('blocks the repository when the backend denies it', async () => {
    mockCheckGitRepoPolicy.mockResolvedValue({ allowed: false, reason: 'not_allowed' });

    const result = await enforce();

    expect(result.errors).toHaveLength(1);
    expect(result.unverified).toBeUndefined();
  });

  it('blocks an invalid url without retrying', async () => {
    mockCheckGitRepoPolicy.mockRejectedValue(apiError(400, 'invalid_url'));

    const result = await enforce('not a url');

    expect(result.errors).toEqual(['The repository URL is not valid.']);
    expect(mockCheckGitRepoPolicy).toHaveBeenCalledTimes(1);
  });

  it.each([
    ['a network error', new Error('fetch failed')],
    ['a timeout', new Error('insomniaFetch timed out: POST /check')],
  ])('retries once and then allows the repository on %s', async (_, error) => {
    mockCheckGitRepoPolicy.mockRejectedValue(error);

    expect(await enforce()).toEqual({ unverified: true });
    expect(mockCheckGitRepoPolicy).toHaveBeenCalledTimes(2);
  });

  it.each([
    ['a forbidden response', apiError(403)],
    ['a not found response', apiError(404)],
    ['a server error', apiError(500)],
    ['rate limiting', apiError(429)],
  ])('allows the repository without retrying on %s', async (_, error) => {
    mockCheckGitRepoPolicy.mockRejectedValue(error);

    expect(await enforce()).toEqual({ unverified: true });
    expect(mockCheckGitRepoPolicy).toHaveBeenCalledTimes(1);
  });

  it('allows the repository when the retry succeeds', async () => {
    mockCheckGitRepoPolicy.mockRejectedValueOnce(new Error('fetch failed')).mockResolvedValueOnce({ allowed: true });

    expect(await enforce()).toEqual({});
  });

  it('still blocks when the retry is denied', async () => {
    mockCheckGitRepoPolicy
      .mockRejectedValueOnce(new Error('fetch failed'))
      .mockResolvedValueOnce({ allowed: false, reason: 'not_allowed' });

    expect((await enforce()).errors).toHaveLength(1);
  });

  it('skips the check when there is no repository url', async () => {
    expect(await enforce('')).toEqual({});
    expect(mockCheckGitRepoPolicy).not.toHaveBeenCalled();
  });

  it('skips the check when the user is not logged in', async () => {
    vi.mocked(services.userSession.get).mockResolvedValue({ id: '' } as never);

    expect(await enforce()).toEqual({});
    expect(mockCheckGitRepoPolicy).not.toHaveBeenCalled();
  });

  it('skips the check for local organizations', async () => {
    const result = await enforceGitRepoPolicy({
      organizationId: 'org_scratchpad',
      uri: 'https://github.com/acme/api',
    });

    expect(result).toEqual({});
    expect(mockCheckGitRepoPolicy).not.toHaveBeenCalled();
  });
});

describe('readGitOriginUrl', () => {
  let directory: string;

  beforeEach(async () => {
    directory = await fs.promises.mkdtemp(path.join(os.tmpdir(), 'insomnia-origin-'));
  });

  afterEach(async () => {
    await fs.promises.rm(directory, { recursive: true, force: true });
  });

  it('returns the origin url of a repository', async () => {
    await git.init({ fs, dir: directory, defaultBranch: 'main' });
    await git.addRemote({ fs, dir: directory, remote: 'origin', url: 'git@github.com:acme/api.git' });
    await git.addRemote({ fs, dir: directory, remote: 'upstream', url: 'git@github.com:other/api.git' });

    expect(await readGitOriginUrl(directory)).toBe('git@github.com:acme/api.git');
  });

  it('returns an empty string when the repository has no origin', async () => {
    await git.init({ fs, dir: directory, defaultBranch: 'main' });

    expect(await readGitOriginUrl(directory)).toBe('');
  });

  it('does not initialize a folder that is not a repository', async () => {
    expect(await readGitOriginUrl(directory)).toBe('');
    expect(fs.existsSync(path.join(directory, '.git'))).toBe(false);
  });
});
