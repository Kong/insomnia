import { useVirtualizer } from '@tanstack/react-virtual';
import type { DiscoverableGitProject, StorageRules } from 'insomnia-api';
import type { CollectionWorkspaceChildren, ExampleSummary, RequestGroup, Workspace } from 'insomnia-data';
import { models, services } from 'insomnia-data';
import { fuzzyMatchAll } from 'insomnia-data/common';
import {
  type ForwardedRef,
  forwardRef,
  useCallback,
  useEffect,
  useImperativeHandle,
  useMemo,
  useRef,
  useState,
} from 'react';
import { GridList, GridListItem, type Selection, Tooltip, TooltipTrigger } from 'react-aria-components';
import { href, useNavigate, useParams, useSearchParams } from 'react-router';
import * as reactUse from 'react-use';

import { Button as BasicButton } from '~/basic-components/button';
import { workspaceChildrenKeys } from '~/common/app-data';
import { filterCollection, flattenCollectionChildren } from '~/common/collection';
import type { SortOrder } from '~/common/constants';
import { database } from '~/common/database';
import { scopeToBgColorMap, scopeToIconMap, scopeToTextColorMap } from '~/common/get-workspace-label';
import { getUnsyncedRemoteWorkspaces } from '~/common/project';
import { sortMethodMap } from '~/common/sorting';
import { hasSeenKonnectOAuthNotice, markKonnectOAuthNoticeSeen } from '~/konnect/konnect-oauth-utils';
import { useProjectDeleteActionFetcher } from '~/routes/organization.$organizationId.project.$projectId.delete';
import { AnalyticsEvent } from '~/ui/analytics';
import type { WorkspaceSortOrder } from '~/ui/components/dropdowns/sidebar-project-dropdown';
import { SidebarShortcutActionsDropdown } from '~/ui/components/dropdowns/sidebar-shortcut-actions-dropdown';
import { SidebarWorkspaceDropdown } from '~/ui/components/dropdowns/sidebar-workspace-dropdown';
import { matchesKeyBindings, useKeyboardShortcuts } from '~/ui/components/keydown-binder';
import { showModal } from '~/ui/components/modals';
import { AlertModal } from '~/ui/components/modals/alert-modal';
import { getUnclonedDiscoverableGitProjects } from '~/ui/components/project/git-project-discovery';
import { NewProjectButton, SidebarSearchField } from '~/ui/components/sidebar/project-navigation-sidebar/components';
import { DiscoverableGitProjectNode } from '~/ui/components/sidebar/project-navigation-sidebar/discoverable-git-project-node';
import { EmptyNode } from '~/ui/components/sidebar/project-navigation-sidebar/empty-node';
import { KonnectEnvOnboarding } from '~/ui/components/sidebar/project-navigation-sidebar/konnect-env-onboarding';
import { KonnectOAuthOnboarding } from '~/ui/components/sidebar/project-navigation-sidebar/konnect-oauth-onboarding';
import { KonnectSyncIntro } from '~/ui/components/sidebar/project-navigation-sidebar/konnect-sync-intro/konnect-sync-intro';
import { SidebarFocusOnboarding } from '~/ui/components/sidebar/project-navigation-sidebar/sidebar-focus-onboarding';
import { UnsyncedWorkspaceNode } from '~/ui/components/sidebar/project-navigation-sidebar/unsynced-workspace-node';
import { useProjectNavigationSidebarData } from '~/ui/components/sidebar/project-navigation-sidebar/use-navigation-sidebar-data';
import { useDBQueryClient } from '~/ui/context/app/insomnia-app-data-context';
import { useConnectedGitRepoUris } from '~/ui/hooks/data/use-connected-git-repos';
import { useDiscoverableGitProjects } from '~/ui/hooks/use-discoverable-git-projects';
import { useTabNavigate } from '~/ui/hooks/use-insomnia-tab';
import { useKonnectOAuthConnected } from '~/ui/hooks/use-konnect-oauth-connected';
import { useRemoteFilesByProjectId } from '~/ui/hooks/use-remote-files';
import { useSettingsPatcher } from '~/ui/hooks/use-request';
import { useRootLoaderData } from '~/ui/hooks/use-root-loader-data';
import { isPrimaryClickModifier } from '~/ui/utils';

import { Icon } from '../../icon';
import { ExampleNode } from './example-node';
import {
  KonnectSyncActionsRow,
  KonnectSyncProgressLine,
  KonnectSyncResultPanel,
  useKonnectSyncBar,
} from './konnect-sync-bar';
import {
  areRequestExamplesCollapsed,
  getIdsWithExpandedChildren,
  getSidebarGridListItemId,
  getSidebarItemParentId,
  getSidebarPinnedHeaderId,
} from './project-navigation-sidebar-utils';
import { ProjectNode } from './project-node';
import { PinnedHeaderNode, RequestNode } from './request-node';
import type { FlatItem } from './types';
import { useDeleteModal } from './use-delete-modal';
import { useProjectNavigationSidebarNavigation } from './use-project-navigation-sidebar-navigation';
import { useRenameModal } from './use-rename-modal';
import { useSidebarDragAndDrop } from './use-sidebar-drag-and-drop';
import { WorkspaceNode } from './workspace-node';

interface ProjectNavigationSidebarProps {
  storageRules: StorageRules;
  activeNodeId?: string;
  onCreateProject: () => void;
  onCloneSharedProject: (sharedProject: DiscoverableGitProject) => void;
}

export interface ProjectNavigationSidebarHandle {
  expandProject: (projectId: string) => void;
}

const workspaceManualSortMethod = (a: Workspace, b: Workspace, localOrder: string[]) => {
  const aIndex = localOrder.indexOf(a._id);
  const bIndex = localOrder.indexOf(b._id);
  return (aIndex === -1 ? Infinity : aIndex) - (bIndex === -1 ? Infinity : bIndex);
};

const ProjectNavigationSidebarInner = (
  { storageRules, onCreateProject, onCloneSharedProject }: ProjectNavigationSidebarProps,
  ref: ForwardedRef<ProjectNavigationSidebarHandle>,
) => {
  const navigate = useNavigate();
  const queryClient = useDBQueryClient();
  const {
    organizationId,
    projectId: activeProjectId,
    workspaceId: activeWorkspaceId,
  } = useParams() as {
    organizationId: string;
    projectId?: string;
    workspaceId?: string;
    requestId?: string;
    requestGroupId?: string;
  };
  const { settings } = useRootLoaderData()!;

  const [searchParams, _setSearchParams] = useSearchParams();
  const tabNavigate = useTabNavigate();

  const [collectionSortOrders, setCollectionSortOrders] = useState<Record<string, SortOrder>>({});
  // Focused-collection state: when set, the sidebar narrows to show only this
  // collection's request tree. This is pure UI state — it never changes the route.
  const [focusedWorkspaceId, setFocusedWorkspaceId] = useState<string | null>(null);
  const [focusTransition, setFocusTransition] = useState<'none' | 'in' | 'out'>('none');
  const [isFocusedWorkspaceMenuOpen, setIsFocusedWorkspaceMenuOpen] = useState(false);
  const [projectWorkspaceSortOrder, setProjectWorkspaceSortOrder] = useState<Record<string, WorkspaceSortOrder>>({});
  // Customized workspace sort orders by projectId
  const [localWorkspaceOrders, setLocalWorkspaceOrders] = reactUse.useLocalStorage<Record<string, string[]>>(
    `${organizationId}:local-workspace-orders`,
    {},
  );
  const [projectNavigationSidebarFilter, setProjectNavigationSidebarFilter] = reactUse.useLocalStorage(
    `${organizationId}:project-navigation-sidebar-filter`,
    '',
  );
  const [expandedProjectAndWorkspaceIds, setExpandedProjectAndWorkspaceIds] = reactUse.useLocalStorage<string[]>(
    `${organizationId}:nav-expanded-projects-and-workspaces`,
    [],
  );
  const deleteProjectFetcher = useProjectDeleteActionFetcher();
  const isKonnectOrganization = models.organization.isKonnectOrganizationId(organizationId);

  const {
    organizationProjects,
    organizationWorkspaces,
    workspaceMetas,
    collectionByWorkspaceIds,
    pendingCollectionWorkspaceIds,
  } = useProjectNavigationSidebarData(organizationId, {
    projectNavigationSidebarFilter,
    expandedProjectAndWorkspaceIds,
  });

  const [filterInputValue, setFilterInputValue] = useState(projectNavigationSidebarFilter || '');

  useEffect(() => {
    // Keep input state aligned with storage only when organization context switches.
    // Read directly from localStorage to bypass react-use's stale state on key change.
    const readLocalStorageString = (key: string): string => {
      try {
        const raw = localStorage.getItem(key);
        if (raw == null) {
          return '';
        }
        const parsed: unknown = JSON.parse(raw);
        return typeof parsed === 'string' ? parsed : '';
      } catch {
        return '';
      }
    };
    setFilterInputValue(readLocalStorageString(`${organizationId}:project-navigation-sidebar-filter`));
  }, [organizationId]);

  // Debounce update filter
  reactUse.useDebounce(() => setProjectNavigationSidebarFilter(filterInputValue), 300, [filterInputValue]);
  const activeFilter = (projectNavigationSidebarFilter || '').trim();

  const isScratchPad = activeProjectId === models.project.SCRATCHPAD_PROJECT_ID;
  // The active project can't answer this while no project is selected, so gate the create-project
  // affordance on the organization instead — the Scratch Pad organization never accepts new ones.
  const isScratchPadOrganization = models.organization.isScratchpadOrganizationId(organizationId);

  // Unsynced remote files grouped by projectId, sourced from a shared server-data query
  // (deduped with the project view). Refresh is handled inside the hook via CLOUD_SYNC_FILE_CHANGE.
  const unsyncedFilesByProjectId = useRemoteFilesByProjectId(organizationId, organizationProjects);

  // Git projects other members shared with the organization, listed after the local projects until the
  // repository is cloned on this machine, in this or any other organization.
  const { projects: discoverableGitProjects } = useDiscoverableGitProjects(organizationId);
  const connectedGitRepoUris = useConnectedGitRepoUris();
  const unclonedDiscoverableGitProjects = useMemo(
    () =>
      getUnclonedDiscoverableGitProjects(discoverableGitProjects, [
        ...connectedGitRepoUris,
        ...organizationProjects.map(p => p.gitRepository?.uri ?? ''),
      ]),
    [discoverableGitProjects, connectedGitRepoUris, organizationProjects],
  );

  useEffect(() => {
    if (projectNavigationSidebarFilter) {
      window.main.trackAnalyticsEvent({
        event: AnalyticsEvent.projectListFiltered,
        properties: {
          project_id: activeProjectId,
        },
      });
    }
  }, [projectNavigationSidebarFilter, activeProjectId]);

  const flatItems = useMemo<FlatItem[]>(() => {
    const buildWorkspaceAndCollectionData = (): FlatItem[] => {
      const items: FlatItem[] = [];
      // Array of project and collection workspace ids that should get data from db
      const activeFilterLower = activeFilter.toLowerCase();

      const collectionChildrenAndMetaByWorkspaceIds = collectionByWorkspaceIds;

      // Group examples by their parent request id across the loaded collection
      // workspaces. A request that can no longer host examples is hidden
      // everywhere else, so its cached summaries must not render either: the
      // app-data update path patches requests in place and cannot re-apply that
      // filter itself. The read-side filter in `workspace-data.ts` is the primary
      // gate — this is the fallback for the patched cache.
      const examplesByRequestId = new Map<string, ExampleSummary[]>();
      for (const workspaceChildren of collectionByWorkspaceIds.values()) {
        const hostableRequestIds = new Set(
          workspaceChildren.data.requestsAndGroups
            .filter(models.request.isRequest)
            .filter(models.example.canHostExamples)
            .map(request => request._id),
        );
        for (const example of workspaceChildren.data.examples) {
          if (!hostableRequestIds.has(example.parentId)) {
            continue;
          }
          const examples = examplesByRequestId.get(example.parentId);
          if (examples) {
            examples.push(example);
          } else {
            examplesByRequestId.set(example.parentId, [example]);
          }
        }
      }
      for (const examples of examplesByRequestId.values()) {
        examples.sort((a, b) => a.metaSortKey - b.metaSortKey);
      }

      // Examples are searchable rows of the collection tree, matched on the same
      // fields `filterCollection` searches for requests (name, description).
      const matchingExampleIds = new Set<string>();
      if (activeFilter) {
        for (const examples of examplesByRequestId.values()) {
          for (const example of examples) {
            const matches = fuzzyMatchAll(activeFilter, [example.name ?? '', example.description ?? ''], {
              splitSpace: false,
              loose: true,
            });
            if (matches?.indexes) {
              matchingExampleIds.add(example._id);
            }
          }
        }
      }

      for (const project of organizationProjects) {
        const projectId = project._id;
        const isProjectCollapsed = !(expandedProjectAndWorkspaceIds ?? []).includes(projectId);
        items.push({
          kind: 'project',
          organizationId,
          doc: project,
          collapsed: isProjectCollapsed,
          hidden: false,
        });
        const workspaces = organizationWorkspaces.filter(w => w.parentId === projectId);
        const workspaceOrder = projectWorkspaceSortOrder[projectId] || 'type-manual';
        let sortedWorkspaces: Workspace[] = [];
        if (workspaceOrder === 'type-manual') {
          const localOrder = localWorkspaceOrders?.[projectId];
          sortedWorkspaces = localOrder
            ? [...workspaces].sort((a, b) => workspaceManualSortMethod(a, b, localOrder))
            : [...workspaces].sort((a, b) => sortMethodMap['created-asc'](a, b));
        } else {
          sortedWorkspaces = [...workspaces].sort((a, b) => sortMethodMap[workspaceOrder](a, b));
        }

        const unsyncedWorkspaces = models.project.isRemoteProject(project)
          ? getUnsyncedRemoteWorkspaces(unsyncedFilesByProjectId.get(projectId) || [], sortedWorkspaces)
          : [];
        const allWorkspaces = [...sortedWorkspaces, ...unsyncedWorkspaces];
        // If there is no workspace under the project, show an empty workspace if no active filter
        if (allWorkspaces.length === 0 && !activeFilter) {
          items.push({
            kind: 'emptyProject',
            organizationId,
            project,
            hidden: isProjectCollapsed,
            doc: { _id: `empty-project-${projectId}`, name: '' },
          });
        }

        for (const workspace of allWorkspaces) {
          if (workspace.scope === 'unsynced') {
            // When a filter is active, show the unsynced workspace only if its name matches the filter.
            const unsyncedWorkspaceMatchesFilter =
              !activeFilter ||
              Boolean(
                fuzzyMatchAll(activeFilterLower, [workspace.name?.toLowerCase() || ''], {
                  splitSpace: true,
                  loose: true,
                })?.indexes,
              );
            items.push({
              kind: 'unsyncedWorkspace',
              organizationId,
              project: project,
              doc: {
                // ensure _id is present in doc for unsynced workspace flat item
                _id: workspace.id,
                ...workspace,
              },
              collapsed: false,
              hidden: activeFilter ? !unsyncedWorkspaceMatchesFilter : isProjectCollapsed,
            });
          } else {
            const { scope, _id: workspaceId } = workspace as Workspace;
            const isCollection = scope === 'collection' || scope === 'design';
            // Only collection workspace has nested children
            const isWorkspaceCollapsed = !(
              isCollection && (expandedProjectAndWorkspaceIds ?? []).includes(workspaceId)
            );

            // Change indicators apply to git and cloud (remote) projects only
            const showSyncStatus = models.project.isRemoteProject(project) || models.project.isGitProject(project);
            const workspaceMeta = showSyncStatus ? workspaceMetas.find(wm => wm.parentId === workspaceId) : undefined;
            const hasUncommittedChanges = !!workspaceMeta?.hasUncommittedChanges;
            const hasUnpushedChanges = !!workspaceMeta?.hasUnpushedChanges;
            if (hasUncommittedChanges || hasUnpushedChanges) {
              const workspaceProjectItem = items.find(i => i.kind === 'project' && i.doc._id === projectId) as Extract<
                FlatItem,
                { kind: 'project' }
              >;
              if (workspaceProjectItem) {
                workspaceProjectItem.showSyncStatus = showSyncStatus;
              }
            }

            items.push({
              kind: 'workspace',
              organizationId,
              project: project,
              doc: workspace as Workspace,
              hasUncommittedChanges,
              hasUnpushedChanges,
              collapsed: isWorkspaceCollapsed,
              hidden: isProjectCollapsed,
            });

            const requestsAndMetaInWorkspace = collectionChildrenAndMetaByWorkspaceIds.get(workspaceId) as
              | CollectionWorkspaceChildren
              | undefined;
            // build collection children if it's a collection workspace and parent workspace and project are not collapsed or there is an active filter
            const shouldHideCollectionChildren = isWorkspaceCollapsed || isProjectCollapsed;
            let collectionChildren =
              (!shouldHideCollectionChildren || !!activeFilter) && requestsAndMetaInWorkspace
                ? flattenCollectionChildren(
                    workspaceId,
                    shouldHideCollectionChildren,
                    requestsAndMetaInWorkspace,
                    collectionSortOrders[workspaceId] || 'type-manual',
                  )
                : [];

            if (activeFilter) {
              // apply filter to collection children first
              collectionChildren = filterCollection(collectionChildren, activeFilter);
              // A matching example keeps its request and that request's folders
              // visible, the same way a matching request keeps its ancestors.
              const collectionChildrenById = new Map(collectionChildren.map(child => [child.doc._id, child]));
              collectionChildren.forEach(child => {
                const hasMatchingExample = (examplesByRequestId.get(child.doc._id) ?? []).some(example =>
                  matchingExampleIds.has(example._id),
                );
                if (!models.request.isRequest(child.doc) || !hasMatchingExample) {
                  return;
                }
                child.hidden = false;
                (child.ancestors ?? []).forEach(ancestorId => {
                  const ancestor = collectionChildrenById.get(ancestorId);
                  if (ancestor) {
                    ancestor.hidden = false;
                  }
                });
              });
              const collectionChildMatchesFilter = collectionChildren.some(child => !child.hidden);
              const workspaceMatchesFilter = Boolean(
                fuzzyMatchAll(
                  activeFilterLower,
                  // Todo: support remote files (cloud sync) in filter
                  [workspace.name?.toLowerCase() || ''],
                  { splitSpace: true, loose: true },
                )?.indexes,
              );
              const shouldHide = !collectionChildMatchesFilter && !workspaceMatchesFilter;
              // If workspace or any of its collection child matches the filter, show the workspace; otherwise hide
              items.find(i => i.kind === 'workspace' && i.doc._id === workspaceId)!.hidden = shouldHide;
            }
            // Show pinned collection children when the workspace is expanded
            const pinnedCollectionChildren = shouldHideCollectionChildren
              ? []
              : // Filter out pinned requests by pinned attribute. Besides, when there is an active filter, also filter out un-matched requests.
                collectionChildren.filter(child => child.pinned && !(activeFilter ? child.hidden : false));

            if (pinnedCollectionChildren.length > 0) {
              items.push({
                kind: 'pinnedHeader',
                hidden: false,
                workspaceId,
                doc: { _id: getSidebarPinnedHeaderId(workspaceId), name: 'Pinned' },
              });
            }

            pinnedCollectionChildren.forEach((child, idx) => {
              items.push({
                kind: 'pinnedRequest',
                organizationId,
                project: project,
                workspace: workspace as Workspace,
                children: child.children,
                ancestors: child.ancestors,
                doc: child.doc,
                collapsed: child.collapsed,
                hidden: false,
                level: child.level,
                pinned: child.pinned,
                isFirstPinned: idx === 0,
                isLastPinned: idx === pinnedCollectionChildren.length - 1,
              });
            });

            // The workspace children may not be cached yet (a collapsed workspace
            // is not fetched), so this lookup has to tolerate an absent entry:
            // the loop below is empty then, but the map is built either way.
            const requestMetaByParentId = new Map(
              (requestsAndMetaInWorkspace?.dataMetas.allRequestMetas ?? [])
                .filter(models.requestMeta.isRequestMeta)
                .map(meta => [meta.parentId, meta] as const),
            );

            collectionChildren.forEach(child => {
              // A request's rows are its examples — all of them normally, only
              // the matching ones while a filter is active.
              const allExamples = models.request.isRequest(child.doc)
                ? (examplesByRequestId.get(child.doc._id) ?? [])
                : [];
              const examples = activeFilter
                ? allExamples.filter(example => matchingExampleIds.has(example._id))
                : allExamples;
              const hasChildren = examples.length > 0;
              // A request's children are its examples: reuse the same `collapsed`
              // field folders use, sourced from the app-data cache. A request with
              // no stored meta (fresh clone, import) starts collapsed.
              const requestMeta = requestMetaByParentId.get(child.doc._id);
              // While filtering, the tree is force-expanded (the loader ignores
              // parentIsCollapsed then), so a persisted collapse must not hide
              // the examples of a matching request.
              const collapsed = areRequestExamplesCollapsed({
                requestCollapsed: child.collapsed,
                hasExamples: hasChildren,
                activeFilter: Boolean(activeFilter),
                requestMetaCollapsed: requestMeta?.collapsed,
              });
              items.push({
                kind: 'collectionChild',
                organizationId,
                project: project,
                workspace: workspace as Workspace,
                children: child.children,
                ancestors: child.ancestors,
                doc: child.doc,
                collapsed,
                hidden: child.hidden,
                level: child.level,
                pinned: child.pinned,
                hasChildren,
              });
              if (!child.hidden && hasChildren && !collapsed) {
                examples.forEach(example => {
                  items.push({
                    kind: 'example',
                    organizationId,
                    project: project,
                    workspace: workspace as Workspace,
                    doc: example,
                    hidden: false,
                    level: child.level + 1,
                  });
                });
              }
              if (
                models.requestGroup.isRequestGroupId(child.doc._id) &&
                child.children?.length === 0 &&
                !activeFilter
              ) {
                // If there is a request group with no children, add an empty folder node
                items.push({
                  kind: 'emptyFolder',
                  organizationId,
                  project,
                  workspace: workspace as Workspace,
                  requestGroup: child.doc as RequestGroup,
                  doc: { _id: `empty-folder-${child.doc._id}`, name: '' },
                  hidden: child.collapsed,
                  level: child.level,
                });
              }
            });

            // Data not loaded yet for this workspace (still fetching) — don't show the "empty collection" placeholder
            const isCollectionDataPending = pendingCollectionWorkspaceIds.has(workspaceId);
            if (
              collectionChildren.length === 0 &&
              !shouldHideCollectionChildren &&
              !activeFilter &&
              !isCollectionDataPending
            ) {
              items.push({
                kind: 'emptyCollection',
                organizationId,
                project: project,
                workspace: workspace as Workspace,
                doc: { _id: `empty-collection-${(workspace as Workspace)._id}`, name: '' },
                hidden: false,
              });
            }
          }
        }

        // If project or any of its descendant workspace/collection child matches the filter, show the project; otherwise hide
        if (activeFilter) {
          const projectMatchesFilter = project.name?.toLowerCase().includes(activeFilterLower);
          const hasVisibleWorkspace = items.some(
            i => (i.kind === 'workspace' || i.kind === 'unsyncedWorkspace') && i.project._id === projectId && !i.hidden,
          );
          const shouldHideProject = !projectMatchesFilter && !hasVisibleWorkspace;
          items.find(i => i.kind === 'project' && i.doc._id === projectId)!.hidden = shouldHideProject;
        }
      }

      for (const sharedProject of unclonedDiscoverableGitProjects) {
        items.push({
          kind: 'discoverableGitProject',
          organizationId,
          doc: { ...sharedProject, _id: `discoverable-git-project-${sharedProject.id}` },
          hidden: activeFilter ? !sharedProject.name.toLowerCase().includes(activeFilterLower) : false,
        });
      }

      // If there is an active filter, expand all items to show matched results and their ancestors
      if (activeFilter) {
        items.forEach(item => {
          if ('collapsed' in item) {
            item.collapsed = false;
          }
        });
      }

      return items;
    };
    return buildWorkspaceAndCollectionData();
  }, [
    activeFilter,
    collectionByWorkspaceIds,
    collectionSortOrders,
    expandedProjectAndWorkspaceIds,
    localWorkspaceOrders,
    organizationId,
    organizationProjects,
    organizationWorkspaces,
    pendingCollectionWorkspaceIds,
    projectWorkspaceSortOrder,
    unclonedDiscoverableGitProjects,
    unsyncedFilesByProjectId,
    workspaceMetas,
  ]);

  useEffect(() => {
    if (deleteProjectFetcher.data && deleteProjectFetcher.data.error && deleteProjectFetcher.state === 'idle') {
      showModal(AlertModal, {
        title: 'Could not delete project',
        message: deleteProjectFetcher.data.error,
      });
    }
  }, [deleteProjectFetcher.data, deleteProjectFetcher.state]);

  const handleLocalWorkspaceReorder = useCallback(
    (
      sourceProjectId: string,
      targetProjectId: string,
      draggedId: string,
      targetWorkspaceId: string | null,
      dropPosition: 'before' | 'after',
    ) => {
      const isMoveToDifferentProject = sourceProjectId !== targetProjectId;
      const workspaces = organizationWorkspaces.filter(w => w.parentId === targetProjectId);
      const currentWorkspaceSortOrder = projectWorkspaceSortOrder[targetProjectId] || 'type-manual';
      // Get the base order of workspace before re-order
      const localOrder = localWorkspaceOrders?.[targetProjectId];
      const baseOrder =
        // if current order is manual, use the current order in local state or default sort by created time; otherwise use current order to sort
        currentWorkspaceSortOrder === 'type-manual'
          ? localOrder
            ? [...workspaces].sort((a, b) => workspaceManualSortMethod(a, b, localOrder)).map(w => w._id)
            : [...workspaces].sort((a, b) => sortMethodMap['created-asc'](a, b)).map(w => w._id)
          : [...workspaces].sort((a, b) => sortMethodMap[currentWorkspaceSortOrder](a, b)).map(w => w._id);
      const reordered = (baseOrder as string[]).filter((id: string) => id !== draggedId);

      if (targetWorkspaceId === null) {
        // Drop workspace into a project, add it to the start of the workspace list
        reordered.unshift(draggedId);
      } else {
        const targetIdx = reordered.indexOf(targetWorkspaceId);
        if (!isMoveToDifferentProject && targetIdx === -1) return;
        reordered.splice(
          targetIdx === -1 ? reordered.length : dropPosition === 'before' ? targetIdx : targetIdx + 1,
          0,
          draggedId,
        );
      }

      if (isMoveToDifferentProject || currentWorkspaceSortOrder !== 'type-manual') {
        // If the current order is not manual, set the order to manual after re-order to persist the custom order
        setProjectWorkspaceSortOrder(prev => ({ ...prev, [targetProjectId]: 'type-manual' }));
      }
      setLocalWorkspaceOrders({ ...localWorkspaceOrders, [targetProjectId]: reordered });
    },
    [organizationWorkspaces, projectWorkspaceSortOrder, localWorkspaceOrders, setLocalWorkspaceOrders],
  );

  const toggleProjectOrWorkspace = useCallback(
    (projectOrWorkspaceId: string) => {
      // Do not update toggle state if there is an active filter
      if (!activeFilter) {
        const expandedIds = expandedProjectAndWorkspaceIds || [];
        const isExpanded = expandedIds.includes(projectOrWorkspaceId);
        setExpandedProjectAndWorkspaceIds(
          isExpanded ? expandedIds.filter(id => id !== projectOrWorkspaceId) : [...expandedIds, projectOrWorkspaceId],
        );
      }
    },
    [expandedProjectAndWorkspaceIds, activeFilter, setExpandedProjectAndWorkspaceIds],
  );

  const expandProjectOrWorkspaces = useCallback(
    (projectOrWorkspaceIds: string[]) => {
      // Do not update toggle state if there is an active filter
      if (!activeFilter) {
        const expandedIds = expandedProjectAndWorkspaceIds || [];
        const newExpandedIds = Array.from(new Set([...expandedIds, ...projectOrWorkspaceIds]));
        // Avoid updating state if there is no change in expanded ids to prevent unnecessary re-render
        const hasNewIds = newExpandedIds.some(id => !expandedIds.includes(id));
        if (hasNewIds) {
          setExpandedProjectAndWorkspaceIds(newExpandedIds);
        }
      }
    },
    [expandedProjectAndWorkspaceIds, activeFilter, setExpandedProjectAndWorkspaceIds],
  );

  // User preference (Preferences > General > Application). When off, the sidebar
  // never narrows into a single collection and always shows the full project tree.
  const enableCollectionFocus = settings.sidebarFocusForCollections;

  // Narrow the sidebar into the focused view of a single collection. Expands the
  // collection (and its project) so its request tree is built, then focuses it.
  const focusWorkspace = useCallback(
    (workspaceId: string, projectId: string) => {
      if (!enableCollectionFocus) {
        return;
      }
      expandProjectOrWorkspaces([projectId, workspaceId]);
      setFocusTransition('in');
      setFocusedWorkspaceId(workspaceId);
    },
    [expandProjectOrWorkspaces, enableCollectionFocus],
  );

  // Clears focus along with any focus-only UI state (inline rename, options
  // menu). Without this, leaving focus mode mid-rename or with the options
  // menu open would leak that state into the next focus session (e.g. a
  // different collection reopening pre-filled with the old rename text).
  const clearFocusState = useCallback(() => {
    setFocusTransition('out');
    setFocusedWorkspaceId(null);
    setIsFocusedWorkspaceMenuOpen(false);
  }, []);

  // Back arrow: return to the full tree without touching the route, and reset
  // the filter so it doesn't carry over silently scoped to the old collection.
  const exitFocus = useCallback(() => {
    clearFocusState();
    if (filterInputValue) {
      setFilterInputValue('');
    }
  }, [clearFocusState, filterInputValue]);

  // Turning the preference off while a collection is focused returns to the full tree.
  useEffect(() => {
    if (!enableCollectionFocus) {
      clearFocusState();
    }
  }, [enableCollectionFocus, clearFocusState]);

  // Drive focus from the active route so navigating to a collection from
  // anywhere (tabs, project dashboard, deep links) focuses it too, not just a
  // direct sidebar click. Tracks the last-seen active workspace so the back
  // arrow can un-focus while staying on the same route without re-focusing.
  const prevActiveWorkspaceIdRef = useRef<string | undefined>(undefined);
  useEffect(() => {
    if (activeWorkspaceId === prevActiveWorkspaceIdRef.current) {
      return;
    }
    if (!activeWorkspaceId) {
      // Navigated to the project dashboard (no active workspace) → full tree.
      prevActiveWorkspaceIdRef.current = activeWorkspaceId;
      clearFocusState();
      return;
    }
    // Wait until the workspace is present in the tree so we can read its scope.
    // Don't advance the ref until then, so a fresh load/deep-link still focuses
    // once the data arrives.
    const workspaceItem = flatItems.find(
      (i): i is Extract<FlatItem, { kind: 'workspace' }> => i.kind === 'workspace' && i.doc._id === activeWorkspaceId,
    );
    if (!workspaceItem) {
      return;
    }
    prevActiveWorkspaceIdRef.current = activeWorkspaceId;
    if (workspaceItem.doc.scope === 'collection' || workspaceItem.doc.scope === 'design') {
      focusWorkspace(activeWorkspaceId, workspaceItem.project._id);
    } else {
      // Design docs, mock servers, environments etc. show the full tree.
      clearFocusState();
    }
  }, [activeWorkspaceId, flatItems, focusWorkspace, clearFocusState]);

  useImperativeHandle(
    ref,
    () => ({
      expandProject(projectId: string) {
        expandProjectOrWorkspaces([projectId]);
      },
    }),
    [expandProjectOrWorkspaces],
  );

  const toggleRequestGroups = useCallback(
    async (requestGroupIds: string[], workspace: Workspace, collapsed?: boolean) => {
      if (requestGroupIds.length === 0) {
        return;
      }

      if (activeFilter) {
        return;
      }

      const requestGroupMetas = await services.requestGroupMeta.list({
        parentId: { $in: requestGroupIds },
      });

      // Update the collapsed state of the toggled request groups.
      const nextStates = requestGroupIds.map(requestGroupId => {
        const requestGroupMeta = requestGroupMetas.find(meta => meta.parentId === requestGroupId);
        return {
          requestGroupId,
          // A folder without a meta renders collapsed (see flattenCollectionChildren), so toggling it expands it
          collapsed: collapsed ?? (requestGroupMeta ? !requestGroupMeta.collapsed : false),
        };
      });

      // Optimistically patch the query cache so the UI reflects the new collapsed state immediately.
      queryClient.setQueryData<CollectionWorkspaceChildren>(
        workspaceChildrenKeys.byWorkspaceId(workspace._id),
        previous => {
          if (!previous) {
            return previous;
          }
          const requestGroupMetas = previous.dataMetas.requestGroupMetas.map(meta => {
            const nextState = nextStates.find(({ requestGroupId }) => requestGroupId === meta.parentId);
            return nextState ? { ...meta, collapsed: nextState.collapsed } : meta;
          });
          return { ...previous, dataMetas: { ...previous.dataMetas, requestGroupMetas } };
        },
      );

      // Persist the change to database
      await Promise.all(
        nextStates.map(({ requestGroupId, collapsed }) =>
          services.requestGroupMeta.updateOrCreateForParentId(requestGroupId, { collapsed }),
        ),
      );
    },
    [activeFilter, queryClient],
  );

  const toggleRequest = useCallback(
    async (requestId: string, collapsed: boolean) => {
      // A filtered tree is force-expanded, so a click on a disclosure arrow has
      // nothing to collapse; persist nothing (same rule as folders above).
      if (activeFilter) {
        return;
      }
      const requestMeta = await services.requestMeta.getByParentId(requestId);
      if ((requestMeta?.collapsed ?? true) === collapsed) {
        return;
      }
      await services.requestMeta.updateOrCreateByParentId(requestId, { collapsed });
    },
    [activeFilter],
  );

  // Ids of expanded items that have at least one expanded immediate child, i.e. the items "Collapse All" has something to do for.
  // Filtering force-expands every item and toggling is disabled meanwhile, so nothing can be collapsed then.
  const idsWithExpandedChildren = useMemo(
    () => (activeFilter ? new Set<string>() : getIdsWithExpandedChildren(flatItems)),
    [activeFilter, flatItems],
  );

  // Collapse the immediate children of a project (collections), collection or folder (sub-folders
  // and open examples sections).
  const collapseAllChildren = useCallback(
    async (item: FlatItem) => {
      if (activeFilter || !idsWithExpandedChildren.has(item.doc._id)) {
        return;
      }
      if (item.kind === 'project') {
        const workspaceIds = new Set(organizationWorkspaces.filter(w => w.parentId === item.doc._id).map(w => w._id));
        setExpandedProjectAndWorkspaceIds((expandedProjectAndWorkspaceIds || []).filter(id => !workspaceIds.has(id)));
        return;
      }
      if (item.kind !== 'workspace' && item.kind !== 'collectionChild') {
        return;
      }
      const workspace = item.kind === 'workspace' ? item.doc : item.workspace;
      const expandedChildFolderIds = flatItems
        .filter(
          i =>
            i.kind === 'collectionChild' &&
            i.doc.parentId === item.doc._id &&
            models.requestGroup.isRequestGroup(i.doc) &&
            !i.collapsed,
        )
        .map(i => i.doc._id);
      // A request's "children" are its examples; its collapse flag lives on the
      // request meta, not on the request-group meta above.
      const expandedExampleRequestIds = flatItems
        .filter(
          i =>
            i.kind === 'collectionChild' &&
            i.doc.parentId === item.doc._id &&
            models.request.isRequest(i.doc) &&
            Boolean(i.hasChildren) &&
            !i.collapsed,
        )
        .map(i => i.doc._id);
      const bufferId = await database.bufferChangesIndefinitely();
      try {
        await toggleRequestGroups(expandedChildFolderIds, workspace, true);
        await Promise.all(
          expandedExampleRequestIds.map(requestId =>
            services.requestMeta.updateOrCreateByParentId(requestId, { collapsed: true }),
          ),
        );
      } finally {
        await database.flushChanges(bufferId);
      }
    },
    [
      activeFilter,
      expandedProjectAndWorkspaceIds,
      flatItems,
      idsWithExpandedChildren,
      organizationWorkspaces,
      setExpandedProjectAndWorkspaceIds,
      toggleRequestGroups,
    ],
  );

  // "Collapse All" menu handler for an item, only provided when it has something to collapse
  const getCollapseAllHandler = (item: FlatItem) =>
    idsWithExpandedChildren.has(item.doc._id) ? () => collapseAllChildren(item) : undefined;

  const parentRef = useRef<HTMLDivElement>(null);
  const shortcutCreateTriggerRef = useRef<HTMLElement | null>(null);
  const [isShortcutCreateOpen, setIsShortcutCreateOpen] = useState(false);
  // The item that the shortcut create dropdown is targeting by keyboard up and down arrow keys
  const [shortcutTargetItemId, setShortcutTargetItemId] = useState<string | null>(null);
  const showRenameModal = useRenameModal();
  const { showDeleteModal, deleteModal } = useDeleteModal({
    onDeleteProject: projectId => deleteProjectFetcher.submit({ organizationId, projectId }),
    // Leave focus mode when its collection is deleted, otherwise the view is left empty
    onWorkspaceDeleted: workspaceId => {
      if (workspaceId === focusedWorkspaceId) {
        clearFocusState();
      }
    },
  });
  const visibleFlatItems = useMemo(() => {
    const notHidden = flatItems.filter(i => !i.hidden);
    if (!focusedWorkspaceId) {
      return notHidden;
    }
    // In focused mode show only the focused collection's tree (its request
    // groups, requests, pinned items and empty-state nodes). The workspace
    // header row is dropped — its name is shown in the back-arrow header.
    return notHidden.filter(
      item =>
        ('workspace' in item && (item as { workspace?: { _id: string } }).workspace?._id === focusedWorkspaceId) ||
        (item.kind === 'pinnedHeader' && item.doc._id === getSidebarPinnedHeaderId(focusedWorkspaceId)),
    );
  }, [flatItems, focusedWorkspaceId]);
  const focusedWorkspaceItem = useMemo(
    () =>
      focusedWorkspaceId
        ? flatItems.find(
            (i): i is Extract<FlatItem, { kind: 'workspace' }> =>
              i.kind === 'workspace' && i.doc._id === focusedWorkspaceId,
          )
        : undefined,
    [flatItems, focusedWorkspaceId],
  );
  const focusedWorkspaceScope = focusedWorkspaceItem?.doc.scope ?? 'collection';
  // In focus mode the project + workspace rows are hidden, so strip those two
  // ancestor indent levels and let the tree indent from its first level.
  const treeDepthOffset = focusedWorkspaceId ? 2 : 0;
  const virtualizer = useVirtualizer({
    getScrollElement: () => parentRef.current,
    count: visibleFlatItems.length,
    estimateSize: useCallback(() => 32, []),
    overscan: 30,
    getItemKey: index => getSidebarGridListItemId(visibleFlatItems[index]),
  });
  const sidebarDragAndDropHooks = useSidebarDragAndDrop({
    flatItems,
    organizationId,
    virtualizer,
    onWorkspaceReorder: handleLocalWorkspaceReorder,
    expandedProjectAndWorkspaceIds,
    depthOffset: treeDepthOffset,
    // Filtered rows are a subset: a midpoint computed from them would not match
    // the order the items actually land in.
    disableReorder: Boolean(activeFilter),
  });
  const { selectedItemId, routeInfo } = useProjectNavigationSidebarNavigation({
    toggleRequestGroups,
    toggleRequest,
    expandProjectOrWorkspaces,
    visibleFlatItems,
    virtualizer,
  });
  const [selectedKeys, setSelectedKeys] = useState<Selection>(new Set());
  useEffect(() => {
    setSelectedKeys(selectedItemId ? new Set([selectedItemId]) : new Set());
  }, [selectedItemId]);
  const pinnedHeaderKeys = useMemo(
    () => visibleFlatItems.filter(item => item.kind === 'pinnedHeader').map(item => item.doc._id),
    [visibleFlatItems],
  );
  const shortcutTargetItem = shortcutTargetItemId
    ? (visibleFlatItems.find(item => item.doc._id === shortcutTargetItemId && item.kind !== 'pinnedRequest') ?? null)
    : null;
  const prevSelectedItemIdRef = useRef(selectedItemId);

  useEffect(() => {
    // Close the shortcut create dropdown when the selected item changes
    if (prevSelectedItemIdRef.current !== selectedItemId) {
      prevSelectedItemIdRef.current = selectedItemId;
      setIsShortcutCreateOpen(false);
    }
  }, [selectedItemId]);

  // Find the row the user currently has focused via arrow up/down in the sidebar.
  const getFocusedItem = () => {
    const activeElement = document.activeElement;
    const focusedRow =
      activeElement && parentRef.current?.contains(activeElement)
        ? (activeElement.closest('[data-key]') as HTMLElement | null)
        : null;
    const focusedKey = focusedRow?.dataset.key ?? null;
    const focusedItem = focusedKey
      ? visibleFlatItems.find(item => getSidebarGridListItemId(item) === focusedKey)
      : null;
    const selectedFlatItem = selectedItemId
      ? visibleFlatItems.find(item => getSidebarGridListItemId(item) === selectedItemId)
      : null;
    return {
      focusedItem,
      selectedFlatItem,
    };
  };

  useKeyboardShortcuts(() => parentRef.current!, {
    sidebar_showCreateDropdown: event => {
      if (isKonnectOrganization) {
        return;
      }

      const { focusedItem, selectedFlatItem } = getFocusedItem();
      // If the user has a row focused, use that as the target item; otherwise, use the selected item.
      const targetItem = focusedItem ?? selectedFlatItem;
      if (
        !targetItem ||
        (targetItem.kind !== 'project' &&
          targetItem.kind !== 'workspace' &&
          targetItem.kind !== 'collectionChild' &&
          targetItem.kind !== 'pinnedRequest')
      ) {
        return;
      }

      event.preventDefault();
      window.main.trackAnalyticsEvent({
        event: AnalyticsEvent.keyboardShortcutUsed,
        properties: {
          source: 'navigation-sidebar',
          action: 'showCreateDropdown',
        },
      });

      const targetId = targetItem.doc._id;
      const targetIndex = visibleFlatItems.findIndex(item => item.doc._id === targetId);

      // Scroll the item into view if needed
      virtualizer.scrollToIndex(targetIndex, { align: 'auto' });

      // Two request animation frames here: the first lets the virtualizer respond to scrollToIndex and the second waits for the browser to commit that
      requestAnimationFrame(() => {
        requestAnimationFrame(() => {
          const targetElement = parentRef.current?.querySelector(`[data-key="${targetId}"]`) as HTMLElement | null;
          shortcutCreateTriggerRef.current = targetElement || parentRef.current;
          setShortcutTargetItemId(targetId);
          setIsShortcutCreateOpen(true);
        });
      });
    },
    sidebar_rename: event => {
      const { focusedItem, selectedFlatItem } = getFocusedItem();
      const targetItem = focusedItem ?? selectedFlatItem;
      if (
        !targetItem ||
        (targetItem.kind !== 'workspace' &&
          targetItem.kind !== 'collectionChild' &&
          targetItem.kind !== 'pinnedRequest')
      ) {
        return;
      }

      event.preventDefault();
      window.main.trackAnalyticsEvent({
        event: AnalyticsEvent.keyboardShortcutUsed,
        properties: {
          source: 'navigation-sidebar',
          action: 'rename',
        },
      });

      const targetKey = getSidebarGridListItemId(targetItem);
      // scroll to focused item if it is not currently visible
      virtualizer.scrollToIndex(visibleFlatItems.indexOf(targetItem), { align: 'auto' });

      // The target row may be virtualized out; wait for it to mount before requesting the rename.
      requestAnimationFrame(() => {
        requestAnimationFrame(() => {
          const mounted = parentRef.current?.querySelector(`[data-key="${targetKey}"]`);
          if (mounted) {
            showRenameModal(targetItem);
          }
        });
      });
    },
  });

  const { hasKonnectPat } = settings;
  const hasKonnectOAuth = useKonnectOAuthConnected();
  const showKonnectSyncIntro = isKonnectOrganization && !hasKonnectPat && !hasKonnectOAuth;
  const [onboardingEnvWorkspaceId, setOnboardingEnvWorkspaceId] = useState<string | null>(null);
  const [envOnboardingNode, setEnvOnboardingNode] = useState<HTMLDivElement | null>(null);

  const dismissEnvOnboarding = useCallback(() => {
    setOnboardingEnvWorkspaceId(null);
  }, []);

  const [konnectSettingsNode, setKonnectSettingsNode] = useState<HTMLButtonElement | null>(null);
  const [konnectOAuthNoticeDismissed, setKonnectOAuthNoticeDismissed] = useState(false);
  const dismissKonnectOAuthNotice = useCallback(() => {
    markKonnectOAuthNoticeSeen();
    setKonnectOAuthNoticeDismissed(true);
  }, []);

  const konnectSyncBar = useKonnectSyncBar({
    organizationId,
    hasProjects: organizationProjects.length > 0,
    onFirstSyncEnvWorkspace: setOnboardingEnvWorkspaceId,
    setExpandedProjectAndWorkspaceIds,
  });

  // Determine whether to show the Konnect OAuth notice for legacy PAT users who haven't seen it yet.
  const showKonnectOAuthNotice =
    isKonnectOrganization &&
    hasKonnectPat &&
    !hasKonnectOAuth &&
    !konnectOAuthNoticeDismissed &&
    !hasSeenKonnectOAuthNotice();

  // One-time nudge explaining collection focus mode, anchored to the "back to
  // all projects" arrow (only rendered while a collection is actually focused).
  const patchSettings = useSettingsPatcher();
  const [focusedWorkspaceHeaderNode, setFocusedWorkspaceHeaderNode] = useState<HTMLDivElement | null>(null);
  const showSidebarFocusOnboarding =
    enableCollectionFocus && !settings.hasSeenSidebarFocusOnboarding && Boolean(focusedWorkspaceId);
  const dismissSidebarFocusOnboarding = useCallback(() => {
    patchSettings({ hasSeenSidebarFocusOnboarding: true });
  }, [patchSettings]);

  return (
    <div className="flex flex-1 flex-col overflow-hidden" data-testid="global-navigation-sidebar">
      {showKonnectSyncIntro ? (
        <KonnectSyncIntro onConfigure={() => konnectSyncBar.setShowKonnectConfigModal(true)} />
      ) : (
        <>
          {focusedWorkspaceId ? (
            <div className={focusTransition === 'in' ? 'animate-[sidebar-focus-in_200ms_ease-out]' : ''}>
              <div
                ref={setFocusedWorkspaceHeaderNode}
                className="group flex items-center gap-1 px-(--padding-sm) pt-(--padding-sm)"
                // Mirrors WorkspaceNode's row attributes so this header stands in for the
                // (now-hidden) workspace row — e.g. for anything keyed off `workspace-node-*`.
                data-testid={focusedWorkspaceItem ? `workspace-node-${focusedWorkspaceItem.doc.name}` : undefined}
                data-project={focusedWorkspaceItem?.project.name}
              >
                <TooltipTrigger delay={300}>
                  <BasicButton
                    aria-label="Back to all projects"
                    onPress={exitFocus}
                    className="flex aspect-square h-6 shrink-0 items-center justify-center rounded-xs px-1 text-(--color-font) ring-1 ring-transparent transition-all hover:bg-(--hl-xs) focus:ring-(--hl-md) focus:ring-inset aria-pressed:bg-(--hl-sm)"
                  >
                    <Icon icon="chevron-left" className="h-3 w-3" />
                  </BasicButton>
                  <Tooltip
                    placement="bottom"
                    className="rounded-md border border-solid border-(--hl-sm) bg-(--color-bg) px-3 py-1.5 text-xs text-(--color-font) shadow-lg select-none"
                  >
                    Back to all projects
                  </Tooltip>
                </TooltipTrigger>
                <div
                  className={`${scopeToBgColorMap[focusedWorkspaceScope]} ${scopeToTextColorMap[focusedWorkspaceScope]} flex h-5 w-5 shrink-0 items-center justify-center rounded-sm`}
                >
                  <Icon icon={scopeToIconMap[focusedWorkspaceScope]} className="h-3 w-3" />
                </div>
                <span
                  onClick={e => {
                    if (focusedWorkspaceItem) {
                      tabNavigate(
                        {
                          organization: organizationId,
                          project: focusedWorkspaceItem.project,
                          workspace: focusedWorkspaceItem.doc,
                          item: focusedWorkspaceItem.doc,
                        },
                        { withTab: isPrimaryClickModifier(e), shouldNavigate: true, searchParams },
                      );
                    }
                  }}
                  className="flex-1 truncate rounded-xs p-1 font-semibold text-(--color-font) transition-colors hover:cursor-pointer hover:bg-(--hl-xs)"
                >
                  {focusedWorkspaceItem?.doc.name || 'API Collection'}
                </span>
                <div className="ml-auto shrink-0">
                  {focusedWorkspaceItem && (
                    <SidebarWorkspaceDropdown
                      workspace={focusedWorkspaceItem.doc}
                      project={focusedWorkspaceItem.project}
                      organizationId={organizationId}
                      sortOrder={collectionSortOrders[focusedWorkspaceId] ?? 'type-manual'}
                      onSortOrderChange={(newOrder: SortOrder) => {
                        setCollectionSortOrders(prev => ({ ...prev, [focusedWorkspaceId]: newOrder }));
                      }}
                      forceShowTrigger
                      isOpen={isFocusedWorkspaceMenuOpen}
                      onOpenChange={setIsFocusedWorkspaceMenuOpen}
                      onRename={() => showRenameModal(focusedWorkspaceItem)}
                      onCollapseAll={getCollapseAllHandler(focusedWorkspaceItem)}
                      onDelete={() => showDeleteModal(focusedWorkspaceItem)}
                    />
                  )}
                </div>
              </div>
              <div className="flex justify-between gap-1 p-(--padding-sm)">
                <SidebarSearchField value={filterInputValue} isDisabled={false} onChange={setFilterInputValue} />
              </div>
            </div>
          ) : (
            <div className="flex justify-between gap-1 p-(--padding-sm)">
              <SidebarSearchField
                value={filterInputValue}
                isDisabled={organizationProjects.length === 0}
                onChange={setFilterInputValue}
              />
              {isKonnectOrganization ? (
                <KonnectSyncActionsRow {...konnectSyncBar} settingsButtonRef={setKonnectSettingsNode} />
              ) : (
                !isScratchPadOrganization && <NewProjectButton onPress={onCreateProject} />
              )}
            </div>
          )}

          {isKonnectOrganization && <KonnectSyncProgressLine {...konnectSyncBar} />}

          <div
            ref={parentRef}
            className="group/tree flex-1 overflow-y-auto pb-(--padding-sm)"
            data-testid="project-navigation-tree-container"
            onKeyDownCapture={(e: React.KeyboardEvent) => {
              // Collapse All is handled here rather than with useKeyboardShortcuts: each row's react-aria keyboard
              // handling runs in React's capture phase and stops arrow keys (with or without modifiers) before a
              // native listener on this container would see them. Text fields keep their own Shift+Left selection.
              const target = e.target as HTMLElement;
              if (
                !target.isContentEditable &&
                !target.closest('input, textarea') &&
                matchesKeyBindings(e, settings.hotKeyRegistry.sidebar_collapseAll)
              ) {
                e.preventDefault();
                e.stopPropagation();
                const { focusedItem, selectedFlatItem } = getFocusedItem();
                const targetItem = focusedItem ?? selectedFlatItem;
                if (!targetItem || !idsWithExpandedChildren.has(targetItem.doc._id)) {
                  return;
                }
                window.main.trackAnalyticsEvent({
                  event: AnalyticsEvent.keyboardShortcutUsed,
                  properties: {
                    source: 'navigation-sidebar',
                    action: 'collapseAll',
                  },
                });
                collapseAllChildren(targetItem);
                return;
              }
              if (e.key !== 'ArrowRight' && e.key !== 'ArrowLeft' && e.key !== 'Delete') {
                return;
              }
              // Arrows with a modifier are not plain expand/collapse (e.g. Cmd+Alt+Left switches tabs)
              if (
                (e.key === 'ArrowRight' || e.key === 'ArrowLeft') &&
                (e.shiftKey || e.metaKey || e.ctrlKey || e.altKey)
              ) {
                return;
              }
              const active = document.activeElement;
              if (!(active instanceof HTMLElement)) {
                return;
              }
              // Only act when the row itself is focused, not an inner control (button/input).
              const rowEl = active.closest('[data-key]');
              if (!rowEl || rowEl !== active) {
                return;
              }
              if (e.key === 'Delete') {
                const { focusedItem } = getFocusedItem();
                if (
                  !focusedItem ||
                  (focusedItem.kind !== 'project' &&
                    focusedItem.kind !== 'workspace' &&
                    focusedItem.kind !== 'collectionChild' &&
                    focusedItem.kind !== 'pinnedRequest')
                ) {
                  return;
                }
                e.preventDefault();
                e.stopPropagation();
                window.main.trackAnalyticsEvent({
                  event: AnalyticsEvent.keyboardShortcutUsed,
                  properties: {
                    source: 'navigation-sidebar',
                    action: 'deleteItem',
                  },
                });
                showDeleteModal(focusedItem);
                return;
              }
              const docId = (active.dataset.key || '').replace(/^pinned-request-/, '');
              const item = visibleFlatItems.find(i => i.doc._id === docId && i.kind !== 'pinnedRequest');
              if (!item) {
                return;
              }
              // ArrowRight expands a collapsed item; ArrowLeft collapses an expanded one.
              const expand = e.key === 'ArrowRight';
              const isFolder = item.kind === 'collectionChild' && models.requestGroup.isRequestGroup(item.doc);
              const isCollapsibleRequest = item.kind === 'collectionChild' && Boolean(item.hasChildren);
              const isExpandable =
                isFolder || isCollapsibleRequest || item.kind === 'project' || item.kind === 'workspace';
              if (!isExpandable || item.collapsed !== expand) {
                return;
              }
              e.preventDefault();
              e.stopPropagation();
              if (isFolder) {
                toggleRequestGroups([docId], item.workspace, !expand);
              } else if (isCollapsibleRequest) {
                toggleRequest(docId, !expand);
              } else {
                toggleProjectOrWorkspace(docId);
              }
            }}
          >
            <div
              key={focusedWorkspaceId ?? '__all__'}
              className={
                focusTransition === 'in'
                  ? 'animate-[sidebar-focus-in_200ms_ease-out]'
                  : focusTransition === 'out'
                    ? 'animate-[sidebar-focus-out_200ms_ease-out]'
                    : ''
              }
            >
              <GridList
                aria-label="Project Navigation Tree"
                items={virtualizer.getVirtualItems()}
                style={{ height: virtualizer.getTotalSize(), position: 'relative' }}
                className="outline-hidden"
                selectedKeys={selectedKeys}
                onSelectionChange={setSelectedKeys}
                selectionMode="single"
                disabledKeys={pinnedHeaderKeys}
                disabledBehavior="all"
                dragAndDropHooks={sidebarDragAndDropHooks}
              >
                {virtualItem => {
                  const item = visibleFlatItems[virtualItem.index];
                  if (!item) return null;

                  // Keep the focus ring on the targeted item while the create dropdown is open,
                  // since keyboard focus has moved into the dropdown menu.
                  const isShortcutTarget =
                    isShortcutCreateOpen && shortcutTargetItemId === item.doc._id && item.kind !== 'pinnedRequest';

                  return (
                    <GridListItem
                      key={getSidebarGridListItemId(item)}
                      id={getSidebarGridListItemId(item)}
                      data-node-type={item.kind}
                      data-parent-id={getSidebarItemParentId(item)}
                      data-index={virtualItem.index}
                      textValue={item.doc.name || item.kind}
                      onAuxClick={e => {
                        if (e.button === 1 && (item.kind === 'collectionChild' || item.kind === 'example')) {
                          e.preventDefault();
                          tabNavigate(
                            {
                              organization: organizationId,
                              project: item.project,
                              workspace: item.workspace,
                              item: item.doc,
                            },
                            { withTab: true, shouldNavigate: true, searchParams },
                          );
                        }
                      }}
                      onPress={async e => {
                        const docId = item.doc._id;
                        if (item.kind === 'project') {
                          if (routeInfo?.resourceId === docId) {
                            toggleProjectOrWorkspace(docId);
                          } else {
                            !isScratchPad &&
                              window.main.trackAnalyticsEvent({
                                event: AnalyticsEvent.projectSwitched,
                                properties: { project_id: docId },
                              });
                            !isScratchPad && navigate(`/organization/${organizationId}/project/${docId}`);
                          }
                        } else if (item.kind === 'workspace') {
                          if (item.doc.scope === 'collection' && enableCollectionFocus) {
                            // Narrow the sidebar into this collection's tree, and open it
                            // in the main pane if it isn't already active.
                            focusWorkspace(docId, item.project._id);
                            if (routeInfo?.resourceId !== docId || routeInfo?.routeId === 'runner') {
                              tabNavigate(
                                {
                                  organization: organizationId,
                                  project: item.project,
                                  workspace: item.doc,
                                  item: item.doc,
                                },
                                { withTab: isPrimaryClickModifier(e), shouldNavigate: true, searchParams },
                              );
                            }
                          } else if (routeInfo?.resourceId === docId && routeInfo?.routeId !== 'runner') {
                            toggleProjectOrWorkspace(docId);
                          } else {
                            tabNavigate(
                              {
                                organization: organizationId,
                                project: item.project,
                                workspace: item.doc,
                                item: item.doc,
                              },
                              { withTab: isPrimaryClickModifier(e), shouldNavigate: true, searchParams },
                            );
                          }
                          // Dismiss onboarding when user navigates to the highlighted environment
                          if (docId === onboardingEnvWorkspaceId) {
                            dismissEnvOnboarding();
                          }
                        } else if (item.kind === 'emptyCollection') {
                          const emptyCollectionWorkspace = item.workspace;
                          if (emptyCollectionWorkspace) {
                            focusWorkspace(emptyCollectionWorkspace._id, item.project._id);
                            tabNavigate(
                              {
                                organization: organizationId,
                                project: item.project,
                                workspace: emptyCollectionWorkspace,
                                item: emptyCollectionWorkspace,
                              },
                              { withTab: isPrimaryClickModifier(e), shouldNavigate: true, searchParams },
                            );
                          }
                        } else if (
                          item.kind === 'collectionChild' ||
                          item.kind === 'pinnedRequest' ||
                          item.kind === 'example'
                        ) {
                          // Guard so re-clicking within an already-focused collection doesn't replay the transition.
                          if (enableCollectionFocus && focusedWorkspaceId !== item.workspace._id) {
                            focusWorkspace(item.workspace._id, item.project._id);
                          }
                          // Folder and collection rows toggle when they are already
                          // active; a request row does the same for its examples.
                          const isActiveRow = routeInfo?.resourceId === docId && routeInfo?.routeId !== 'runner';
                          if (isActiveRow && models.requestGroup.isRequestGroupId(docId)) {
                            toggleRequestGroups([docId], item.workspace);
                          } else if (isActiveRow && item.kind === 'collectionChild' && item.hasChildren) {
                            toggleRequest(docId, !item.collapsed);
                          } else {
                            tabNavigate(
                              {
                                organization: organizationId,
                                project: item.project,
                                workspace: item.workspace,
                                item: item.doc,
                              },
                              { withTab: isPrimaryClickModifier(e), shouldNavigate: true, searchParams },
                            );
                          }
                        }
                      }}
                      className={`group rounded-xs outline-hidden select-none data-focus-visible:z-10 data-focus-visible:ring-2 data-focus-visible:ring-(--color-surprise) data-focus-visible:ring-inset ${isShortcutTarget ? 'z-10 ring-2 ring-(--color-surprise) ring-inset' : ''}`}
                      style={{
                        position: 'absolute',
                        top: 0,
                        left: 0,
                        width: '100%',
                        height: `${virtualItem.size}px`,
                        transform: `translateY(${virtualItem.start}px)`,
                      }}
                    >
                      {item.kind === 'project' && (
                        <ProjectNode
                          item={item}
                          onToggle={toggleProjectOrWorkspace}
                          storageRules={storageRules}
                          sortOrder={projectWorkspaceSortOrder[item.doc._id] || 'type-manual'}
                          onSortOrderChange={newSortOrder =>
                            setProjectWorkspaceSortOrder(prev => {
                              const newProjectWorkspaceSortOrder = { ...prev, [item.doc._id]: newSortOrder };
                              return newProjectWorkspaceSortOrder;
                            })
                          }
                          onCollapseAll={getCollapseAllHandler(item)}
                          onDelete={() => showDeleteModal(item)}
                        />
                      )}

                      {item.kind === 'workspace' && (
                        <WorkspaceNode
                          item={item}
                          onToggle={toggleProjectOrWorkspace}
                          sortOrder={collectionSortOrders[item.doc._id] || 'type-manual'}
                          onSortOrderChange={newSortOder => {
                            if (item.doc.scope === 'collection') {
                              setCollectionSortOrders(prev => {
                                const newCollectionSortOrders = { ...prev, [item.doc._id]: newSortOder };
                                return newCollectionSortOrders;
                              });
                            }
                          }}
                          highlighted={item.doc._id === onboardingEnvWorkspaceId}
                          nodeRef={item.doc._id === onboardingEnvWorkspaceId ? setEnvOnboardingNode : undefined}
                          onRename={() => showRenameModal(item)}
                          onCollapseAll={getCollapseAllHandler(item)}
                          onDelete={() => showDeleteModal(item)}
                        />
                      )}

                      {item.kind === 'pinnedHeader' && <PinnedHeaderNode depthOffset={treeDepthOffset} />}

                      {(item.kind === 'collectionChild' || item.kind === 'pinnedRequest') && (
                        <RequestNode
                          item={item}
                          onToggleFolder={toggleRequestGroups}
                          onToggleRequest={toggleRequest}
                          depthOffset={treeDepthOffset}
                          onRename={() => showRenameModal(item)}
                          onCollapseAll={getCollapseAllHandler(item)}
                          onDelete={() => showDeleteModal(item)}
                          apiSpec={collectionByWorkspaceIds.get(item.workspace._id)?.data.apiSpec}
                        />
                      )}

                      {item.kind === 'example' && <ExampleNode item={item} depthOffset={treeDepthOffset} />}

                      {item.kind === 'unsyncedWorkspace' && <UnsyncedWorkspaceNode item={item} />}

                      {item.kind === 'discoverableGitProject' && (
                        <DiscoverableGitProjectNode item={item} onClone={({ doc }) => onCloneSharedProject(doc)} />
                      )}

                      {item.kind === 'emptyProject' ||
                      item.kind === 'emptyCollection' ||
                      item.kind === 'emptyFolder' ? (
                        <EmptyNode item={item} storageRules={storageRules} depthOffset={treeDepthOffset} />
                      ) : null}
                    </GridListItem>
                  );
                }}
              </GridList>
            </div>
          </div>
          {shortcutTargetItem && (
            <SidebarShortcutActionsDropdown
              target={shortcutTargetItem}
              storageRules={storageRules}
              isOpen={isShortcutCreateOpen}
              onOpenChange={setIsShortcutCreateOpen}
              triggerRef={shortcutCreateTriggerRef}
              onWorkspaceCreated={(newWorkspaceId, newWorkspace) => {
                const projectId =
                  shortcutTargetItem.kind === 'workspace' ? shortcutTargetItem.project._id : shortcutTargetItem.doc._id;
                const targetWorkspaceId = shortcutTargetItem.kind === 'workspace' ? shortcutTargetItem.doc._id : null;
                // Reorder the new workspace to be after the focus workspace or project
                handleLocalWorkspaceReorder(projectId, projectId, newWorkspaceId, targetWorkspaceId, 'after');
                if (newWorkspace) {
                  navigate(
                    `${href('/organization/:organizationId/project/:projectId/workspace/:workspaceId', {
                      organizationId,
                      projectId,
                      workspaceId: newWorkspaceId,
                    })}/${models.workspace.scopeToActivity(newWorkspace.scope)}`,
                  );
                }
              }}
            />
          )}
        </>
      )}

      {/* Outside the branch above on purpose: this hosts the Konnect settings modal, and the
          intro branch's "Configure" button is what opens it. Nesting it in the else branch made
          that button set state nothing rendered, which is unrecoverable for an organization that
          has Konnect projects but no PAT. */}
      {isKonnectOrganization && <KonnectSyncResultPanel {...konnectSyncBar} />}

      {showKonnectOAuthNotice && (
        <KonnectOAuthOnboarding triggerElement={konnectSettingsNode} onDismiss={dismissKonnectOAuthNotice} />
      )}
      {onboardingEnvWorkspaceId && envOnboardingNode && (
        <KonnectEnvOnboarding triggerElement={envOnboardingNode} onDismiss={dismissEnvOnboarding} />
      )}
      {showSidebarFocusOnboarding && focusedWorkspaceHeaderNode && (
        <SidebarFocusOnboarding triggerElement={focusedWorkspaceHeaderNode} onDismiss={dismissSidebarFocusOnboarding} />
      )}
      {deleteModal}
    </div>
  );
};

export const ProjectNavigationSidebar = forwardRef<ProjectNavigationSidebarHandle, ProjectNavigationSidebarProps>(
  ProjectNavigationSidebarInner,
);
