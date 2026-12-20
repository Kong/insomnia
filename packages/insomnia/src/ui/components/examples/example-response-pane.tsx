import { models, services } from 'insomnia-data';
import {
  deserializeNDJSON,
  getPreviewModeName,
  PREVIEW_MODE_FRIENDLY,
  PREVIEW_MODE_SOURCE,
  PREVIEW_MODES,
  type PreviewMode,
  RESPONSE_CODE_REASONS,
} from 'insomnia-data/common';
import { useEffect, useState } from 'react';
import { Button, Tab, TabList, TabPanel, Tabs } from 'react-aria-components';
import { useParams } from 'react-router';

import { bodyBufferToUtf8 } from '~/common/utils/utf8-bytes';
import { cancelRequestById } from '~/network/cancellation.renderer';
import { CodeEditor } from '~/ui/components/.client/codemirror/code-editor';
import { Dropdown, DropdownItem, ItemContent } from '~/ui/components/base/dropdown';
import { ExampleResponseHeadersEditor } from '~/ui/components/examples/example-response-headers-editor';
import { showError } from '~/ui/components/modals';
import { Pane, PaneBody, PaneHeader } from '~/ui/components/panes/pane';
import { PlaceholderResponsePane } from '~/ui/components/panes/placeholder-response-pane';
import { ResponseTimer } from '~/ui/components/response-timer';
import { SizeTag } from '~/ui/components/tags/size-tag';
import { StatusTag } from '~/ui/components/tags/status-tag';
import { TimeTag } from '~/ui/components/tags/time-tag';
import { ResponseHeadersViewer } from '~/ui/components/viewers/response-headers-viewer';
import { ResponseTimelineViewer } from '~/ui/components/viewers/response-timeline-viewer';
import { ResponseViewer } from '~/ui/components/viewers/response-viewer';
import { useExampleEditorContext } from '~/ui/context/example-editor-context';
import type { ExampleTryResult } from '~/ui/hooks/use-example-try-it';
import { useExecutionState } from '~/ui/hooks/use-execution-state';
import { useRootLoaderData } from '~/ui/hooks/use-root-loader-data';
import { trackExampleResponseApplied } from '~/ui/utils/example-telemetry';

const { MAX_EXAMPLE_RESPONSE_BODY_BYTES, isExampleResponseBodyWithinLimit } = models.example;

interface ExampleResponsePaneProps {
  // Result of the latest Try it send, if any.
  tryItResult: ExampleTryResult | null;
  isSending: boolean;
}

export const ExampleResponsePane = ({ tryItResult, isSending }: ExampleResponsePaneProps) => {
  const { exampleId, response, patchExampleResponse } = useExampleEditorContext()!;
  const { projectId, workspaceId } = useParams() as { projectId: string; workspaceId: string };
  const { settings } = useRootLoaderData()!;
  const [view, setView] = useState<'canned' | 'actual'>('canned');
  const [previewMode, setPreviewMode] = useState<PreviewMode>(PREVIEW_MODE_FRIENDLY);
  const { steps } = useExecutionState({ requestId: isSending ? exampleId : undefined });

  // Switch to the actual response when a new send completes; back to the saved
  // example view when there is no result.
  useEffect(() => {
    setView(tryItResult ? 'actual' : 'canned');
  }, [tryItResult]);

  const cannedBody = response.body;
  const cannedContentType = response.headers.find(h => h.name.toLowerCase() === 'content-type')?.value || '';

  // The stored body is always within the limit (the service refuses larger
  // writes), so only the draft being typed can exceed it. Track the fact rather
  // than a byte count: an exact UTF-8 count has to encode the whole body, which
  // is only needed in the band where the count can cross the limit (a UTF-8
  // size is between the code-unit length and three times it).
  const [isDraftBodyTooLarge, setIsDraftBodyTooLarge] = useState(() => !isExampleResponseBodyWithinLimit(cannedBody));

  const handleBodyChange = (body: string) => {
    const tooLarge =
      body.length > MAX_EXAMPLE_RESPONSE_BODY_BYTES ||
      (body.length * 3 > MAX_EXAMPLE_RESPONSE_BODY_BYTES && !isExampleResponseBodyWithinLimit(body));
    setIsDraftBodyTooLarge(tooLarge);
    if (tooLarge) {
      return;
    }
    patchExampleResponse({ body });
  };

  const [statusCodeDraft, setStatusCodeDraft] = useState(String(response.statusCode));
  const [statusCodeError, setStatusCodeError] = useState('');

  const changeStatusCode = (value: string) => {
    setStatusCodeDraft(value);
    const statusCode = Number(value);
    // Keep the invalid value in the field so the user can finish typing, but
    // never persist it: the model rejects non-finite codes.
    if (!/^\d{3}$/.test(value) || statusCode < 100 || statusCode > 999) {
      setStatusCodeError('Enter a status code between 100 and 999');
      return;
    }
    setStatusCodeError('');
    patchExampleResponse({ statusCode });
  };

  useEffect(() => {
    setIsDraftBodyTooLarge(!isExampleResponseBodyWithinLimit(cannedBody));
  }, [cannedBody, exampleId]);

  // Status code is a local draft so an incomplete value stays in the field
  // while typing; mirror changes made elsewhere (another window, a git pull).
  useEffect(() => {
    setStatusCodeDraft(String(response.statusCode));
    setStatusCodeError('');
  }, [exampleId, response.statusCode]);

  if (isSending && !tryItResult) {
    return (
      <PlaceholderResponsePane>
        <ResponseTimer handleCancel={() => cancelRequestById(exampleId)} activeRequestId={exampleId} steps={steps} />
      </PlaceholderResponsePane>
    );
  }

  const applyActualResponse = async () => {
    if (!tryItResult || tryItResult.response.error) {
      return;
    }
    const actualResponse = tryItResult.response;
    // Reject from the metadata first: reading a multi-hundred-MB body only to report the limit
    // would freeze the renderer.
    const responseBytes = Math.max(actualResponse.bytesContent, actualResponse.bytesRead);
    if (responseBytes > models.example.MAX_EXAMPLE_RESPONSE_BODY_BYTES) {
      showError(
        new Error(
          `Response body is ${(responseBytes / 1024 / 1024).toFixed(1)} MB; an example response is limited to 1 MB.`,
        ),
      );
      return;
    }
    try {
      const bodyBuffer = await services.helpers.getResponseBodyBuffer(actualResponse);
      // Same rule as saving a live response: force-decoding a binary body would silently
      // mojibake the stored example.
      if (typeof bodyBuffer !== 'string' && bodyBuffer !== undefined) {
        try {
          new TextDecoder('utf-8', { fatal: true }).decode(bodyBuffer);
        } catch {
          showError(new Error('The response body is not text, so it was not applied to the example.'));
          return;
        }
      }
      const body = typeof bodyBuffer === 'string' ? bodyBuffer : bodyBufferToUtf8(bodyBuffer);
      if (!isExampleResponseBodyWithinLimit(body)) {
        showError(new Error('The response body is over the 1 MB example limit; it was not applied.'));
        return;
      }
      patchExampleResponse({
        statusCode: actualResponse.statusCode,
        statusMessage: actualResponse.statusMessage,
        // Same rule as saving a live response: session state must not be
        // stored in (or replayed from) a canned example.
        headers: actualResponse.headers
          .filter(header => !models.example.EXAMPLE_RESPONSE_HEADER_DENYLIST.includes(header.name.toLowerCase()))
          .map(header => ({ name: header.name, value: header.value })),
        body,
      });
      trackExampleResponseApplied(response, actualResponse, body, {
        projectId,
        collectionId: workspaceId,
        exampleId,
      });
      setView('canned');
    } catch (err) {
      showError({ title: 'Failed to update the example response', error: err as Error });
    }
  };

  const showActual = view === 'actual' && tryItResult;

  return (
    <Pane type="response">
      <PaneHeader className="row-spaced">
        <div className="flex w-full items-center justify-between gap-2">
          <div aria-atomic="true" aria-live="polite" className="no-wrap scrollable scrollable--no-bars pad-left">
            {showActual ? (
              <>
                <StatusTag
                  statusCode={tryItResult.response.statusCode}
                  statusMessage={tryItResult.response.statusMessage}
                />
                <TimeTag milliseconds={tryItResult.response.elapsedTime} steps={steps} />
                <SizeTag
                  bytesRead={tryItResult.response.bytesRead}
                  bytesContent={tryItResult.response.bytesContent}
                />
              </>
            ) : (
              <StatusTag statusCode={response.statusCode} statusMessage={response.statusMessage} />
            )}
          </div>
          {tryItResult && (
            <div className="flex items-center gap-2">
              {showActual && !tryItResult.response.error && (
                <Button
                  className="flex items-center rounded-xs bg-(--color-surprise) px-3 py-1 text-sm text-(--color-font-surprise)"
                  onPress={applyActualResponse}
                >
                  Update Example Response
                </Button>
              )}
              <div className="flex overflow-hidden rounded-xs border border-solid border-(--hl-md)">
                <Button
                  className="px-3 py-1 text-sm text-(--hl) outline-hidden transition-colors select-none hover:bg-(--hl-sm) hover:text-(--color-font) aria-pressed:bg-(--hl-xs) aria-pressed:text-(--color-font)"
                  aria-pressed={view === 'canned'}
                  onPress={() => setView('canned')}
                >
                  Saved
                </Button>
                <Button
                  className="px-3 py-1 text-sm text-(--hl) outline-hidden transition-colors select-none hover:bg-(--hl-sm) hover:text-(--color-font) aria-pressed:bg-(--hl-xs) aria-pressed:text-(--color-font)"
                  aria-pressed={view === 'actual'}
                  onPress={() => setView('actual')}
                >
                  Actual
                </Button>
              </div>
            </div>
          )}
        </div>
      </PaneHeader>
      <PaneBody>
        {showActual ? (
          <ActualResponseTabs
            result={tryItResult}
            previewMode={previewMode}
            onPreviewModeChange={setPreviewMode}
            settings={settings}
          />
        ) : (
          <CannedResponseTabs
            exampleId={exampleId}
            response={response}
            cannedBody={cannedBody}
            cannedContentType={cannedContentType}
            isDraftBodyTooLarge={isDraftBodyTooLarge}
            onBodyChange={handleBodyChange}
            onHeadersChange={headers => patchExampleResponse({ headers })}
            statusCodeDraft={statusCodeDraft}
            statusCodeError={statusCodeError}
            onStatusCodeChange={changeStatusCode}
            onStatusMessageChange={statusMessage => patchExampleResponse({ statusMessage })}
          />
        )}
      </PaneBody>
      {/* A re-send keeps the previous response visible, so the timer is an
          overlay here just like the request pane's. */}
      {isSending && (
        <ResponseTimer handleCancel={() => cancelRequestById(exampleId)} activeRequestId={exampleId} steps={steps} />
      )}
    </Pane>
  );
};

const tabClassName =
  'flex h-full shrink-0 cursor-pointer items-center justify-between gap-2 px-3 py-1 text-(--hl) outline-hidden transition-colors duration-300 select-none hover:bg-(--hl-sm) hover:text-(--color-font) focus:bg-(--hl-sm) aria-selected:bg-(--hl-xs) aria-selected:text-(--color-font) aria-selected:hover:bg-(--hl-sm) aria-selected:focus:bg-(--hl-sm)';
const tabListClassName =
  'flex h-(--line-height-sm) w-full shrink-0 items-center overflow-x-auto border-b border-solid border-b-(--hl-md) bg-(--color-bg)';

const ActualResponseTabs = ({
  result,
  previewMode,
  onPreviewModeChange,
  settings,
}: {
  result: ExampleTryResult;
  previewMode: PreviewMode;
  onPreviewModeChange: (mode: PreviewMode) => void;
  settings: { disableHtmlPreviewJs: boolean; disableResponsePreviewLinks: boolean; editorFontSize: number };
}) => {
  const { response, timeline } = result;
  return (
    <Tabs key="actual" aria-label="Actual response" className="flex h-full w-full flex-1 flex-col">
      <TabList className={tabListClassName} aria-label="Actual response tabs">
        <Tab className={tabClassName} id="preview">
          Preview
        </Tab>
        <Tab className={tabClassName} id="headers">
          Headers
        </Tab>
        <Tab className={tabClassName} id="timeline">
          Console
        </Tab>
      </TabList>
      <TabPanel className="flex w-full flex-1 flex-col overflow-y-auto" id="preview">
        <div className="flex h-(--line-height-sm) w-full shrink-0 items-center border-b border-solid border-b-(--hl-md) px-2">
          <Dropdown
            aria-label="Preview Mode Dropdown"
            triggerButton={
              <Button className="text-(--hl)">
                {getPreviewModeName(previewMode)}
                <i className="fa fa-caret-down space-left" />
              </Button>
            }
          >
            {PREVIEW_MODES.map(mode => (
              <DropdownItem key={mode} aria-label={getPreviewModeName(mode, true)}>
                <ItemContent
                  icon={previewMode === mode ? 'check' : 'empty'}
                  label={getPreviewModeName(mode, true)}
                  onClick={() => onPreviewModeChange(mode)}
                />
              </DropdownItem>
            ))}
          </Dropdown>
        </div>
        <ResponseViewer
          // The viewer keeps its body in state from the first mount, so a new
          // result has to remount it; the request pane keys it the same way.
          key={response._id}
          bytes={response.bytesContent ?? response.bytesRead}
          contentType={response.contentType || ''}
          disableHtmlPreviewJs={settings.disableHtmlPreviewJs}
          disablePreviewLinks={settings.disableResponsePreviewLinks}
          download={() => {}}
          editorFontSize={settings.editorFontSize}
          error={response.error}
          filter=""
          filterHistory={[]}
          bodyBuffer={response.bodyBuffer}
          getBody={() => services.helpers.getResponseBodyBuffer(response)}
          previewMode={response.error ? PREVIEW_MODE_SOURCE : previewMode}
          responseId={response._id}
          url={response.url}
        />
      </TabPanel>
      <TabPanel className="flex w-full flex-1 flex-col overflow-y-auto" id="headers">
        <ResponseHeadersViewer headers={response.headers} />
      </TabPanel>
      <TabPanel className="flex w-full flex-1 flex-col overflow-y-auto" id="timeline">
        <ResponseTimelineViewer
          timeline={deserializeNDJSON(timeline.join('\n'))}
          pinToBottom
        />
      </TabPanel>
    </Tabs>
  );
};

const CannedResponseTabs = ({
  exampleId,
  response,
  cannedBody,
  cannedContentType,
  isDraftBodyTooLarge,
  onBodyChange,
  onHeadersChange,
  statusCodeDraft,
  statusCodeError,
  onStatusCodeChange,
  onStatusMessageChange,
}: {
  exampleId: string;
  response: { statusCode: number; statusMessage: string; headers: { name: string; value: string }[] };
  cannedBody: string;
  cannedContentType: string;
  isDraftBodyTooLarge: boolean;
  onBodyChange: (body: string) => void;
  onHeadersChange: (headers: { name: string; value: string }[]) => void;
  statusCodeDraft: string;
  statusCodeError: string;
  onStatusCodeChange: (value: string) => void;
  onStatusMessageChange: (value: string) => void;
}) => (
  <Tabs key="canned" aria-label="Example response config" className="flex h-full w-full flex-1 flex-col">
    <TabList className={tabListClassName} aria-label="Example response tabs">
      <Tab className={tabClassName} id="body">
        Body
      </Tab>
      <Tab className={tabClassName} id="headers">
        Headers
      </Tab>
      <Tab className={tabClassName} id="status">
        Status
      </Tab>
    </TabList>
    <TabPanel className="flex w-full flex-1 flex-col overflow-y-auto" id="body">
      {isDraftBodyTooLarge && (
        <p className="pad-left pb-2 text-(--color-danger)">
          This body is over the {MAX_EXAMPLE_RESPONSE_BODY_BYTES / 1024 / 1024} MB limit for a stored example. Changes
          are not saved until it is smaller; examples are kept in Git history and cloud snapshots, so the limit applies
          to every write.
        </p>
      )}
      <CodeEditor
        key={exampleId}
        id="example-response-body-editor"
        historyKey={`example-response-body-editor::${exampleId}`}
        showPrettifyButton
        defaultValue={cannedBody}
        onChange={onBodyChange}
        mode={cannedContentType}
        placeholder="..."
        enableNunjucks
      />
    </TabPanel>
    <TabPanel className="relative flex w-full flex-1 flex-col overflow-hidden" id="headers">
      <ExampleResponseHeadersEditor headers={response.headers} onChange={onHeadersChange} />
    </TabPanel>
    <TabPanel className="flex w-full flex-1 flex-col overflow-y-auto" id="status">
      <div className="w-full px-4">
        <div className="form-row">
          <div className="form-control form-control--outlined">
            <label htmlFor="example-response-status-code-editor">
              <small>Status Code</small>
            </label>
            <input
              id="example-response-status-code-editor"
              type="text"
              inputMode="numeric"
              value={statusCodeDraft}
              aria-invalid={Boolean(statusCodeError)}
              aria-describedby={statusCodeError ? 'example-response-status-code-error' : undefined}
              onChange={e => onStatusCodeChange(e.currentTarget.value)}
              placeholder="200"
            />
            {statusCodeError ? (
              <p id="example-response-status-code-error" className="mt-1 text-xs text-(--color-danger)">
                {statusCodeError}
              </p>
            ) : null}
          </div>
        </div>
        <div className="form-row">
          <div className="form-control form-control--outlined">
            <label htmlFor="example-response-status-message-editor">
              <small>Status Message</small>
              <input
                id="example-response-status-message-editor"
                type="text"
                value={response.statusMessage}
                onChange={e => onStatusMessageChange(e.currentTarget.value)}
                placeholder={RESPONSE_CODE_REASONS[response.statusCode || 200] || 'Unknown'}
              />
            </label>
          </div>
        </div>
      </div>
    </TabPanel>
  </Tabs>
);
