import type { FeatureList, Organization, PersonalPlanType } from 'insomnia-api';

export const SCRATCHPAD_ORGANIZATION_ID = 'org_scratchpad';
export const isScratchpadOrganizationId = (organizationId: string) => organizationId === SCRATCHPAD_ORGANIZATION_ID;

export const KONNECT_ORGANIZATION_ID_PREFIX = 'org_konnect_';
export const KONNECT_ORGANIZATION_NAME = 'Kong API Gateway';

// The Konnect organization is local-only, but the database is not partitioned per user, so the
// account id is baked into the id to keep one account's Konnect data out of another's.
export const getKonnectOrganizationId = (accountId: string) => `${KONNECT_ORGANIZATION_ID_PREFIX}${accountId}`;
export const isKonnectOrganizationId = (organizationId: string) =>
  organizationId.startsWith(KONNECT_ORGANIZATION_ID_PREFIX);

/** Organizations that exist only on this machine and must never be used for organization-scoped API calls. */
export const isLocalOrganizationId = (organizationId: string) =>
  isScratchpadOrganizationId(organizationId) || isKonnectOrganizationId(organizationId);

/** True when the organization admin enforces hiding confidential values in Preview/Console. */
export const isHideSecretValuesEnforcedByOrganization = (features: FeatureList | null | undefined) =>
  features?.hideSecretValuesInPreviewAndConsole?.enabled === true;

export const buildKonnectOrganization = (accountId: string): Organization => ({
  id: getKonnectOrganizationId(accountId),
  name: KONNECT_ORGANIZATION_NAME,
  picture: null,
  owner_first_name: null,
  owner_last_name: null,
  owner_email: null,
  total_members: 1,
  total_invites: 0,
  total_admins: 1,
  is_owner: true,
  can_leave: false,
});

export const formatCurrentPlanType = (type: PersonalPlanType) => {
  switch (type) {
    case 'free': {
      return 'Essentials';
    }
    case 'individual': {
      return 'Individual';
    }
    case 'team': {
      return 'Pro';
    }
    case 'enterprise': {
      return 'Enterprise';
    }
    case 'enterprise-member': {
      return 'Enterprise';
    }
    default: {
      return 'Free';
    }
  }
};
