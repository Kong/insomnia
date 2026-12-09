import type { Example, Request, Response } from 'insomnia-data';

import { AnalyticsEvent } from '~/ui/analytics';

export type ExampleCreatedSource = 'request-menu' | 'response-pane';
export type ExamplePromotedSource = 'sidebar-menu' | 'example-pane';

const utf8Bytes = (value: string | undefined) => (value ? new TextEncoder().encode(value).length : 0);

const hasRequestBody = (request: Example['request']) => {
  const { body } = request;
  if ('mimeType' in body && body.mimeType) {
    return true;
  }
  if ('text' in body && body.text) {
    return true;
  }
  return 'params' in body && Boolean(body.params?.length);
};

const track = (event: AnalyticsEvent, properties: Record<string, unknown> = {}) =>
  window.main.trackAnalyticsEvent({ event, properties });

export const trackExampleCreated = (
  example: Example,
  {
    projectId,
    collectionId,
    source,
    hasSensitiveHeaders = false,
    isNonUtf8Body = false,
  }: {
    projectId: string;
    collectionId: string;
    source: ExampleCreatedSource;
    hasSensitiveHeaders?: boolean;
    isNonUtf8Body?: boolean;
  },
) => {
  const { request, response } = example;
  track(AnalyticsEvent.exampleCreated, {
    project_id: projectId,
    collection_id: collectionId,
    request_id: example.parentId,
    example_id: example._id,
    source,
    protocol: 'HTTP',
    method: request.method,
    request_url_length: request.url.length,
    count_request_headers: request.headers.length,
    count_query_parameters: request.parameters?.length ?? 0,
    count_path_parameters: request.pathParameters?.length ?? 0,
    has_request_body: hasRequestBody(request),
    has_description: Boolean(example.description),
    status_code: response.statusCode,
    count_response_headers: response.headers.length,
    response_body_bytes: utf8Bytes(response.body),
    has_sensitive_headers: hasSensitiveHeaders,
    is_non_utf8_body: isNonUtf8Body,
  });
};

export const trackExampleTryExecuted = (
  result: { response: Response },
  {
    projectId,
    collectionId,
    requestId,
    exampleId,
    request,
    hasDescription,
  }: {
    projectId: string;
    collectionId: string;
    requestId: string;
    exampleId: string;
    request: Request;
    hasDescription: boolean;
  },
) => {
  const { response } = result;
  track(AnalyticsEvent.exampleTryExecuted, {
    project_id: projectId,
    collection_id: collectionId,
    request_id: requestId,
    example_id: exampleId,
    source: 'example-pane',
    protocol: 'HTTP',
    method: request.method,
    status_code: response.statusCode,
    elapsed_ms: response.elapsedTime,
    response_bytes: Math.max(response.bytesRead, response.bytesContent),
    count_response_headers: response.headers.length,
    count_cookies:
      response.headers.find(header => header.name.toLowerCase() === 'set-cookie')?.value.split(',').length ?? 0,
    count_query_parameters: request.parameters?.length ?? 0,
    count_path_parameters: request.pathParameters?.length ?? 0,
    has_request_body: hasRequestBody(request),
    has_description: hasDescription,
    response_error: Boolean(response.error),
  });
};

export const trackExampleDeleted = ({
  projectId,
  collectionId,
  exampleId,
  requestId,
}: {
  projectId: string;
  collectionId: string;
  exampleId: string;
  requestId?: string;
}) =>
  track(AnalyticsEvent.exampleDeleted, {
    project_id: projectId,
    collection_id: collectionId,
    request_id: requestId,
    example_id: exampleId,
  });

export const trackExampleDuplicated = ({
  projectId,
  collectionId,
  exampleId,
  requestId,
}: {
  projectId: string;
  collectionId: string;
  exampleId: string;
  requestId?: string;
}) =>
  track(AnalyticsEvent.exampleDuplicated, {
    project_id: projectId,
    collection_id: collectionId,
    request_id: requestId,
    example_id: exampleId,
  });

export const trackExamplePromotedToRequest = (
  request: Request,
  {
    projectId,
    collectionId,
    exampleId,
    source,
  }: { projectId: string; collectionId: string; exampleId: string; source: ExamplePromotedSource },
) =>
  track(AnalyticsEvent.examplePromotedToRequest, {
    project_id: projectId,
    collection_id: collectionId,
    example_id: exampleId,
    request_id: request._id,
    protocol: 'HTTP',
    method: request.method,
    source,
  });

export const trackExampleResponseApplied = (
  previous: Pick<Response, 'statusCode'>,
  next: Response,
  body: string,
  { projectId, collectionId, exampleId }: { projectId: string; collectionId: string; exampleId: string },
) =>
  track(AnalyticsEvent.exampleResponseApplied, {
    project_id: projectId,
    collection_id: collectionId,
    example_id: exampleId,
    old_status_code: previous.statusCode,
    new_status_code: next.statusCode,
    count_headers: next.headers.length,
    body_bytes: utf8Bytes(body),
    replaced_body: body.length > 0,
  });
