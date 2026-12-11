import type { DiscoverableGitProject } from 'insomnia-api';
import type {
  BaseModel,
  ExampleSummary,
  GitRepository,
  Project,
  RequestGroup,
  Workspace,
  WorkspaceMeta,
} from 'insomnia-data';

import type { InsomniaFile } from '~/common/project';
import type { Child } from '~/routes/organization.$organizationId.project.$projectId.workspace.$workspaceId';

export type ProjectWithGitRepository = Project & {
  gitRepository?: GitRepository;
};
export interface WorkspaceSummary {
  workspace: Workspace;
  meta: WorkspaceMeta;
}

interface BaseFlatItem<T extends BaseModel> {
  // database doc associated with this item
  doc: T;
  // indicates whether the item is collapsed or not
  collapsed: boolean;
  // indicates whether the item is hidden due to filter
  hidden: boolean;
  // parent organization id
  organizationId: string;
}

export interface ProjectFlatItem extends BaseFlatItem<ProjectWithGitRepository> {
  kind: 'project';
  // Flag to show uncommitted/unpushed changes indicator on the project node if any of its workspaces have uncommitted/unpushed changes
  showSyncStatus?: boolean;
}

export interface WorkspaceFlatItem extends BaseFlatItem<Workspace> {
  kind: 'workspace';
  // parent project
  project: ProjectWithGitRepository;
  // sync flags from the workspace meta, used to show the uncommitted/unpushed changes indicator
  hasUncommittedChanges?: boolean;
  hasUnpushedChanges?: boolean;
}

// Unsynced workspace in cloud sync project
type UnsyncedWorkspaceDoc = InsomniaFile & { _id: string };
export type UnsyncedWorkspaceFlatItem = Omit<BaseFlatItem<any>, 'doc'> &
  Pick<WorkspaceFlatItem, 'project'> & {
    kind: 'unsyncedWorkspace';
    doc: UnsyncedWorkspaceDoc;
  };

// Collection child items including all kinds of request and request group (folder)
export interface CollectionChildFlatItem extends BaseFlatItem<Child['doc']> {
  kind: 'collectionChild';
  // parent project
  project: ProjectWithGitRepository;
  // parent workspace
  workspace: Workspace;
  // nested children for request group
  children?: Child[];
  ancestors?: string[];
  level: number;
  pinned: boolean;
  // Whether a request row has collapsible child nodes in the sidebar.
  hasChildren?: boolean;
}

export interface PinnedRequestFlatItem extends Omit<CollectionChildFlatItem, 'kind'> {
  kind: 'pinnedRequest';
  isFirstPinned: boolean;
  isLastPinned: boolean;
}

// Example child node rendered under its parent HTTP request
export interface ExampleFlatItem extends Omit<BaseFlatItem<ExampleSummary>, 'collapsed'> {
  kind: 'example';
  // parent project
  project: ProjectWithGitRepository;
  // parent workspace
  workspace: Workspace;
  level: number;
}

export interface PinnedHeaderFlatItem {
  kind: 'pinnedHeader';
  hidden: boolean;
  workspaceId: string;
  doc: { _id: string; name: string };
}

export interface EmptyNodeFlatItem {
  kind: 'emptyProject' | 'emptyCollection' | 'emptyFolder';
  hidden: boolean;
  organizationId: string;
  doc: { _id: string; name: string };
  project: ProjectWithGitRepository;
  workspace?: Workspace;
  requestGroup?: RequestGroup;
  level?: number;
}

// Git project shared with the organization that has no local project yet
export interface DiscoverableGitProjectFlatItem {
  kind: 'discoverableGitProject';
  hidden: boolean;
  organizationId: string;
  doc: DiscoverableGitProject & { _id: string };
}

export type FlatItem =
  | ProjectFlatItem
  | WorkspaceFlatItem
  | CollectionChildFlatItem
  | ExampleFlatItem
  | UnsyncedWorkspaceFlatItem
  | PinnedRequestFlatItem
  | PinnedHeaderFlatItem
  | EmptyNodeFlatItem
  | DiscoverableGitProjectFlatItem;
