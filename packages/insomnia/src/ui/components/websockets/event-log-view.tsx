import { useVirtualizer } from '@tanstack/react-virtual';
import { format } from 'date-fns';
import React, { type FC, useEffect, useMemo, useRef, useState } from 'react';
import {
  Button,
  Cell,
  Column,
  Row,
  Table,
  TableBody,
  TableHeader,
  Tooltip,
  TooltipTrigger,
} from 'react-aria-components';

import { HelpTooltip } from '~/ui/components/help-tooltip';
import { Icon } from '~/ui/components/icon';

import { METHOD_UNKNOWN, NOTIFICATIONS_LIST_CHANGED, unsupportedMethodPrefix } from '../../../common/mcp-utils';
import type { McpEvent } from '../../../main/mcp/types';
import type { CurlEvent } from '../../../main/network/curl';
import type { SocketIOEvent } from '../../../main/network/socket-io';
import type { WebSocketEvent } from '../../../main/network/websocket';
import { PairedIcon } from '../mcp/calls-view';
import { pairMcpCalls } from '../mcp/mcp-calls';
import { type IconId, SvgIcon } from '../svg-icon';

type EventTypes = WebSocketEvent | CurlEvent | SocketIOEvent | McpEvent;
const Timestamp: FC<{ time: Date | number }> = ({ time }) => {
  const date = format(time, 'HH:mm:ss.SSS');
  return <>{date}</>;
};

interface Props {
  events: EventTypes[];
  selectionId?: string;
  onSelect: (event: EventTypes) => void;
  autoSelectLatestEvent?: boolean;
  readyState?: boolean;
  protocol?: 'curl' | 'webSocket' | 'socketIO' | 'mcp';
}

const isSocketIOEvent = (event: EventTypes): event is SocketIOEvent => {
  return 'eventName' in event && typeof event.eventName === 'string';
};

const isMcpEvent = (event: EventTypes): event is McpEvent => event._id.toString().startsWith('mcp-');

function getIcon(event: EventTypes): IconId {
  switch (event.type) {
    case 'message': {
      if (event.direction === 'OUTGOING') {
        return 'sent';
      }
      return 'receive';
    }
    case 'open': {
      return 'checkmark-circle';
    }
    case 'close': {
      return 'disconnected';
    }
    case 'error': {
      return 'error';
    }
    case 'addEvent': {
      return 'info';
    }
    case 'removeEvent': {
      return 'info';
    }
    case 'info': {
      return 'info';
    }
    case 'notification': {
      return 'receive';
    }
    default: {
      return 'bug';
    }
  }
}

// Helper function to stringify event data for display in list view
const stringifyEventData = (data: unknown): string => {
  if (typeof data === 'object' && data !== null) {
    try {
      return JSON.stringify(data);
    } catch {
      return String(data);
    }
  }
  if (typeof data === 'string') {
    return data;
  }
  return String(data);
};

const getMessage = (event: EventTypes, isLoading: boolean): string | JSX.Element => {
  switch (event.type) {
    case 'message': {
      if (isSocketIOEvent(event)) {
        return (
          <div className="flex items-center">
            <span className="bg-success mr-2 rounded-xs px-2 py-1">{event.eventName}</span>
            <span className="shrink">{stringifyEventData(event?.data?.[0])}</span>
            {event?.data?.length > 1 && (
              <span className="bg-info ml-2 rounded-md px-2 py-1">
                +{event.data.length - 1} {event.data.length - 1 > 1 ? 'Args' : 'Arg'}
              </span>
            )}
          </div>
        );
      }
      if (isMcpEvent(event)) {
        const eventMethod = event.method || METHOD_UNKNOWN;
        const isUnsupportedMethod = eventMethod.startsWith(unsupportedMethodPrefix);
        return (
          <div className="flex items-center gap-3">
            {isUnsupportedMethod && <span className="bg-warning mr-2 rounded-xs px-2 py-1">Unsupported</span>}
            <span className="shrink">{eventMethod.replace(`${unsupportedMethodPrefix}`, '')}</span>
            {isLoading && <Icon className="animate-spin" icon="spinner" />}
            {isLoading && event.direction === 'OUTGOING' && event.data?.id && (
              <Button
                aria-label="Cancel Request"
                className="flex aspect-square h-full items-center justify-center rounded-sm text-sm text-(--color-font) ring-1 ring-transparent transition-all hover:bg-(--hl-xs) focus:ring-(--hl-md) focus:ring-inset aria-pressed:bg-(--hl-sm)"
                onPress={() => {
                  window.main.mcp.client.cancelRequest({
                    requestId: event.requestId,
                    messageId: event.data.id.toString(),
                  });
                }}
              >
                <SvgIcon icon="prohibited" />
              </Button>
            )}
          </div>
        );
      }
      if ('data' in event && typeof event.data === 'object') {
        return 'Binary data';
      }
      return event.data.toString();
    }
    case 'notification': {
      if (isMcpEvent(event)) {
        const eventMethod = event.method || '';
        if (NOTIFICATIONS_LIST_CHANGED.includes(eventMethod)) {
          return (
            <span>
              {eventMethod}
              <HelpTooltip info className="space-left">
                {`${eventMethod.split('/')[1]} list has been changed. Use the left panel to get the latest list.`}
              </HelpTooltip>
            </span>
          );
        }
        return eventMethod;
      }
      return 'notification';
    }
    case 'open': {
      return 'Connected successfully';
    }
    case 'close': {
      return 'Disconnected';
    }
    case 'error': {
      return event.message;
    }
    case 'addEvent': {
      return `Listening to event: ${event.eventName}`;
    }
    case 'removeEvent': {
      return `Stopped listening to event: ${event.eventName}`;
    }
    case 'info': {
      return event.message;
    }
    default: {
      return 'Unknown event';
    }
  }
};

export const EventLogView: FC<Props> = ({
  events,
  onSelect,
  selectionId,
  autoSelectLatestEvent = false,
  protocol,
  readyState,
}) => {
  const parentRef = useRef<HTMLTableSectionElement>(null);
  const [pendingEvents, setPendingEvents] = useState<string[]>([]);

  const virtualizer = useVirtualizer({
    getScrollElement: () => parentRef.current,
    count: events.length,
    estimateSize: React.useCallback(() => 30, []),
    overscan: 30,
    getItemKey: index => events[index]._id,
  });

  // For mcp, map each request/response event to its counterpart so a row can jump to it
  const linkedEvents = useMemo(() => {
    // `label` names what the counterpart is, taken from the pairing itself rather than the direction,
    // since both client- and server-initiated requests exist
    const links = new Map<string, { event: McpEvent; label: 'request' | 'response' }>();
    if (protocol !== 'mcp') {
      return links;
    }
    for (const call of pairMcpCalls(events as McpEvent[])) {
      if (call.request && call.response) {
        links.set(call.request._id, { event: call.response, label: 'response' });
        links.set(call.response._id, { event: call.request, label: 'request' });
      }
    }
    return links;
  }, [events, protocol]);

  const selectLinkedEvent = (linked: McpEvent) => {
    // The pressed button keeps focus, which would leave its own row highlighted via `focus-within`
    if (document.activeElement instanceof HTMLElement) {
      document.activeElement.blur();
    }
    // onSelect toggles, so don't call it when the linked row is already selected
    if (linked._id !== selectionId) {
      onSelect(linked);
    }
    const index = events.findIndex(e => e._id === linked._id);
    if (index !== -1) {
      virtualizer.scrollToIndex(index);
    }
  };

  useEffect(() => {
    // re-measure the virtualizer when EventLogView mounted, especially when switched in a tab
    virtualizer.measure();
  }, [virtualizer]);

  useEffect(() => {
    const updatePendingEvents = async (resId: string) => {
      const pendingEvents = await window.main.mcp.event.findPendingEvents({ requestId: resId });
      setPendingEvents(pendingEvents);
    };
    // For mcp protocol, fetch pending event ids from main process to show loading state
    if (protocol === 'mcp' && events.length > 0) {
      updatePendingEvents(events[0].requestId);
    }
  }, [events, protocol]);

  return (
    <>
      <div className="max-h-96 w-full flex-1 overflow-hidden overflow-x-auto overflow-y-auto border border-solid border-(--hl-sm) select-none">
        <Table
          selectionMode="single"
          selectedKeys={selectionId ? [selectionId] : []}
          selectionBehavior="replace"
          onSelectionChange={keys => {
            if (keys !== 'all') {
              const key = keys.values().next().value;

              const event = events.find(e => e._id === key);

              if (event) {
                onSelect(event);
              }
            }
          }}
          aria-label="Modified objects"
          className="w-full border-separate border-spacing-0"
        >
          <TableHeader className="sticky top-0 z-10 bg-(--hl-xs) backdrop-blur-sm backdrop-filter">
            <Column isRowHeader className="p-3 text-left text-xs font-semibold focus:outline-hidden">
              <span />
            </Column>
            <Column className="p-3 text-left text-xs font-semibold focus:outline-hidden">Data</Column>
            <Column className="p-3 text-left text-xs font-semibold focus:outline-hidden">Time</Column>
            {protocol === 'mcp' && (
              <Column className="p-3 text-left text-xs font-semibold focus:outline-hidden">
                <span />
              </Column>
            )}
          </TableHeader>
          <TableBody
            style={{ height: virtualizer.getTotalSize() }}
            ref={parentRef}
            className="divide divide-solid divide-(--hl-sm)"
            items={virtualizer.getVirtualItems()}
          >
            {item => {
              const event = events[item.index];
              const isLoading = event.type === 'message' && !!readyState && pendingEvents.includes(event._id);
              const isSelectedRow = event._id === selectionId;
              // add focus style when autoSelectLatestEvent is true for the first row
              const rowExtraClasses =
                isSelectedRow && autoSelectLatestEvent
                  ? 'bg-(--hl-sm) outline-hidden'
                  : 'focus-within:bg-(--hl-sm) focus:outline-hidden';
              const icon = getIcon(event);
              const link = linkedEvents.get(event._id);
              return (
                <Row data-testid="event-row" className={`group transition-colors ${rowExtraClasses}`}>
                  <Cell
                    data-testid="event-cell-icon"
                    className="border-b border-solid border-(--hl-sm) pl-2 align-middle text-sm font-medium whitespace-nowrap group-last-of-type:border-none focus:outline-hidden"
                  >
                    <SvgIcon icon={icon} style={icon === 'info' ? { fill: 'var(--color-font)' } : {}} />
                  </Cell>
                  <Cell
                    data-testid="event-cell-data"
                    className="border-b border-solid border-(--hl-sm) align-middle text-sm font-medium whitespace-nowrap group-last-of-type:border-none focus:outline-hidden"
                  >
                    {getMessage(event, isLoading)}
                  </Cell>
                  <Cell
                    data-testid="event-cell-time"
                    className="border-b border-solid border-(--hl-sm) align-middle text-sm font-medium whitespace-nowrap group-last-of-type:border-none focus:outline-hidden"
                  >
                    <Timestamp time={event.timestamp} />
                  </Cell>
                  {protocol === 'mcp' && (
                    <Cell
                      data-testid="event-cell-link"
                      className="w-8 border-b border-solid border-(--hl-sm) pr-2 text-right align-middle group-last-of-type:border-none focus:outline-hidden"
                    >
                      {link && (
                        <TooltipTrigger delay={400}>
                          <Button
                            aria-label={`View linked ${link.label}`}
                            className="inline-flex items-center justify-center rounded-sm p-1 text-(--hl) ring-1 ring-transparent transition-all hover:bg-(--hl-xs) hover:text-(--color-font) focus:ring-(--hl-md) focus:ring-inset"
                            onPress={() => {
                              selectLinkedEvent(link.event);
                            }}
                          >
                            <PairedIcon className="size-3.5" />
                          </Button>
                          <Tooltip
                            offset={8}
                            placement="left"
                            className="max-w-xs rounded-md border border-solid border-(--hl-sm) bg-(--color-bg) px-3 py-2 text-sm text-(--color-font) shadow-lg select-none focus:outline-hidden"
                          >
                            {`View linked ${link.label}`}
                          </Tooltip>
                        </TooltipTrigger>
                      )}
                    </Cell>
                  )}
                </Row>
              );
            }}
          </TableBody>
        </Table>
      </div>
    </>
  );
};
