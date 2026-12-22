import type { McpRequest } from 'insomnia-data';
import { database as db, models } from 'insomnia-data';
import { invariant } from 'insomnia-data/common';

const { type } = models.mcpRequest;

const SUPPORTED_TRANSPORT_TYPES: string[] = Object.values(models.mcpRequest.TRANSPORT_TYPES);

export function create(patch: Partial<McpRequest> = {}) {
  if (!patch.parentId) {
    throw new Error('New McpRequest missing `parentId`');
  }

  const { transportType } = patch;

  // Anything else would fall through to a STDIO spawn in the connection code
  if (transportType !== undefined && !SUPPORTED_TRANSPORT_TYPES.includes(transportType)) {
    throw new Error(
      `Unsupported MCP transport type "${transportType}", expected one of: ${SUPPORTED_TRANSPORT_TYPES.join(', ')}`,
    );
  }

  const clonedPatch = { ...patch };
  if ('mcpStdioAccess' in clonedPatch) {
    // Set mcpStdioAccess to false for new requests, regardless of transport type when available
    clonedPatch.mcpStdioAccess = false;
  }

  return db.docCreate<McpRequest>(type, clonedPatch);
}

export function remove(obj: McpRequest) {
  return db.remove(obj);
}

export function all() {
  return db.find<McpRequest>(type);
}

export function getByParentId(parentId: string) {
  return db.findOne<McpRequest>(type, { parentId });
}

export function findByParentId(parentId: string) {
  return db.find<McpRequest>(type, { parentId });
}

export function getById(id: string) {
  return db.findOne<McpRequest>(type, { _id: id });
}

export function update(request: McpRequest, patch: Partial<McpRequest> = {}) {
  return db.docUpdate<McpRequest>(request, patch);
}

export async function clearResourceSubscriptions(requestId: string) {
  const request = await getById(requestId);
  invariant(request, 'McpRequest not found');
  return update(request, { subscribeResources: [] });
}
