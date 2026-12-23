/**
 * @vitest-environment jsdom
 */
import { models } from 'insomnia-data';
import React, { act } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { NTLM_WARNING_DISMISSED_KEY, useShowNtlmWarning } from './use-show-ntlm-warning';

(globalThis as Record<string, unknown>).IS_REACT_ACT_ENVIRONMENT = true;

const mocks = vi.hoisted(() => ({
  hasNtlmAuth: vi.fn(),
  trackAnalyticsEvent: vi.fn(),
  unsubscribe: vi.fn(),
  on: vi.fn(),
}));

vi.mock('insomnia-data', async importOriginal => ({
  ...(await importOriginal<Record<string, unknown>>()),
  services: { helpers: { hasNtlmAuth: mocks.hasNtlmAuth } },
}));

vi.mock('~/ui/analytics', () => ({
  AnalyticsEvent: {
    ntlmWarningShown: 'ntlmWarningShown',
    ntlmWarningDismissed: 'ntlmWarningDismissed',
  },
}));

const renderHook = () => {
  const result = { current: undefined as unknown as ReturnType<typeof useShowNtlmWarning> };
  const Harness = () => {
    result.current = useShowNtlmWarning();
    return null;
  };
  const root = createRoot(document.createElement('div'));
  act(() => {
    root.render(<Harness />);
  });
  return { result, unmount: () => act(() => root.unmount()) };
};

const flush = async () => {
  await act(async () => {
    await Promise.resolve();
    await Promise.resolve();
  });
};

describe('useShowNtlmWarning', () => {
  beforeEach(() => {
    vi.useFakeTimers();
    vi.resetAllMocks();
    localStorage.clear();
    mocks.on.mockImplementation(() => mocks.unsubscribe);
    (window as unknown as { main: unknown }).main = {
      on: mocks.on,
      trackAnalyticsEvent: mocks.trackAnalyticsEvent,
    };
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it('does not scan or listen when the warning was previously dismissed', async () => {
    localStorage.setItem(NTLM_WARNING_DISMISSED_KEY, 'true');

    const { result, unmount } = renderHook();
    await flush();

    expect(result.current.showNtlmWarning).toBe(false);
    expect(mocks.hasNtlmAuth).not.toHaveBeenCalled();
    expect(mocks.on).not.toHaveBeenCalled();
    unmount();
  });

  it('scans on mount and shows the warning when NTLM exists', async () => {
    mocks.hasNtlmAuth.mockResolvedValue(true);
    const { result, unmount } = renderHook();
    await flush();

    expect(mocks.hasNtlmAuth).toHaveBeenCalledTimes(1);
    expect(result.current.showNtlmWarning).toBe(true);
    expect(mocks.trackAnalyticsEvent).toHaveBeenCalledWith({ event: 'ntlmWarningShown' });
    unmount();
  });

  it('dismisses, persists, unsubscribes and ignores pending refresh timers', async () => {
    mocks.hasNtlmAuth.mockResolvedValue(true);
    const { result, unmount } = renderHook();
    await flush();

    act(() => {
      result.current.dismissNtlmWarning();
    });
    await flush();

    expect(result.current.showNtlmWarning).toBe(false);
    expect(localStorage.getItem(NTLM_WARNING_DISMISSED_KEY)).toBe('true');
    expect(mocks.trackAnalyticsEvent).toHaveBeenCalledWith({ event: 'ntlmWarningDismissed' });
    expect(mocks.unsubscribe).toHaveBeenCalled();
    expect(vi.getTimerCount()).toBe(0);
    unmount();
  });

  it('debounces a hidden-state change so newly imported NTLM appears promptly', async () => {
    mocks.hasNtlmAuth.mockResolvedValueOnce(false).mockResolvedValueOnce(true);
    const { result, unmount } = renderHook();
    await flush();

    const onDbChanges = mocks.on.mock.calls[0][1] as (event: string, changes: unknown[]) => void;
    act(() => {
      onDbChanges('db.changes', [
        ['insert', { type: models.request.type, authentication: { type: 'ntlm' } }, []],
      ]);
    });
    await act(async () => {
      await vi.advanceTimersByTimeAsync(99);
    });
    expect(mocks.hasNtlmAuth).toHaveBeenCalledTimes(1);
    await act(async () => {
      await vi.advanceTimersByTimeAsync(1);
    });
    await flush();

    expect(mocks.hasNtlmAuth).toHaveBeenCalledTimes(2);
    expect(result.current.showNtlmWarning).toBe(true);
    unmount();
  });

  it('throttles visible-state changes to the 30-minute window', async () => {
    mocks.hasNtlmAuth.mockResolvedValue(true);
    const { result, unmount } = renderHook();
    await flush();

    const onDbChanges = mocks.on.mock.calls[0][1] as (event: string, changes: unknown[]) => void;
    act(() => {
      onDbChanges('db.changes', [
        ['update', { type: models.request.type, authentication: {} }, [{ authentication: {} }]],
      ]);
    });
    await act(async () => {
      await vi.advanceTimersByTimeAsync(10 * 60 * 1000);
    });
    expect(mocks.hasNtlmAuth).toHaveBeenCalledTimes(1);
    await act(async () => {
      await vi.advanceTimersByTimeAsync(20 * 60 * 1000);
    });
    await flush();

    expect(mocks.hasNtlmAuth).toHaveBeenCalledTimes(2);
    expect(result.current.showNtlmWarning).toBe(true);
    unmount();
  });
});
