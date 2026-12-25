import type { StorageRules } from 'insomnia-api';
import { models } from 'insomnia-data';
import { useParams } from 'react-router';

import { Banner } from '~/basic-components/banner';
import { Button } from '~/basic-components/button';
import { LearnMoreLink } from '~/basic-components/link';
import { getAppWebsiteBaseURL } from '~/common/constants';
import { docsPricingLearnMoreLink } from '~/common/documentation';
import type { ProjectType } from '~/ui/components/project/utils';
import { useIsLightTheme } from '~/ui/hooks/theme';
import { useOrganizations } from '~/ui/hooks/use-account-server-data';

interface Props {
  isGitSyncEnabled: boolean;
  storageType?: ProjectType;
  storageRules: StorageRules;
}
export const ProjectTypeWarning = ({ isGitSyncEnabled, storageType, storageRules }: Props) => {
  const isLightTheme = useIsLightTheme();
  const organizations = useOrganizations();
  const { organizationId } = useParams() as { organizationId: string };
  // The Scratch Pad only allows local projects because it has no account, not because of an owner's rule
  const showStorageRestrictionMessage =
    !models.organization.isScratchpadOrganizationId(organizationId) &&
    (!storageRules.enableCloudSync || !storageRules.enableLocalVault || !storageRules.enableGitSync);
  const organization = organizations.find(o => o.id === organizationId);
  // TODO: extract to a hook later
  const isUserOwner = Boolean(organization?.is_owner);
  return (
    <>
      {storageType === 'git' &&
        !isGitSyncEnabled &&
        (isUserOwner ? (
          <Banner
            type="info"
            title="Git Sync limited to organizations of 3 or fewer users"
            aria-label="Git Sync Feature Disabled Banner"
            className={`${isLightTheme ? 'bg-[#EEEBFF]' : 'bg-[#292535]'}`}
            message={
              <div>
                Git Sync is included on your plan for up to 3 users. Since your team is larger, you’ll need to upgrade
                your plan to use it. <LearnMoreLink href={docsPricingLearnMoreLink} />
              </div>
            }
            footer={
              <Button
                onPress={() => {
                  window.main.openInBrowser(`${getAppWebsiteBaseURL()}/app/pricing?source=app_create_git_project`);
                }}
              >
                Upgrade
              </Button>
            }
          />
        ) : (
          <Banner
            type="info"
            aria-label="Git Sync Feature Disabled Banner"
            title="Git Sync limited to organizations of 3 or fewer users"
            className={`${isLightTheme ? 'bg-[#EEEBFF]' : 'bg-[#292535]'}`}
            message={
              <div>
                Git Sync is included on your plan for up to 3 users. Because your team is larger, your admin will need
                to upgrade the plan for you to access it.
              </div>
            }
            footer={<LearnMoreLink href={docsPricingLearnMoreLink} />}
          />
        ))}
      {showStorageRestrictionMessage && (
        <Banner
          type="warning"
          aria-label="Project Storage Restriction Banner"
          message={
            <span>
              The organization owner mandates that projects must be created and stored using{' '}
              {models.project.getProjectStorageTypeLabel(storageRules)}.
            </span>
          }
        />
      )}
    </>
  );
};
