import { describe, expect, it } from 'vitest';

import { constructKeyCombinationDisplay } from './hotkeys';

describe('constructKeyCombinationDisplay()', () => {
  it.each([
    ['F1', 112],
    ['F12', 123],
    ['F13', 124],
    ['F14', 125],
    ['F15', 126],
    ['F16', 127],
    ['F17', 128],
    ['F18', 129],
    ['F19', 130],
    ['F20', 131],
    ['F21', 132],
    ['F22', 133],
    ['F23', 134],
    ['F24', 135],
  ])('displays %s', (label, keyCode) => {
    expect(constructKeyCombinationDisplay({ keyCode }, true)).toBe(label);
  });
});
