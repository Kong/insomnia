import { format } from 'date-fns';
import React, { type FC, useState } from 'react';
import { Button } from 'react-aria-components';

import { unsupportedMethodPrefix } from '../../../common/mcp-utils';
import type { McpEvent } from '../../../main/mcp/types';
import { type IconId, SvgIcon } from '../svg-icon';
import { MessageEventView } from './event-view';
import { getCallStatus, type McpCall, type McpCallStatus } from './mcp-calls';

export type McpEventsViewMode = 'calls' | 'stream';

export const McpEventsViewSwitch: FC<{ value: McpEventsViewMode; onChange: (mode: McpEventsViewMode) => void }> = ({
  value,
  onChange,
}) => (
  <div className="flex shrink-0 items-center rounded-md border border-solid border-(--hl-md) p-0.5 text-sm">
    {(['calls', 'stream'] as const).map(mode => (
      <Button
        key={mode}
        aria-label={mode === 'calls' ? 'Calls' : 'Stream'}
        aria-pressed={value === mode}
        className={`rounded-sm px-2 py-0.5 capitalize outline-hidden transition-colors ${
          value === mode ? 'bg-(--hl-md) text-(--color-font)' : 'text-(--hl) hover:bg-(--hl-xs)'
        }`}
        onPress={() => onChange(mode)}
      >
        {mode}
      </Button>
    ))}
  </div>
);

const getCallLabel = (call: McpCall) => {
  const event = call.request;
  switch (event.type) {
    case 'close': {
      return 'Disconnected';
    }
    case 'error': {
      return event.message;
    }
    case 'message':
    case 'notification': {
      return formatMethod(call.method);
    }
    default: {
      return (event as { type: string }).type === 'open' ? 'Connected successfully' : 'Unknown event';
    }
  }
};

const getCallIcon = (call: McpCall): IconId => {
  const event = call.request;
  switch (event.type) {
    case 'close': {
      return 'disconnected';
    }
    case 'error': {
      return 'error';
    }
    case 'notification': {
      return 'receive';
    }
    case 'message': {
      return event.direction === 'INCOMING' ? 'receive' : 'sent';
    }
    default: {
      return (event as { type: string }).type === 'open' ? 'checkmark-circle' : 'bug';
    }
  }
};

const formatMethod = (method: string) => method.replace(unsupportedMethodPrefix, '');

export const PairedIcon: FC<{ className?: string }> = ({ className = 'size-4 shrink-0' }) => (
  <svg
    xmlns="http://www.w3.org/2000/svg"
    viewBox="0 0 24 24"
    fill="none"
    stroke="currentColor"
    strokeWidth="2"
    strokeLinecap="round"
    strokeLinejoin="round"
    className={`${className} rotate-90`}
    role="img"
    aria-label="Request and response"
  >
    {/* After the 90° rotation the top arrow points down (receive), the bottom one up (sent) */}
    <g stroke="#36CB84" opacity="0.8">
      <path d="m16 3 4 4-4 4" />
      <path d="M20 7H4" />
    </g>
    <g stroke="#2978E5" opacity="0.8">
      <path d="m8 21-4-4 4-4" />
      <path d="M4 17h16" />
    </g>
  </svg>
);

export const McpCallList: FC<{
  calls: McpCall[];
  selectionId?: string;
  onSelect: (call: McpCall) => void;
}> = ({ calls, selectionId, onSelect }) => (
  <div
    data-testid="mcp-call-list"
    className="max-h-96 w-full flex-1 overflow-x-auto overflow-y-auto border border-solid border-(--hl-sm) select-none"
  >
    {calls.map(call => {
      return (
        <button
          key={call.id}
          type="button"
          data-testid="call-row"
          onClick={() => onSelect(call)}
          className={`flex w-full items-center gap-3 border-b border-solid border-(--hl-sm) px-3 py-1.5 text-left text-sm transition-colors hover:bg-(--hl-xs) focus:outline-hidden ${
            call.id === selectionId ? 'bg-(--hl-sm)' : ''
          }`}
        >
          {call.oneWay ? <SvgIcon icon={getCallIcon(call)} /> : <PairedIcon />}
          <span className="shrink grow truncate">{getCallLabel(call)}</span>
          <span className="w-16 shrink-0 text-right text-xs text-(--hl)">
            {call.duration !== undefined ? `${call.duration} ms` : ''}
          </span>
          <span className="shrink-0">{format(call.timestamp, 'HH:mm:ss.SSS')}</span>
        </button>
      );
    })}
  </div>
);

const CallSection: FC<{
  title: string;
  event?: McpEvent;
  emptyText?: string;
  /** stretch to the remaining pane height so the editor's path filter sticks to the bottom */
  fill?: boolean;
  /** false for unpaired items: no title button and no collapsing, like a row in the stream view */
  collapsible?: boolean;
  status?: McpCallStatus;
  responded?: boolean;
}> = ({ title, event, emptyText, fill, collapsible = true, status, responded }) => {
  const [collapsed, setCollapsed] = useState(false);
  const expanded = !collapsible || !collapsed;
  const toggle = !collapsible ? undefined : (
    <Button
      aria-expanded={expanded}
      className="flex h-full items-center gap-2 px-3 text-left font-semibold outline-hidden hover:bg-(--hl-xs)"
      onPress={() => setCollapsed(expanded)}
    >
      <i className={`fa fa-caret-${expanded ? 'down' : 'right'}`} />
      {title}
    </Button>
  );
  return (
    <section
      className={`flex flex-col border-b border-solid border-(--hl-md) ${fill && expanded ? 'min-h-80 flex-1' : ''}`}
    >
      {expanded && event && ['message', 'notification', 'error'].includes(event.type) ? (
        <div className={fill ? 'min-h-0 flex-1' : 'h-72'}>
          <MessageEventView
            event={event}
            key={event._id}
            toolbarPrefix={toggle}
            status={status}
            responded={responded}
          />
        </div>
      ) : (
        <>
          {toggle && <div className="box-border flex h-8 items-center">{toggle}</div>}
          {expanded && <div className="p-3 text-sm text-(--hl)">{emptyText}</div>}
        </>
      )}
    </section>
  );
};

export const McpCallView: FC<{ call: McpCall }> = ({ call }) => {
  const requestEvent = call.request;
  const status = getCallStatus(call);
  return (
    <div className="flex h-full flex-col overflow-y-auto">
      <div className="flex shrink-0 items-center gap-3 border-b border-solid border-(--hl-md) px-3 py-2">
        <span className="text-base font-semibold">{getCallLabel(call)}</span>
        {call.duration !== undefined && <span className="text-xs text-(--hl)">{call.duration} ms</span>}
      </div>
      <CallSection
        title={call.oneWay ? 'Message' : 'Request'}
        event={requestEvent}
        fill={call.oneWay}
        collapsible={!call.oneWay}
        status={status}
        // the selected call stays selected when its response arrives, so tell the request view to drop the form
        responded={!!call.response}
        emptyText={requestEvent.type === 'close' ? requestEvent.reason : getCallLabel(call)}
      />
      {!call.oneWay && (
        <CallSection
          title="Response"
          fill
          status={status}
          event={call.response}
          emptyText={call.response ? undefined : 'Waiting for response…'}
        />
      )}
    </div>
  );
};
