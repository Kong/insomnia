import {
  type CurrentPlan,
  getAccountUsedSeats,
  getEnterpriseLicenseUsage,
  getOwnEnterprises,
  getResourceUsage,
  getTrialEligibility,
} from 'insomnia-api';
import { services } from 'insomnia-data';

import { useServerQuery } from '~/ui/hooks/use-query';
import { useRootLoaderData } from '~/ui/hooks/use-root-loader-data';

export const resourceUsageKeys = {
  all: (accountId: string) => ['resource-usage', accountId] as const,
};

async function getCurrentEnterprise(sessionId: string) {
  const enterprises = await getOwnEnterprises({ sessionId });
  if (!Array.isArray(enterprises)) {
    return null;
  }
  return enterprises.find(ent => ent.role === 'owner') ?? enterprises[0];
}

function getLicenseUsage(sessionId: string, enterpriseId?: string | null) {
  return enterpriseId ? getEnterpriseLicenseUsage({ sessionId, enterpriseId }) : getAccountUsedSeats({ sessionId });
}

async function fetchResourceUsage() {
  const { id: sessionId, accountId } = await services.userSession.get();

  if (!sessionId) {
    return {
      resourceUsage: null,
      licenseUsage: null,
      isEligible: false,
    };
  }

  const currentPlan = JSON.parse(localStorage.getItem(`${accountId}:currentPlan`) || '{}') as CurrentPlan;
  const enterpriseId = currentPlan?.type === 'enterprise' ? (await getCurrentEnterprise(sessionId))?.id : null;
  const [resourceUsage, licenseUsage, trialEligibility] = await Promise.allSettled([
    getResourceUsage({ sessionId }),
    getLicenseUsage(sessionId, enterpriseId),
    getTrialEligibility({ sessionId }),
  ]);

  return {
    resourceUsage: resourceUsage.status === 'fulfilled' ? resourceUsage.value : null,
    licenseUsage: licenseUsage.status === 'fulfilled' ? licenseUsage.value : null,
    isEligible:
      trialEligibility.status === 'fulfilled' && 'isEligible' in trialEligibility.value
        ? trialEligibility.value?.isEligible
        : false,
  };
}

export const useResourceUsage = ({ enabled }: { enabled: boolean }) => {
  const { userSession } = useRootLoaderData()!;
  return useServerQuery({
    queryKey: resourceUsageKeys.all(userSession.accountId),
    queryFn: fetchResourceUsage,
    // staleTime 0: refetch every time the consumer is enabled again (e.g. each time the plan popover opens).
    staleTime: 0,
    enabled,
  });
};
