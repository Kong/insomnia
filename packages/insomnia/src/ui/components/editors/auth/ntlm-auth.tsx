import React, { type FC } from 'react';

import { NTLM_WARNING_MESSAGE } from '../../../hooks/use-show-ntlm-warning';
import { WarningBanner } from '../../warning-banner';
import { AuthInputRow } from './components/auth-input-row';
import { AuthTableBody } from './components/auth-table-body';
import { AuthToggleRow } from './components/auth-toggle-row';

export const NTLMAuth: FC = () => (
  <>
    <WarningBanner className="mb-(--padding-sm) text-sm" data-testid="ntlm-auth-warning">
      {NTLM_WARNING_MESSAGE}
    </WarningBanner>
    <AuthTableBody>
      <AuthToggleRow label="Enabled" property="disabled" invert />
      <AuthInputRow label="Username" property="username" />
      <AuthInputRow label="Password" property="password" mask />
    </AuthTableBody>
  </>
);
