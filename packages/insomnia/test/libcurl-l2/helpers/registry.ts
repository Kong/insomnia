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
  'tls/untrusted-rejected',
  'tls/validation-disabled',
  'tls/custom-ca',
  'tls/cn-only-server-cert',
  'tls/client-cert-pem',
  'tls/client-cert-missing',
  'version/http-1-0',
  'version/http-2-alpn',
  'version/http-2-fallback',
  'version/http-2-prior-knowledge',
  'version/http-2-prior-knowledge-mismatch',
  'version/http-3',
  'socket/unix',
  'proxy/http-absolute-form',
  'proxy/no-proxy-match',
  'proxy/no-proxy-miss',
  'proxy/no-proxy-cidr',
  'proxy/no-proxy-wildcard',
  'proxy/auth-basic',
  'proxy/auth-missing',
  'proxy/connect-tunnel',
  'proxy/connect-auth',
  'proxy/connect-auth-wrong-password',
  'proxy/connect-auth-missing',
  'proxy/socks5-ip',
  'proxy/socks5h-domain',
  'proxy/socks5-refused',
  'timeout/no-response',
  'timeout/mid-body',
  'timeline/data-out-cap',
];

// Cases that cannot run on a platform at all. Keyed by `process.platform` (not `<os>-<arch>`), because
// the limitation is the OS, not the architecture: Windows has no AF_UNIX file sockets on x64 or arm64
// alike. Data rather than an inline `skipIf`, because a skipped case produces no snapshot: the test
// side, the manifest and the recorded tree all have to agree on the same list.
export const PLATFORM_SKIPS: Readonly<Record<string, readonly string[]>> = {
  win32: ['socket/unix'],
};

const platformFamily = (platform: string) => platform.split('-')[0];

export const isPlatformSkipped = (caseId: string, platform = `${process.platform}-${process.arch}`): boolean => {
  const skipped = PLATFORM_SKIPS[platform] ?? PLATFORM_SKIPS[platformFamily(platform)] ?? [];

  return skipped.includes(caseId);
};

export const casesForPlatform = (platform: string): readonly string[] =>
  CASES.filter(caseId => !isPlatformSkipped(caseId, platform));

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
