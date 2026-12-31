/**
 * @vitest-environment jsdom
 */
import { QueryClient } from '@tanstack/react-query';
import React, { act } from 'react';
import { createRoot } from 'react-dom/client';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { resourceUsageKeys, useResourceUsage } from './use-resource-usage';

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

const mocks = vi.hoisted(() => ({
  queryClient: undefined as unknown as QueryClient,
  userSession: { get: vi.fn() },
  getOwnEnterprises: vi.fn(),
  getEnterpriseLicenseUsage: vi.fn(),
  getAccountUsedSeats: vi.fn(),
  getResourceUsage: vi.fn(),
  getTrialEligibility: vi.fn(),
}));

vi.mock('insomnia-data', async importOriginal => ({
  ...(await importOriginal<Record<string, unknown>>()),
  services: { userSession: mocks.userSession },
}));

vi.mock('insomnia-api', () => ({
  getOwnEnterprises: mocks.getOwnEnterprises,
  getEnterpriseLicenseUsage: mocks.getEnterpriseLicenseUsage,
  getAccountUsedSeats: mocks.getAccountUsedSeats,
  getResourceUsage: mocks.getResourceUsage,
  getTrialEligibility: mocks.getTrialEligibility,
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

const session = { id: 'sess_1', accountId: 'acct_1' };
const resourceUsage = { collections: 3 };
const seats = { used: 2 };
const enterpriseSeats = { used: 10 };

const setPlan = (type: string) => localStorage.setItem('acct_1:currentPlan', JSON.stringify({ type }));

const settle = async (result: { current: { isPending: boolean } }) => {
  await vi.waitFor(async () => {
    await act(async () => {});
    expect(result.current.isPending).toBe(false);
  });
};

describe('use-resource-usage', () => {
  beforeEach(() => {
    vi.resetAllMocks();
    localStorage.clear();
    mocks.queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    mocks.userSession.get.mockResolvedValue(session);
    mocks.getResourceUsage.mockResolvedValue(resourceUsage);
    mocks.getAccountUsedSeats.mockResolvedValue(seats);
    mocks.getEnterpriseLicenseUsage.mockResolvedValue(enterpriseSeats);
    mocks.getTrialEligibility.mockResolvedValue({ isEligible: true });
  });

  describe('resourceUsageKeys', () => {
    it('scopes the key by account id', () => {
      expect(resourceUsageKeys.all('acct_1')).toEqual(['resource-usage', 'acct_1']);
      expect(resourceUsageKeys.all('acct_2')).not.toEqual(resourceUsageKeys.all('acct_1'));
    });
  });

  describe('useResourceUsage', () => {
    it('returns usage, account seat usage and eligibility for a non-enterprise plan', async () => {
      setPlan('team');
      const { result } = renderHook(() => useResourceUsage({ enabled: true }));
      await settle(result);

      expect(result.current.data).toEqual({ resourceUsage, licenseUsage: seats, isEligible: true });
      expect(mocks.getOwnEnterprises).not.toHaveBeenCalled();
      expect(mocks.getEnterpriseLicenseUsage).not.toHaveBeenCalled();
      expect(mocks.getAccountUsedSeats).toHaveBeenCalledWith({ sessionId: 'sess_1' });
      expect(mocks.getResourceUsage).toHaveBeenCalledWith({ sessionId: 'sess_1' });
      expect(mocks.getTrialEligibility).toHaveBeenCalledWith({ sessionId: 'sess_1' });
    });

    it('uses account seat usage when no plan is cached', async () => {
      const { result } = renderHook(() => useResourceUsage({ enabled: true }));
      await settle(result);

      expect(result.current.data?.licenseUsage).toEqual(seats);
      expect(mocks.getOwnEnterprises).not.toHaveBeenCalled();
    });

    it('stores the result under the account-scoped query key', async () => {
      const { result } = renderHook(() => useResourceUsage({ enabled: true }));
      await settle(result);

      expect(mocks.queryClient.getQueryData(resourceUsageKeys.all('acct_1'))).toEqual(result.current.data);
    });

    it('returns empty usage and is not eligible without a session', async () => {
      mocks.userSession.get.mockResolvedValue({ id: '', accountId: '' });
      const { result } = renderHook(() => useResourceUsage({ enabled: true }));
      await settle(result);

      expect(result.current.data).toEqual({ resourceUsage: null, licenseUsage: null, isEligible: false });
      expect(mocks.getResourceUsage).not.toHaveBeenCalled();
      expect(mocks.getAccountUsedSeats).not.toHaveBeenCalled();
      expect(mocks.getTrialEligibility).not.toHaveBeenCalled();
    });

    it('does not fetch while disabled', async () => {
      const { result } = renderHook(() => useResourceUsage({ enabled: false }));
      await act(async () => {});

      expect(result.current.data).toBeUndefined();
      expect(mocks.userSession.get).not.toHaveBeenCalled();
    });

    describe('enterprise plan', () => {
      beforeEach(() => setPlan('enterprise'));

      it('uses license usage of the enterprise the user owns', async () => {
        mocks.getOwnEnterprises.mockResolvedValue([
          { id: 'ent_member', role: 'member' },
          { id: 'ent_owner', role: 'owner' },
        ]);
        const { result } = renderHook(() => useResourceUsage({ enabled: true }));
        await settle(result);

        expect(mocks.getOwnEnterprises).toHaveBeenCalledWith({ sessionId: 'sess_1' });
        expect(mocks.getEnterpriseLicenseUsage).toHaveBeenCalledWith({ sessionId: 'sess_1', enterpriseId: 'ent_owner' });
        expect(mocks.getAccountUsedSeats).not.toHaveBeenCalled();
        expect(result.current.data?.licenseUsage).toEqual(enterpriseSeats);
      });

      it('falls back to the first enterprise when the user owns none', async () => {
        mocks.getOwnEnterprises.mockResolvedValue([
          { id: 'ent_a', role: 'member' },
          { id: 'ent_b', role: 'admin' },
        ]);
        const { result } = renderHook(() => useResourceUsage({ enabled: true }));
        await settle(result);

        expect(mocks.getEnterpriseLicenseUsage).toHaveBeenCalledWith({ sessionId: 'sess_1', enterpriseId: 'ent_a' });
      });

      it('falls back to account seat usage when the user has no enterprise', async () => {
        mocks.getOwnEnterprises.mockResolvedValue([]);
        const { result } = renderHook(() => useResourceUsage({ enabled: true }));
        await settle(result);

        expect(mocks.getEnterpriseLicenseUsage).not.toHaveBeenCalled();
        expect(result.current.data?.licenseUsage).toEqual(seats);
      });

      it('falls back to account seat usage when the enterprise response is not a list', async () => {
        mocks.getOwnEnterprises.mockResolvedValue({ error: 'forbidden' });
        const { result } = renderHook(() => useResourceUsage({ enabled: true }));
        await settle(result);

        expect(mocks.getEnterpriseLicenseUsage).not.toHaveBeenCalled();
        expect(result.current.data?.licenseUsage).toEqual(seats);
      });
    });

    describe('partial failures', () => {
      it('nulls resource usage when only that call fails', async () => {
        mocks.getResourceUsage.mockRejectedValue(new Error('boom'));
        const { result } = renderHook(() => useResourceUsage({ enabled: true }));
        await settle(result);

        expect(result.current.data).toEqual({ resourceUsage: null, licenseUsage: seats, isEligible: true });
      });

      it('nulls license usage when only that call fails', async () => {
        mocks.getAccountUsedSeats.mockRejectedValue(new Error('boom'));
        const { result } = renderHook(() => useResourceUsage({ enabled: true }));
        await settle(result);

        expect(result.current.data).toEqual({ resourceUsage, licenseUsage: null, isEligible: true });
      });

      it('is not eligible when the eligibility call fails', async () => {
        mocks.getTrialEligibility.mockRejectedValue(new Error('boom'));
        const { result } = renderHook(() => useResourceUsage({ enabled: true }));
        await settle(result);

        expect(result.current.data).toEqual({ resourceUsage, licenseUsage: seats, isEligible: false });
      });

      it('is not eligible when the eligibility response has no isEligible flag', async () => {
        mocks.getTrialEligibility.mockResolvedValue({ error: 'nope' });
        const { result } = renderHook(() => useResourceUsage({ enabled: true }));
        await settle(result);

        expect(result.current.data?.isEligible).toBe(false);
      });

      it('reflects an ineligible response', async () => {
        mocks.getTrialEligibility.mockResolvedValue({ isEligible: false });
        const { result } = renderHook(() => useResourceUsage({ enabled: true }));
        await settle(result);

        expect(result.current.data?.isEligible).toBe(false);
      });
    });
  });
});
