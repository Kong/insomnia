import { database as db, models } from 'insomnia-data';

// Only HTTP requests and the folder/workspace auth they can inherit support NTLM.
const NTLM_AUTH_MODEL_TYPES = [models.request.type, models.requestGroup.type, models.workspace.type] as const;
const NTLM_AUTH_QUERY = { 'authentication.type': 'ntlm' } as never;

export const hasNtlmAuth = async (): Promise<boolean> => {
  for (const type of NTLM_AUTH_MODEL_TYPES) {
    if ((await db.count(type, NTLM_AUTH_QUERY)) > 0) {
      return true;
    }
  }
  return false;
};
