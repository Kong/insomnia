import { useMutation } from '@tanstack/react-query';
import type { Response } from 'insomnia-data';
import { models, services } from 'insomnia-data';

import { LARGE_RESPONSE_MB } from '~/common/constants';
import { executeHttpRequest, type ExecuteHttpRequestOutcome } from '~/network/execute-http-request';
import { fetchRequestData } from '~/network/network';
import { showError } from '~/ui/components/modals';
import { buildExampleRequest } from '~/ui/utils/example-request';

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
 * persisting anything. The editor flushes its pending patch first, so the
 * stored snapshot is the one the user sees when Try starts.
 *
 * The after-response script is skipped: there is no persisted Response for it to
 * act on, and its writes would outlive the transient try.
 */
export async function runExampleTryIt({
  requestId,
  exampleId,
}: {
  requestId: string;
  exampleId: string;
}): Promise<ExampleTryResult> {
  const [example, parentRequest] = await Promise.all([
    services.example.getById(exampleId),
    services.request.getById(requestId),
  ]);
  if (!example) {
    console.warn('[try-it] example not found', { requestId, exampleId });
    throw new Error('This example is no longer available. It may have been deleted.');
  }
  if (example.parentId !== requestId) {
    console.warn('[try-it] example no longer belongs to the request', { requestId, exampleId });
    throw new Error('This example no longer belongs to this request.');
  }
  if (!parentRequest) {
    console.warn('[try-it] parent request missing', { requestId, exampleId });
    throw new Error('The request this example belongs to was deleted, so it cannot be sent.');
  }

  const request = buildExampleRequest(example, parentRequest);
  const requestData = await fetchRequestData(requestId, undefined, request);
  // The pipeline writes the timeline file before it can fail, and no result points at it then,
  // so a failed or skipped try removes it here.
  const discardTimeline = () =>
    services.helpers.removeResponseFiles({ bodyPath: '', timelinePath: requestData.timelinePath }).catch(() => {});
  let outcome: ExecuteHttpRequestOutcome;
  try {
    outcome = await executeHttpRequest(requestData, { runAfterResponseScript: false });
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
