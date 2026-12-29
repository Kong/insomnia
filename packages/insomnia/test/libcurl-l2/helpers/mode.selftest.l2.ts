import { describe, expect, it } from 'vitest';

import { decide, hasModeConflict, isAuthorMode, isRequireBaseline } from './mode';

// `mode.ts` is the only place that decides whether a run compares, authors, or skips, so its truth
// table is worth pinning: every combination below has a matching acceptance check in the test plan,
// and getting `hasBaseline`/`author` precedence wrong would silently rewrite committed baselines.
const withEnv = (vars: Record<string, string | undefined>, run: () => void): void => {
  const saved = Object.keys(vars).map(key => [key, process.env[key]] as const);

  for (const [key, value] of Object.entries(vars)) {
    if (value === undefined) {
      delete process.env[key];
    } else {
      process.env[key] = value;
    }
  }

  try {
    run();
  } finally {
    for (const [key, value] of saved) {
      if (value === undefined) {
        delete process.env[key];
      } else {
        process.env[key] = value;
      }
    }
  }
};

describe('decide', () => {
  it('treats the recorded baseline as the strongest signal', () => {
    expect(decide({ hasBaseline: true, author: false })).toBe('compare');
    // An author run on a recorded platform must compare, not rewrite: that is what makes
    // `test:l2:author` safe to run locally.
    expect(decide({ hasBaseline: true, author: true })).toBe('compare');
  });

  it('authors only when the platform is unrecorded and authoring was asked for', () => {
    expect(decide({ hasBaseline: false, author: true })).toBe('author');
    expect(decide({ hasBaseline: false, author: false })).toBe('skip');
  });

  it('is blind to L2_REQUIRE_BASELINE', () => {
    // Enforcement is not a mode: it must stay orthogonal so a required-but-missing baseline still
    // behaves like "skip" here and fails in `manifest.l2.ts` with an actionable message.
    withEnv({ L2_REQUIRE_BASELINE: '1' }, () => {
      expect(decide({ hasBaseline: false, author: false })).toBe('skip');
    });
  });
});

describe('mode flags', () => {
  it('only enables authoring for the exact value "1"', () => {
    for (const value of ['1']) {
      withEnv({ L2_AUTHOR: value }, () => expect(isAuthorMode()).toBe(true));
    }

    for (const value of ['true', 'yes', '0', '', undefined]) {
      withEnv({ L2_AUTHOR: value }, () => expect(isAuthorMode()).toBe(false));
    }
  });

  it('only enables the baseline requirement for the exact value "1"', () => {
    for (const value of ['1']) {
      withEnv({ L2_REQUIRE_BASELINE: value }, () => expect(isRequireBaseline()).toBe(true));
    }

    for (const value of ['true', '0', '', undefined]) {
      withEnv({ L2_REQUIRE_BASELINE: value }, () => expect(isRequireBaseline()).toBe(false));
    }
  });

  it('flags authoring + enforcement together as a conflict', () => {
    withEnv({ L2_AUTHOR: '1', L2_REQUIRE_BASELINE: '1' }, () => expect(hasModeConflict()).toBe(true));
    withEnv({ L2_AUTHOR: '1', L2_REQUIRE_BASELINE: undefined }, () => expect(hasModeConflict()).toBe(false));
    withEnv({ L2_AUTHOR: undefined, L2_REQUIRE_BASELINE: '1' }, () => expect(hasModeConflict()).toBe(false));
  });
});
