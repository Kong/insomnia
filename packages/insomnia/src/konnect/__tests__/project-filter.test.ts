import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { getProjectFilter, matchesProjectFilter, setProjectFilter } from '../project-filter';

describe('matchesProjectFilter', () => {
  it('matches everything when the filter is empty or blank', () => {
    expect(matchesProjectFilter('Any CP')).toBe(true);
    expect(matchesProjectFilter('Any CP', '')).toBe(true);
    expect(matchesProjectFilter('Any CP', ' , ,')).toBe(true);
  });

  it('matches case-insensitive substrings in both the name and the filter terms', () => {
    expect(matchesProjectFilter('Staging Gateway', 'staging')).toBe(true);
    expect(matchesProjectFilter('Staging Gateway', 'STAGING')).toBe(true);
    expect(matchesProjectFilter('staging gateway', 'Staging')).toBe(true);
    expect(matchesProjectFilter('Staging Gateway', 'prod')).toBe(false);
  });

  it('matches when any comma-separated term matches', () => {
    expect(matchesProjectFilter('Prod EU', 'staging, PROD')).toBe(true);
    expect(matchesProjectFilter('Dev', 'staging, prod')).toBe(false);
  });
});

describe('getProjectFilter / setProjectFilter', () => {
  const originalEnv = process.env.INSOMNIA_ENV;

  beforeEach(() => {
    const store = new Map<string, string>();
    vi.stubGlobal('localStorage', {
      getItem: (key: string) => store.get(key) ?? null,
      setItem: (key: string, value: string) => store.set(key, value),
      removeItem: (key: string) => store.delete(key),
    });
  });

  afterEach(() => {
    vi.unstubAllGlobals();
    if (originalEnv === undefined) {
      delete process.env.INSOMNIA_ENV;
    } else {
      process.env.INSOMNIA_ENV = originalEnv;
    }
  });

  it('stores the trimmed filter and removes the key when blank', () => {
    process.env.INSOMNIA_ENV = 'development';
    setProjectFilter('  staging, prod  ');
    expect(getProjectFilter()).toBe('staging, prod');

    setProjectFilter('   ');
    expect(getProjectFilter()).toBe('');
  });

  it('ignores a stored filter outside development', () => {
    process.env.INSOMNIA_ENV = 'production';
    setProjectFilter('staging');
    expect(getProjectFilter()).toBe('');
  });
});
