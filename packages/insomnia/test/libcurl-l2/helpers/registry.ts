// The registry is the single list of case ids. It exists so that a typo in a snapshot path, or a
// case whose snapshot was removed, cannot pass silently: `manifest.l2.ts` compares this list against
// the files on disk in both directions, so a stale snapshot shows up as an orphan and a missing one
// as a hole.
export const CASES: readonly string[] = [
  'core/get-echo',
  'encoding/gzip',
  'error/unknown-encoding-retry',
  'http/methods',
  'http/body-forms',
  'http/multipart',
  'http/file-upload',
  'http/redirect-chain',
  'http/redirect-cross-origin',
  'http/path-as-is',
  'http/request-headers',
  'http/cookies',
  'http/response-headers',
  'encoding/deflate',
  'encoding/br',
  'encoding/chain',
  'encoding/br-truncated',
  'error/max-redirects',
  'error/oversized-response-header',
];

// Lowercase kebab, `/` as the group separator. Uppercase is rejected because macOS filesystems are
// case-insensitive (two ids could collide into one file), spaces because they are awkward in
// shell output, and `:` because Windows forbids it in file names.
const CASE_ID_RE = /^[a-z0-9]+(-[a-z0-9]+)*(\/[a-z0-9]+(-[a-z0-9]+)*)*$/;

export const assertRegistered = (caseId: string): string => {
  if (!CASE_ID_RE.test(caseId)) {
    throw new Error(`invalid case id "${caseId}": expected lowercase kebab, optionally "group/name"`);
  }

  if (!CASES.includes(caseId)) {
    throw new Error(`unregistered case id "${caseId}": add it to helpers/registry.ts first`);
  }

  return caseId;
};
