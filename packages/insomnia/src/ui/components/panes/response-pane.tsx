import type { ResponseTimelineEntry } from 'insomnia-data';
import { models, services } from 'insomnia-data';
import { PREVIEW_MODE_SOURCE } from 'insomnia-data/common';
import { type FC, useCallback, useEffect, useMemo, useState } from 'react';
import { Button, Tab, TabList, TabPanel, Tabs, Toolbar } from 'react-aria-components';
import { useFetcher, useNavigate, useParams } from 'react-router';

import { bodyBufferToUtf8 } from '~/common/utils/utf8-bytes';
import { AnalyticsEvent } from '~/ui/analytics';
import { Dropdown, DropdownItem, ItemContent } from '~/ui/components/base/dropdown';
import { KongLogo } from '~/ui/components/kong-logo';
import { useCreateExample } from '~/ui/hooks/use-example-mutations';
import { buildResourceUrl } from '~/ui/hooks/use-insomnia-navigation';
import { useOpenKonnectDebuggerTab } from '~/ui/hooks/use-insomnia-tab';
import { useKonnectPluginsPane } from '~/ui/hooks/use-konnect-plugins-pane';
import { useRootLoaderData } from '~/ui/hooks/use-root-loader-data';

import { getSetCookieHeaders } from '../../../common/misc';
import { MAX_ACL_ERROR_BODY_BYTES, readResponsePluginEntries } from '../../../konnect/response-diagnostics';
import { cancelRequestById } from '../../../network/cancellation.renderer';
import {
  type RequestLoaderData,
  useRequestLoaderData,
} from '../../../routes/organization.$organizationId.project.$projectId.workspace.$workspaceId.debug.request.$requestId';
import { useExecutionState } from '../../hooks/use-execution-state';
import { useRequestMetaPatcher } from '../../hooks/use-request';
import { PreviewModeDropdown } from '../dropdowns/preview-mode-dropdown';
import { ResponseHistoryDropdown } from '../dropdowns/response-history-dropdown';
import { MockResponseExtractor } from '../editors/mock-response-extractor';
import { ErrorBoundary } from '../error-boundary';
import { showError, showModal } from '../modals';
import { AskModal } from '../modals/ask-modal';
import { ResponseTimer } from '../response-timer';
import { SizeTag } from '../tags/size-tag';
import { StatusTag } from '../tags/status-tag';
import { TimeTag } from '../tags/time-tag';
import { ResponseCookiesViewer } from '../viewers/response-cookies-viewer';
import { ResponseHeadersViewer } from '../viewers/response-headers-viewer';
import { ResponseTimelineViewer } from '../viewers/response-timeline-viewer';
import { ResponseViewer } from '../viewers/response-viewer';
import { BlankPane } from './blank-pane';
import { KonnectPluginsPane } from './konnect-plugins-pane';
import { Pane, PaneHeader } from './pane';
import { PlaceholderResponsePane } from './placeholder-response-pane';
import { RequestTestResultPane } from './request-test-result-pane';
import { downloadResponseBody } from './response-pane-utils';

interface Props {
  activeRequestId: string;
}

const konnectActionButtonClassName =
  'inline-flex items-center justify-center gap-2 rounded-xs border border-transparent px-(--padding-sm) py-(--padding-xs) align-middle leading-[1em] text-(--color-font) ring-1 ring-transparent transition-all hover:bg-(--hl-xs) focus:ring-(--hl-md) focus:ring-inset aria-pressed:bg-(--hl-sm)';

export const ResponsePane: FC<Props> = ({ activeRequestId }) => {
  const { organizationId, projectId, workspaceId } = useParams() as {
    organizationId: string;
    projectId: string;
    workspaceId: string;
  };
  const { activeRequest, activeRequestMeta, activeResponse, responses, requestVersions } =
    useRequestLoaderData() as RequestLoaderData;
  const filterHistory = activeRequestMeta.responseFilterHistory || [];
  const filter = activeRequestMeta.responseFilter || '';
  const patchRequestMeta = useRequestMetaPatcher();
  const createExampleMutation = useCreateExample();
  const navigate = useNavigate();
  const { settings } = useRootLoaderData()!;
  const openKonnectDebuggerTab = useOpenKonnectDebuggerTab();
  const previewMode = activeRequestMeta.previewMode || PREVIEW_MODE_SOURCE;
  const isKonnectRequest = 'konnectRouteKey' in activeRequest && !!activeRequest.konnectRouteKey;
  const aclResponseBodyText =
    isKonnectRequest &&
    (activeResponse?.statusCode === 401 || activeResponse?.statusCode === 403) &&
    activeResponse.bodyBuffer &&
    activeResponse.bodyBuffer.byteLength <= MAX_ACL_ERROR_BODY_BYTES
      ? bodyBufferToUtf8(activeResponse.bodyBuffer)
      : null;
  const pluginEntries =
    isKonnectRequest && activeResponse
      ? readResponsePluginEntries(activeResponse.headers, activeResponse.statusCode, aclResponseBodyText)
      : [];
  const pluginsPane = useKonnectPluginsPane(pluginEntries);
  const handleSetFilter = async (responseFilter: string) => {
    if (!activeResponse) {
      return;
    }
    const requestId = activeResponse.parentId;
    await patchRequestMeta(requestId, { responseFilter });
    const meta = await services.requestMeta.getByParentId(requestId);
    if (!meta) {
      return;
    }
    const responseFilterHistory = meta.responseFilterHistory.slice(0, 10);
    // Already in history or empty?
    if (!responseFilter || responseFilterHistory.includes(responseFilter)) {
      return;
    }
    responseFilterHistory.unshift(responseFilter);
    patchRequestMeta(requestId, { responseFilterHistory });
  };

  // Check if the request is sending by fetcher key
  const requestSendingFetcher = useFetcher({ key: `send-request-${activeRequest._id}` });
  const isRequestSending = requestSendingFetcher.state !== 'idle';

  const { isExecuting, steps } = useExecutionState({ requestId: activeRequest._id });

  const handleDownloadResponseBody = useCallback(
    async (prettify: boolean) => {
      try {
        await downloadResponseBody(
          activeRequest,
          activeResponse,
          prettify,
          activeResponse ? () => services.helpers.getResponseBodyBuffer(activeResponse) : undefined,
        );
      } catch (err) {
        showError({
          title: 'Failed to save response body',
          error: err instanceof Error ? err : new Error(String(err)),
        });
      }
    },
    [activeRequest, activeResponse],
  );
  const [timeline, setTimeline] = useState<ResponseTimelineEntry[]>([]);

  useEffect(() => {
    let isCancelled = false;

    if (!activeResponse) {
      setTimeline([]);
      return;
    }

    services.helpers.getResponseTimeline(activeResponse).then(responseTimeline => {
      if (!isCancelled) {
        setTimeline(responseTimeline);
      }
    });

    return () => {
      isCancelled = true;
    };
  }, [activeResponse]);

  const { passedTestCount, totalTestCount } = useMemo(() => {
    let passedTestCount = 0;
    let totalTestCount = 0;
    activeResponse?.requestTestResults.forEach(result => {
      if (result.status === 'passed') {
        passedTestCount++;
      }
      totalTestCount++;
    });
    return { passedTestCount, totalTestCount };
  }, [activeResponse]);
  const testResultCountTagColor =
    totalTestCount > 0 ? (passedTestCount === totalTestCount ? 'bg-lime-600' : 'bg-red-600') : 'bg-(--hl-sm)';

  if (!activeRequest) {
    return <BlankPane type="response" />;
  }

  // If there is no previous response, show placeholder for loading indicator
  if (!activeResponse) {
    return (
      <PlaceholderResponsePane>
        {isExecuting && (
          <ResponseTimer
            handleCancel={() => cancelRequestById(activeRequest._id)}
            activeRequestId={activeRequestId}
            steps={steps}
          />
        )}
      </PlaceholderResponsePane>
    );
  }

  const cookieHeaders = getSetCookieHeaders(activeResponse.headers);

  const saveAsExample = async () => {
    const responseBytes = Math.max(activeResponse.bytesContent, activeResponse.bytesRead);
    if (responseBytes > models.example.MAX_EXAMPLE_RESPONSE_BODY_BYTES) {
      showError(
        new Error(
          `Response body is ${(responseBytes / 1024 / 1024).toFixed(1)} MB; an example response is limited to 1 MB.`,
        ),
      );
      return;
    }
    try {
      const bodyBuffer = await services.helpers.getResponseBodyBuffer(activeResponse);
      const isSensitive = (name: string) => ['authorization', 'proxy-authorization'].includes(name.toLowerCase());
      const sensitiveHeaders = activeResponse.headers.filter(header => isSensitive(header.name));

      const createExample = async () => {
        const body = bodyBuffer ? bodyBufferToUtf8(bodyBuffer) : '';
        try {
          const example = await createExampleMutation.mutateAsync({
            requestId: activeRequest._id,
            analytics: {
              projectId,
              collectionId: workspaceId,
              source: 'response-pane',
              hasSensitiveHeaders: sensitiveHeaders.length > 0,
              isNonUtf8Body: isNonUtf8,
            },
            response: {
              statusCode: activeResponse.statusCode,
              statusMessage: activeResponse.statusMessage,
              headers: activeResponse.headers
                // Session state must not be stored in (or replayed from) a
                // canned example.
                .filter(
                  header =>
                    !models.example.EXAMPLE_RESPONSE_HEADER_DENYLIST.includes(header.name.toLowerCase()),
                )
                .map(header => ({ name: header.name, value: header.value })),
              body,
            },
          });
          navigate(buildResourceUrl({ organizationId, projectId, workspaceId, resource: example }));
        } catch {
          // The mutation has already reported the failure.
        }
      };

      // Collect every reason that warrants a confirmation before saving. A body
      // over the stored-example limit needs none: the service refuses it.
      // Detect binary / non-UTF-8 bodies: force-decoding them to UTF-8 would
      // silently mojibake the stored example body.
      let isNonUtf8 = false;
      if (typeof bodyBuffer !== 'string' && bodyBuffer !== undefined) {
        try {
          new TextDecoder('utf-8', { fatal: true }).decode(bodyBuffer);
        } catch {
          isNonUtf8 = true;
        }
      }

      if (sensitiveHeaders.length > 0 || isNonUtf8) {
        showModal(AskModal, {
          title: 'Save response as example?',
          yesText: 'Save as Example',
          noText: 'Cancel',
          message: (
            <div className="flex flex-col gap-2 text-left">
              {sensitiveHeaders.length > 0 && (
                <p>
                  The response contains sensitive header
                  {sensitiveHeaders.length > 1 ? 's' : ''}{' '}
                  {sensitiveHeaders.map(header => header.name).join(', ')}, which will be stored in the example and
                  included in Git history and exports.
                </p>
              )}
              {isNonUtf8 && <p>The response body is not valid UTF-8 text; saving it will produce mojibake.</p>}
              <p className="text-sm text-(--hl)">You can still save it if you need the complete response on record.</p>
            </div>
          ),
          onDone: async confirmed => {
            if (confirmed) {
              createExample();
            }
          },
        });
        return;
      }

      createExample();
    } catch (err) {
      showError(err instanceof Error ? err : new Error(String(err)));
    }
  };

  const canSaveExample = models.example.canHostExamples(activeRequest);
  const konnectIcon = (
    <span className="flex items-center px-(--padding-xs)">
      <KongLogo width="1em" height="1em" />
    </span>
  );
  const overflowActions = [
    ...(isKonnectRequest
      ? [
          {
            id: 'debug',
            label: 'Debug',
            icon: konnectIcon,
            action: () => openKonnectDebuggerTab(organizationId, projectId),
          },
        ]
      : []),
    ...(pluginsPane.available
      ? [
          {
            id: 'plugins',
            label: pluginsPane.show ? 'Hide Plugins' : 'Show Plugins',
            icon: konnectIcon,
            action: () => pluginsPane.setHidden(!pluginsPane.hidden),
          },
        ]
      : []),
  ];

  return (
    <Pane type="response">
      {!activeResponse ? null : (
        <PaneHeader className="row-spaced @container">
          <div aria-atomic="true" aria-live="polite" className="no-wrap scrollable scrollable--no-bars pad-left">
            <StatusTag statusCode={activeResponse.statusCode} statusMessage={activeResponse.statusMessage} />
            <TimeTag milliseconds={activeResponse.elapsedTime} steps={steps} />
            <SizeTag bytesRead={activeResponse.bytesRead} bytesContent={activeResponse.bytesContent} />
            {isKonnectRequest && (
              <Button
                className={`hidden @min-[44rem]:inline-flex ${konnectActionButtonClassName}`}
                onPress={() => openKonnectDebuggerTab(organizationId, projectId)}
              >
                <KongLogo width="1em" height="1em" />
                Debug
              </Button>
            )}
            {pluginsPane.available && (
              <Button
                className={`hidden @min-[44rem]:inline-flex ${konnectActionButtonClassName}`}
                onPress={() => pluginsPane.setHidden(!pluginsPane.hidden)}
              >
                <KongLogo width="1em" height="1em" />
                {pluginsPane.show ? 'Hide Plugins' : 'Show Plugins'}
              </Button>
            )}
          </div>
          <div className="flex shrink-0 items-center gap-1">
            {overflowActions.length > 0 && (
              <div className="flex items-center @min-[44rem]:hidden">
                <Dropdown
                  aria-label="Kong API Gateway response actions"
                  placement="bottom end"
                  triggerButton={
                    <Button className={konnectActionButtonClassName} aria-label="Kong API Gateway response actions">
                      <KongLogo width="1em" height="1em" />
                    </Button>
                  }
                >
                  {overflowActions.map(action => (
                    <DropdownItem key={action.id} aria-label={action.label}>
                      <ItemContent icon={action.icon} label={action.label} onClick={action.action} />
                    </DropdownItem>
                  ))}
                </Dropdown>
              </div>
            )}
            {canSaveExample && (
              <button
                type="button"
                className="btn btn--super-compact tall inline-flex items-center justify-center gap-2"
                data-testid="button-save-as-example"
                title="Save response as example"
                aria-label="Save as Example"
                onClick={saveAsExample}
              >
                <i className="fa fa-bookmark" />
                <span className="hidden @min-[38rem]:inline">Save as Example</span>
              </button>
            )}
            <ResponseHistoryDropdown
              activeResponse={activeResponse}
              responses={responses}
              requestVersions={requestVersions}
            />
          </div>
        </PaneHeader>
      )}
      <Tabs
        aria-label="Request group tabs"
        className="flex h-full w-full flex-1 flex-col"
        onSelectionChange={key => {
          if (key === 'mock-response') {
            window.main.trackAnalyticsEvent({
              event: AnalyticsEvent.responseToMockClicked,
              properties: {
                source: 'Response Pane Tab',
              },
            });
          }
        }}
      >
        <TabList
          className="flex h-(--line-height-sm) w-full shrink-0 items-center overflow-x-auto border-b border-solid border-b-(--hl-md) bg-(--color-bg)"
          aria-label="Request pane tabs"
        >
          <Tab
            className="flex h-full shrink-0 cursor-pointer items-center justify-between gap-2 px-3 py-1 text-(--hl) outline-hidden transition-colors duration-300 select-none hover:bg-(--hl-sm) hover:text-(--color-font) focus:bg-(--hl-sm) aria-selected:bg-(--hl-xs) aria-selected:text-(--color-font) aria-selected:hover:bg-(--hl-sm) aria-selected:focus:bg-(--hl-sm)"
            id="preview"
          >
            Preview
          </Tab>
          <Tab
            className="flex h-full shrink-0 cursor-pointer items-center justify-between gap-2 px-3 py-1 text-(--hl) outline-hidden transition-colors duration-300 select-none hover:bg-(--hl-sm) hover:text-(--color-font) focus:bg-(--hl-sm) aria-selected:bg-(--hl-xs) aria-selected:text-(--color-font) aria-selected:hover:bg-(--hl-sm) aria-selected:focus:bg-(--hl-sm)"
            id="headers"
          >
            Headers
            {activeResponse.headers.length > 0 && (
              <span className="flex aspect-square items-center justify-between overflow-hidden rounded-lg border border-solid border-(--hl-md) p-2 text-xs">
                {activeResponse.headers.length}
              </span>
            )}
          </Tab>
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
          <Tab
            className="flex h-full shrink-0 cursor-pointer items-center justify-between gap-2 px-3 py-1 text-(--hl) outline-hidden transition-colors duration-300 select-none hover:bg-(--hl-sm) hover:text-(--color-font) focus:bg-(--hl-sm) aria-selected:bg-(--hl-xs) aria-selected:text-(--color-font) aria-selected:hover:bg-(--hl-sm) aria-selected:focus:bg-(--hl-sm)"
            id="test-results"
          >
            <div>
              <span>Tests</span>
              <span className={`ml-1 rounded-xs px-1 ${testResultCountTagColor}`} style={{ color: 'white' }}>
                {`${passedTestCount} / ${totalTestCount}`}
              </span>
            </div>
          </Tab>
          <Tab
            className="flex h-full shrink-0 cursor-pointer items-center justify-between gap-2 px-3 py-1 text-(--hl) outline-hidden transition-colors duration-300 select-none hover:bg-(--hl-sm) hover:text-(--color-font) focus:bg-(--hl-sm) aria-selected:bg-(--hl-xs) aria-selected:text-(--color-font) aria-selected:hover:bg-(--hl-sm) aria-selected:focus:bg-(--hl-sm)"
            id="mock-response"
          >
            → Mock
          </Tab>
          <Tab
            className="flex h-full shrink-0 cursor-pointer items-center justify-between gap-2 px-3 py-1 text-(--hl) outline-hidden transition-colors duration-300 select-none hover:bg-(--hl-sm) hover:text-(--color-font) focus:bg-(--hl-sm) aria-selected:bg-(--hl-xs) aria-selected:text-(--color-font) aria-selected:hover:bg-(--hl-sm) aria-selected:focus:bg-(--hl-sm)"
            id="timeline"
          >
            Console
          </Tab>
        </TabList>
        <TabPanel className="flex w-full flex-1 flex-col overflow-hidden" id="preview">
          <Toolbar className="flex h-(--line-height-sm) w-full shrink-0 items-center border-b border-solid border-(--hl-md) px-2">
            <PreviewModeDropdown
              download={handleDownloadResponseBody}
              copyToClipboard={async () => {
                const bodyBuffer = activeResponse ? await services.helpers.getResponseBodyBuffer(activeResponse) : null;
                if (bodyBuffer) {
                  window.clipboard.writeText(bodyBufferToUtf8(bodyBuffer));
                }
              }}
            />
          </Toolbar>
          <ResponseViewer
            key={activeResponse._id}
            bytes={Math.max(activeResponse.bytesContent, activeResponse.bytesRead)}
            contentType={activeResponse.contentType || ''}
            disableHtmlPreviewJs={settings.disableHtmlPreviewJs}
            disablePreviewLinks={settings.disableResponsePreviewLinks}
            download={handleDownloadResponseBody}
            editorFontSize={settings.editorFontSize}
            error={activeResponse.error}
            filter={filter}
            filterHistory={filterHistory}
            bodyBuffer={activeResponse.bodyBuffer}
            getBody={() => services.helpers.getResponseBodyBuffer(activeResponse)}
            previewMode={activeResponse.error ? PREVIEW_MODE_SOURCE : previewMode}
            responseId={activeResponse._id}
            updateFilter={activeResponse.error ? undefined : handleSetFilter}
            url={activeResponse.url}
          />
        </TabPanel>
        <TabPanel className="flex w-full flex-1 flex-col overflow-y-auto" id="headers">
          <ErrorBoundary key={activeResponse._id} errorClassName="font-error pad text-center">
            <ResponseHeadersViewer
              headers={activeResponse.headers}
              onCopyAll={() => {
                window.main.trackAnalyticsEvent({ event: AnalyticsEvent.responseHeadersCopyAllClicked });
              }}
            />
          </ErrorBoundary>
        </TabPanel>
        <TabPanel className="flex w-full flex-1 flex-col overflow-y-auto" id="cookies">
          <ErrorBoundary key={activeResponse._id} errorClassName="font-error pad text-center">
            <ResponseCookiesViewer
              cookiesSent={activeResponse.settingSendCookies}
              cookiesStored={activeResponse.settingStoreCookies}
              headers={cookieHeaders}
            />
          </ErrorBoundary>
        </TabPanel>
        <TabPanel className="flex w-full flex-1 flex-col overflow-y-auto" id="test-results">
          <RequestTestResultPane requestTestResults={activeResponse.requestTestResults} />
        </TabPanel>
        <TabPanel className="flex w-full flex-1 flex-col overflow-y-auto" id="mock-response">
          <MockResponseExtractor />
        </TabPanel>
        <TabPanel className="flex w-full flex-1 flex-col overflow-y-auto" id="timeline">
          <ErrorBoundary key={activeResponse._id} errorClassName="font-error pad text-center">
            <ResponseTimelineViewer key={activeResponse._id} timeline={timeline} />
          </ErrorBoundary>
        </TabPanel>
      </Tabs>
      {pluginsPane.show && (
        <KonnectPluginsPane entries={pluginEntries} onHide={() => pluginsPane.setHidden(true)} />
      )}
      <ErrorBoundary errorClassName="font-error pad text-center">
        {(isExecuting || isRequestSending) && (
          <ResponseTimer
            handleCancel={() => cancelRequestById(activeRequest._id)}
            activeRequestId={activeRequestId}
            steps={steps}
          />
        )}
      </ErrorBoundary>
    </Pane>
  );
};
