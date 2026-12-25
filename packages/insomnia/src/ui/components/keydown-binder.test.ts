// @vitest-environment jsdom
import { keyboardKeys, type PlatformKeyCombinations } from 'insomnia-data/common';
import { describe, expect, it, vi } from 'vitest';

import { matchesKeyBindings } from './keydown-binder';

vi.mock('~/ui/hooks/use-root-loader-data', () => ({ useRootLoaderData: vi.fn() }));

const bindings = (combo: PlatformKeyCombinations['macKeys'][number]): PlatformKeyCombinations => ({
  macKeys: [combo],
  winLinuxKeys: [combo],
});

const keydown = (init: KeyboardEventInit) => new KeyboardEvent('keydown', init);

describe('matchesKeyBindings', () => {
  const shiftLeft = bindings({ shift: true, keyCode: keyboardKeys.leftarrow.keyCode });

  it('matches the bound combination', () => {
    expect(matchesKeyBindings(keydown({ key: 'ArrowLeft', code: 'ArrowLeft', shiftKey: true }), shiftLeft)).toBe(true);
  });

  it('does not match without the modifier or with an extra one', () => {
    expect(matchesKeyBindings(keydown({ key: 'ArrowLeft', code: 'ArrowLeft' }), shiftLeft)).toBe(false);
    expect(
      matchesKeyBindings(keydown({ key: 'ArrowLeft', code: 'ArrowLeft', shiftKey: true, altKey: true }), shiftLeft),
    ).toBe(false);
  });

  it('follows a binding the user changed', () => {
    const altLeft = bindings({ alt: true, keyCode: keyboardKeys.leftarrow.keyCode });
    expect(matchesKeyBindings(keydown({ key: 'ArrowLeft', code: 'ArrowLeft', altKey: true }), altLeft)).toBe(true);
    expect(matchesKeyBindings(keydown({ key: 'ArrowLeft', code: 'ArrowLeft', shiftKey: true }), altLeft)).toBe(false);
  });

  it('matches a function key above F12', () => {
    const f13 = bindings({ keyCode: 124 });
    expect(matchesKeyBindings(keydown({ key: 'F13', code: 'F13' }), f13)).toBe(true);
  });

  it('accepts a React keyboard event', () => {
    const nativeEvent = keydown({ key: 'ArrowLeft', code: 'ArrowLeft', shiftKey: true });
    expect(matchesKeyBindings({ nativeEvent } as unknown as React.KeyboardEvent, shiftLeft)).toBe(true);
  });
});
