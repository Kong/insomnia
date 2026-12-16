import { describe, expect, it } from 'vitest';

import { getMetaSortKeyAfter, getMetaSortKeyBefore, META_SORT_KEY_GAP, slugify } from './misc';

describe('slugify', () => {
  it('lowercases and joins words with hyphens', () => {
    expect(slugify('Cams Project!')).toBe('cams-project');
  });

  it('strips accents', () => {
    expect(slugify('Café México')).toBe('cafe-mexico');
  });

  it('collapses runs of non-alphanumeric characters', () => {
    expect(slugify('  --Weird__Name--  ')).toBe('weird-name');
  });

  it('returns an empty string when nothing usable remains', () => {
    expect(slugify('🚀🚀🚀')).toBe('');
  });

  it('truncates to maxLength without leaving a trailing hyphen', () => {
    const longName = 'a-very-long-project-name-that-goes-on-and-on-and-on';
    const slug = slugify(longName, 20);

    expect(slug.length).toBeLessThanOrEqual(20);
    expect(slug.endsWith('-')).toBe(false);
  });
});

describe('getMetaSortKeyAfter', () => {
  it('returns the midpoint between the key and its next neighbour', () => {
    expect(getMetaSortKeyAfter(10, 20)).toBe(15);
  });

  it('leaves one gap past the key when there is no next neighbour', () => {
    expect(getMetaSortKeyAfter(10)).toBe(10 + META_SORT_KEY_GAP);
  });
});

describe('getMetaSortKeyBefore', () => {
  it('leaves one gap ahead of the key', () => {
    expect(getMetaSortKeyBefore(10)).toBe(10 - META_SORT_KEY_GAP);
  });
});
