import type { RequestHeader } from 'insomnia-data';
import React, { type FC, useCallback, useMemo } from 'react';

import { CodeEditor } from '~/ui/components/.client/codemirror/code-editor';

import { getCommonHeaderNames, getCommonHeaderValues } from '../../../common/common-headers';
import { KeyValueEditor } from '../key-value-editor/key-value-editor';
import {
  getReadOnlyHeaderPairs,
  type HeaderDocument,
  showsUserAgentRow,
  supportsUserAgentHeader,
} from './request-headers-pairs';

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

export const RequestHeadersEditor: FC<Props> = ({ request, onChange, bulk, isDisabled, onDescriptionToggle }) => {
  const headers = useMemo(() => request.headers ?? [], [request.headers]);
  const id = request._id;
  const disableUserAgentHeader = 'disableUserAgentHeader' in request ? request.disableUserAgentHeader : undefined;
  const showUserAgentReadOnly = showsUserAgentRow(request);
  const readOnlyPairs = getReadOnlyHeaderPairs(request);
  const patchHeaders = useCallback(
    (newHeaders: RequestHeader[]) => {
      const hadUserAgent = headers.some(h => h.name.toLowerCase() === 'user-agent');
      const hasUserAgent = newHeaders.some(h => h.name.toLowerCase() === 'user-agent');
      // If the user just removed their last User-Agent header, default the read-only row to
      // disabled rather than letting it silently start sending `insomnia/<version>`.
      if (supportsUserAgentHeader(request) && hadUserAgent && !hasUserAgent) {
        onChange({ headers: newHeaders, disableUserAgentHeader: true });
      } else {
        onChange({ headers: newHeaders });
      }
    },
    [headers, onChange, request],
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
