import { Button, Tooltip as AriaTooltip, TooltipTrigger } from 'react-aria-components';

import { formatRateLimitObservation, type RateLimitObservation } from '~/konnect/response-diagnostics';

import { Icon } from '../icon';

/** Plugin types the rate limit row is read from, disclosed in the tooltip. */
const SUPPORTED_PLUGINS = ['rate-limiting', 'rate-limiting-advanced'];

export const KonnectPluginsPane = ({
  observation,
  statusCode,
  onHide,
}: {
  observation: RateLimitObservation;
  statusCode: number;
  onHide: () => void;
}) => {
  const exhausted = statusCode === 429 && observation.retryAfterSeconds !== null;
  const detail =
    observation.windows.length > 0 ? formatRateLimitObservation(observation) : 'No quota headers in this response.';
  return (
    <section
      aria-label="Konnect plugins on this route"
      className="flex max-h-[150px] shrink-0 flex-col border-t border-solid border-(--hl-md)"
      data-testid="konnect-plugins-pane"
    >
      <div className="flex shrink-0 items-center justify-between border-b border-solid border-(--hl-md) px-4 py-1">
        <h3 className="text-xs font-bold text-(--hl) uppercase">Konnect plugins on this route</h3>
        <Button
          aria-label="Hide Konnect plugins"
          className="rounded-xs px-1 text-(--hl) hover:bg-(--hl-xs) hover:text-(--color-font)"
          onPress={onHide}
        >
          <Icon icon="xmark" className="size-3" />
        </Button>
      </div>
      <div className="flex min-h-0 flex-1 flex-col gap-1 overflow-y-auto px-4 py-2">
        <div className="flex items-baseline gap-2">
          <span className="font-medium">Rate limiting</span>
          <TooltipTrigger delay={400}>
            <Button
              aria-label="About this rate limit data"
              className="flex size-6 shrink-0 items-center justify-center rounded-xs text-(--hl) hover:text-(--color-font)"
            >
              <Icon icon="question-circle" className="size-3" />
            </Button>
            <AriaTooltip
              className="max-w-sm rounded-md border border-solid border-(--hl-sm) bg-(--color-bg) px-3 py-2 text-xs text-(--color-font) shadow-lg"
              offset={8}
            >
              <div className="flex flex-col gap-1 text-left">
                <span>Inferred from the response headers.</span>
                <span>Read from:</span>
                <div className="flex flex-col">
                  {observation.headersUsed.map(name => (
                    <code className="whitespace-nowrap" key={name}>
                      {name}
                    </code>
                  ))}
                </div>
                <span>Supported plugins:</span>
                <div className="flex flex-col">
                  {SUPPORTED_PLUGINS.map(name => (
                    <code className="whitespace-nowrap" key={name}>
                      {name}
                    </code>
                  ))}
                </div>
              </div>
            </AriaTooltip>
          </TooltipTrigger>
          <span className="text-xs text-(--color-font)">{detail}</span>
          <span className="ml-auto shrink-0 text-xs text-(--hl)">inferred</span>
        </div>
        {exhausted && (
          <span className="text-xs text-(--color-warning)">
            Quota exhausted, retry after {observation.retryAfterSeconds}s.
          </span>
        )}
      </div>
    </section>
  );
};
