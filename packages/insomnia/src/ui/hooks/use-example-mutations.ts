import type { UseMutationResult } from '@tanstack/react-query';
import type { Example, ExamplePatch, ExampleRequest, ExampleResponse, Request } from 'insomnia-data';
import { services } from 'insomnia-data';
import { RESPONSE_CODE_REASONS } from 'insomnia-data/common';
import { useCallback } from 'react';

import { exampleKeys } from '~/common/app-data';
import { showError } from '~/ui/components/modals';
import { useDBQueryClient } from '~/ui/context/app/insomnia-app-data-context';

import { useDBMutation } from './use-mutations';

/** Variables accepted by `useUpdateExample().mutate`. */
export interface UpdateExampleVariables {
  exampleId: string;
  patch: ExamplePatch;
}

/** Variables accepted by `useDeleteExample().mutate`. */
export interface DeleteExampleVariables {
  exampleId: string;
}

/** Variables accepted by `useDuplicateExample().mutate`. */
export interface DuplicateExampleVariables {
  exampleId: string;
  name?: string;
}

/** Variables accepted by `useCreateExample().mutate`. */
export interface CreateExampleVariables {
  requestId: string;
  name?: string;
  request?: Partial<ExampleRequest>;
  response?: Partial<ExampleResponse>;
}

/** Variables accepted by `useCreateRequestFromExample().mutate`. */
export interface CreateRequestFromExampleVariables {
  exampleId: string;
  parentId: string;
}

// The default name mirrors the HTTP reason phrases used across the app
// ("404 Not Found"); the caller may override it.
const buildExampleName = (response: Pick<ExampleResponse, 'statusCode' | 'statusMessage'>) =>
  `${response.statusCode} ${response.statusMessage || RESPONSE_CODE_REASONS[response.statusCode] || ''}`.trim();

// The mutations only report failures: an open document, the list rows and the
// closed-tab history all follow the database change events (`app-data.ts` patches
// an updated document in place and re-reads the list on insert and remove).
export const useUpdateExample = (): UseMutationResult<Example, Error, UpdateExampleVariables> =>
  useDBMutation({
    mutationKey: ['example', 'update'],
    // Serialize example writes so rapid edits (typing, drag drops) queue
    // instead of interleaving read/merge/write rounds.
    scope: { id: 'example' },
    mutationFn: ({ exampleId, patch }: UpdateExampleVariables) => services.example.update(exampleId, patch),
    onError: error => showError({ error }),
  });

/**
 * Writes the example's debounced pending patch now. Returns false when the
 * write failed, so the patch stays pending for the next flush.
 */
export const useFlushExamplePatch = (exampleId: string) => {
  const queryClient = useDBQueryClient();
  const { mutateAsync: updateExample } = useUpdateExample();
  return useCallback(async () => {
    const pendingKey = exampleKeys.pendingPatch(exampleId);
    const patch = queryClient.getQueryData<ExamplePatch>(pendingKey);
    if (!patch || !queryClient.getQueryData(exampleKeys.byId(exampleId))) {
      return true;
    }
    try {
      await updateExample({ exampleId, patch });
    } catch {
      // Stays pending for the next flush; the mutation already reported the error.
      return false;
    }
    if (queryClient.getQueryData(pendingKey) === patch) {
      queryClient.removeQueries({ queryKey: pendingKey, exact: true });
    }
    return true;
  }, [exampleId, queryClient, updateExample]);
};

export const useDeleteExample = (): UseMutationResult<string, Error, DeleteExampleVariables> =>
  useDBMutation({
    mutationKey: ['example', 'delete'],
    scope: { id: 'example' },
    mutationFn: async ({ exampleId }: DeleteExampleVariables) => {
      await services.example.remove(exampleId);
      return exampleId;
    },
    onError: error => showError({ error }),
  });

export const useDuplicateExample = (): UseMutationResult<Example, Error, DuplicateExampleVariables> =>
  useDBMutation({
    mutationKey: ['example', 'duplicate'],
    scope: { id: 'example' },
    mutationFn: ({ exampleId, name }: DuplicateExampleVariables) =>
      services.example.duplicate(exampleId, name ? { name } : {}),
    onError: error => showError({ error }),
  });

/**
 * Create an example snapshotting an HTTP request. Snapshot assembly and creation
 * invariants live in the service; the default name ("200 OK") is a presentation
 * concern and stays renderer-side. The caller decides where to go afterwards.
 */
export const useCreateExample = (): UseMutationResult<Example, Error, CreateExampleVariables> =>
  useDBMutation({
    mutationKey: ['example', 'create'],
    scope: { id: 'example' },
    mutationFn: ({ requestId, name, request, response }: CreateExampleVariables) =>
      services.example.createFromRequest(requestId, {
        name:
          name ??
          buildExampleName({ statusCode: response?.statusCode ?? 200, statusMessage: response?.statusMessage ?? '' }),
        request,
        response,
      }),
    onError: error => showError({ error }),
  });

/**
 * Promote an example back into a first-class request. The service owns the
 * sibling sort-key placement; the caller decides where to go afterwards. The
 * created request enters the sidebar via the DB change listener.
 */
export const useCreateRequestFromExample = (): UseMutationResult<Request, Error, CreateRequestFromExampleVariables> =>
  useDBMutation({
    mutationKey: ['example', 'create-request'],
    scope: { id: 'example' },
    mutationFn: ({ exampleId, parentId }: CreateRequestFromExampleVariables) =>
      services.request.createFromExample(exampleId, parentId),
    onError: error => showError({ error }),
  });
