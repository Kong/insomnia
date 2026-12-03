import {
  type McpRequest,
  models,
  type Request,
  type RequestGroup,
  type RequestHeader,
  type SocketIORequest,
  type WebSocketRequest,
  type Workspace,
} from 'insomnia-data';
import React, { type FC, useCallback, useMemo } from 'react';

import { getAppVersion } from '~/common/constants';
import { CodeEditor } from '~/ui/components/.client/codemirror/code-editor';

import { getCommonHeaderNames, getCommonHeaderValues } from '../../../common/common-headers';
import { generateId } from '../../../common/misc';
import { KeyValueEditor } from '../key-value-editor/key-value-editor';
import { isWebSocketHeaderDocument } from './request-headers-kind';

type HeaderDocument = Request | RequestGroup | Workspace | WebSocketRequest | SocketIORequest | McpRequest;

interface HeaderPatch {
  headers?: RequestHeader[];
  disableUserAgentHeader?: boolean;
}

interface Props {
  request: HeaderDocument;
  onChange: (patch: HeaderPatch) => void;
  bulk: boolean;
  isDisabled?: boolean;
  onDescriptionToggle?: () => void;
}
export const readOnlyWebsocketPairs = [
  { name: 'Connection', value: 'Upgrade', canDisable: false },
  { name: 'Upgrade', value: 'websocket', canDisable: false },
  { name: 'Sec-WebSocket-Key', value: '<calculated at runtime>', canDisable: false },
  { name: 'Sec-WebSocket-Version', value: '13', canDisable: false },
  { name: 'Sec-WebSocket-Extensions', value: 'permessage-deflate; client_max_window_bits', canDisable: false },
  { name: 'User-Agent', value: 'insomnia/' + getAppVersion(), canDisable: true },
].map(pair => ({ ...pair, id: generateId('pair') }));
export const readOnlyHttpPairs = [
  { name: 'Accept', value: '*/*', canDisable: false },
  { name: 'Host', value: '<calculated at runtime>', canDisable: false },
  { name: 'User-Agent', value: 'insomnia/' + getAppVersion(), canDisable: true },
].map(pair => ({ ...pair, id: generateId('pair') }));

export const RequestHeadersEditor: FC<Props> = ({ request, onChange, bulk, isDisabled, onDescriptionToggle }) => {
  const headers = useMemo(() => request.headers ?? [], [request.headers]);
  const id = request._id;
  const isRequestGroup = models.requestGroup.isRequestGroup(request);
  const isWorkspace = models.workspace.isWorkspace(request);
  const isWebSocketRequest = isWebSocketHeaderDocument(request);
  const disableUserAgentHeader = 'disableUserAgentHeader' in request ? request.disableUserAgentHeader : undefined;
  const showUserAgentReadOnly =
    !isRequestGroup && !isWorkspace && !headers.some(h => h.name.toLowerCase() === 'user-agent');
  const readOnlyPairs = (isWebSocketRequest ? readOnlyWebsocketPairs : readOnlyHttpPairs).filter(
    p => showUserAgentReadOnly || p.name.toLowerCase() !== 'user-agent',
  );
  const patchHeaders = useCallback(
    (newHeaders: RequestHeader[]) => {
      const hadUserAgent = headers.some(h => h.name.toLowerCase() === 'user-agent');
      const hasUserAgent = newHeaders.some(h => h.name.toLowerCase() === 'user-agent');
      // If the user just removed their last User-Agent header, default the read-only row to
      // disabled rather than letting it silently start sending `insomnia/<version>`.
      if (!isRequestGroup && !isWorkspace && hadUserAgent && !hasUserAgent) {
        onChange({ headers: newHeaders, disableUserAgentHeader: true });
      } else {
        onChange({ headers: newHeaders });
      }
    },
    [headers, isRequestGroup, isWorkspace, onChange],
  );
  const handleBulkUpdate = useCallback(
    (headersString: string) => {
      const headersArray: {
        name: string;
        value: string;
      }[] = [];

      const rows = headersString.split(/\n+/);
      for (const row of rows) {
        const [rawName, rawValue] = row.split(/:(.*)$/);
        const name = (rawName || '').trim();
        const value = (rawValue || '').trim();

        if (!name && !value) {
          continue;
        }

        headersArray.push({
          name,
          value,
        });
      }
      patchHeaders(headersArray);
    },
    [patchHeaders],
  );

  let headersString = '';
  for (const header of headers) {
    // Make sure it's not disabled
    if (header.disabled) {
      continue;
    }
    // Make sure it's not blank
    if (!header.name && !header.value) {
      continue;
    }

    headersString += `${header.name}: ${header.value}\n`;
  }

  if (bulk) {
    return (
      <div className="tall">
        <CodeEditor
          id="request-headers-editor"
          historyKey={`request-headers-editor::${id}`}
          onChange={handleBulkUpdate}
          defaultValue={headersString}
          enableNunjucks
        />
      </div>
    );
  }

  return (
    <KeyValueEditor
      alwaysShowBlankRow
      namePlaceholder="header"
      valuePlaceholder="value"
      descriptionPlaceholder="description"
      pairs={headers}
      handleGetAutocompleteNameConstants={getCommonHeaderNames}
      handleGetAutocompleteValueConstants={getCommonHeaderValues}
      onChange={patchHeaders}
      isDisabled={isDisabled}
      readOnlyPairs={readOnlyPairs}
      readOnlyDisabledByName={showUserAgentReadOnly ? { 'user-agent': !!disableUserAgentHeader } : undefined}
      onReadOnlyDisabledChange={
        showUserAgentReadOnly ? (_name, disabled) => onChange({ disableUserAgentHeader: disabled }) : undefined
      }
      onDescriptionToggle={onDescriptionToggle}
    />
  );
};
