import { Link } from 'react-aria-components';
import { useLocalStorage } from 'react-use';

import { Banner } from '~/basic-components/banner';

export const DYNAMIC_MOCKING_DEPRECATION_DISMISSED_KEY = 'dynamic-mocking-cloud-deprecation-dismissed';

export const DynamicMockingDeprecationBanner = ({ className }: { className?: string }) => {
  const [isDismissed, setIsDismissed] = useLocalStorage<boolean>(DYNAMIC_MOCKING_DEPRECATION_DISMISSED_KEY, false);

  if (isDismissed) {
    return null;
  }

  return (
    <Banner
      type="warning"
      aria-label="Dynamic Mocking deprecation notice"
      className={className}
      onDismiss={() => setIsDismissed(true)}
      message={
        <>
          As of Insomnia 14 in January 2027,{' '}
          <Link href="https://developer.konghq.com/insomnia/dynamic-mocking/" className="underline">
            Dynamic Mocking
          </Link>{' '}
          will not be supported on Cloud Mocks, use{' '}
          <Link href="https://developer.konghq.com/insomnia/self-hosted-mocks/" className="underline">
            Self Hosted Mocks
          </Link>{' '}
          instead.
        </>
      }
    />
  );
};
