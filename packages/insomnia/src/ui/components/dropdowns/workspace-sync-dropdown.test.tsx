/**
 * @vitest-environment jsdom
 */
import { models } from 'insomnia-data';
import React from 'react';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { WorkspaceSyncDropdown } from './workspace-sync-dropdown';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
// The components under test rely on the automatic JSX runtime, which this test
// environment does not provide; expose React for their classic transform.
(globalThis as { React?: typeof React }).React = React;

const testState = vi.hoisted(() => ({
  sessionId: '',
  gitSyncEnabled: false,
  activeProject: {} as Record<string, unknown>,
}));

vi.mock('~/ui/hooks/use-root-loader-data', () => ({
  useRootLoaderData: () => ({ userSession: { id: testState.sessionId } }),
}));
vi.mock('~/ui/hooks/use-organization-features', () => ({
  useOrganizationPermissions: () => ({ features: { gitSync: { enabled: testState.gitSyncEnabled } } }),
}));
vi.mock('~/routes/organization.$organizationId.project.$projectId.workspace.$workspaceId', () => ({
  useWorkspaceLoaderData: () => ({
    activeProject: testState.activeProject,
    activeWorkspace: { _id: 'wrk_1' },
    gitRepository: null,
    activeWorkspaceMeta: null,
  }),
}));
vi.mock('./git-project-sync-dropdown', () => ({ GitProjectSyncDropdown: () => <div>git-project-sync</div> }));
vi.mock('./git-sync-dropdown', () => ({ GitSyncDropdown: () => <div>legacy-git-sync</div> }));
vi.mock('./local-project-bar', () => ({ LocalProjectBar: () => <div>local-project</div> }));
vi.mock('./sync-dropdown', () => ({ SyncDropdown: () => <div>cloud-sync</div> }));

const gitProject = (parentId: string) => ({
  _id: 'proj_git',
  parentId,
  gitRepositoryId: models.project.EMPTY_GIT_PROJECT_ID,
  remoteId: null,
});

describe('WorkspaceSyncDropdown', () => {
  let container: HTMLDivElement;
  let root: Root;

  const render = () => {
    act(() => {
      root.render(<WorkspaceSyncDropdown />);
    });
    return container.textContent;
  };

  beforeEach(() => {
    container = document.createElement('div');
    document.body.append(container);
    root = createRoot(container);
    testState.sessionId = '';
    testState.gitSyncEnabled = false;
  });

  afterEach(() => {
    act(() => root.unmount());
    container.remove();
  });

  it('shows Git Sync for a Scratch Pad Git project without a session', () => {
    testState.activeProject = gitProject(models.organization.SCRATCHPAD_ORGANIZATION_ID);

    expect(render()).toBe('git-project-sync');
  });

  it('shows nothing for a Scratch Pad local project without a session', () => {
    testState.activeProject = { _id: models.project.SCRATCHPAD_PROJECT_ID, parentId: models.organization.SCRATCHPAD_ORGANIZATION_ID, remoteId: null };

    expect(render()).toBe('');
  });

  it('shows nothing for a Git project in another organization without a session', () => {
    testState.activeProject = gitProject('org_1');

    expect(render()).toBe('');
  });

  it('hides Git Sync when the organization does not enable it', () => {
    testState.sessionId = 'sess_1';
    testState.activeProject = gitProject('org_1');

    expect(render()).toBe('');
  });
});
