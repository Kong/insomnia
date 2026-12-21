import React, { type FC } from 'react';

import { AuthInputRow } from './components/auth-input-row';
import { AuthTableBody } from './components/auth-table-body';
import { AuthToggleRow } from './components/auth-toggle-row';

export const NTLMAuth: FC = () => (
  <>
    <p className="selectable notice warning margin-bottom">
      NTLM authentication is no longer supported. Existing settings are kept for reference, but requests using NTLM
      will fail until a different authentication type is selected.
    </p>
    <AuthTableBody>
      <AuthToggleRow label="Enabled" property="disabled" invert />
      <AuthInputRow label="Username" property="username" />
      <AuthInputRow label="Password" property="password" mask />
    </AuthTableBody>
  </>
);
