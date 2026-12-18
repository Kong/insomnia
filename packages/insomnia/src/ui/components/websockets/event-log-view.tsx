import { useVirtualizer } from '@tanstack/react-virtual';
import { format } from 'date-fns';
import React, { type FC, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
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

/** height of a row, both rendered and given to the virtualizer */
const ROW_HEIGHT = 30;
/** duration of the scroll to a linked event, in ms */
const SCROLL_DURATION = 200;

/**
 * The scrollTop that centers row `index` in the space below the sticky header, clamped to what the element can
 * actually scroll, so e.g. the last row scrolls to the bottom.
 */
const getCenteredRowScrollTop = (element: HTMLElement, index: number, headerHeight: number) => {
  // the row's top is headerHeight + index * ROW_HEIGHT, move it to headerHeight + half the space left below the header
  const centered = index * ROW_HEIGHT - (element.clientHeight - headerHeight - ROW_HEIGHT) / 2;
  return Math.max(0, Math.min(centered, element.scrollHeight - element.clientHeight));
};

/** Scrolls `element` to `to` in SCROLL_DURATION with an ease-out, returns a function that cancels the scroll */
const animateScrollTop = (element: HTMLElement, to: number) => {
  const from = element.scrollTop;
  const startTime = performance.now();
  let frame = 0;
  const step = (now: number) => {
    const progress = Math.min((now - startTime) / SCROLL_DURATION, 1);
    element.scrollTop = from + (to - from) * (1 - (1 - progress) ** 3);
    if (progress < 1) {
      frame = requestAnimationFrame(step);
    }
  };
  frame = requestAnimationFrame(step);
  return () => cancelAnimationFrame(frame);
};

export const EventLogView: FC<Props> = ({
  events,
  onSelect,
  selectionId,
  autoSelectLatestEvent = false,
  protocol,
  readyState,
}) => {
  // the wrapping div is what scrolls, not the table body, so the virtualizer has to read and set its scroll position
  const scrollRef = useRef<HTMLDivElement>(null);
  const [pendingEvents, setPendingEvents] = useState<string[]>([]);
  // the sticky header sits above the rows inside the scrolled div, the virtualizer needs its height as scrollMargin,
  // otherwise its row offsets (and the furthest it scrolls, e.g. to the last row) are short by that height.
  // Its height is fixed by its text, so measuring it once on mount is enough.
  const [headerHeight, setHeaderHeight] = useState(0);
  const cancelScrollRef = useRef<() => void>(undefined);

  useLayoutEffect(() => {
    setHeaderHeight(scrollRef.current?.querySelector('thead')?.offsetHeight ?? 0);
    return () => cancelScrollRef.current?.();
  }, []);

  const virtualizer = useVirtualizer({
    getScrollElement: () => scrollRef.current,
    count: events.length,
    estimateSize: React.useCallback(() => ROW_HEIGHT, []),
    overscan: 30,
    scrollMargin: headerHeight,
    getItemKey: index => events[index]._id,
  });
  const virtualItems = virtualizer.getVirtualItems();
  // the item offsets include the scrollMargin, the spacer rows are inside the body so they don't
  const paddingTop = (virtualItems[0]?.start ?? headerHeight) - headerHeight;
  const paddingBottom = virtualizer.getTotalSize() - ((virtualItems.at(-1)?.end ?? headerHeight) - headerHeight);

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
    const element = scrollRef.current;
    if (index === -1 || !element) {
      return;
    }
    // Not virtualizer.scrollToIndex, because:
    // - it clamps the offset to `getTotalSize() + scrollMargin - viewport`, and it measures the viewport as the
    //   scroll element's border box, which includes the border and the horizontal scrollbar, so it stops short of
    //   the bottom (e.g. linking to the last row doesn't reveal it fully);
    // - with `behavior: 'smooth'` it checks one frame later whether the offset was reached and scrolls again if not
    //   (up to 10 times), which restarts the smooth scroll on each frame;
    // - the native smooth scroll takes longer the further it goes, and the linked row (so its highlight) is only
    //   rendered once it's reached.
    // So the offset is computed from the DOM (exact, as rows have a fixed height) and scrolled to in a fixed time.
    cancelScrollRef.current?.();
    cancelScrollRef.current = animateScrollTop(element, getCenteredRowScrollTop(element, index, headerHeight));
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
      <div
        ref={scrollRef}
        className="max-h-96 w-full flex-1 overflow-hidden overflow-x-auto overflow-y-auto border border-solid border-(--hl-sm) select-none"
      >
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
          {/* only the visible rows are rendered, the space of the rows above and below them is kept by two spacer
              rows (the body's ::before / ::after), so the rows stay in the table layout */}
          <TableBody
            style={{ '--spacer-top': `${paddingTop}px`, '--spacer-bottom': `${paddingBottom}px` } as React.CSSProperties}
            className="divide divide-solid divide-(--hl-sm) before:table-row before:h-(--spacer-top) before:content-[''] after:table-row after:h-(--spacer-bottom) after:content-['']"
            items={virtualItems}
            // rows render from `events` and the selection, which change without changing the row keys
            dependencies={[events, selectionId, pendingEvents, linkedEvents, readyState]}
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
                <Row
                  data-testid="event-row"
                  style={{ height: ROW_HEIGHT }}
                  className={`group transition-colors ${rowExtraClasses}`}
                >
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
