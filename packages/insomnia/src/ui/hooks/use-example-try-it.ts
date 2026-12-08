import { useMutation } from '@tanstack/react-query';
import type { Request, Response } from 'insomnia-data';
import { models, services } from 'insomnia-data';

import { LARGE_RESPONSE_MB } from '~/common/constants';
import { executeRequest,type ExecuteRequestOutcome } from '~/network/execute-request';
import { fetchRequestData } from '~/network/network';
import { showError } from '~/ui/components/modals';

/**
 * Result of sending an example's snapshot. The Response is assembled in memory
 * from the send pipeline's patch; no Response document is ever written for it.
 */
export interface ExampleTryResult {
  response: Response;
  timeline: string[];
}

/**
 * Send an example's snapshot through the normal request pipeline without
 * persisting anything. The in-memory request is the same view the example editor
 * renders, so what the user sees is what is sent.
 *
 * The after-response script is skipped: there is no persisted Response for it to
 * act on, and its writes would outlive the transient try.
 */
export async function runExampleTryIt({
  requestId,
  exampleId,
  request,
}: {
  requestId: string;
  exampleId: string;
  // The request as the editor currently shows it, including edits still inside
  // the debounce window; the DB copy can be older.
  request: Request;
}): Promise<ExampleTryResult> {
  const [example, parentRequest] = await Promise.all([
    services.example.getById(exampleId),
    services.request.getById(requestId),
  ]);
  if (!example || example.parentId !== requestId) {
    throw new Error('Example not found');
  }
  if (!parentRequest) {
    throw new Error('Request not found');
  }
  // The snapshot is what gets sent, so the gate reads it rather than the stored parent: an
  // example's headers and body are edited independently of the request they came from.
  if (!models.example.canHostExamples({ body: request.body, headers: request.headers })) {
    throw new Error('Try it is only supported for plain HTTP requests');
  }

  const requestData = await fetchRequestData(requestId, undefined, request);
  // The pipeline writes the timeline file before it can fail, and no result points at it then,
  // so a failed or skipped try removes it here.
  const discardTimeline = () =>
    services.helpers.removeResponseFiles({ bodyPath: '', timelinePath: requestData.timelinePath }).catch(() => {});
  let outcome: ExecuteRequestOutcome;
  try {
    outcome = await executeRequest(requestData, { runAfterResponseScript: false });
  } catch (err) {
    await discardTimeline();
    throw err;
  }

  if (outcome.kind !== 'response') {
    await discardTimeline();
    throw new Error(outcome.error);
  }

  const { responsePatch, timeline } = outcome;
  const response = {
    ...models.response.init(),
    ...responsePatch,
    _id: requestData.responseId,
    type: models.response.type,
    parentId: exampleId,
    created: Date.now(),
    modified: Date.now(),
    environmentId: requestData.environment._id,
    requestTestResults: responsePatch.requestTestResults ?? [],
  } as Response;

  // The request loader fills `bodyBuffer` for small responses; the viewer needs
  // the same here because nothing persists this Response for a later read.
  const length = Math.max(response.bytesContent, response.bytesRead);
  if (length <= LARGE_RESPONSE_MB * 1024 * 1024) {
    const buffer = await services.helpers.getResponseBodyBuffer(response);
    response.bodyBuffer = typeof buffer === 'string' ? undefined : buffer;
  }

  return { response, timeline };
}

export const useTryExample = () => {
  return useMutation({
    mutationFn: runExampleTryIt,
    onError: err => showError(err instanceof Error ? err : new Error(String(err))),
  });
};
