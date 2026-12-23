import { services } from 'insomnia-data';
import { describe, expect, it } from 'vitest';

import { hasNtlmAuth } from './ntlm-auth';

describe('hasNtlmAuth', () => {
  it('returns false when no authentication configuration uses NTLM', async () => {
    await expect(hasNtlmAuth()).resolves.toBe(false);
  });

  it('detects NTLM on requests, folders and workspaces, including disabled settings', async () => {
    const workspace = await services.workspace.create({ name: 'NTLM workspace' });

    const request = await services.request.create({
      name: 'NTLM request',
      parentId: workspace._id,
      authentication: { type: 'ntlm', disabled: true, username: 'u', password: 'p' },
    });
    await expect(hasNtlmAuth()).resolves.toBe(true);
    await services.request.remove(request);
    await expect(hasNtlmAuth()).resolves.toBe(false);

    const folder = await services.requestGroup.create({
      name: 'NTLM folder',
      parentId: workspace._id,
      authentication: { type: 'ntlm', username: 'u', password: 'p' },
    });
    await expect(hasNtlmAuth()).resolves.toBe(true);
    await services.requestGroup.remove(folder);
    await expect(hasNtlmAuth()).resolves.toBe(false);

    await services.workspace.update(workspace._id, {
      authentication: { type: 'ntlm', username: 'u', password: 'p' },
    });
    await expect(hasNtlmAuth()).resolves.toBe(true);
    await services.workspace.remove(workspace);
    await expect(hasNtlmAuth()).resolves.toBe(false);
  });

  it('ignores models that do not support NTLM', async () => {
    const workspace = await services.workspace.create({ name: 'Non-HTTP workspace' });
    await services.webSocketRequest.create({
      name: 'WebSocket request',
      parentId: workspace._id,
      authentication: { type: 'ntlm', username: 'u', password: 'p' },
    });
    await services.socketIORequest.create({
      name: 'Socket.IO request',
      parentId: workspace._id,
      authentication: { type: 'ntlm', username: 'u', password: 'p' },
    });
    await services.mcpRequest.create({
      name: 'MCP request',
      parentId: workspace._id,
      authentication: { type: 'ntlm', username: 'u', password: 'p' },
    });

    await expect(hasNtlmAuth()).resolves.toBe(false);
    await services.workspace.remove(workspace);
  });
});
