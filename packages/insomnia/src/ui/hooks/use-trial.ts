import { getCurrentPlan, getTrialEligibility, startTrial } from 'insomnia-api';
import { services } from 'insomnia-data';

import { accountServerDataKey } from '~/ui/hooks/use-account-server-data';
import { useMutationWithAutoInvalidation } from '~/ui/hooks/use-mutations';
import { useServerQuery } from '~/ui/hooks/use-query';
import { useRootLoaderData } from '~/ui/hooks/use-root-loader-data';

import { resourceUsageKeys } from './use-resource-usage';

export const trialKeys = {
  eligibility: (accountId: string) => ['trial-eligibility', accountId] as const,
};

async function fetchTrialEligibility() {
  const { id: sessionId } = await services.userSession.get();

  if (!sessionId) {
    return { isEligible: false };
  }

  try {
    const check = await getTrialEligibility({ sessionId });
    return { isEligible: check.isEligible };
  } catch {
    return { isEligible: false };
  }
}

export const useTrialEligibility = ({ enabled }: { enabled: boolean }) => {
  const { userSession } = useRootLoaderData()!;
  return useServerQuery({
    queryKey: trialKeys.eligibility(userSession.accountId),
    queryFn: fetchTrialEligibility,
    enabled,
  });
};

async function syncCurrentPlan(sessionId: string, accountId: string) {
  const [currentPlanResult] = await Promise.allSettled([getCurrentPlan({ sessionId })]);
  if (currentPlanResult.status === 'fulfilled' && currentPlanResult.value) {
    localStorage.setItem(`${accountId}:currentPlan`, JSON.stringify(currentPlanResult.value));
  } else {
    console.log('[current-plan] Failed to load current-plan', currentPlanResult.status);
  }
}

async function startTrialAndSyncPlan() {
  const { id: sessionId, accountId } = await services.userSession.get();

  if (!sessionId || !accountId) {
    return { success: false };
  }

  try {
    const result = await startTrial({ sessionId });
    if (result.success) {
      await syncCurrentPlan(sessionId, accountId);
    }
    return result;
  } catch {
    return { success: false };
  }
}

export const useStartTrial = () => {
  const { userSession } = useRootLoaderData()!;
  const accountId = userSession.accountId;
  const invalidateKeys = [
    // Invalidate trial eligibility, resource usage, and account server data after starting a trial
    trialKeys.eligibility(accountId),
    resourceUsageKeys.all(accountId),
    accountServerDataKey(accountId),
  ];

  return useMutationWithAutoInvalidation({
    client: 'server',
    mutationFn: startTrialAndSyncPlan,
    invalidates: result => (result.success ? invalidateKeys : []),
  });
};
