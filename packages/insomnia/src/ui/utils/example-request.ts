import type { Example, Request } from 'insomnia-data';
import { models } from 'insomnia-data';

/**
 * Request-shaped view of the example's snapshot for the shared HTTP editors. The
 * snapshot records the request's content; the settings and scripts it does not
 * record follow the parent request. Authentication is not part of a snapshot, so
 * it keeps the model default and the parent's config cannot leak into the URL
 * preview or into a Try-it send.
 */
export const buildExampleRequest = (example: Example, parentRequest: Request): Request => ({
  ...parentRequest,
  ...example.request,
  authentication: models.request.init().authentication,
  // Execution identity for timers, cancellation and scripts; not a stored Request.
  _id: example._id,
  parentId: example.parentId,
  type: models.request.type,
  name: example.name,
  created: example.created,
  modified: example.modified,
});
