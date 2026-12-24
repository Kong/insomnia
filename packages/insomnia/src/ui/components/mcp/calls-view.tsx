import { useVirtualizer } from '@tanstack/react-virtual';
import { format } from 'date-fns';
import React, { type FC, useCallback, useRef, useState } from 'react';
import { Button, Cell, Column, Row, Table, TableBody, TableHeader } from 'react-aria-components';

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

/** height of a row, both rendered and given to the virtualizer */
const ROW_HEIGHT = 30;

// header and body cells of a column share the same width and horizontal padding, so their content lines up;
// the icon, duration and time columns have a fixed width, the data column takes the rest
const columns = {
  icon: 'w-16 pl-3 pr-0',
  data: 'px-3 text-left',
  duration: 'w-24 px-3 text-right',
  time: 'w-32 px-3 text-left',
};
const columnClassName = 'py-3 text-xs font-semibold focus:outline-hidden';
const cellClassName =
  'border-b border-solid border-(--hl-sm) align-middle text-sm font-medium whitespace-nowrap group-last-of-type:border-none focus:outline-hidden';

// Table like the stream view (EventLogView), virtualized: only the visible rows are rendered, and the space of the
// rows above and below them is kept by two spacer rows (the body's ::before / ::after), so the rows stay in the table
// layout.
export const McpCallList: FC<{
  calls: McpCall[];
  selectionId?: string;
  onSelect: (call: McpCall) => void;
}> = ({ calls, selectionId, onSelect }) => {
  const scrollRef = useRef<HTMLDivElement>(null);
  const virtualizer = useVirtualizer({
    getScrollElement: () => scrollRef.current,
    count: calls.length,
    estimateSize: useCallback(() => ROW_HEIGHT, []),
    overscan: ROW_HEIGHT,
    getItemKey: index => calls[index].id,
  });
  const virtualItems = virtualizer.getVirtualItems();
  const paddingTop = virtualItems[0]?.start ?? 0;
  const paddingBottom = virtualizer.getTotalSize() - (virtualItems.at(-1)?.end ?? 0);

  return (
    <div
      ref={scrollRef}
      data-testid="mcp-call-list"
      className="max-h-96 w-full flex-1 overflow-hidden overflow-x-auto overflow-y-auto border border-solid border-(--hl-sm) select-none"
    >
      <Table
        aria-label="MCP calls"
        selectionMode="single"
        // toggle: pressing the selected row again clears the selection (replace wouldn't report that press)
        selectionBehavior="toggle"
        selectedKeys={selectionId ? [selectionId] : []}
        onSelectionChange={keys => {
          if (keys !== 'all') {
            // an empty selection means the selected row was pressed again, onSelect toggles it off
            const key = keys.values().next().value ?? selectionId;
            const call = calls.find(c => c.id === key);
            if (call) {
              onSelect(call);
            }
          }
        }}
        className="w-full border-separate border-spacing-0"
      >
        <TableHeader className="sticky top-0 z-10 bg-(--hl-xs) backdrop-blur-sm backdrop-filter">
          <Column isRowHeader className={`${columnClassName} ${columns.icon}`}>
            <span />
          </Column>
          <Column className={`${columnClassName} ${columns.data}`}>Data</Column>
          <Column className={`${columnClassName} ${columns.duration}`}>Duration</Column>
          <Column className={`${columnClassName} ${columns.time}`}>Time</Column>
        </TableHeader>
        <TableBody
          style={{ '--spacer-top': `${paddingTop}px`, '--spacer-bottom': `${paddingBottom}px` } as React.CSSProperties}
          className="before:table-row before:h-(--spacer-top) before:content-[''] after:table-row after:h-(--spacer-bottom) after:content-['']"
          items={virtualItems}
          // rows render from `calls`, which changes (e.g. a response arrives) without changing the row keys
          dependencies={[calls, selectionId]}
        >
          {item => {
            const call = calls[item.index];
            return (
              <Row
                id={call.id}
                ref={virtualizer.measureElement}
                data-index={item.index}
                data-testid="call-row"
                style={{ height: ROW_HEIGHT }}
                className={`group transition-colors hover:bg-(--hl-xs) ${
                  call.id === selectionId
                    ? 'bg-(--hl-sm) outline-hidden'
                    : 'focus-within:bg-(--hl-sm) focus:outline-hidden'
                }`}
              >
                <Cell className={`${cellClassName} ${columns.icon}`}>
                  {/* a flex box centers the icon vertically, an inline svg would sit on the text baseline */}
                  <div className="flex items-center">
                    {call.oneWay ? <SvgIcon icon={getCallIcon(call)} /> : <PairedIcon />}
                  </div>
                </Cell>
                <Cell data-testid="call-cell-label" className={`${cellClassName} ${columns.data}`}>{getCallLabel(call)}</Cell>
                <Cell data-testid="call-cell-duration" className={`${cellClassName} ${columns.duration} text-xs text-(--hl)`}>
                  {call.duration !== undefined ? `${call.duration} ms` : ''}
                </Cell>
                <Cell className={`${cellClassName} ${columns.time}`}>{format(call.timestamp, 'HH:mm:ss.SSS')}</Cell>
              </Row>
            );
          }}
        </TableBody>
      </Table>
    </div>
  );
};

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
      data-testid={`call-section-${title.toLowerCase()}`}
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
