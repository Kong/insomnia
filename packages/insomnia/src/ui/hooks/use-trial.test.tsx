/**
 * @vitest-environment jsdom
 */
import { QueryClient } from '@tanstack/react-query';
import React, { act } from 'react';
import { createRoot } from 'react-dom/client';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { organizationServerKeys } from '~/ui/hooks/data/organization-server-keys';
import { accountServerDataKey } from '~/ui/hooks/use-account-server-data';

import { resourceUsageKeys } from './use-resource-usage';
import { trialKeys, useStartTrial, useTrialEligibility } from './use-trial';

(globalThis as Record<string, unknown>).IS_REACT_ACT_ENVIRONMENT = true;

const renderHook = <T,>(useHook: () => T) => {
  const result = { current: undefined as unknown as T };
  const Harness = () => {
    result.current = useHook();
    return null;
  };
  act(() => {
    createRoot(document.createElement('div')).render(<Harness />);
  });
  return { result };
};

const run = async <T,>(fn: () => Promise<T>) => {
  let value!: T;
  await act(async () => {
    value = await fn();
  });
  return value;
};

const mocks = vi.hoisted(() => ({
  queryClient: undefined as unknown as QueryClient,
  userSession: { get: vi.fn() },
  getTrialEligibility: vi.fn(),
  startTrial: vi.fn(),
  getCurrentPlan: vi.fn(),
  params: {} as { organizationId?: string },
}));

vi.mock('react-router', async importOriginal => ({
  ...(await importOriginal<Record<string, unknown>>()),
  useParams: () => mocks.params,
}));

vi.mock('insomnia-data', async importOriginal => ({
  ...(await importOriginal<Record<string, unknown>>()),
  services: { userSession: mocks.userSession },
}));

vi.mock('insomnia-api', () => ({
  getTrialEligibility: mocks.getTrialEligibility,
  startTrial: mocks.startTrial,
  getCurrentPlan: mocks.getCurrentPlan,
}));

vi.mock('~/ui/context/app/server-data-context', () => ({
  useServerDataQueryClient: () => mocks.queryClient,
}));

vi.mock('~/ui/context/app/insomnia-app-data-context', () => ({
  useDBQueryClient: () => mocks.queryClient,
}));

vi.mock('~/ui/hooks/use-root-loader-data', () => ({
  useRootLoaderData: () => ({ userSession: { id: 'sess_1', accountId: 'acct_1' } }),
}));

describe('use-trial', () => {
  beforeEach(() => {
    vi.resetAllMocks();
    localStorage.clear();
    mocks.params = {};
    mocks.queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  });

  describe('useTrialEligibility', () => {
    const settle = async (result: { current: { isPending: boolean } }) => {
      await vi.waitFor(async () => {
        await act(async () => {});
        expect(result.current.isPending).toBe(false);
      });
    };

    it('returns the API eligibility', async () => {
      mocks.userSession.get.mockResolvedValue({ id: 'sess_1', accountId: 'acct_1' });
      mocks.getTrialEligibility.mockResolvedValue({ isEligible: true });
      const { result } = renderHook(() => useTrialEligibility({ enabled: true }));
      await settle(result);
      expect(result.current.data).toEqual({ isEligible: true });
    });

    it('is not eligible without a session', async () => {
      mocks.userSession.get.mockResolvedValue({ id: '', accountId: '' });
      const { result } = renderHook(() => useTrialEligibility({ enabled: true }));
      await settle(result);
      expect(result.current.data).toEqual({ isEligible: false });
      expect(mocks.getTrialEligibility).not.toHaveBeenCalled();
    });

    it('is not eligible when the API call fails', async () => {
      mocks.userSession.get.mockResolvedValue({ id: 'sess_1', accountId: 'acct_1' });
      mocks.getTrialEligibility.mockRejectedValue(new Error('boom'));
      const { result } = renderHook(() => useTrialEligibility({ enabled: true }));
      await settle(result);
      expect(result.current.data).toEqual({ isEligible: false });
    });

    it('does not fetch while disabled', async () => {
      const { result } = renderHook(() => useTrialEligibility({ enabled: false }));
      await act(async () => {});
      expect(result.current.data).toBeUndefined();
      expect(mocks.userSession.get).not.toHaveBeenCalled();
    });
  });

  describe('useStartTrial', () => {
    it('syncs the current plan and invalidates eligibility and usage on success', async () => {
      const plan = { type: 'enterprise', isTrialing: true };
      mocks.userSession.get.mockResolvedValue({ id: 'sess_1', accountId: 'acct_1' });
      mocks.startTrial.mockResolvedValue({ success: true });
      mocks.getCurrentPlan.mockResolvedValue(plan);
      const invalidate = vi.spyOn(mocks.queryClient, 'invalidateQueries');
      const { result } = renderHook(() => useStartTrial());

      const data = await run(() => result.current.mutateAsync());

      expect(data).toEqual({ success: true });
      expect(localStorage.getItem('acct_1:currentPlan')).toBe(JSON.stringify(plan));
      expect(invalidate).toHaveBeenCalledWith({ queryKey: trialKeys.eligibility('acct_1') });
      expect(invalidate).toHaveBeenCalledWith({ queryKey: resourceUsageKeys.all('acct_1') });
    });

    it('refetches an active eligibility query after a successful start', async () => {
      mocks.userSession.get.mockResolvedValue({ id: 'sess_1', accountId: 'acct_1' });
      mocks.getTrialEligibility.mockResolvedValueOnce({ isEligible: true }).mockResolvedValue({ isEligible: false });
      mocks.startTrial.mockResolvedValue({ success: true });
      mocks.getCurrentPlan.mockResolvedValue({ type: 'enterprise', isTrialing: true });
      const { result } = renderHook(() => ({
        eligibility: useTrialEligibility({ enabled: true }),
        start: useStartTrial(),
      }));
      await vi.waitFor(async () => {
        await act(async () => {});
        expect(result.current.eligibility.data).toEqual({ isEligible: true });
      });

      await run(() => result.current.start.mutateAsync());

      await vi.waitFor(async () => {
        await act(async () => {});
        expect(result.current.eligibility.data).toEqual({ isEligible: false });
      });
      expect(mocks.getTrialEligibility).toHaveBeenCalledTimes(2);
    });

    it('marks cached eligibility, usage and account data stale only when the trial starts', async () => {
      const keys = [
        trialKeys.eligibility('acct_1'),
        resourceUsageKeys.all('acct_1'),
        accountServerDataKey('acct_1'),
      ];
      const seed = () => keys.forEach(queryKey => mocks.queryClient.setQueryData(queryKey, { seeded: true }));
      const isInvalidated = () => keys.map(queryKey => mocks.queryClient.getQueryState(queryKey)?.isInvalidated);
      mocks.userSession.get.mockResolvedValue({ id: 'sess_1', accountId: 'acct_1' });
      mocks.getCurrentPlan.mockResolvedValue({ type: 'enterprise', isTrialing: true });
      const { result } = renderHook(() => useStartTrial());

      seed();
      mocks.startTrial.mockResolvedValue({ success: false });
      await run(() => result.current.mutateAsync());
      expect(isInvalidated()).toEqual([false, false, false]);

      mocks.startTrial.mockResolvedValue({ success: true });
      await run(() => result.current.mutateAsync());
      expect(isInvalidated()).toEqual([true, true, true]);
    });

    it('marks the current organization features stale, and no other organization', async () => {
      mocks.params = { organizationId: 'org_a' };
      mocks.userSession.get.mockResolvedValue({ id: 'sess_1', accountId: 'acct_1' });
      mocks.startTrial.mockResolvedValue({ success: true });
      mocks.getCurrentPlan.mockResolvedValue({ type: 'enterprise', isTrialing: true });
      mocks.queryClient.setQueryData(organizationServerKeys.features('org_a'), { seeded: true });
      mocks.queryClient.setQueryData(organizationServerKeys.features('org_b'), { seeded: true });
      mocks.queryClient.setQueryData(organizationServerKeys.hideSecretValues('org_a'), false);
      const { result } = renderHook(() => useStartTrial());

      await run(() => result.current.mutateAsync());

      const isInvalidated = (queryKey: readonly unknown[]) => mocks.queryClient.getQueryState(queryKey)?.isInvalidated;
      expect(isInvalidated(organizationServerKeys.features('org_a'))).toBe(true);
      // Left organizations were marked on leaving; hide-secret follows the main-process cache.
      expect(isInvalidated(organizationServerKeys.features('org_b'))).toBe(false);
      expect(isInvalidated(organizationServerKeys.hideSecretValues('org_a'))).toBe(false);
    });

    it('invalidates no organization features outside an organization', async () => {
      mocks.userSession.get.mockResolvedValue({ id: 'sess_1', accountId: 'acct_1' });
      mocks.startTrial.mockResolvedValue({ success: true });
      mocks.getCurrentPlan.mockResolvedValue({ type: 'enterprise', isTrialing: true });
      const invalidate = vi.spyOn(mocks.queryClient, 'invalidateQueries');
      const { result } = renderHook(() => useStartTrial());

      await run(() => result.current.mutateAsync());

      const invalidatedKeys = invalidate.mock.calls.map(([filters]) => filters?.queryKey);
      expect(invalidatedKeys).toEqual([
        trialKeys.eligibility('acct_1'),
        resourceUsageKeys.all('acct_1'),
        accountServerDataKey('acct_1'),
      ]);
    });

    it('resolves success: false without a session', async () => {
      mocks.userSession.get.mockResolvedValue({ id: '', accountId: '' });
      const invalidate = vi.spyOn(mocks.queryClient, 'invalidateQueries');
      const { result } = renderHook(() => useStartTrial());

      expect(await run(() => result.current.mutateAsync())).toEqual({ success: false });
      expect(mocks.startTrial).not.toHaveBeenCalled();
      expect(invalidate).not.toHaveBeenCalled();
    });

    it('resolves success: false when the API call throws', async () => {
      mocks.userSession.get.mockResolvedValue({ id: 'sess_1', accountId: 'acct_1' });
      mocks.startTrial.mockRejectedValue(new Error('boom'));
      const invalidate = vi.spyOn(mocks.queryClient, 'invalidateQueries');
      const { result } = renderHook(() => useStartTrial());

      expect(await run(() => result.current.mutateAsync())).toEqual({ success: false });
      expect(invalidate).not.toHaveBeenCalled();
    });
  });
});
