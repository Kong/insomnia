import classnames from 'classnames';
import { type McpResponse, models } from 'insomnia-data';
import type { FC } from 'react';
import { Focusable, Tooltip, TooltipTrigger } from 'react-aria-components';

import { PROTOCOL_ERA_SHORT_LABELS } from '~/common/mcp-protocol-era';

// The protocol era and version a connection negotiated. Read from the response, which records them once the connection
// is established, rather than from the logged messages: the server/discover probe carries a modern envelope even when
// the connection ends up legacy.
export const McpProtocolEraTag: FC<{ response: McpResponse }> = ({ response }) => {
  const { protocolEra, protocolVersion, serverInfo } = response;
  if (!protocolEra) {
    return null;
  }
  return (
    <div
      data-testid="mcp-protocol-era-tag"
      className={classnames(
        'ml-2 px-2 py-1',
        protocolEra === models.mcpRequest.PROTOCOL_ERAS.MODERN
          ? 'bg-(--color-surprise) text-(--color-font-surprise)'
          : 'bg-(--hl-sm) text-(--color-font)',
      )}
    >
      <TooltipTrigger delay={400}>
        <Focusable>
          <span role="button" tabIndex={0}>
            {PROTOCOL_ERA_SHORT_LABELS[protocolEra]}
          </span>
        </Focusable>
        <Tooltip
          offset={5}
          className="max-w-[90vw] rounded-md border border-solid border-(--hl-sm) bg-(--color-bg) px-4 py-2 text-sm whitespace-nowrap text-(--color-font) shadow-lg select-none"
        >
          <div className="flex flex-col gap-1 text-left">
            <div>Spec version: {protocolVersion ?? 'Unknown'}</div>
            {serverInfo?.name && <div>Server name: {serverInfo.name}</div>}
          </div>
        </Tooltip>
      </TooltipTrigger>
    </div>
  );
};
