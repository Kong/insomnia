import { Button, Tooltip as AriaTooltip, TooltipTrigger } from 'react-aria-components';

import type { ResponsePluginEntry, ResponsePluginEntrySource } from '~/konnect/response-diagnostics';
import { KongLogo } from '~/ui/components/kong-logo';

import { Icon } from '../icon';

const SOURCE_LABELS: Record<ResponsePluginEntrySource, string> = {
  headers: 'Inferred from the response headers.',
  'status-and-body': 'Inferred from the response status and body.',
  'status-and-trailers': 'Inferred from the gRPC status and trailers.',
};

export const KonnectPluginsPane = ({
  entries,
  onHide,
}: {
  entries: ResponsePluginEntry[];
  onHide: () => void;
}) => {
  return (
    <section
      aria-label="Kong API Gateway plugins on this route"
      className="flex max-h-[150px] shrink-0 flex-col border-t border-solid border-(--hl-md)"
      data-testid="konnect-plugins-pane"
    >
      <div className="flex shrink-0 items-center justify-between px-3 py-1.5">
        <div className="flex items-center gap-1.5">
          <KongLogo width="1em" height="1em" />
          <h3 className="text-xs font-bold tracking-wider text-(--hl) uppercase">Kong API Gateway plugins on this route</h3>
        </div>
        <Button
          aria-label="Hide Kong API Gateway plugins"
          className="rounded-xs px-1 text-(--hl) hover:bg-(--hl-xs) hover:text-(--color-font)"
          onPress={onHide}
        >
          <Icon icon="xmark" className="size-3" />
        </Button>
      </div>
      <div className="grid min-h-0 flex-1 grid-cols-[minmax(8.5rem,max-content)_1fr_auto] gap-y-1.5 overflow-y-auto px-3 pb-2">
        {entries.map(entry => (
          <div
            className="col-span-full grid grid-cols-subgrid items-center gap-x-4 rounded-xs border border-solid border-(--hl-md) px-3 py-1.5 text-xs"
            key={entry.id}
          >
            <span className="font-semibold text-(--color-font)">{entry.title}</span>
            <div className="flex min-w-0 flex-col gap-1">
              <span className="text-(--hl)">{entry.detail}</span>
              {entry.warning && <span className="text-(--color-warning)">{entry.warning}</span>}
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
                  <span>{SOURCE_LABELS[entry.source]}</span>
                  <span>Read from:</span>
                  <div className="flex flex-col">
                    {entry.headersUsed.map(name => (
                      <code className="whitespace-nowrap" key={name}>
                        {name}
                      </code>
                    ))}
                  </div>
                  <span>{entry.supportedPlugins.length === 1 ? 'Supported plugin:' : 'Supported plugins:'}</span>
                  <div className="flex flex-col">
                    {entry.supportedPlugins.map(name => (
                      <code className="whitespace-nowrap" key={name}>
                        {name}
                      </code>
                    ))}
                  </div>
                </div>
              </AriaTooltip>
            </TooltipTrigger>
          </div>
        ))}
      </div>
    </section>
  );
};
