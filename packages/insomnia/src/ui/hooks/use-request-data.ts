import { queryOptions } from '@tanstack/react-query';
import { services } from 'insomnia-data';

import { requestKeys } from '~/common/app-data';
import { useDBQuery } from '~/ui/hooks/use-query';

export const requestQueryOptions = (requestId: string) =>
  queryOptions({
    queryKey: requestKeys.byId(requestId),
    // The query cache rejects `undefined` as a result, which would turn a missing
    // request into an error state rather than a settled miss.
    queryFn: async () => (await services.request.getById(requestId)) ?? null,
  });

/**
 * A single request by id, for views that sit outside the request route and have
 * no loader data. The database change listener patches or drops the cached entry,
 * so the result follows later edits of the request.
 */
export const useRequestQuery = (requestId: string | undefined) =>
  useDBQuery({
    ...requestQueryOptions(requestId ?? ''),
    enabled: Boolean(requestId),
  });
