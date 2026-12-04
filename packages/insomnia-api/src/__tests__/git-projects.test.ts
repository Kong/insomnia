import { describe, expect, it } from 'vitest';

import { toGitProjectDiscoverability } from '../git-projects';

describe('toGitProjectDiscoverability', () => {
  it.each(['disabled', 'creator_choice', 'all_new'])('keeps %s', value => {
    expect(toGitProjectDiscoverability(value)).toBe(value);
  });

  it.each(['all', '', undefined, null, 1])('treats unknown value %j as disabled', value => {
    expect(toGitProjectDiscoverability(value)).toBe('disabled');
  });
});
