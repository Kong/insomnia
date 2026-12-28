import {
  CallToolResultSchema,
  CreateMessageRequestSchema,
  ElicitRequestSchema,
} from '@modelcontextprotocol/core';
import { type RJSFSchema } from '@rjsf/utils';
import { models, services } from 'insomnia-data';
import {
  getPreviewModeName,
  PREVIEW_MODE_FRIENDLY,
  PREVIEW_MODE_RAW,
  PREVIEW_MODE_SOURCE,
  PREVIEW_MODES,
} from 'insomnia-data/common';
import React, { useCallback, useEffect, useRef, useState } from 'react';
import { Button } from 'react-aria-components';
import { useParams } from 'react-router';

import { METHOD_CALL_TOOL } from '../../../common/mcp-utils';
import type { McpEvent } from '../../../main/mcp/types';
import {
  type McpRequestLoaderData,
  useRequestLoaderData,
} from '../../../routes/organization.$organizationId.project.$projectId.workspace.$workspaceId.debug.request.$requestId';
import { CodeEditor, type CodeEditorHandle } from '../../components/.client/codemirror/code-editor';
import { useRequestMetaPatcher } from '../../hooks/use-request';
import { Dropdown, DropdownItem, DropdownSection, ItemContent } from '../base/dropdown';
import { ElicitationForm } from './elicitation-form';
import type { McpCallStatus } from './mcp-calls';
import { getEventMetadata } from './mcp-calls';
import { SamplingForm } from './sampling-form';

interface Props {
  event: McpEvent;
  /** status of the call this event belongs to, shown in the Metadata tab */
  status?: McpCallStatus;
}

interface MessageEventViewProps extends Props {
  /** rendered at the start of the toolbar row, before the preview mode dropdown */
  toolbarPrefix?: React.ReactNode;
  /** the call this event starts has been answered, so an elicitation / sampling form must not be offered anymore */
  responded?: boolean;
}

export const MessageEventView = ({ event, toolbarPrefix, status, responded }: MessageEventViewProps) => {
  const { activeRequest, activeRequestMeta, activeResponse } = useRequestLoaderData() as McpRequestLoaderData;
  const filterHistory = activeRequestMeta.responseFilterHistory || [];
  const filter = activeRequestMeta.responseFilter || '';
  const [isServerRequestResponded, setIsServerRequestResponded] = useState(true);
  const editorRef = useRef<CodeEditorHandle>(null);
  const { requestId } = useParams() as { requestId: string };

  const isErrorEvent = event.type === 'error';
  const isCallToolEvent = event.type === 'message' && event.method === METHOD_CALL_TOOL;
  const eventData = isErrorEvent ? event.error : 'data' in event ? event.data : '';
  const raw = JSON.stringify(eventData);
  const isElicitationRequest = ElicitRequestSchema.safeParse(eventData).success;
  const samplingRequestParseResult = CreateMessageRequestSchema.safeParse(eventData);
  const isSamplingRequest = samplingRequestParseResult.success;
  const [viewMode, setViewMode] = useState<'raw' | 'form' | 'headers' | 'metadata'>('raw');

  const handleDownloadResponseBody = useCallback(async () => {
    const { canceled, filePath: outputPath } = await window.dialog.showSaveDialog({
      title: 'Save Response Body',
      buttonLabel: 'Save',
    });

    if (canceled || !outputPath) {
      return;
    }
    await window.main.writeFile({
      path: outputPath,
      content: raw,
    });
  }, [raw]);

  const handleCopyResponseToClipboard = useCallback(() => {
    window.clipboard.writeText(raw);
  }, [raw]);

  const patchRequestMeta = useRequestMetaPatcher();

  // HTTP headers of the request / response that carried this event, only recorded over HTTP
  const httpInfo = 'httpInfo' in event ? event.httpInfo : undefined;

  // Only client requests sent over HTTP can be replayed with curl. Not keyed on httpInfo: event logs recorded
  // before it existed are rebuilt from the response url.
  const canCopyCurl =
    event.type === 'message' &&
    event.method !== 'MCP Auth' &&
    event.direction === 'OUTGOING' &&
    !!activeResponse &&
    'transportType' in activeResponse &&
    activeResponse.transportType === models.mcpRequest.TRANSPORT_TYPES.HTTP;
  const [curlCopied, setCurlCopied] = useState(false);

  const handleCopyCurl = useCallback(async () => {
    if (!activeResponse) {
      return;
    }
    const cmd = await window.main.mcp.client.buildRequestCurl({
      data: eventData,
      httpInfo,
      fallbackUrl: activeResponse.url,
    });
    window.clipboard.writeText(cmd);
    setCurlCopied(true);
    setTimeout(() => setCurlCopied(false), 1500);
  }, [activeResponse, eventData, httpInfo]);

  const metadata = getEventMetadata(event);
  const metadataRows: [string, string | undefined][] = [
    ['Type', metadata.type],
    ['Direction', metadata.direction],
    [
      'Protocol',
      activeResponse && 'transportType' in activeResponse
        ? activeResponse.transportType === models.mcpRequest.TRANSPORT_TYPES.STDIO
          ? 'mcp-stdio'
          : 'mcp-http'
        : undefined,
    ],
    [
      'Protocol Version',
      activeResponse && 'protocolVersion' in activeResponse && activeResponse.protocolVersion
        ? `${activeResponse.protocolVersion} (${activeResponse.protocolEra})`
        : undefined,
    ],
    ['Correlation', metadata.correlation === undefined ? undefined : String(metadata.correlation)],
    ['Timestamp', new Date(event.timestamp).toISOString()],
    ['Status', status],
    ['Server', activeRequest?.name],
  ];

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

  const getElicitationFormSchema = () => {
    if (ElicitRequestSchema.safeParse(eventData).success) {
      const parsedElicitRequest = ElicitRequestSchema.parse(eventData);
      if ('requestedSchema' in parsedElicitRequest.params) {
        const requestSchema = parsedElicitRequest.params.requestedSchema;
        return requestSchema as RJSFSchema;
      }
    }
    return {};
  };

  let pretty = raw;
  try {
    const parsed = JSON.parse(raw, (_key, value) => {
      // Try to parse any nested JSON strings
      if (typeof value === 'string' && (value.startsWith('{') || value.startsWith('['))) {
        try {
          return JSON.parse(value);
        } catch {
          return value;
        }
      }
      return value;
    });
    // If call tool response, try to parse the `result.content` field if it's JSON string
    if (isCallToolEvent && 'result' in parsed) {
      const callToolResult = parsed.result;
      if ('content' in callToolResult) {
        const callToolParsedResult = CallToolResultSchema.safeParse(callToolResult);
        if (callToolParsedResult.success) {
          const callToolResultContents = callToolParsedResult.data.content;
          callToolResultContents.forEach((callToolResultContent, idx) => {
            if (callToolResultContent.type === 'text') {
              const callToolResultContentText = callToolResultContent.text;
              // Try to parse JSON text content
              try {
                const callToolResultContentTextParsed = JSON.parse(callToolResultContentText);
                callToolResultContent.text = callToolResultContentTextParsed;
              } catch {}
            }
            parsed.result.content[idx] = callToolResultContent;
          });
        }
      }
    }
    pretty = JSON.stringify(parsed, null, '\t');
  } catch {
    // Can't parse as JSON.
  }
  const previewMode = ('previewMode' in activeRequestMeta && activeRequestMeta.previewMode) || PREVIEW_MODE_SOURCE;

  useEffect(() => {
    const checkRequestCompleted = async () => {
      // check if the server request has been responded
      const hasRequestResponded =
        responded ||
        (await window.main.mcp.client.hasRequestResponded({
          requestId,
          serverRequestId: eventData?.id,
        }));
      if (hasRequestResponded) {
        setIsServerRequestResponded(true);
        setViewMode('raw');
      } else {
        setIsServerRequestResponded(false);
        setViewMode('form');
      }
    };
    if (isElicitationRequest || isSamplingRequest) {
      checkRequestCompleted();
    }
  }, [requestId, eventData?.id, isElicitationRequest, isSamplingRequest, responded]);

  return (
    <div className="flex h-full flex-col">
      <div className="box-border flex h-8 shrink-0 flex-row items-center border-b border-(--hl-md)">
        {toolbarPrefix}
        <Dropdown
          aria-label="Websocket Preview Mode Dropdown"
          className="h-full"
          triggerButton={
            <Button
              className={`tall h-full px-2 transition-colors hover:bg-(--hl-sm) focus-visible:bg-(--hl-sm) ${
                viewMode === 'raw' ? 'bg-(--hl-xs)' : ''
              }`}
            >
              {getPreviewModeName(previewMode)}
              <i className="fa fa-caret-down space-left" />
            </Button>
          }
        >
          <DropdownSection aria-label="Preview Mode Section" title="Preview Mode">
            {PREVIEW_MODES.map(mode => (
              <DropdownItem aria-label={getPreviewModeName(mode, true)} key={mode}>
                <ItemContent
                  icon={previewMode === mode ? 'check' : 'empty'}
                  label={getPreviewModeName(mode, true)}
                  onClick={() => {
                    patchRequestMeta(requestId, { previewMode: mode });
                    setViewMode('raw');
                    editorRef.current?.setValue(mode === PREVIEW_MODE_FRIENDLY ? pretty : raw);
                  }}
                />
              </DropdownItem>
            ))}
          </DropdownSection>
          <DropdownSection aria-label="Actions Section" title="Actions">
            <DropdownItem aria-label="Copy raw response">
              <ItemContent icon="copy" label="Copy raw response" onClick={handleCopyResponseToClipboard} />
            </DropdownItem>
            <DropdownItem aria-label="Export raw response">
              <ItemContent icon="save" label="Export raw response" onClick={handleDownloadResponseBody} />
            </DropdownItem>
          </DropdownSection>
        </Dropdown>
        {httpInfo && (
          <Button
            aria-label="Toggle HTTP headers"
            aria-pressed={viewMode === 'headers'}
            className={`h-full px-2 text-(--color-font) outline-hidden transition-colors hover:bg-(--hl-sm) focus-visible:bg-(--hl-sm) ${
              viewMode === 'headers' ? 'bg-(--hl-xs)' : ''
            }`}
            onPress={() => {
              setViewMode('headers');
            }}
          >
            Headers
          </Button>
        )}
        <Button
          aria-label="Toggle metadata"
          aria-pressed={viewMode === 'metadata'}
          className={`h-full px-2 text-(--color-font) outline-hidden transition-colors hover:bg-(--hl-sm) focus-visible:bg-(--hl-sm) ${
            viewMode === 'metadata' ? 'bg-(--hl-xs)' : ''
          }`}
          onPress={() => {
            setViewMode('metadata');
          }}
        >
          Metadata
        </Button>
        {!isServerRequestResponded && (
          <Button
            aria-pressed={viewMode === 'form'}
            className={`h-full px-2 text-(--color-font) outline-hidden transition-colors hover:bg-(--hl-sm) focus-visible:bg-(--hl-sm) ${
              viewMode === 'form' ? 'bg-(--hl-xs)' : ''
            }`}
            onPress={() => setViewMode('form')}
          >
            {isElicitationRequest ? 'Elicitation Form' : 'Sampling Form'}
          </Button>
        )}
        {canCopyCurl && (
          <Button
            aria-label="Copy as cURL"
            className="ml-auto h-full px-3 text-sm text-(--color-font) outline-hidden transition-colors hover:bg-(--hl-sm) focus:bg-(--hl-sm)"
            onPress={handleCopyCurl}
          >
            <i className={`fa ${curlCopied ? 'fa-check' : 'fa-copy'} space-right`} />
            {curlCopied ? 'Copied' : 'Copy cURL'}
          </Button>
        )}
      </div>
      {viewMode === 'headers' && httpInfo && (
        <div data-testid="mcp-event-headers" className="h-full grow overflow-y-auto p-3 text-sm select-text">
          {httpInfo.summary && (
            <div data-testid="mcp-event-headers-summary" className="mb-2 font-semibold break-all">
              {httpInfo.summary}
            </div>
          )}
          <table className="w-full table-fixed border-collapse text-left">
            <tbody>
              {httpInfo.headers.map(({ name, value }) => (
                <tr key={`${name}:${value}`} className="border-b border-solid border-(--hl-sm) align-top">
                  <td className="w-1/3 py-1 pr-3 font-medium break-all">{name}</td>
                  <td className="py-1 break-all">{value}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      {viewMode === 'metadata' && (
        <div className="h-full grow overflow-y-auto p-3 text-sm select-text">
          <div
            data-testid="mcp-event-metadata"
            className="grid grid-cols-[max-content_minmax(0,1fr)] gap-x-4 gap-y-1 font-mono text-xs"
          >
            {metadataRows
              .filter(([, value]) => value !== undefined)
              .map(([label, value]) => (
                <React.Fragment key={label}>
                  <span className="text-(--hl)">{label}:</span>
                  <span className="font-medium break-all">{value}</span>
                </React.Fragment>
              ))}
          </div>
        </div>
      )}
      {viewMode === 'raw' && (
        <div className="h-full grow">
          <CodeEditor
            id="mcp-data-preview"
            hideLineNumbers
            mode={previewMode === PREVIEW_MODE_RAW ? 'text/plain' : 'text/json'}
            defaultValue={previewMode === PREVIEW_MODE_FRIENDLY ? pretty : raw}
            historyKey={event._id}
            ref={editorRef}
            filter={filter}
            updateFilter={handleSetFilter}
            filterHistory={filterHistory}
            readOnly
            truncateLongLines
            autoPrettify
          />
        </div>
      )}
      {viewMode === 'form' && isElicitationRequest && (
        <ElicitationForm schema={getElicitationFormSchema()} requestId={requestId} serverRequestId={eventData?.id} />
      )}
      {viewMode === 'form' && isSamplingRequest && (
        <SamplingForm
          requestId={requestId}
          serverRequestId={eventData?.id}
          samplingData={samplingRequestParseResult.data}
        />
      )}
    </div>
  );
};

export const McpEventView = ({ event, status }: Props) => {
  if (event.type === 'message' || event.type === 'notification' || event.type === 'error') {
    return <MessageEventView event={event} status={status} />;
  }
  return null;
};
