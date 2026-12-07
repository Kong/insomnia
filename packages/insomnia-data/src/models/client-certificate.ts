import { setDefaultProtocol, urlMatchesCertHost } from 'insomnia-data/common';

import type { BaseModel } from './base-types';

export const name = 'Client Certificate';

export const type = 'ClientCertificate';

export const prefix = 'crt';

export const canDuplicate = true;

export const canSync = false;

// Kept when set, but not added to existing certificates by init()
export const optionalKeys: (keyof ClientCertificate)[] = ['name'];

// Temporary: replaced by `encrypted()` field marks once this model is migrated to a Zod schema
export const encryptedFields = ['passphrase', 'cert', 'key', 'pfx'];

interface BaseClientCertificate {
  parentId: string;
  host: string;
  passphrase: string | null;
  cert: string | null;
  key: string | null;
  pfx: string | null;
  disabled: boolean;
  // For sync control
  isPrivate: boolean;
}

export type ClientCertificate = BaseModel & BaseClientCertificate;

export function init(): BaseClientCertificate {
  return {
    parentId: '',
    host: '',
    passphrase: null,
    disabled: false,
    cert: null,
    key: null,
    pfx: null,
    isPrivate: false,
  };
}

export const isClientCertificate = (model: Pick<BaseModel, 'type'>): model is ClientCertificate => model.type === type;

export function filterClientCertificates(clientCertificates: ClientCertificate[], requestUrl: string, protocol?: string) {
  const res = clientCertificates.filter(
    certificate =>
      !certificate.disabled && urlMatchesCertHost(setDefaultProtocol(certificate.host, protocol), requestUrl, true),
  );
  if (!res.length) {
    return clientCertificates.filter(
      certificate =>
        !certificate.disabled && urlMatchesCertHost(setDefaultProtocol(certificate.host, protocol), requestUrl, false),
    );
  }
  return res;
}
