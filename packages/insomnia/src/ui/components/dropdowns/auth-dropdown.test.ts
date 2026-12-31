/**
 * @vitest-environment jsdom
 */
import { describe, expect, it } from 'vitest';

import { DEFAULT_AUTH_TYPES, getAuthTypePickerItems } from './auth-dropdown';

describe('getAuthTypePickerItems', () => {
  it('does not offer NTLM for selection', () => {
    const items = getAuthTypePickerItems(['basic', 'ntlm'], 'basic');
    expect(items.map(item => item.id)).toEqual(['basic']);
  });

  it('keeps showing NTLM when a request already uses it', () => {
    const items = getAuthTypePickerItems(['basic', 'ntlm'], 'ntlm');
    expect(items.map(item => item.id)).toEqual(['basic', 'ntlm']);
    expect(items.find(item => item.id === 'ntlm')?.name).toBe('NTLM');
  });

  it('does not show NTLM in editors that do not support it', () => {
    const items = getAuthTypePickerItems(['basic', 'bearer'], 'ntlm');
    expect(items.map(item => item.id)).toEqual(['basic', 'bearer']);
  });

  it('keeps NTLM displayable for existing requests while hiding it for new ones', () => {
    const newRequestItems = getAuthTypePickerItems(DEFAULT_AUTH_TYPES, 'basic');
    expect(newRequestItems.some(item => item.id === 'ntlm')).toBe(false);

    const existingNtlmItems = getAuthTypePickerItems(DEFAULT_AUTH_TYPES, 'ntlm');
    expect(existingNtlmItems.find(item => item.id === 'ntlm')?.name).toBe('NTLM');
  });
});
