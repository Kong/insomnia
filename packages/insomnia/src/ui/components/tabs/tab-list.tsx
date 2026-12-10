import type { BaseModel, MockRoute, Request } from 'insomnia-data';
import { models, services } from 'insomnia-data';
import React, { useCallback, useEffect, useState } from 'react';
import {
  Button,
  DropIndicator,
  GridList,
  Menu,
  MenuItem,
  MenuTrigger,
  Popover,
  type Selection,
  useDragAndDrop,
} from 'react-aria-components';
import { useParams } from 'react-router';

import { useRequestNewActionFetcher } from '~/routes/organization.$organizationId.project.$projectId.workspace.$workspaceId.debug.request.new';
import { useGitFileIssues } from '~/ui/hooks/use-git-file-issues';
import { useInsomniaTab } from '~/ui/hooks/use-insomnia-tab';
import { resolveResourceLocation } from '~/ui/utils/resource-location';

import { type ChangeBufferEvent, type ChangeType, database } from '../../../common/database';
import { debounce } from '../../../common/misc';
import { type BaseTab, useInsomniaTabContext } from '../../context/app/insomnia-tab-context';
import { type Size, useResizeObserver } from '../../hooks/use-resize-observer';
import { Icon } from '../icon';
import { useDocBodyKeyboardShortcuts } from '../keydown-binder';
import { AddRequestToCollectionModal } from '../modals/add-request-to-collection-modal';
import { formatMethodName, getRequestMethodShortHand } from '../tags/method-tag';
import { getRequestDeleteFallbackUrl, isRequestLikeDocType } from './request-delete-fallback';
import { InsomniaTab, TAB_CONTEXT_MENU_COMMAND } from './tab';
import { buildTabLocationUpdates } from './tab-location';

const { isRequestGroup } = models.requestGroup;

export const OrganizationTabList = ({ showActiveStatus = true, currentPage = '' }) => {
  const [showAddRequestModal, setShowAddRequestModal] = useState(false);
  const [isOverFlow, setIsOverFlow] = useState(false);
  const [leftScrollDisable, setLeftScrollDisable] = useState(false);
  const [rightScrollDisable, setRightScrollDisable] = useState(false);

  const newRequestFetcher = useRequestNewActionFetcher();
  const { organizationId, projectId } = useParams();
  const gitFileIssues = useGitFileIssues();

  useInsomniaTab({ organizationId: organizationId || '' });

  const {
    changeActiveTab,
    closeTabById,
    closeAllTabsUnderWorkspace,
    closeAllTabsUnderProject,
    batchCloseTabs,
    updateTabById,
    updateProjectName,
    updateWorkspaceName,
    closeAllTabs,
    closeOtherTabs,
    moveAfter,
    moveBefore,
    batchUpdateTabs,
    currentOrgTabs,
    goToNextTab,
    goToPreviousTab,
    reopenClosedTab,
  } = useInsomniaTabContext();

  const { tabList, activeTabId } = currentOrgTabs;
  const issuesByWorkspaceId = gitFileIssues.issuesByWorkspaceId;

  // Register keyboard shortcuts for tab navigation
  useDocBodyKeyboardShortcuts({
    tab_nextTab: event => {
      event.preventDefault();
      goToNextTab?.();
    },
    tab_previousTab: event => {
      event.preventDefault();
      goToPreviousTab?.();
    },
    tab_reopenClosedTab: event => {
      event.preventDefault();
      reopenClosedTab?.();
    },
  });

  const handleSelectionChange = (keys: Selection) => {
    if (keys !== 'all') {
      const key = [...keys.values()]?.[0] as string;
      changeActiveTab(key, { navigate: true });
    }
  };

  const needHandleChange = (changeType: ChangeType, docType: string) => {
    // only handle update and delete
    if (changeType !== 'update' && changeType !== 'remove') {
      return false;
    }
    // only handle the following types
    const list = [
      models.request.type,
      models.grpcRequest.type,
      models.webSocketRequest.type,
      models.requestGroup.type,
      models.unitTestSuite.type,
      models.workspace.type,
      models.environment.type,
      models.mockRoute.type,
      models.example.type,
      models.project.type,
      models.socketIORequest.type,
    ];
    return list.includes(docType);
  };

  // Kept in sync with `tabList` via the effect below so `handleDelete` can read
  // the current tab list without depending on it directly. `tabList` changes on
  // every tab open/close/activate, and `handleDelete` is itself a dependency of
  // the `db.changes` subscription effect further down — if `handleDelete`'s
  // identity changed with `tabList`, that effect would unsubscribe/resubscribe
  // on every tab change instead of only when the database service handlers change.
  const tabListRef = React.useRef(tabList);
  useEffect(() => {
    tabListRef.current = tabList;
  }, [tabList]);

  const handleDelete = useCallback(
    (doc: BaseModel) => {
      const { _id: docId, type: docType, parentId } = doc;
      if (docType === models.project.type) {
        // delete all tabs of this project
        closeAllTabsUnderProject?.(docId, { removeFromClosedTabs: true });
      } else if (docType === models.workspace.type) {
        // delete all tabs of this workspace
        closeAllTabsUnderWorkspace?.(docId, { removeFromClosedTabs: true });
      } else if (docType === models.requestGroup.type) {
        // when delete a folder, we need also delete the corresponding folder runner tab(if exists)
        batchCloseTabs?.([docId, `runner_${docId}`], { removeFromClosedTabs: true });
      } else if (isRequestLikeDocType(docType)) {
        const closingTab = tabListRef.current.find(tab => tab.id === docId);
        const fallbackUrl = getRequestDeleteFallbackUrl({ parentId, closingTab, organizationId, projectId });
        closeTabById(docId, { removeFromClosedTabs: true, fallbackUrl });
      } else {
        // delete tab by id
        closeTabById(docId, { removeFromClosedTabs: true });
      }
    },
    [batchCloseTabs, closeAllTabsUnderProject, closeAllTabsUnderWorkspace, closeTabById, organizationId, projectId],
  );

  // Open tabs that move along with `doc` when its parent changes: every tab of a moved collection,
  // or the tab of a moved request, or the tabs (incl. folder runners) of a moved folder's subtree.
  const getMovedTabs = useCallback(async (doc: BaseModel): Promise<BaseTab[]> => {
    const tabs = tabListRef.current;
    if (!tabs.length) {
      return [];
    }
    if (models.workspace.isWorkspace(doc)) {
      return tabs.filter(tab => tab.workspaceId === doc._id);
    }
    if (isRequestLikeDocType(doc.type)) {
      // The example tabs carry the parent request's location, so they move with it.
      return tabs.filter(
        tab => tab.id === doc._id || (tab.type === 'example' && tab.url.includes(`/request/${doc._id}/example/`)),
      );
    }
    if (isRequestGroup(doc)) {
      const descendants = await database.getWithDescendants(doc, [
        models.request.type,
        models.grpcRequest.type,
        models.webSocketRequest.type,
        models.socketIORequest.type,
        models.requestGroup.type,
        models.example.type,
      ]);
      const ids = new Set(
        [doc, ...descendants].flatMap(entity =>
          isRequestGroup(entity) ? [entity._id, `runner_${entity._id}`] : [entity._id],
        ),
      );
      return tabs.filter(tab => ids.has(tab.id));
    }
    return [];
  }, []);

  const handleUpdate = useCallback(
    async (doc: BaseModel, patches: Partial<BaseModel>[] = []) => {
      const patchObj: Record<string, any> = {};
      patches.forEach(patch => {
        Object.assign(patchObj, patch);
      });
      // Close open example tabs when their parent request can no longer host examples.
      if (models.request.isRequest(doc) && !models.example.canHostExamples(doc)) {
        const closingTabs = tabListRef.current.filter(
          tab => tab.type === 'example' && tab.url.includes(`/request/${doc._id}/example/`),
        );
        if (closingTabs.length > 0) {
          batchCloseTabs?.(
            closingTabs.map(tab => tab.id),
            { removeFromClosedTabs: true },
          );
        }
      }
      // only need to handle name, method, parentId change
      if (!patchObj.name && !patchObj.method && !patchObj.parentId) {
        return;
      }
      if (patchObj.name) {
        if (doc.type === models.project.type) {
          // update project name(for tooltip)
          updateProjectName?.(doc._id, doc.name);
        } else if (doc.type === models.workspace.type) {
          // update workspace name(for tooltip) & update name for workspace tab
          updateWorkspaceName?.(doc._id, doc.name);
        } else {
          updateTabById?.(doc._id, {
            name: doc.name,
          });
        }
      }

      if (patchObj.method) {
        if (
          doc.type === models.request.type ||
          doc.type === models.grpcRequest.type ||
          doc.type === models.webSocketRequest.type
        ) {
          const tag = getRequestMethodShortHand(doc as Request);
          const method = (doc as Request).method;
          updateTabById?.(doc._id, {
            method,
            tag,
          });
        } else if (doc.type === models.mockRoute.type) {
          const method = (doc as MockRoute).method;
          const tag = formatMethodName(method);
          updateTabById?.(doc._id, {
            method,
            tag,
          });
        }
      }

      // A collection moved to another project, or a request/folder moved to another collection, either
      // by sidebar drag-and-drop (which also patches metaSortKey, and may drop into a folder) or by the
      // settings modal. Re-point the affected tabs at the resource's real location. Reorders within the
      // same parent patch parentId too, but resolve to the tabs' current location and produce no updates.
      if (patchObj.parentId) {
        const movedTabs = await getMovedTabs(doc);
        if (!movedTabs.length) {
          return;
        }
        const location = await resolveResourceLocation(doc);
        if (!location) {
          return;
        }
        const [project, workspace] = await Promise.all([
          services.project.getById(location.projectId),
          services.workspace.getById(location.workspaceId),
        ]);
        if (!project || !workspace) {
          return;
        }
        const updates = buildTabLocationUpdates(movedTabs, {
          ...location,
          projectName: project.name,
          workspaceName: workspace.name,
        });
        if (updates.length) {
          batchUpdateTabs?.(updates);
        }
      }
    },
    [batchCloseTabs, updateProjectName, updateTabById, updateWorkspaceName, batchUpdateTabs, getMovedTabs],
  );

  useEffect(() => {
    // sync tabList with database
    const unsubscribe = window.main.on('db.changes', async (_, changes: ChangeBufferEvent[]) => {
      for (const change of changes) {
        const [changeType, doc, patches] = change;

        if (needHandleChange(changeType, doc.type)) {
          if (changeType === 'remove') {
            handleDelete(doc);
          } else if (changeType === 'update') {
            handleUpdate(doc, patches);
          }
        }
      }
    });

    return () => {
      unsubscribe();
    };
  }, [handleDelete, handleUpdate]);

  const addRequest = () => {
    const currentTab = tabList.find(tab => tab.id === activeTabId);
    if (currentTab) {
      const { organizationId, projectId, workspaceId } = currentTab;
      newRequestFetcher.submit({
        organizationId,
        projectId,
        workspaceId,
        requestType: 'HTTP',
        parentId: workspaceId,
        metrics: {
          source: 'tab-list',
        },
      });
    }
  };

  const addRequestToCollection = () => {
    setShowAddRequestModal(true);
  };

  const tabListInnerRef = React.useRef<HTMLDivElement>(null);
  const tabListWrapperRef = React.useRef<HTMLDivElement>(null);

  const onResize = () => {
    const innerWidth = tabListInnerRef.current?.clientWidth;
    const wrapperWidth = tabListWrapperRef.current?.clientWidth;
    if (innerWidth && wrapperWidth && innerWidth > wrapperWidth) {
      setIsOverFlow(true);
    } else {
      setIsOverFlow(false);
    }
  };

  const debouncedOnResize = debounce<(size: Size) => void>(onResize, 500);

  useResizeObserver(tabListWrapperRef, debouncedOnResize);

  const scrollLeft = () => {
    if (!tabListWrapperRef.current) {
      return;
    }
    tabListWrapperRef.current.style.scrollBehavior = 'smooth';
    tabListWrapperRef.current.scrollLeft -= 150;
    tabListWrapperRef.current.style.scrollBehavior = 'auto';
  };

  const scrollRight = () => {
    if (!tabListWrapperRef.current) {
      return;
    }
    tabListWrapperRef.current.style.scrollBehavior = 'smooth';
    tabListWrapperRef.current.scrollLeft += 150;
    tabListWrapperRef.current.style.scrollBehavior = 'auto';
  };

  useEffect(() => {
    const unsubscribe = window.main.on('contextMenuCommand', (_, { key, label, extra }) => {
      if (key !== 'insomniaTab') {
        return;
      }
      switch (label) {
        case TAB_CONTEXT_MENU_COMMAND.CLOSE_ALL: {
          closeAllTabs?.();
          break;
        }
        case TAB_CONTEXT_MENU_COMMAND.CLOSE_OTHERS: {
          closeOtherTabs?.(extra?.currentTabId);
          break;
        }
        default: {
          break;
        }
      }
    });

    return () => {
      unsubscribe();
    };
  }, [closeAllTabs, closeOtherTabs]);

  const calculateScrollButtonStatus = (target: HTMLDivElement) => {
    const { scrollLeft, scrollWidth, clientWidth } = target;
    if (scrollLeft === 0) {
      setLeftScrollDisable(true);
    } else {
      setLeftScrollDisable(false);
    }

    if (scrollLeft + clientWidth >= scrollWidth - 1) {
      setRightScrollDisable(true);
    } else {
      setRightScrollDisable(false);
    }
  };

  const handleScroll = (e: React.UIEvent) => {
    calculateScrollButtonStatus(e.target as HTMLDivElement);
  };

  useEffect(() => {
    if (isOverFlow && tabListWrapperRef?.current) {
      calculateScrollButtonStatus(tabListWrapperRef?.current);
    }
  }, [isOverFlow]);

  const { dragAndDropHooks } = useDragAndDrop({
    getItems: keys => [...keys].map(key => ({ 'text/plain': key.toString() })),
    onReorder: e => {
      const moveKey = Array.from(e.keys)[0].toString();
      if (e.target.dropPosition === 'before') {
        moveBefore?.(e.target.key.toString(), moveKey);
      } else if (e.target.dropPosition === 'after') {
        moveAfter?.(e.target.key.toString(), moveKey);
      }
    },
    renderDropIndicator(target) {
      return (
        <DropIndicator target={target} className="border-none! outline-1 outline-(--color-surprise) outline-solid" />
      );
    },
  });

  if (!tabList.length) return null;

  return (
    <div className="box-content flex h-(--line-height-sm) bg-(--color-bg)">
      <Button
        onPress={scrollLeft}
        isDisabled={leftScrollDisable}
        className={`${leftScrollDisable && 'cursor-not-allowed'} border-b border-solid border-(--hl-sm)`}
      >
        <Icon icon="chevron-left" className={`w-[30px] ${isOverFlow ? 'block' : 'hidden'}`} />
      </Button>
      <div
        className="hide-scrollbars max-w-[calc(100%-40px)] overflow-x-scroll"
        ref={tabListWrapperRef}
        onScroll={handleScroll}
      >
        <GridList
          aria-label="Insomnia Tabs"
          onSelectionChange={handleSelectionChange}
          selectedKeys={showActiveStatus && activeTabId ? [activeTabId] : []}
          disallowEmptySelection
          selectionMode="single"
          selectionBehavior="replace"
          className="flex h-(--line-height-sm) w-fit"
          dragAndDropHooks={dragAndDropHooks}
          items={tabList}
          dependencies={[issuesByWorkspaceId]}
          ref={tabListInnerRef}
        >
          {item => <InsomniaTab tab={item} fileIssue={issuesByWorkspaceId[item.workspaceId]} />}
        </GridList>
      </div>
      <Button
        onPress={scrollRight}
        isDisabled={rightScrollDisable}
        className={`${rightScrollDisable && 'cursor-not-allowed'} border-b border-solid border-(--hl-sm)`}
      >
        <Icon icon="chevron-right" className={`w-[30px] ${isOverFlow ? 'block' : 'hidden'}`} />
      </Button>
      <div className="flex shrink-0 grow items-center justify-start border-b border-solid border-(--hl-sm)">
        <MenuTrigger>
          <Button
            aria-label="Tab Plus"
            className="mx-[10px] h-[20px] w-[20px] text-center hover:bg-(--hl-xs) data-pressed:bg-(--hl-sm)"
          >
            <Icon icon="plus" className="cursor-pointer" />
          </Button>
          <Popover>
            <Menu className="max-h-[85vh] max-w-lg overflow-y-auto rounded-md border border-solid border-(--hl-sm) bg-(--color-bg) py-2 text-sm shadow-lg select-none focus:outline-hidden">
              {currentPage === 'debug' && (
                <MenuItem
                  className="flex h-(--line-height-xs) w-full items-center gap-2 bg-transparent px-(--padding-md) whitespace-nowrap text-(--color-font) transition-colors hover:bg-(--hl-sm) focus:bg-(--hl-xs) focus:outline-hidden disabled:cursor-not-allowed aria-disabled:cursor-not-allowed aria-disabled:opacity-30 aria-selected:font-bold"
                  onAction={addRequest}
                >
                  Add request to current collection
                </MenuItem>
              )}
              <MenuItem
                className="flex h-(--line-height-xs) w-full items-center gap-2 bg-transparent px-(--padding-md) whitespace-nowrap text-(--color-font) transition-colors hover:bg-(--hl-sm) focus:bg-(--hl-xs) focus:outline-hidden disabled:cursor-not-allowed aria-disabled:cursor-not-allowed aria-disabled:opacity-30 aria-selected:font-bold"
                onAction={addRequestToCollection}
              >
                Add request to other collection
              </MenuItem>
            </Menu>
          </Popover>
        </MenuTrigger>
      </div>
      {showAddRequestModal && <AddRequestToCollectionModal onHide={() => setShowAddRequestModal(false)} />}
    </div>
  );
};
