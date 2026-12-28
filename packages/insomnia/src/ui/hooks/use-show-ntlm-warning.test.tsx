/**
 * @vitest-environment jsdom
 */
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
    result.current = useShowNtlmWarning(['org_test']);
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
    expect(vi.getTimerCount()).toBe(0);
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
    expect(vi.getTimerCount()).toBe(0);
    unmount();
  });

  it('refreshes every 30 minutes without listening to db changes', async () => {
    mocks.hasNtlmAuth.mockResolvedValueOnce(false).mockResolvedValueOnce(true);
    const { result, unmount } = renderHook();
    await flush();

    expect(mocks.on).not.toHaveBeenCalled();
    await act(async () => {
      await vi.advanceTimersByTimeAsync(30 * 60 * 1000 - 1);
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
});
