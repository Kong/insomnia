import type { ResponseHeader, ResponseTimelineEntry } from 'insomnia-data';
import { models } from 'insomnia-data';
import {
  getPreviewModeName,
  PREVIEW_MODE_FRIENDLY,
  PREVIEW_MODES,
  type PreviewMode,
  RESPONSE_CODE_REASONS,
} from 'insomnia-data/common';
import { useEffect, useState } from 'react';
import { Button, Tab, TabList, TabPanel, Tabs } from 'react-aria-components';

import { bodyBufferToUtf8 } from '~/common/utils/utf8-bytes';
import { cancelRequestById } from '~/network/cancellation.renderer';
import { CodeEditor } from '~/ui/components/.client/codemirror/code-editor';
import { Dropdown, DropdownItem, ItemContent } from '~/ui/components/base/dropdown';
import { ExampleResponseHeadersEditor } from '~/ui/components/examples/example-response-headers-editor';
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
import type { ExampleTryItResult } from '~/ui/hooks/use-example-try-it';
import { useExecutionState } from '~/ui/hooks/use-execution-state';
import { useRootLoaderData } from '~/ui/hooks/use-root-loader-data';

const { MAX_EXAMPLE_RESPONSE_BODY_BYTES, isExampleResponseBodyWithinLimit } = models.example;

interface ExampleResponsePaneProps {
  // Result of the latest Try it send, if any
  tryItResult: ExampleTryItResult | null;
  isSending: boolean;
}

const parseTimeline = (timeline: string[] | undefined): ResponseTimelineEntry[] => {
  if (!timeline) {
    return [];
  }
  return timeline
    .map(line => {
      try {
        return JSON.parse(line) as ResponseTimelineEntry;
      } catch {
        return null;
      }
    })
    .filter((entry): entry is ResponseTimelineEntry => entry !== null);
};

export const ExampleResponsePane = ({ tryItResult, isSending }: ExampleResponsePaneProps) => {
  const { exampleId, response, patchExampleResponse } = useExampleEditorContext()!;
  const { settings } = useRootLoaderData()!;
  const [view, setView] = useState<'example' | 'actual'>('example');
  const [previewMode, setPreviewMode] = useState<PreviewMode>(PREVIEW_MODE_FRIENDLY);
  const { steps } = useExecutionState({ requestId: isSending ? exampleId : undefined });

  // Switch to the actual response when a new send completes; reset to the
  // saved example view when switching to an example with no Try it result.
  useEffect(() => {
    setView(tryItResult ? 'actual' : 'example');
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

  const applyActualResponse = () => {
    // A failed send has no status/headers/body; applying it would overwrite the
    // canned response with an empty one.
    if (!tryItResult || tryItResult.error) {
      return;
    }
    const body = tryItResult.bodyBuffer ? bodyBufferToUtf8(tryItResult.bodyBuffer) : '';
    const tooLarge =
      body.length > MAX_EXAMPLE_RESPONSE_BODY_BYTES ||
      (body.length * 3 > MAX_EXAMPLE_RESPONSE_BODY_BYTES && !isExampleResponseBodyWithinLimit(body));
    setIsDraftBodyTooLarge(tooLarge);
    if (tooLarge) {
      return;
    }
    // Session and derived headers are not part of a canned example.
    const headers = (tryItResult.headers || []).filter(
      header => !models.example.EXAMPLE_RESPONSE_HEADER_DENYLIST.includes(header.name.toLowerCase()),
    ) as ResponseHeader[];
    patchExampleResponse({
      statusCode: tryItResult.statusCode ?? 0,
      statusMessage: tryItResult.statusMessage || '',
      headers,
      body,
    });
    setView('example');
  };

  if (isSending) {
    return (
      <PlaceholderResponsePane>
        <ResponseTimer handleCancel={() => cancelRequestById(exampleId)} activeRequestId={exampleId} steps={steps} />
      </PlaceholderResponsePane>
    );
  }

  const paneHeader = (
    <PaneHeader className="row-spaced">
      <div className="flex w-full items-center justify-between gap-2">
        <div aria-atomic="true" aria-live="polite" className="no-wrap scrollable scrollable--no-bars pad-left">
          {view === 'actual' && tryItResult ? (
            <>
              <StatusTag statusCode={tryItResult.statusCode || 0} statusMessage={tryItResult.statusMessage || ''} />
              <TimeTag milliseconds={tryItResult.elapsedTime || 0} steps={[]} />
              <SizeTag
                bytesRead={tryItResult.bodyBuffer?.length || 0}
                bytesContent={tryItResult.bodyBuffer?.length || 0}
              />
            </>
          ) : (
            <StatusTag statusCode={response.statusCode} statusMessage={response.statusMessage} />
          )}
        </div>
        <div className="flex shrink-0 items-center gap-2 pr-2">
          {view === 'actual' && tryItResult && !tryItResult.error && (
            <Button
              className="rounded-xs bg-(--hl-sm) px-3 py-1 text-sm text-(--color-font) hover:bg-(--hl-xs) focus:bg-(--hl-xs)"
              onPress={applyActualResponse}
            >
              Update Example Response
            </Button>
          )}
          {tryItResult && (
            <div className="flex overflow-hidden rounded-xs border border-solid border-(--hl-md)">
              <Button
                className="px-3 py-1 text-sm aria-pressed:bg-(--hl-sm)"
                aria-pressed={view === 'example'}
                onPress={() => setView('example')}
              >
                Saved
              </Button>
              <Button
                className="px-3 py-1 text-sm aria-pressed:bg-(--hl-sm)"
                aria-pressed={view === 'actual'}
                onPress={() => setView('actual')}
              >
                Actual
              </Button>
            </div>
          )}
        </div>
      </div>
    </PaneHeader>
  );

  if (view === 'actual' && tryItResult) {
    return (
      <Pane type="response">
        {paneHeader}
        <PaneBody>
          <Tabs key="actual" aria-label="Actual response" className="flex h-full w-full flex-1 flex-col">
            <TabList
              className="flex h-(--line-height-sm) w-full shrink-0 items-center overflow-x-auto border-b border-solid border-b-(--hl-md) bg-(--color-bg)"
              aria-label="Actual response tabs"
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
              </Tab>
              <Tab
                className="flex h-full shrink-0 cursor-pointer items-center justify-between gap-2 px-3 py-1 text-(--hl) outline-hidden transition-colors duration-300 select-none hover:bg-(--hl-sm) hover:text-(--color-font) focus:bg-(--hl-sm) aria-selected:bg-(--hl-xs) aria-selected:text-(--color-font) aria-selected:hover:bg-(--hl-sm) aria-selected:focus:bg-(--hl-sm)"
                id="timeline"
              >
                Console
              </Tab>
            </TabList>
            <TabPanel className="flex w-full flex-1 flex-col overflow-y-auto" id="preview">
              <div className="flex h-(--line-height-sm) w-full shrink-0 items-center border-b border-solid border-(--hl-md) px-2">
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
                        onClick={() => setPreviewMode(mode)}
                      />
                    </DropdownItem>
                  ))}
                </Dropdown>
              </div>
              <ResponseViewer
                key={exampleId + (tryItResult.elapsedTime || 0)}
                bytes={tryItResult.bodyBuffer?.length || 0}
                contentType={tryItResult.contentType || ''}
                disableHtmlPreviewJs={settings.disableHtmlPreviewJs}
                disablePreviewLinks={settings.disableResponsePreviewLinks}
                download={() => {}}
                editorFontSize={settings.editorFontSize}
                error={tryItResult.error}
                filter={''}
                filterHistory={[]}
                bodyBuffer={tryItResult.bodyBuffer}
                previewMode={previewMode}
                responseId={exampleId}
                url={tryItResult.url || ''}
              />
            </TabPanel>
            <TabPanel className="flex w-full flex-1 flex-col overflow-y-auto" id="headers">
              <ResponseHeadersViewer headers={(tryItResult.headers || []) as ResponseHeader[]} />
            </TabPanel>
            <TabPanel className="flex w-full flex-1 flex-col overflow-y-auto" id="timeline">
              <ResponseTimelineViewer
                key={exampleId + String(tryItResult.elapsedTime)}
                timeline={parseTimeline(tryItResult.timeline)}
                pinToBottom
              />
            </TabPanel>
          </Tabs>
        </PaneBody>
      </Pane>
    );
  }

  return (
    <Pane type="response">
      {paneHeader}
      <PaneBody>
        <Tabs key="canned" aria-label="Example response config" className="flex h-full w-full flex-1 flex-col">
          <TabList
            className="flex h-(--line-height-sm) w-full shrink-0 items-center overflow-x-auto border-b border-solid border-b-(--hl-md) bg-(--color-bg)"
            aria-label="Example response tabs"
          >
            <Tab
              className="flex h-full shrink-0 cursor-pointer items-center justify-between gap-2 px-3 py-1 text-(--hl) outline-hidden transition-colors duration-300 select-none hover:bg-(--hl-sm) hover:text-(--color-font) focus:bg-(--hl-sm) aria-selected:bg-(--hl-xs) aria-selected:text-(--color-font) aria-selected:hover:bg-(--hl-sm) aria-selected:focus:bg-(--hl-sm)"
              id="body"
            >
              Body
            </Tab>
            <Tab
              className="flex h-full shrink-0 cursor-pointer items-center justify-between gap-2 px-3 py-1 text-(--hl) outline-hidden transition-colors duration-300 select-none hover:bg-(--hl-sm) hover:text-(--color-font) focus:bg-(--hl-sm) aria-selected:bg-(--hl-xs) aria-selected:text-(--color-font) aria-selected:hover:bg-(--hl-sm) aria-selected:focus:bg-(--hl-sm)"
              id="headers"
            >
              Headers
            </Tab>
            <Tab
              className="flex h-full shrink-0 cursor-pointer items-center justify-between gap-2 px-3 py-1 text-(--hl) outline-hidden transition-colors duration-300 select-none hover:bg-(--hl-sm) hover:text-(--color-font) focus:bg-(--hl-sm) aria-selected:bg-(--hl-xs) aria-selected:text-(--color-font) aria-selected:hover:bg-(--hl-sm) aria-selected:focus:bg-(--hl-sm)"
              id="status"
            >
              Status
            </Tab>
          </TabList>
          <TabPanel className="flex w-full flex-1 flex-col overflow-y-auto" id="body">
            {isDraftBodyTooLarge && (
              <p className="pad-left pb-2 text-(--color-danger)">
                This body is over the {MAX_EXAMPLE_RESPONSE_BODY_BYTES / 1024 / 1024} MB limit for a stored example.
                Changes are not saved until it is smaller; examples are kept in Git history and cloud snapshots, so the
                limit applies to every write.
              </p>
            )}
            <CodeEditor
              key={exampleId}
              id="example-response-body-editor"
              historyKey={`example-response-body-editor::${exampleId}`}
              showPrettifyButton
              defaultValue={cannedBody}
              onChange={handleBodyChange}
              mode={cannedContentType}
              placeholder="..."
              enableNunjucks
            />
          </TabPanel>
          <TabPanel className="relative flex w-full flex-1 flex-col overflow-hidden" id="headers">
            <ExampleResponseHeadersEditor
              headers={response.headers}
              onChange={headers => patchExampleResponse({ headers })}
            />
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
                    onChange={e => changeStatusCode(e.currentTarget.value)}
                    placeholder="200"
                  />
                  {statusCodeError ? (
                    <p
                      id="example-response-status-code-error"
                      className="mt-1 text-xs text-(--color-danger)"
                    >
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
                      onChange={e => patchExampleResponse({ statusMessage: e.currentTarget.value })}
                      placeholder={RESPONSE_CODE_REASONS[response.statusCode || 200] || 'Unknown'}
                    />
                  </label>
                </div>
              </div>
            </div>
          </TabPanel>
        </Tabs>
      </PaneBody>
    </Pane>
  );
};
