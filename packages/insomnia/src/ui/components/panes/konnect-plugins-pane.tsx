import { Button, Tooltip as AriaTooltip, TooltipTrigger } from 'react-aria-components';

import { formatRateLimitObservation, type RateLimitObservation } from '~/konnect/response-diagnostics';
import { KongLogo } from '~/ui/components/kong-logo';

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
      <div className="flex shrink-0 items-center justify-between px-3 py-1.5">
        <div className="flex items-center gap-1.5">
          <KongLogo width="1em" height="1em" />
          <h3 className="text-xs font-bold tracking-wider text-(--hl) uppercase">Konnect plugins on this route</h3>
        </div>
        <Button
          aria-label="Hide Konnect plugins"
          className="rounded-xs px-1 text-(--hl) hover:bg-(--hl-xs) hover:text-(--color-font)"
          onPress={onHide}
        >
          <Icon icon="xmark" className="size-3" />
        </Button>
      </div>
      <div className="grid min-h-0 flex-1 grid-cols-[minmax(8.5rem,max-content)_1fr_auto] gap-y-1.5 overflow-y-auto px-3 pb-2">
        <div className="col-span-full grid grid-cols-subgrid items-center gap-x-4 rounded-xs border border-solid border-(--hl-md) px-3 py-1.5 text-xs">
          <span className="font-semibold text-(--color-font)">Rate Limiting</span>
          <div className="flex min-w-0 flex-col gap-1">
            <span className="text-(--hl)">{detail}</span>
            {exhausted && (
              <span className="text-(--color-warning)">
                Quota exhausted, retry after {observation.retryAfterSeconds}s.
              </span>
            )}
          </div>
          <TooltipTrigger delay={200}>
            <Button className="shrink-0 cursor-help rounded-xs border border-solid border-(--hl-md) bg-(--hl-xs) px-1.5 py-0.5 text-xs text-(--hl) hover:border-(--hl-lg) hover:text-(--color-font)">
              inferred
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
        </div>
      </div>
    </section>
  );
};
