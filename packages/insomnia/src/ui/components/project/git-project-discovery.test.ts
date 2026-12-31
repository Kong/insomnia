import type { DiscoverableGitProject } from 'insomnia-api';
import type { GitCredentials } from 'insomnia-data';
import { describe, expect, it } from 'vitest';

import {
  getGitProjectShareMode,
  getUnclonedDiscoverableGitProjects,
  pickCredentialForRepo,
  shouldShareWithOrganization,
} from './git-project-discovery';

const sharedProject = (name: string, repo: string): DiscoverableGitProject => ({
  id: `dgp_${name}`,
  name,
  remoteUrl: `https://${repo}.git`,
  repo,
  creator: null,
  syncCount: 0,
  lastSyncedAt: null,
  created: '2026-12-01T00:00:00Z',
});

describe('getGitProjectShareMode', () => {
  const projects = [sharedProject('Insomnia', 'github.com/kong/insomnia')];

  it('asks the creator under creator_choice', () => {
    expect(
      getGitProjectShareMode(
        { discoverability: 'creator_choice', projects },
        'https://github.com/kong/other.git',
        false,
      ),
    ).toBe('ask');
  });

  it('shares automatically under all_new', () => {
    expect(
      getGitProjectShareMode({ discoverability: 'all_new', projects }, 'git@github.com:kong/other.git', false),
    ).toBe('auto');
  });

  it.each([
    ['discovery is disabled', 'disabled', 'https://github.com/kong/other.git', false],
    ['the repository is already shared in another form', 'all_new', 'git@github.com:Kong/insomnia.git', false],
    ['the URL is not a supported remote', 'all_new', 'not a url', false],
    ['no repository is picked yet', 'all_new', '', false],
    ['the project is a clone of a shared project', 'all_new', 'https://github.com/kong/other.git', true],
  ] as const)('does not share when %s', (_, discoverability, uri, isCloningSharedProject) => {
    expect(getGitProjectShareMode({ discoverability, projects }, uri, isCloningSharedProject)).toBe('none');
  });
});

describe('shouldShareWithOrganization', () => {
  it('shares by default when asking and respects an opt out', () => {
    expect(shouldShareWithOrganization('ask')).toBe(true);
    expect(shouldShareWithOrganization('ask', false)).toBe(false);
    expect(shouldShareWithOrganization('auto', false)).toBe(true);
    expect(shouldShareWithOrganization('none', true)).toBe(false);
  });
});

describe('getUnclonedDiscoverableGitProjects', () => {
  it('drops repositories cloned locally and sorts the rest by name', () => {
    const result = getUnclonedDiscoverableGitProjects(
      [
        sharedProject('orders', 'github.com/acme/orders'),
        sharedProject('Billing', 'github.com/acme/billing'),
        sharedProject('Identity', 'gitlab.com/acme/platform/identity'),
      ],
      ['https://user:token@GitLab.com/acme/platform/identity.git'],
    );
    expect(result.map(p => p.name)).toEqual(['Billing', 'orders']);
  });
});

describe('pickCredentialForRepo', () => {
  const credential = (_id: string, provider: string) => ({ _id, provider }) as GitCredentials;
  const credentials = [credential('gh', 'github'), credential('custom', 'custom'), credential('native', 'native')];

  it('prefers the provider of the repository host', () => {
    expect(pickCredentialForRepo(credentials, 'github.com/kong/insomnia')?._id).toBe('gh');
  });

  it.each(['dev.azure.com/org/project/_git/repo', 'git.example.com/team/repo', 'gitlab.com/group/repo'])(
    'uses the system credential for %s, which has no matching OAuth credential',
    repo => {
      expect(pickCredentialForRepo(credentials, repo)?._id).toBe('native');
    },
  );

  it('falls back to the first credential when there is no system credential', () => {
    expect(pickCredentialForRepo(credentials.slice(0, 2), 'dev.azure.com/org/project/_git/repo')?._id).toBe('gh');
  });
});
