import { describe, expect, it } from 'vitest';

import { getGitRepoKey, sanitizeGitRemoteUrl } from '../url-utils';

describe('getGitRepoKey', () => {
  it.each([
    ['https://github.com/Kong/insomnia.git', 'github.com/kong/insomnia'],
    ['https://github.com/Kong/insomnia/', 'github.com/kong/insomnia'],
    ['https://user:token@GitLab.Example.com:8443/Group/Sub/Repo.git', 'gitlab.example.com/group/sub/repo'],
    ['https://github.com/kong/insomnia.git?ref=main#readme', 'github.com/kong/insomnia'],
    ['ssh://git@github.com:22/Kong/insomnia.git', 'github.com/kong/insomnia'],
    ['ssh://git:secret@bitbucket.org/myteam/api.git', 'bitbucket.org/myteam/api'],
    ['https://jerry@bitbucket.org/myteam/api.git', 'bitbucket.org/myteam/api'],
    ['git@github.com:Kong/insomnia.git', 'github.com/kong/insomnia'],
    ['gitlab.com:group/sub/repo', 'gitlab.com/group/sub/repo'],
    ['user:token@github.com:Kong/insomnia.git', 'github.com/kong/insomnia'],
    ['  https://github.com/kong/insomnia  ', 'github.com/kong/insomnia'],
  ])('normalizes %s', (raw, expected) => {
    expect(getGitRepoKey(raw)).toBe(expected);
  });

  it('maps every form of the same repository to one key', () => {
    const keys = [
      'https://github.com/Kong/insomnia.git',
      'https://user:pass@github.com/kong/insomnia',
      'ssh://git@github.com/Kong/insomnia.git',
      'git@github.com:Kong/insomnia.git',
    ].map(getGitRepoKey);
    expect(new Set(keys)).toEqual(new Set(['github.com/kong/insomnia']));
  });

  it.each([
    '',
    '   ',
    'insomnia',
    'https://github.com',
    'https://github.com/kong',
    'https://github.com/kong/.git',
    'https://github.com/kong//insomnia',
    'https://github.com/kong/../insomnia',
    'ftp://github.com/kong/insomnia.git',
    'file:///tmp/kong/insomnia',
    'https:///kong/insomnia',
    'ssh://user@https://server.com',
    'ssh://user@https://server.com/kong/insomnia',
    'https://github.com:/kong/insomnia',
    'https://github.com//kong/insomnia',
    'user:token@github.com/kong/insomnia',
    'git@github.com:insomnia.git',
    '/local/path/repo',
    'C:\\repos\\insomnia',
  ])('rejects %j', raw => {
    expect(getGitRepoKey(raw)).toBeNull();
  });
});

describe('sanitizeGitRemoteUrl', () => {
  it.each([
    ['https://github.com/Kong/insomnia.git', 'https://github.com/Kong/insomnia.git'],
    ['  https://github.com/kong/insomnia.git  ', 'https://github.com/kong/insomnia.git'],
    ['https://user:ghp_secret@github.com/kong/insomnia.git', 'https://github.com/kong/insomnia.git'],
    ['https://oauth2:glpat-secret@gitlab.com/group/sub/repo.git', 'https://gitlab.com/group/sub/repo.git'],
    ['https://jerry@bitbucket.org/team/repo.git', 'https://bitbucket.org/team/repo.git'],
    ['http://token@git.example.com:8080/a/b.git?x=1#frag', 'http://git.example.com:8080/a/b.git'],
    ['ssh://git:secret@github.com/kong/insomnia.git', 'ssh://git@github.com/kong/insomnia.git'],
    ['ssh://git@git.example.com:7999/proj/repo.git', 'ssh://git@git.example.com:7999/proj/repo.git'],
    ['git@github.com:kong/insomnia.git', 'git@github.com:kong/insomnia.git'],
    ['user:token@github.com:Kong/insomnia.git', 'user@github.com:Kong/insomnia.git'],
    ['gitlab.com:group/sub/repo', 'gitlab.com:group/sub/repo'],
  ])('sanitizes %j', (raw, expected) => {
    expect(sanitizeGitRemoteUrl(raw)).toBe(expected);
  });

  it.each([
    '',
    'https://github.com/kong',
    'ftp://user:secret@github.com/kong/insomnia.git',
    '/local/path/repo',
    'user:token@github.com/kong/insomnia',
  ])('rejects %j', raw => {
    expect(sanitizeGitRemoteUrl(raw)).toBeNull();
  });
});
