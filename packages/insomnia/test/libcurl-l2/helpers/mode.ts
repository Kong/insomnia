// The L2 suite has exactly three behaviours: compare against the recorded snapshots, author the
// missing ones, or skip the cases because the platform was never recorded. Which one applies must
// never depend on the ambient CI flag:
//
// GitHub Actions makes `std-env` report `isCI: true` regardless of the `CI` variable (its provider
// detection wins over the environment), so "CI is unset locally, therefore authoring is allowed"
// is false exactly where it matters. Authoring is therefore an explicit input — the `test:l2:author`
// script sets `L2_AUTHOR=1` — and the snapshot write policy is enforced by
// `helpers/snapshot.ts#expectSnapshot`, not by vitest.
export type L2Mode = 'compare' | 'author' | 'skip';

// Only the exact value '1' enables authoring: 'true' / 'yes' are ignored on purpose, so a typo
// cannot turn a gate run into one that writes files.
export const isAuthorMode = (): boolean => process.env.L2_AUTHOR === '1';

export const isRequireBaseline = (): boolean => process.env.L2_REQUIRE_BASELINE === '1';

// Authoring writes missing baselines; requiring a baseline fails when the platform has none. Asking
// for both is a configuration mistake rather than a mode, so it is rejected up front.
export const hasModeConflict = (): boolean => isAuthorMode() && isRequireBaseline();

// Pure decision, free of fs and env, so the selftest can pin the whole truth table. `hasBaseline`
// wins over `author`: on a recorded platform an author run must compare, not rewrite.
export const decide = (input: { hasBaseline: boolean; author: boolean }): L2Mode => {
  if (input.hasBaseline) {
    return 'compare';
  }

  return input.author ? 'author' : 'skip';
};
