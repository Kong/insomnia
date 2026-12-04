import { QueryClient } from '@tanstack/react-query';
import type * as InsomniaData from 'insomnia-data';
import { services } from 'insomnia-data';
import { describe, expect, it, vi } from 'vitest';

import { untrackedProjectsQuery } from '../use-untracked-projects';

vi.mock('insomnia-data', async () => {
  const actual = await vi.importActual<typeof InsomniaData>('insomnia-data');
  return {
    ...actual,
    services: {
      project: { list: vi.fn() },
      workspace: { list: vi.fn(), count: vi.fn() },
    },
  };
});

function fakeDoc(type: string, overrides: Record<string, unknown> = {}) {
  return { _id: 'id_test', type, ...overrides };
}

describe('untrackedProjectsQuery', () => {
  it('lists projects outside the tracked organizations with their workspace counts, plus orphaned workspaces', async () => {
    const orphanWorkspace = fakeDoc('Workspace', { _id: 'wrk_orphan', parentId: null });
    vi.mocked(services.project.list).mockResolvedValue([
      fakeDoc('Project', { _id: 'proj_a' }),
      fakeDoc('Project', { _id: 'proj_b' }),
    ] as any);
    vi.mocked(services.workspace.list).mockResolvedValue([orphanWorkspace] as any);
    vi.mocked(services.workspace.count).mockImplementation(async query =>
      (query as { parentId: string }).parentId === 'proj_a' ? 2 : 0,
    );

    const queryClient = new QueryClient();
    const result = await queryClient.fetchQuery(untrackedProjectsQuery(['org_1', 'org_2']));

    expect(services.project.list).toHaveBeenCalledWith({ parentId: { $nin: ['org_1', 'org_2'] } });
    expect(services.workspace.list).toHaveBeenCalledWith({ parentId: null });
    expect(result.untrackedProjects.map(p => [p._id, p.workspacesCount])).toEqual([
      ['proj_a', 2],
      ['proj_b', 0],
    ]);
    expect(result.untrackedWorkspaces).toEqual([orphanWorkspace]);
  });
});
