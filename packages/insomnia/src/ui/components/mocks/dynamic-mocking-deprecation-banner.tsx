import { Link } from 'react-aria-components';

import { Banner } from '~/basic-components/banner';

export const DynamicMockingDeprecationBanner = ({ className }: { className?: string }) => (
  <Banner
    type="warning"
    aria-label="Dynamic Mocking deprecation notice"
    className={className}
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
