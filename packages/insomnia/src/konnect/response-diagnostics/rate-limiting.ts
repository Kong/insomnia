import type { ResponseHeader } from 'insomnia-data';

import { readIntHeader, type ResponsePluginEntry } from './headers';

/**
 * Rate limit response header parser for Kong Gateway's `rate-limiting` and
 * `rate-limiting-advanced` plugins.
 *
 * Sources:
 * - https://developer.konghq.com/plugins/rate-limiting/#headers-sent-to-the-client
 * - https://developer.konghq.com/plugins/rate-limiting-advanced/#headers-sent-to-the-client
 * - https://github.com/Kong/kong/blob/master/kong/plugins/rate-limiting/handler.lua
 *
 * Header semantics:
 * - `X-RateLimit-Limit-<Window>` / `X-RateLimit-Remaining-<Window>`: per-window quota
 *   and remaining count. `<Window>` is either a calendar unit (`Second`, `Minute`,
 *   `Hour`, `Day`, `Month`, `Year`) or, in `rate-limiting-advanced`, a custom window
 *   duration in seconds (e.g. `X-RateLimit-Limit-10` / `X-RateLimit-Remaining-10` for
 *   a 10-second `window_size`).
 * - `RateLimit-Limit` / `RateLimit-Remaining`: IETF draft headers (`draft-ietf-httpapi-ratelimit-headers`)
 *   that report the quota and remaining count of the single most restrictive active
 *   window (the window with the lowest remaining count) without a window unit. Because
 *   every active window is already listed by `X-RateLimit-*`, these two headers are
 *   used only as a fallback when no suffixed `X-RateLimit-*` header is present.
 * - `RateLimit-Reset`: seconds until the most restrictive window resets when the
 *   response was sent.
 * - `Retry-After`: seconds until the client may retry after a `429` response; still
 *   emitted when `config.hide_client_headers` suppresses the quota headers.
 *
 * Kong writes one shared rate-limit header set per request without a plugin instance
 * identifier, and control-plane plugin configuration can diverge from the state when
 * the response was recorded, so observations are inferred solely from the response.
 */
interface WindowDescriptor {
  unit: string;
  canonicalSuffix: string;
  seconds: number;
}

const NAMED_WINDOWS: Record<string, WindowDescriptor> = {
  second: { unit: 'second', canonicalSuffix: 'Second', seconds: 1 },
  minute: { unit: 'minute', canonicalSuffix: 'Minute', seconds: 60 },
  hour: { unit: 'hour', canonicalSuffix: 'Hour', seconds: 3600 },
  day: { unit: 'day', canonicalSuffix: 'Day', seconds: 86_400 },
  month: { unit: 'month', canonicalSuffix: 'Month', seconds: 2_592_000 },
  year: { unit: 'year', canonicalSuffix: 'Year', seconds: 31_536_000 },
};

const SUFFIXED_HEADER_REGEX = /^x-ratelimit-(?:limit|remaining)-([a-z]+|[1-9]\d*)$/i;

const RATE_LIMIT_PLUGINS = ['rate-limiting', 'rate-limiting-advanced'];

export interface RateLimitWindowObservation {
  /** Window unit (`second`..`year` or custom `<N>s`), or `null` for un-windowed `RateLimit-*` headers. */
  unit: string | null;
  /** Allowed requests in the window (`X-RateLimit-Limit-<Window>` or `RateLimit-Limit`). */
  limit: number | null;
  /** Remaining requests in the window (`X-RateLimit-Remaining-<Window>` or `RateLimit-Remaining`). */
  remaining: number | null;
}

export interface RateLimitObservation {
  windows: RateLimitWindowObservation[];
  /** Seconds until quota reset when the response was sent, from `RateLimit-Reset`. */
  resetSeconds: number | null;
  /** Seconds to wait before retrying on `429` responses, from `Retry-After`. */
  retryAfterSeconds: number | null;
  /** Exact response header names that produced this observation. */
  headersUsed: string[];
}

function collectWindows(headers: ResponseHeader[]): WindowDescriptor[] {
  const byUnit = new Map<string, WindowDescriptor>();
  for (const header of headers) {
    const match = SUFFIXED_HEADER_REGEX.exec(header.name);
    if (!match) {
      continue;
    }
    const rawSuffix = match[1];
    const suffix = rawSuffix.toLowerCase();
    // Own keys only: `Object.prototype.constructor` would otherwise masquerade as a window.
    const named = Object.hasOwn(NAMED_WINDOWS, suffix) ? NAMED_WINDOWS[suffix] : undefined;
    if (named) {
      byUnit.set(named.unit, named);
      continue;
    }
    const seconds = Number.parseInt(rawSuffix, 10);
    if (Number.isSafeInteger(seconds) && seconds > 0) {
      const unit = `${seconds}s`;
      byUnit.set(unit, { unit, canonicalSuffix: String(seconds), seconds });
    }
  }
  return [...byUnit.values()].sort((a, b) => a.seconds - b.seconds || a.unit.localeCompare(b.unit));
}

/**
 * Infers rate limiting activity from a response's headers.
 * Prefers windowed `X-RateLimit-*` pairs (named or custom-second windows) over
 * un-windowed `RateLimit-*` draft headers, and retains `Retry-After`-only responses
 * so throttled requests with hidden client headers are still reported.
 */
export function readRateLimitObservation(headers: ResponseHeader[]): RateLimitObservation | null {
  const headersUsed: string[] = [];
  const read = (name: string) => {
    const value = readIntHeader(headers, name);
    if (value !== null) {
      headersUsed.push(name);
    }
    return value;
  };

  const windows = collectWindows(headers).flatMap(({ unit, canonicalSuffix }) => {
    const limit = read(`X-RateLimit-Limit-${canonicalSuffix}`);
    const remaining = read(`X-RateLimit-Remaining-${canonicalSuffix}`);
    return limit === null && remaining === null ? [] : [{ unit, limit, remaining }];
  });
  // The draft headers name no window; only read them when no suffixed one matched.
  const draftLimit = windows.length === 0 ? read('RateLimit-Limit') : null;
  const draftRemaining = windows.length === 0 ? read('RateLimit-Remaining') : null;
  const resetSeconds = read('RateLimit-Reset');
  const retryAfterSeconds = read('Retry-After');

  if (windows.length > 0) {
    return { windows, resetSeconds, retryAfterSeconds, headersUsed };
  }
  if (draftLimit === null && draftRemaining === null) {
    // A throttled response can carry Retry-After without any quota headers.
    return retryAfterSeconds === null ? null : { windows: [], resetSeconds, retryAfterSeconds, headersUsed };
  }
  return {
    windows: [{ unit: null, limit: draftLimit, remaining: draftRemaining }],
    resetSeconds,
    retryAfterSeconds,
    headersUsed,
  };
}

/** `16 of 20 left this minute, 295 of 300 left this hour`. */
export function formatRateLimitObservation(observation: RateLimitObservation): string {
  const windows = observation.windows.map(window => {
    const count =
      window.remaining === null
        ? window.limit === null
          ? null
          : `${window.limit} allowed`
        : window.limit === null
          ? `${window.remaining} left`
          : `${window.remaining} of ${window.limit} left`;
    if (count === null) {
      return null;
    }
    if (window.unit === null) {
      return count;
    }
    const scope = /^\d+s$/.test(window.unit) ? `in ${window.unit}` : `this ${window.unit}`;
    return `${count} ${scope}`;
  });
  const parts = windows.filter((part): part is string => part !== null);
  if (observation.resetSeconds !== null && observation.resetSeconds > 0) {
    // Relative to the response, not to now: the pane also shows responses loaded from history.
    parts.push(`reset ${observation.resetSeconds}s after this response`);
  }
  return parts.join(', ');
}

export function buildRateLimitPluginEntry(
  headers: ResponseHeader[],
  statusCode: number,
): ResponsePluginEntry | null {
  const observation = readRateLimitObservation(headers);
  if (observation === null) {
    return null;
  }
  const exhausted = statusCode === 429 && observation.retryAfterSeconds !== null;
  return {
    id: 'rate-limiting',
    title: 'Rate Limiting',
    detail:
      observation.windows.length > 0
        ? formatRateLimitObservation(observation)
        : 'No quota headers in this response.',
    warning: exhausted ? `Quota exhausted, retry after ${observation.retryAfterSeconds}s.` : undefined,
    source: 'headers',
    headersUsed: observation.headersUsed,
    supportedPlugins: RATE_LIMIT_PLUGINS,
  };
}
