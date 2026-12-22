import { beforeEach, describe, expect, it, vi } from 'vitest';

import { checkGitRepoPolicy } from '../git-repo-policy';

const { mockFetch } = vi.hoisted(() => ({
  mockFetch: vi.fn(),
}));

vi.mock('../fetch', () => ({
  fetch: mockFetch,
}));

describe('checkGitRepoPolicy', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('posts the repository url to the organization check endpoint', async () => {
    mockFetch.mockResolvedValue({ allowed: true });

    const result = await checkGitRepoPolicy({
      sessionId: 'sess_xyz',
      organizationId: 'org_123',
      url: 'https://github.com/acme/api.git',
      timeout: 5000,
    });

    expect(result).toEqual({ allowed: true });
    expect(mockFetch).toHaveBeenCalledWith({
      method: 'POST',
      path: '/v1/organizations/org_123/git-repo-policy/check',
      sessionId: 'sess_xyz',
      data: { url: 'https://github.com/acme/api.git' },
      timeout: 5000,
    });
  });

  it('returns the denial reason', async () => {
    mockFetch.mockResolvedValue({ allowed: false, reason: 'not_allowed' });

    const result = await checkGitRepoPolicy({
      sessionId: 'sess_xyz',
      organizationId: 'org_123',
      url: 'https://github.com/other/repo',
    });

    expect(result).toEqual({ allowed: false, reason: 'not_allowed' });
  });
});
