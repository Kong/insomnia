import { CONFIDENTIAL_MASK_VALUE } from '~/common/templating/confidential-value-policy';

const FRAGMENTS = ['auth', 'cookie', 'secret', 'token', 'password', 'api-key', 'apikey'];
const EXACT = new Set(['dpop', 'ocp-apim-subscription-key']);
const ALLOW = new Set(['www-authenticate']);

const isSensitiveHeaderName = (name: string) => {
  const l = name.toLowerCase();
  return !ALLOW.has(l) && (EXACT.has(l) || FRAGMENTS.some(f => l.includes(f)));
};

export const redactHeaders = (headers: { name: string; value: string }[]) =>
  headers.map(header =>
    isSensitiveHeaderName(header.name) ? ({ ...header, value: CONFIDENTIAL_MASK_VALUE } as typeof header) : header,
  );
