import type { QueryClient, QueryKey } from '@tanstack/react-query';
import { skipToken } from '@tanstack/react-query';
import type { Response } from 'insomnia-data';
import { models, services } from 'insomnia-data';
import { useEffect } from 'react';

import { exampleTryKeys } from '~/common/app-data';
import { LARGE_RESPONSE_MB } from '~/common/constants';
import { isRequestCancelled } from '~/network/cancellation.renderer';
import { executeHttpRequest } from '~/network/execute-http-request';
import { fetchRequestData } from '~/network/network';
import { showError } from '~/ui/components/modals';
import { useDBQueryClient } from '~/ui/context/app/insomnia-app-data-context';
import { buildExampleRequest } from '~/ui/utils/example-request';
import { trackExampleTryExecuted } from '~/ui/utils/example-telemetry';

import { useFlushExamplePatch } from './use-example-mutations';
import { useDBQuery } from './use-query';

/**
 * Result of sending an example's snapshot. The Response is assembled in memory
 * from the send pipeline's patch; no Response document is ever written for it.
 */
export interface ExampleTryResult {
  response: Response;
  timeline: string[];
}

export interface ExampleTryAnalytics {
  projectId: string;
  collectionId: string;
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
  analytics,
}: {
  requestId: string;
  exampleId: string;
  analytics?: ExampleTryAnalytics;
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
  const outcome = await executeHttpRequest(requestData, { runAfterResponseScript: false }).catch(async error => {
    await discardTimeline();
    throw error;
  });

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

  if (analytics) {
    trackExampleTryExecuted(
      { response },
      { ...analytics, requestId, exampleId, request, hasDescription: Boolean(example.description) },
    );
  }

  return { response, timeline };
}

interface TryExampleState {
  result?: ExampleTryResult;
  isPending: boolean;
}

/**
 * How long a try survives after its editor closes. The result's body and
 * timeline files are deleted when the cache entry is collected, so while the
 * app runs this also bounds how long they stay on disk.
 */
const EXAMPLE_TRY_GC_TIME = 30 * 60 * 1000;

// One send per example across every mount: component-local state would let a
// second mount start a second request for the same example.
const inFlight = new Set<string>();
const watchedQueryClients = new WeakSet<QueryClient>();

const isExampleTryQueryKey = (queryKey: QueryKey) => queryKey[0] === exampleTryKeys.all[0];

const removeResultFiles = (result: ExampleTryResult) => {
  void services.helpers.removeResponseFiles(result.response).catch(err => {
    showError({ title: 'Failed to remove the try response files', error: err as Error });
  });
};

// The cache outlives the editor, so eviction is the only owner left to delete a
// result's files.
const watchRemovals = (queryClient: QueryClient) => {
  if (watchedQueryClients.has(queryClient)) {
    return;
  }
  watchedQueryClients.add(queryClient);
  queryClient.getQueryCache().subscribe(event => {
    if (event.type !== 'removed' || !isExampleTryQueryKey(event.query.queryKey)) {
      return;
    }
    const state = event.query.state.data as TryExampleState | undefined;
    if (state?.result) {
      removeResultFiles(state.result);
    }
  });
};

/**
 * Try-it state lives in the query cache, keyed by example id, so it survives
 * route changes the way a request's send does. The query never fetches: `run`
 * writes the entry and `skipToken` keeps it store-only.
 */
export const useTryExample = ({
  requestId,
  exampleId,
  analytics,
}: {
  requestId: string;
  exampleId: string;
  analytics?: ExampleTryAnalytics;
}) => {
  const queryClient = useDBQueryClient();
  const flush = useFlushExamplePatch(exampleId);
  const queryKey = exampleTryKeys.byExample(exampleId);
  const { data: state } = useDBQuery<TryExampleState>({
    queryKey,
    queryFn: skipToken,
    gcTime: EXAMPLE_TRY_GC_TIME,
  });

  useEffect(() => {
    watchRemovals(queryClient);
  }, [queryClient]);

  const run = async (): Promise<ExampleTryResult | undefined> => {
    if (inFlight.has(exampleId)) return;
    // The cache entry is the send's only owner. If it is already gone (the
    // example was deleted), do not write it back: re-creating it takes the
    // client's default gcTime of Infinity and orphans the result's files.
    const hasEntry = () => queryClient.getQueryCache().find({ queryKey, exact: true }) !== undefined;
    if (!hasEntry()) return;
    inFlight.add(exampleId);
    try {
      // The request sends the stored snapshot, so flush first. `inFlight` already
      // blocks a second click, so pending only starts when the request can run:
      // the response pane must not offer a Cancel that has nothing to abort yet.
      if (!(await flush())) return;
      queryClient.setQueryData<TryExampleState>(queryKey, previous => ({ ...previous, isPending: true }));
      services.stats.incrementExecutedRequests();
      const result = await runExampleTryIt({ requestId, exampleId, analytics });
      if (!hasEntry()) {
        // Removed while the send was in flight: no pane will ever show it.
        removeResultFiles(result);
        return result;
      }
      const previous = queryClient.getQueryData<TryExampleState>(queryKey)?.result;
      if (previous) {
        removeResultFiles(previous);
      }
      queryClient.setQueryData<TryExampleState>(queryKey, { result, isPending: true });
      return result;
    } catch (err) {
      // Cancelling from the response pane is a normal outcome, not a failure.
      if (!isRequestCancelled(err)) {
        showError(err instanceof Error ? err : new Error(String(err)));
      }
      return undefined;
    } finally {
      inFlight.delete(exampleId);
      if (hasEntry()) {
        queryClient.setQueryData<TryExampleState>(queryKey, previous =>
          previous ? { ...previous, isPending: false } : { isPending: false },
        );
      }
    }
  };

  return { state, run };
};
