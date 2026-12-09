import { queryOptions } from '@tanstack/react-query';
import { services } from 'insomnia-data';

import { exampleKeys } from '~/common/app-data';
import { useDBQuery } from '~/ui/hooks/use-query';

const EXAMPLE_CACHE_GC_MS = 60_000;

export const exampleQueryOptions = (exampleId: string) =>
  queryOptions({
    queryKey: exampleKeys.byId(exampleId),
    // The query cache rejects `undefined` as a result, which would turn a missing
    // example into an error state rather than a settled miss.
    queryFn: async () => (await services.example.getById(exampleId)) ?? null,
    // The DB client defaults to gcTime: Infinity; evict closed example bodies
    // once no editor has observed them for a minute.
    gcTime: EXAMPLE_CACHE_GC_MS,
  });

/**
 * Full example document for the editor. Workspace-wide payloads carry only
 * summaries (no bodies), so the editor reads its own document, and the DB change
 * listener patches that entry in place on writes.
 */
export const useExampleQuery = (exampleId: string, options?: { enabled?: boolean }) =>
  useDBQuery({
    ...exampleQueryOptions(exampleId),
    enabled: options?.enabled ?? true,
  });
