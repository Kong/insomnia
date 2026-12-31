import { describe, expect, it } from 'vitest';

import { assertSession } from '../session';

describe('assertSession', () => {
  it('reports not logged in before attempting to decrypt keys', async () => {
    await expect(assertSession()).rejects.toThrow('Not logged in');
  });
});
