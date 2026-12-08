import type { Example, ExamplePatch, ExampleResponse, Request } from 'insomnia-data';
import { models, services } from 'insomnia-data';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Panel, PanelGroup, PanelResizeHandle } from 'react-resizable-panels';
import { href, redirect, useParams } from 'react-router';

import { exampleKeys, mergeExamplePatch } from '~/common/app-data';
import { ExampleRequestPane } from '~/ui/components/examples/example-request-pane';
import { ExampleResponsePane } from '~/ui/components/examples/example-response-pane';
import { showError } from '~/ui/components/modals';
import { OrganizationTabList } from '~/ui/components/tabs/tab-list';
import { showResourceNotFoundToast } from '~/ui/components/toast-notification';
import WorkspacePaneHeader from '~/ui/components/workspace/workspace-pane-header';
import { dbQueryClient, useDBQueryClient } from '~/ui/context/app/insomnia-app-data-context';
import { ExampleEditorContext } from '~/ui/context/example-editor-context';
import { useDebouncedCallback } from '~/ui/hooks/use-debounced-callback';
import { exampleQueryOptions, useExampleQuery } from '~/ui/hooks/use-example-data';
import { useUpdateExample } from '~/ui/hooks/use-example-mutations';
import { type ExampleTryResult, useTryExample } from '~/ui/hooks/use-example-try-it';
import { usePaneDirection } from '~/ui/hooks/use-pane-direction';
import { requestQueryOptions, useRequestQuery } from '~/ui/hooks/use-request-data';
import { buildExampleRequest } from '~/ui/utils/example-request';

import type { Route } from './+types/organization.$organizationId.project.$projectId.workspace.$workspaceId.debug_.request_.$requestId.example_.$exampleId';

export async function clientLoader({ params }: Route.ClientLoaderArgs) {
  const { organizationId, projectId, workspaceId, requestId, exampleId } = params;
  // Pre-warm the query cache before the route transition commits, so the editor
  // renders on frame one without a loading flash while still reading live
  // updates through TanStack Query.
  const [example, request] = await Promise.all([
    dbQueryClient.ensureQueryData(exampleQueryOptions(exampleId)),
    dbQueryClient.ensureQueryData(requestQueryOptions(requestId)),
  ]);
  if (!example || !request || example.parentId !== requestId) {
    showResourceNotFoundToast(`Example not found: ${exampleId}`);
    throw redirect(
      href('/organization/:organizationId/project/:projectId/workspace/:workspaceId/debug/request/:requestId', {
        organizationId,
        projectId,
        workspaceId,
        requestId,
      }),
    );
  }
  return null;
}

const ExampleRoute = () => {
  const { requestId, exampleId } = useParams() as {
    requestId: string;
    exampleId: string;
  };
  const { mutateAsync: updateExampleAsync } = useUpdateExample();
  const queryClient = useDBQueryClient();
  const example = useExampleQuery(exampleId).data;
  const parentRequest = useRequestQuery(requestId).data;
  const tryExample = useTryExample();
  const { mutateAsync: runTryExample } = tryExample;
  const direction = usePaneDirection();

  const request = useMemo(
    () => (example && parentRequest ? buildExampleRequest(example, parentRequest) : undefined),
    [example, parentRequest],
  );
  // The snapshot is what gets sent; the editor is the only entry point, so it gates Try.
  const canTryIt = Boolean(request && models.example.canHostExamples(request));
  // Try it's response exists only in memory, so nothing else owns its body and timeline files:
  // delete them when the result is replaced or the tab closes. A send that finishes after the tab
  // closed never reaches the effect below, so its result is cleaned from the mutation callback.
  const isMountedRef = useRef(true);
  useEffect(() => {
    isMountedRef.current = true;
    return () => {
      isMountedRef.current = false;
    };
  }, []);
  const removeTryResponseFiles = useCallback((response: ExampleTryResult['response']) => {
    void services.helpers.removeResponseFiles(response).catch(err => {
      showError({ title: 'Failed to remove the try response files', error: err as Error });
    });
  }, []);
  useEffect(() => {
    const result = tryExample.data;
    if (!result) {
      return;
    }
    return () => removeTryResponseFiles(result.response);
  }, [tryExample.data, removeTryResponseFiles]);
  const writePendingPatch = useCallback(async () => {
    const pendingKey = exampleKeys.pendingPatch(exampleId);
    const patch = queryClient.getQueryData<ExamplePatch>(pendingKey);
    if (!patch || !queryClient.getQueryData(exampleKeys.byId(exampleId))) return true;
    try {
      await updateExampleAsync({ exampleId, patch });
    } catch {
      // Stays pending for the next flush; the mutation already reported the error.
      return false;
    }
    if (queryClient.getQueryData(pendingKey) === patch) {
      queryClient.removeQueries({ queryKey: pendingKey, exact: true });
    }
    return true;
  }, [exampleId, queryClient, updateExampleAsync]);
  // Typing patches the snapshot on every keystroke; one write per keystroke would
  // rewrite the whole document, canned response body included. The hook coalesces
  // edits into one write per pause and flushes the last one on unmount.
  const schedulePatch = useDebouncedCallback(writePendingPatch);

  const [isTrying, setIsTrying] = useState(false);
  const tryIt = useCallback(async () => {
    if (!request || isTrying) return;
    setIsTrying(true);
    try {
      if (!(await writePendingPatch())) return;
      services.stats.incrementExecutedRequests();
      await runTryExample(
        { requestId, exampleId },
        {
          onSuccess: result => {
            if (!isMountedRef.current) {
              removeTryResponseFiles(result.response);
            }
          },
        },
      ).catch(() => {});
    } finally {
      setIsTrying(false);
    }
  }, [exampleId, isTrying, removeTryResponseFiles, request, requestId, runTryExample, writePendingPatch]);

  const patchExample = useCallback(
    (patch: ExamplePatch) => {
      // Apply the edit to the cache right away so the controlled editors render
      // it; only the database write is deferred.
      queryClient.setQueryData<Example>(exampleKeys.byId(exampleId), previous =>
        previous ? mergeExamplePatch(previous, patch) : previous,
      );
      queryClient.setQueryData<ExamplePatch>(exampleKeys.pendingPatch(exampleId), previous =>
        previous ? mergeExamplePatch(previous, patch) : patch,
      );
      schedulePatch();
    },
    [exampleId, queryClient, schedulePatch],
  );
  const patchExampleResponse = useCallback(
    (patch: Partial<ExampleResponse>) => patchExample({ response: patch }),
    [patchExample],
  );
  const patchExampleRequest = useCallback(
    (patch: Partial<Request>) => {
      // Only the snapshot's own keys: an editor may hand over a whole Request patch.
      const { request: requestPatch } = models.example.examplePatchSchema.parse({ request: patch });
      if (!requestPatch || Object.keys(requestPatch).length === 0) {
        return;
      }
      patchExample({ request: requestPatch });
    },
    [patchExample],
  );

  const exampleEditorContextValue = useMemo(
    () =>
      example && request
        ? {
            exampleId: example._id,
            description: example.description,
            request,
            response: example.response,
            patchExample,
            patchExampleRequest,
            patchExampleResponse,
          }
        : undefined,
    [example, patchExample, patchExampleRequest, patchExampleResponse, request],
  );

  if (!exampleEditorContextValue) {
    return null;
  }

  return (
    <ExampleEditorContext.Provider value={exampleEditorContextValue}>
      <div className="new-sidebar flex h-full w-full flex-col text-(--color-font)">
        <OrganizationTabList currentPage="debug" />
        <WorkspacePaneHeader hasSettings />
        <PanelGroup
          autoSaveId="insomnia-example-panels"
          className="min-h-0 flex-1 text-(--color-font)"
          direction={direction}
        >
          <Panel minSize={10} className="pane-one theme--pane">
            <ExampleRequestPane canTryIt={canTryIt} onTryIt={tryIt} isSending={isTrying} />
          </Panel>
          <PanelResizeHandle
            className={direction === 'horizontal' ? 'h-full w-px bg-(--hl-md)' : 'h-px w-full bg-(--hl-md)'}
          />
          <Panel minSize={10} className="pane-two theme--pane">
            <ExampleResponsePane
              tryItResult={
                // The mutation outlives the route params: opening another example
                // of the same request must not show the previous example's result.
                tryExample.data && tryExample.variables?.exampleId === exampleId ? tryExample.data : null
              }
              isSending={tryExample.isPending}
            />
          </Panel>
        </PanelGroup>
      </div>
    </ExampleEditorContext.Provider>
  );
};

export default ExampleRoute;
