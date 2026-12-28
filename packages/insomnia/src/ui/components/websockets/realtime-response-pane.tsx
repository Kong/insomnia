import classnames from 'classnames';
import type {
  McpResponse,
  RequestVersion,
  Response,
  ResponseTimelineEntry,
  SocketIOResponse,
  WebSocketResponse,
} from 'insomnia-data';
import { models } from 'insomnia-data';
import { deserializeNDJSON } from 'insomnia-data/common';
import React, { type FC, useEffect, useMemo, useState } from 'react';
import {
  Button,
  Input,
  SearchField,
  Tab,
  TabList,
  TabPanel,
  Tabs,
  TextField,
  Tooltip,
  TooltipTrigger,
} from 'react-aria-components';
import { Panel, PanelGroup, PanelResizeHandle } from 'react-resizable-panels';

import { docsMcpAuthentication } from '~/common/documentation';
import { KongLogo } from '~/ui/components/kong-logo';
import { useKonnectPluginsPane } from '~/ui/hooks/use-konnect-plugins-pane';
import { useMcpReadyState } from '~/ui/hooks/use-mcp-ready-state';
import { useRealtimeConnectionNotifications } from '~/ui/hooks/use-realtime-connection-notifications';
import { useStreamSummary } from '~/ui/hooks/use-stream-summary';

import { getSetCookieHeaders } from '../../../common/misc';
import { readResponsePluginEntries, RESPONSE_PLUGINS_BY_PROTOCOL } from '../../../konnect/response-diagnostics';
import type { McpEvent } from '../../../main/mcp/types';
import type { CurlEvent } from '../../../main/network/curl';
import type { SocketIOEvent } from '../../../main/network/socket-io';
import type { WebSocketEvent } from '../../../main/network/websocket';
import { useRequestLoaderData } from '../../../routes/organization.$organizationId.project.$projectId.workspace.$workspaceId.debug.request.$requestId';
import { AnalyticsEvent } from '../../../ui/analytics';
import { useReadyState } from '../../hooks/use-ready-state';
import { useRealtimeConnectionEvents } from '../../hooks/use-realtime-connection-events';
import { Dropdown, DropdownItem, DropdownSection, ItemContent } from '../base/dropdown';
import { ResponseHistoryDropdown } from '../dropdowns/response-history-dropdown';
import { ErrorBoundary } from '../error-boundary';
import { Icon } from '../icon';
import { MarkdownPreview } from '../markdown-preview';
import { McpCallList, McpCallView, type McpEventsViewMode, McpEventsViewSwitch } from '../mcp/calls-view';
import { McpEventView } from '../mcp/event-view';
import { getEventStatuses, type McpCall, pairMcpCalls } from '../mcp/mcp-calls';
import { McpNotificationTab } from '../mcp/mcp-notification-tab';
import { McpProtocolEraTag } from '../mcp/mcp-protocol-era-tag';
import { KonnectPluginsPane } from '../panes/konnect-plugins-pane';
import { Pane, PaneHeader } from '../panes/pane';
import { PlaceholderResponsePane } from '../panes/placeholder-response-pane';
import { SocketIOEventView } from '../socket-io/event-view';
import { SvgIcon } from '../svg-icon';
import { SizeTag } from '../tags/size-tag';
import { StatusTag } from '../tags/status-tag';
import { TimeTag } from '../tags/time-tag';
import { ResponseCookiesViewer } from '../viewers/response-cookies-viewer';
import { ResponseErrorViewer } from '../viewers/response-error-viewer';
import { ResponseHeadersViewer } from '../viewers/response-headers-viewer';
import { ResponseTimelineViewer } from '../viewers/response-timeline-viewer';
import { EventLogView } from './event-log-view';
import { EventView } from './event-view';
import { readWebSocketErrorMessage } from './realtime-response-pane-utils';

const StreamSummaryPanel: FC<{ requestId: string; streamSummary: ReturnType<typeof useStreamSummary> }> = ({
  requestId,
  streamSummary,
}) => {
  const showWarning = Boolean(streamSummary.resultPath) && streamSummary.summary.fragmentCount === 0;
  return (
    <div className="flex h-full flex-col">
      <div className="flex items-center gap-(--padding-sm) p-(--padding-sm)">
        <TextField
          // Uncontrolled: `key` resets the field when switching requests, but typing isn't
          // clobbered by the round-trip through patchRequestMeta -> loader revalidation
          // (same reason code-editor.tsx's filter input uses defaultValue, not value).
          key={requestId}
          aria-label="Stream summary JSONPath"
          defaultValue={streamSummary.resultPath ?? ''}
          onChange={value => {
            if (value === '') {
              streamSummary.setResultPath('');
            }
          }}
          className="w-full"
        >
          <Input
            placeholder={streamSummary.inferredPath ?? 'JSONPath, e.g. $.choices[0].delta.content'}
            onKeyDown={e => {
              if (e.key === 'Enter') {
                streamSummary.setResultPath(e.currentTarget.value);
              }
            }}
            className="w-full rounded-sm border border-solid border-(--hl-sm) bg-(--color-bg) px-2 py-1 text-(--color-font) transition-colors focus:ring-1 focus:ring-(--hl-md) focus:outline-hidden"
          />
        </TextField>
        {showWarning && (
          <TooltipTrigger>
            <Button
              aria-label="JSONPath matched no messages"
              className="flex aspect-square h-full shrink-0 items-center justify-center text-(--color-warning)"
            >
              <Icon icon="triangle-exclamation" />
            </Button>
            <Tooltip
              offset={8}
              className="max-w-xs rounded-md border border-solid border-(--hl-sm) bg-(--color-bg) px-3 py-2 text-sm text-(--color-font) shadow-lg select-none focus:outline-hidden"
            >
              This JSONPath did not match any incoming message.
            </Tooltip>
          </TooltipTrigger>
        )}
        <Dropdown
          aria-label="Stream summary render mode dropdown"
          triggerButton={
            <Button className="tall shrink-0">
              {streamSummary.renderMarkdown ? 'Markdown' : 'Plain text'}
              <i className="fa fa-caret-down space-left" />
            </Button>
          }
        >
          <DropdownSection aria-label="Render as section" title="Render as">
            <DropdownItem aria-label="Plain text">
              <ItemContent
                icon={streamSummary.renderMarkdown ? 'empty' : 'check'}
                label="Plain text"
                onClick={() => streamSummary.setRenderMarkdown(false)}
              />
            </DropdownItem>
            <DropdownItem aria-label="Markdown">
              <ItemContent
                icon={streamSummary.renderMarkdown ? 'check' : 'empty'}
                label="Markdown"
                onClick={() => streamSummary.setRenderMarkdown(true)}
              />
            </DropdownItem>
          </DropdownSection>
        </Dropdown>
      </div>
      <div className="flex-1 overflow-auto p-(--padding-sm)">
        {streamSummary.renderMarkdown ? (
          <MarkdownPreview markdown={streamSummary.summary.summary} />
        ) : (
          <pre className="font-mono text-sm whitespace-pre-wrap text-(--color-font)">
            {streamSummary.summary.summary}
          </pre>
        )}
      </div>
    </div>
  );
};

export const RealtimeResponsePane: FC<{ requestId?: string }> = () => {
  const { activeRequest, activeResponse, responses, requestVersions } = useRequestLoaderData()!;
  const isKonnectRequest = 'konnectRouteKey' in activeRequest && !!activeRequest.konnectRouteKey;

  if (!activeResponse) {
    return (
      <Pane type="response">
        <PaneHeader className="justify-normal!" />
        <PlaceholderResponsePane />
      </Pane>
    );
  }
  return (
    <RealTimeActiveResponsePaneWrapper
      response={activeResponse}
      responses={responses}
      requestVersions={requestVersions}
      autoSelectLatestEvent={models.mcpResponse.isMcpResponse(activeResponse)}
      isKonnectRequest={isKonnectRequest}
    />
  );
};

type ResponseType = WebSocketResponse | Response | SocketIOResponse | McpResponse;
type EventType = CurlEvent | WebSocketEvent | SocketIOEvent | McpEvent;
type ReadyState = 'disconnected' | 'connecting' | 'connected';
interface RealtimeActiveResponsePaneProps {
  response: ResponseType;
  responses: ResponseType[];
  requestVersions: RequestVersion[];
  autoSelectLatestEvent?: boolean;
  isKonnectRequest?: boolean;
}

const RealTimeActiveResponsePaneWrapper: FC<RealtimeActiveResponsePaneProps> = props => {
  const { response } = props;
  const protocol = useMemo(() => {
    if (models.socketIOResponse.isSocketIOResponse(response)) {
      return 'socketIO';
    }
    if (models.mcpResponse.isMcpResponse(response)) {
      return 'mcp';
    }
    return response.type === 'WebSocketResponse' ? 'webSocket' : 'curl';
  }, [response]);

  if (protocol === 'mcp') {
    return <RealTimeActiveResponsePaneForMcp {...props} />;
  }
  return <RealTimeActiveResponsePaneForOthers {...props} protocol={protocol} />;
};

const RealTimeActiveResponsePaneForMcp: FC<RealtimeActiveResponsePaneProps> = props => {
  const { response } = props;
  const requestId = response.parentId;
  const readyState = useMcpReadyState({ requestId });
  return <RealtimeActiveResponsePane {...props} readyState={readyState} />;
};

const RealTimeActiveResponsePaneForOthers: FC<
  RealtimeActiveResponsePaneProps & { protocol: 'curl' | 'webSocket' | 'socketIO' }
> = props => {
  const { response, protocol } = props;
  const requestId = response.parentId;
  const readyState = useReadyState({ requestId, protocol });
  return <RealtimeActiveResponsePane {...props} readyState={readyState ? 'connected' : 'disconnected'} />;
};

const RealtimeActiveResponsePane: FC<RealtimeActiveResponsePaneProps & { readyState: ReadyState }> = ({
  response,
  responses,
  requestVersions,
  autoSelectLatestEvent,
  isKonnectRequest,
  readyState,
}) => {
  const [selectedEvent, setSelectedEvent] = useState<EventType | null>(null);
  const [timeline, setTimeline] = useState<ResponseTimelineEntry[]>([]);
  // The timeline is read from disk asynchronously; tag it so a response switch can never
  // evaluate the previous response's body against the new response's status.
  const [timelineResponseId, setTimelineResponseId] = useState('');
  const [clearEventsBefore, setClearEventsBefore] = useState<number | null>(null);
  const [searchQuery, setSearchQuery] = useState('');
  const [eventType, setEventType] = useState<CurlEvent['type']>();
  const [mcpViewMode, setMcpViewMode] = useState<McpEventsViewMode>('stream');
  const [selectedCallId, setSelectedCallId] = useState<string | null>(null);
  const isConnected = readyState === 'connected';

  const protocol = useMemo(() => {
    if (models.socketIOResponse.isSocketIOResponse(response)) {
      return 'socketIO';
    }
    if (models.mcpResponse.isMcpResponse(response)) {
      return 'mcp';
    }
    return response.type === 'WebSocketResponse' ? 'webSocket' : 'curl';
  }, [response]);

  // Konnect routes for the `ws`/`wss` protocols sync to WebSocket requests; read only the
  // plugins that can run on those protocols.
  const isKonnectWebSocketResponse =
    Boolean(isKonnectRequest) && models.webSocketResponse.isWebSocketResponse(response);
  const responseTimeline = timelineResponseId === response._id ? timeline : [];
  const pluginEntries = isKonnectWebSocketResponse
    ? readResponsePluginEntries(
        response.headers,
        response.statusCode,
        readWebSocketErrorMessage(responseTimeline, response.statusCode),
        RESPONSE_PLUGINS_BY_PROTOCOL.ws,
      )
    : [];
  const pluginsPane = useKonnectPluginsPane(pluginEntries);

  const allEvents = useRealtimeConnectionEvents({ responseId: response._id, protocol }) as EventType[];
  const allNotifications = useRealtimeConnectionNotifications({ responseId: response._id, protocol });
  const showStreamSummaryTab = protocol === 'curl';
  const streamSummary = useStreamSummary({
    requestId: response.parentId,
    url: response.url,
    // Only curl carries stream-summary-shaped data — never feed socketIO's/webSocket's
    // events in here mislabeled as curl, even though showStreamSummaryTab already hides
    // the UI for those.
    events: showStreamSummaryTab ? (allEvents as CurlEvent[]) : [],
  });
  const handleSelection = (event: EventType) => {
    setSelectedEvent((selected: EventType | null) => (selected?._id === event._id ? null : event));
  };
  const getEventView = (selectedEvent: EventType) => {
    if (models.socketIOResponse.isSocketIOResponse(response)) {
      return <SocketIOEventView event={selectedEvent as SocketIOEvent} key={selectedEvent._id} />;
    } else if (models.mcpResponse.isMcpResponse(response)) {
      return <McpEventView event={selectedEvent as McpEvent} key={selectedEvent._id} status={eventStatuses.get(selectedEvent._id)} />;
    }

    return <EventView event={selectedEvent as WebSocketEvent} key={selectedEvent._id} />;
  };

  const events = useMemo(
    () =>
      allEvents.filter(event => {
        // Filter out events that are earlier than the clearEventsBefore timestamp
        if (clearEventsBefore && event.timestamp <= clearEventsBefore) {
          return false;
        }

        // Filter out events that don't match the selected event type
        if (eventType && event.type !== eventType) {
          return false;
        }

        // Filter out events that don't match the search query
        if (searchQuery) {
          if (event.type === 'message') {
            if (protocol === 'mcp') {
              // MCP message event data can search both method and json stringified data
              const eventMethod = 'method' in event ? event.method : '';
              const eventData = typeof event.data === 'string' ? event.data : JSON.stringify(event.data);
              return (
                eventMethod.toLowerCase().includes(searchQuery.toLowerCase()) ||
                eventData.toLowerCase().includes(searchQuery.toLowerCase())
              );
            }
            return event.data.toString().toLowerCase().includes(searchQuery.toLowerCase());
          }
          if (event.type === 'error') {
            return event.message.toLowerCase().includes(searchQuery.toLowerCase());
          }
          if (event.type === 'close') {
            return event.reason.toLowerCase().includes(searchQuery.toLowerCase());
          }

          // Filter out open events
          return false;
        }

        return true;
      }),
    [allEvents, clearEventsBefore, eventType, protocol, searchQuery],
  );

  useEffect(() => {
    if (events.length > 0 && autoSelectLatestEvent) {
      setSelectedEvent(events[0]);
    }
  }, [events, autoSelectLatestEvent]);

  // Pair on the unfiltered events, then keep a call when either its request or response matches the
  // event type / search filters, so a match on one side doesn't split the pair
  const calls = useMemo(() => {
    if (protocol !== 'mcp') {
      return [];
    }
    const matchedIds = new Set(events.map(event => event._id));
    const visibleEvents = (allEvents as McpEvent[]).filter(
      event => !clearEventsBefore || event.timestamp > clearEventsBefore,
    );
    return pairMcpCalls(visibleEvents).filter(
      call => matchedIds.has(call.request._id) || (call.response && matchedIds.has(call.response._id)),
    );
  }, [allEvents, clearEventsBefore, events, protocol]);
  const eventStatuses = useMemo(() => getEventStatuses(calls), [calls]);
  const selectedCall: McpCall | undefined = calls.find(call => call.id === selectedCallId);
  const isCallsMode = protocol === 'mcp' && mcpViewMode === 'calls';

  useEffect(() => {
    setSelectedCallId(null);
    setSelectedEvent(null);
    setSearchQuery('');
    setClearEventsBefore(null);
    // The timeline belongs to the previous response; drop it until the read below completes.
    setTimeline([]);
    setTimelineResponseId('');
  }, [response._id]);

  useEffect(() => {
    let isMounted = true;
    const fn = async () => {
      const content = await window.main.secureReadFile({
        path: response.timelinePath,
      });

      const timelineParsed = deserializeNDJSON(content);
      if (isMounted) {
        setTimeline(timelineParsed);
        setTimelineResponseId(response._id);
      }
    };
    fn();
    return () => {
      isMounted = false;
    };
  }, [response._id, response.timelinePath, events.length]);

  const isLongRunning =
    models.socketIOResponse.isSocketIOResponse(response) || models.mcpResponse.isMcpResponse(response);
  const hideCookies =
    models.socketIOResponse.isSocketIOResponse(response) || models.mcpResponse.isMcpResponse(response);
  const hideHeaders =
    models.socketIOResponse.isSocketIOResponse(response) ||
    (models.mcpResponse.isMcpResponse(response) && response.transportType === models.mcpRequest.TRANSPORT_TYPES.STDIO);

  const cookieHeaders = hideCookies ? [] : getSetCookieHeaders(response.headers);

  // When it is an MCP auth error, show the docs link about MCP authentication and keep the events view to be visible for better context.
  const isMCPAuthError = models.mcpResponse.isMcpResponse(response) && response.error && response.errorType === 'auth';

  return (
    <Pane type="response">
      <PaneHeader className="row-spaced">
        <div className="no-wrap scrollable scrollable--no-bars pad-left">
          {isLongRunning ? (
            <div className="flex items-center">
              <div
                data-testid="response-status-tag"
                className={classnames('px-2 py-1 capitalize', {
                  'bg-success': readyState === 'connected',
                  'bg-info': readyState === 'connecting',
                  'bg-danger': readyState === 'disconnected',
                })}
              >
                {readyState}
              </div>
              {models.mcpResponse.isMcpResponse(response) && <McpProtocolEraTag response={response} />}
            </div>
          ) : (
            <>
              <StatusTag statusCode={response.statusCode} statusMessage={response.statusMessage} />
              <TimeTag milliseconds={response.elapsedTime} steps={[]} />
              <SizeTag bytesRead={0} bytesContent={0} />
            </>
          )}
          {pluginsPane.available && (
            <Button
              className="inline-flex items-center justify-center gap-2 rounded-xs border border-transparent px-(--padding-sm) py-(--padding-xs) align-middle leading-[1em] text-(--color-font) ring-1 ring-transparent transition-all hover:bg-(--hl-xs) focus:ring-(--hl-md) focus:ring-inset aria-pressed:bg-(--hl-sm)"
              onPress={() => pluginsPane.setHidden(!pluginsPane.hidden)}
            >
              <KongLogo width="1em" height="1em" />
              {pluginsPane.show ? 'Hide Plugins' : 'Show Plugins'}
            </Button>
          )}
        </div>
        <ResponseHistoryDropdown activeResponse={response} requestVersions={requestVersions} responses={responses} />
      </PaneHeader>
      <Tabs
        key={response._id}
        aria-label="Request group tabs"
        className="flex h-full w-full flex-1 flex-col"
        defaultSelectedKey={showStreamSummaryTab && streamSummary.inferredPath != null ? 'summary' : 'events'}
      >
        <TabList
          className="flex h-(--line-height-sm) w-full shrink-0 items-center overflow-x-auto border-b border-solid border-b-(--hl-md) bg-(--color-bg)"
          aria-label="Request pane tabs"
        >
          <Tab
            className="flex h-full shrink-0 cursor-pointer items-center justify-between gap-2 px-3 py-1 text-(--hl) outline-hidden transition-colors duration-300 select-none hover:bg-(--hl-sm) hover:text-(--color-font) focus:bg-(--hl-sm) aria-selected:bg-(--hl-xs) aria-selected:text-(--color-font) aria-selected:hover:bg-(--hl-sm) aria-selected:focus:bg-(--hl-sm)"
            id="events"
          >
            Events
          </Tab>
          {showStreamSummaryTab && (
            <Tab
              className="flex h-full shrink-0 cursor-pointer items-center justify-between gap-2 px-3 py-1 text-(--hl) outline-hidden transition-colors duration-300 select-none hover:bg-(--hl-sm) hover:text-(--color-font) focus:bg-(--hl-sm) aria-selected:bg-(--hl-xs) aria-selected:text-(--color-font) aria-selected:hover:bg-(--hl-sm) aria-selected:focus:bg-(--hl-sm)"
              id="summary"
            >
              Summary
            </Tab>
          )}
          {models.mcpResponse.isMcpResponse(response) && (
            <Tab
              className="flex h-full shrink-0 cursor-pointer items-center justify-between gap-2 px-3 py-1 text-(--hl) outline-hidden transition-colors duration-300 select-none hover:bg-(--hl-sm) hover:text-(--color-font) focus:bg-(--hl-sm) aria-selected:bg-(--hl-xs) aria-selected:text-(--color-font) aria-selected:hover:bg-(--hl-sm) aria-selected:focus:bg-(--hl-sm)"
              id="notifications"
            >
              Notifications
              {allNotifications.length > 0 && (
                <span className="flex aspect-square items-center justify-between overflow-hidden rounded-lg border border-solid border-(--hl-md) p-2 text-xs">
                  {allNotifications.length}
                </span>
              )}
            </Tab>
          )}
          {!hideHeaders && (
            <Tab
              className="flex h-full shrink-0 cursor-pointer items-center justify-between gap-2 px-3 py-1 text-(--hl) outline-hidden transition-colors duration-300 select-none hover:bg-(--hl-sm) hover:text-(--color-font) focus:bg-(--hl-sm) aria-selected:bg-(--hl-xs) aria-selected:text-(--color-font) aria-selected:hover:bg-(--hl-sm) aria-selected:focus:bg-(--hl-sm)"
              id="headers"
            >
              Headers
              {response.headers.length > 0 && (
                <span className="flex aspect-square items-center justify-between overflow-hidden rounded-lg border border-solid border-(--hl-md) p-2 text-xs">
                  {response.headers.length}
                </span>
              )}
            </Tab>
          )}
          {!hideCookies && (
            <Tab
              className="flex h-full shrink-0 cursor-pointer items-center justify-between gap-2 px-3 py-1 text-(--hl) outline-hidden transition-colors duration-300 select-none hover:bg-(--hl-sm) hover:text-(--color-font) focus:bg-(--hl-sm) aria-selected:bg-(--hl-xs) aria-selected:text-(--color-font) aria-selected:hover:bg-(--hl-sm) aria-selected:focus:bg-(--hl-sm)"
              id="cookies"
            >
              Cookies
              {cookieHeaders.length > 0 && (
                <span className="flex aspect-square items-center justify-between overflow-hidden rounded-lg border border-solid border-(--hl-md) p-2 text-xs">
                  {cookieHeaders.length}
                </span>
              )}
            </Tab>
          )}
          <Tab
            className="flex h-full shrink-0 cursor-pointer items-center justify-between gap-2 px-3 py-1 text-(--hl) outline-hidden transition-colors duration-300 select-none hover:bg-(--hl-sm) hover:text-(--color-font) focus:bg-(--hl-sm) aria-selected:bg-(--hl-xs) aria-selected:text-(--color-font) aria-selected:hover:bg-(--hl-sm) aria-selected:focus:bg-(--hl-sm)"
            id="timeline"
          >
            Console
          </Tab>
        </TabList>
        <TabPanel className="flex w-full flex-1 flex-col overflow-hidden" id="events">
          <PanelGroup direction="vertical" className="grid h-full w-full grid-rows-[repeat(auto-fit,minmax(0,1fr))]">
            {response.error && !isMCPAuthError ? (
              <ResponseErrorViewer
                url={response.url}
                error={response.error}
                isMcpResponse={models.mcpResponse.isMcpResponse(response)}
              />
            ) : (
              <>
                <Panel minSize={10} defaultSize={36} className="box-border flex w-full flex-1 flex-col overflow-hidden">
                  <div
                    style={{
                      display: 'flex',
                      alignItems: 'center',
                      padding: 'var(--padding-sm)',
                      gap: 'var(--padding-sm)',
                    }}
                  >
                    {protocol === 'mcp' && <McpEventsViewSwitch value={mcpViewMode} onChange={setMcpViewMode} />}
                    <select
                      disabled={protocol === 'curl'}
                      onChange={e => setEventType(e.currentTarget.value as CurlEvent['type'])}
                    >
                      <option value="">All</option>
                      <option value="message">Message</option>
                      <option value="open">Open</option>
                      <option value="close">Close</option>
                      <option value="error">Error</option>
                    </select>
                    <SearchField
                      aria-label="Events filter"
                      className="group relative w-full flex-1"
                      defaultValue={searchQuery}
                      onChange={query => {
                        setSearchQuery(query);
                      }}
                    >
                      <Input
                        placeholder="Search"
                        className="w-full rounded-sm border border-solid border-(--hl-sm) bg-(--color-bg) py-1 pr-7 pl-2 text-(--color-font) transition-colors focus:ring-1 focus:ring-(--hl-md) focus:outline-hidden"
                      />
                      <div className="absolute top-0 right-0 flex h-full items-center px-2">
                        <Button className="flex aspect-square w-5 items-center justify-center rounded-sm text-sm text-(--color-font) ring-1 ring-transparent transition-all group-data-empty:hidden hover:bg-(--hl-xs) focus:ring-(--hl-md) focus:ring-inset aria-pressed:bg-(--hl-sm)">
                          <Icon icon="close" />
                        </Button>
                      </div>
                    </SearchField>
                    <Button
                      aria-label="Create in collection"
                      className="flex aspect-square h-full items-center justify-center rounded-sm text-sm text-(--color-font) ring-1 ring-transparent transition-all hover:bg-(--hl-xs) focus:ring-(--hl-md) focus:ring-inset aria-pressed:bg-(--hl-sm)"
                      onPress={() => {
                        const lastEvent = events[0];
                        setClearEventsBefore(lastEvent.timestamp);
                      }}
                    >
                      <SvgIcon icon="prohibited" />
                    </Button>
                  </div>

                  {isCallsMode && Boolean(calls.length) && (
                    <McpCallList
                      calls={calls}
                      selectionId={selectedCall?.id}
                      onSelect={call => setSelectedCallId(id => (id === call.id ? null : call.id))}
                    />
                  )}
                  {!isCallsMode && Boolean(events?.length) && (
                    <EventLogView
                      events={events}
                      onSelect={handleSelection}
                      selectionId={selectedEvent?._id}
                      autoSelectLatestEvent
                      protocol={protocol}
                      readyState={isConnected}
                    />
                  )}
                </Panel>
                {isMCPAuthError ? (
                  <ResponseErrorViewer
                    url={response.url}
                    error={response.error}
                    docsLink={docsMcpAuthentication}
                    showErrorDetails={false}
                    isMcpResponse
                  />
                ) : null}
                {isCallsMode && selectedCall && (
                  <>
                    <PanelResizeHandle className={'h-px w-full bg-(--hl-md)'} />
                    <Panel minSize={10} defaultSize={85}>
                      <div className="h-full flex-1">
                        <McpCallView call={selectedCall} key={selectedCall.id} />
                      </div>
                    </Panel>
                  </>
                )}
                {!isCallsMode && selectedEvent && (
                  <>
                    <PanelResizeHandle className={'h-px w-full bg-(--hl-md)'} />
                    <Panel minSize={10} defaultSize={models.mcpResponse.isMcpResponse(response) ? 85 : 60}>
                      <div className="h-full flex-1">{getEventView(selectedEvent)}</div>
                    </Panel>
                  </>
                )}
              </>
            )}
          </PanelGroup>
        </TabPanel>
        {showStreamSummaryTab && (
          <TabPanel className="flex w-full flex-1 flex-col overflow-hidden" id="summary">
            <StreamSummaryPanel requestId={response.parentId} streamSummary={streamSummary} />
          </TabPanel>
        )}
        {models.mcpResponse.isMcpResponse(response) && (
          <TabPanel className="flex w-full flex-1 flex-col overflow-hidden" id="notifications">
            <McpNotificationTab allEvents={allNotifications} />
          </TabPanel>
        )}
        {!models.socketIOResponse.isSocketIOResponse(response) && (
          <>
            <TabPanel className="flex w-full flex-1 flex-col overflow-y-auto" id="headers">
              <ErrorBoundary key={response._id} errorClassName="font-error pad text-center">
                <ResponseHeadersViewer
                  headers={response.headers}
                  onCopyAll={() => {
                    window.main.trackAnalyticsEvent({ event: AnalyticsEvent.mcpResponseHeadersCopyAllClicked });
                  }}
                />
              </ErrorBoundary>
            </TabPanel>
            <TabPanel className="flex w-full flex-1 flex-col overflow-y-auto" id="cookies">
              <ErrorBoundary key={response._id} errorClassName="font-error pad text-center">
                <ResponseCookiesViewer
                  cookiesSent={response.settingSendCookies}
                  cookiesStored={response.settingStoreCookies}
                  headers={cookieHeaders}
                />
              </ErrorBoundary>
            </TabPanel>
          </>
        )}
        <TabPanel className="flex w-full flex-1 flex-col overflow-hidden" id="timeline">
          <ResponseTimelineViewer key={response._id} timeline={responseTimeline} pinToBottom={true} />
        </TabPanel>
      </Tabs>
      {pluginsPane.show && (
        <KonnectPluginsPane entries={pluginEntries} onHide={() => pluginsPane.setHidden(true)} />
      )}
    </Pane>
  );
};
