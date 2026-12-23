import { Button } from 'react-aria-components';

import { NTLM_GLOBAL_WARNING_MESSAGE, NTLM_WARNING_MESSAGE } from '../hooks/use-show-ntlm-warning';
import { WarningBanner } from './warning-banner';

const fullWidthBannerClassName = 'shrink-0 rounded-none border-0 border-b border-solid border-b-(--hl-md)';

export const NtlmRequestWarningBanner = () => (
  <WarningBanner data-testid="ntlm-request-warning" className={fullWidthBannerClassName}>
    {NTLM_WARNING_MESSAGE}
  </WarningBanner>
);

export const NtlmGlobalWarningBanner = ({ onDismiss }: { onDismiss: () => void }) => (
  <WarningBanner
    data-testid="ntlm-global-warning"
    role="status"
    className={fullWidthBannerClassName}
    action={
      <Button
        className="h-6 shrink-0 rounded-xs px-2 text-sm text-(--color-font) hover:bg-(--hl-xs) focus:ring-1 focus:ring-(--hl-md) focus:outline-hidden"
        onPress={onDismiss}
      >
        Got it
      </Button>
    }
  >
    {NTLM_GLOBAL_WARNING_MESSAGE}
  </WarningBanner>
);
