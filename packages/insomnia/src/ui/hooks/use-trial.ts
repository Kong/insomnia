import { getCurrentPlan, getTrialEligibility, startTrial } from 'insomnia-api';
import { services } from 'insomnia-data';
import { useParams } from 'react-router';

import { organizationServerKeys } from '~/ui/hooks/data/organization-server-keys';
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

/**
 * Starts a trial. The server sends no event for it, so this refreshes what it changes: the trial
 * eligibility, the resource usage, the account data (current plan and organizations) and the
 * current organization's features. Other organizations need nothing: the ones the user left were
 * marked stale on leaving, and the rest have no cache yet.
 *
 * Deliberately not refreshed: the main-process features cache and the hide-secret-values query
 * that reads it. The enforcement follows when that cache expires, consistently for the editors and
 * the send path.
 */
export const useStartTrial = () => {
  const { userSession } = useRootLoaderData()!;
  const accountId = userSession.accountId;
  const { organizationId } = useParams() as { organizationId?: string };
  const invalidateKeys = [
    trialKeys.eligibility(accountId),
    resourceUsageKeys.all(accountId),
    accountServerDataKey(accountId),
    ...(organizationId ? [organizationServerKeys.features(organizationId)] : []),
  ];

  return useMutationWithAutoInvalidation({
    client: 'server',
    mutationFn: startTrialAndSyncPlan,
    invalidates: result => (result.success ? invalidateKeys : []),
  });
};
