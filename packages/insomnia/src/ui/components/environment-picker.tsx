import type { IconProp } from '@fortawesome/fontawesome-svg-core';
import { models } from 'insomnia-data';
import { Fragment, useEffect, useState } from 'react';
import {
  Button,
  Dialog,
  DialogTrigger,
  Heading,
  Input,
  ListBox,
  ListBoxItem,
  Popover,
  SearchField,
  Text,
} from 'react-aria-components';
import { useNavigate, useParams } from 'react-router';

import { useSetActiveEnvironmentFetcher } from '~/routes/organization.$organizationId.project.$projectId.workspace.$workspaceId.environment.set-active';
import { useEnvironmentSetActiveGlobalActionFetcher } from '~/routes/organization.$organizationId.project.$projectId.workspace.$workspaceId.environment.set-active-global';
import { NewWorkspaceModal } from '~/ui/components/modals/new-workspace-modal';
import { Tooltip } from '~/ui/components/tooltip';
import { useOrganizationStorageRule } from '~/ui/hooks/use-organization-storage-rule';

import { useWorkspaceLoaderData } from '../../routes/organization.$organizationId.project.$projectId.workspace.$workspaceId';
import uiEventBus from '../event-bus';
import { useOrganizationPermissions } from '../hooks/use-organization-features';
import { filterProjectEnvironmentItems, type ProjectEnvironmentItem } from './environment-picker-utils';
import { Icon } from './icon';

const triggerButtonClassName =
  'flex max-w-48 shrink-0 items-center gap-1.5 truncate rounded-xs px-2 py-1 text-sm text-(--color-font) ring-1 ring-transparent transition-all hover:bg-(--hl-xs) focus:ring-(--hl-md) focus:ring-inset aria-pressed:bg-(--hl-sm) data-open:bg-(--hl-sm)';

// Capped so a long environment name truncates with an ellipsis instead of stretching the popover off-screen.
const popoverClassName = 'z-10! flex max-h-[90vh] w-64 max-w-xs flex-col';
const headingClassName =
  'flex h-(--line-height-sm) shrink-0 items-center justify-between gap-2 px-3 py-1 text-sm font-bold text-(--hl)';
const listBoxClassName =
  'flex max-h-fit min-w-0 flex-1 flex-col overflow-y-auto p-2 text-sm select-none empty:p-0 focus:outline-hidden';
const listBoxItemClassName =
  'group flex h-(--line-height-xs) w-full min-w-0 flex-none items-center gap-2 rounded-sm bg-transparent pr-1 text-(--color-font) transition-colors hover:bg-(--hl-sm) focus:bg-(--hl-xs) focus:outline-hidden disabled:cursor-not-allowed';
// Sub-environments indent by exactly one icon's width so they line up under the parent row's name, not a stray gap.
const itemIndentClassName = (isBase: boolean) => (isBase ? 'pl-(--padding-sm)' : 'pl-[calc(var(--padding-sm)+1rem)]');

const InheritanceTooltip = () => (
  <Tooltip
    position="top"
    message="Environment values inherit downward. When the same variable is set in more than one scope, folder wins over collection, and collection wins over project."
  >
    <Icon icon="circle-info" className="shrink-0 text-(--hl)" />
  </Tooltip>
);

// The trigger caps its width, so the label container must be allowed to shrink (min-w-0) for the
// ellipsis to render. The tooltip carries the full name above the picker's scope hint.
const EnvironmentLabel = ({ name, description }: { name: string; description: string }) => (
  <Tooltip
    className="min-w-0 overflow-hidden"
    position="top"
    message={
      <span className="flex flex-col gap-1 text-left">
        <span className="font-bold">{name}</span>
        <span className="text-xs text-(--hl)">{description}</span>
      </span>
    }
  >
    <span className="block truncate">{name}</span>
  </Tooltip>
);

export const EnvironmentPicker = ({
  isOpen,
  onOpenChange,
  isProjectPickerOpen,
  onProjectPickerOpenChange,
  onOpenEnvironmentSettingsModal,
}: {
  isOpen: boolean;
  onOpenChange: (isOpen: boolean) => void;
  isProjectPickerOpen: boolean;
  onProjectPickerOpenChange: (isOpen: boolean) => void;
  onOpenEnvironmentSettingsModal: () => void;
}) => {
  const {
    activeProject,
    activeWorkspaceMeta,
    activeEnvironment,
    activeGlobalEnvironment,
    subEnvironments,
    baseEnvironment,
    globalBaseEnvironments,
    globalSubEnvironments,
  } = useWorkspaceLoaderData()!;

  const { organizationId, projectId, workspaceId } = useParams() as {
    organizationId: string;
    projectId: string;
    workspaceId: string;
    requestId?: string;
    requestGroupId?: string;
  };

  const { features } = useOrganizationPermissions();
  const storageRules = useOrganizationStorageRule(organizationId);
  const isUsingInsomniaCloudSync = Boolean(
    models.project.isRemoteProject(activeProject) && !activeWorkspaceMeta?.gitRepositoryId,
  );
  const isUsingGitSync = Boolean(features.gitSync.enabled && activeWorkspaceMeta?.gitRepositoryId);
  const isScratchpadProject = models.project.isScratchpadProject(activeProject);

  const setActiveEnvironmentFetcher = useSetActiveEnvironmentFetcher();
  const setActiveGlobalEnvironmentFetcher = useEnvironmentSetActiveGlobalActionFetcher();

  const collectionEnvironmentList = [baseEnvironment, ...subEnvironments].map(({ type, ...environment }) => ({
    ...environment,
    id: environment._id,
    isBase: environment._id === baseEnvironment._id,
  }));

  const selectedGlobalBaseEnvironmentId = activeGlobalEnvironment?.parentId?.startsWith('wrk')
    ? activeGlobalEnvironment._id
    : activeGlobalEnvironment?.parentId;
  const selectedGlobalBaseEnvironment = globalBaseEnvironments.find(e => e._id === selectedGlobalBaseEnvironmentId);

  const activeGlobalBaseEnvironment = selectedGlobalBaseEnvironment;
  const activeBaseEnvironment = baseEnvironment;
  const activeSubEnvironment = subEnvironments.find(e => e._id === activeEnvironment._id);
  const activeCollectionEnvironmentName = activeSubEnvironment ? activeSubEnvironment.name : activeBaseEnvironment.name;
  const projectEnvironmentName =
    activeGlobalEnvironment && activeGlobalBaseEnvironment
      ? activeGlobalEnvironment.name
      : 'No Project Environment';

  const navigate = useNavigate();

  const [isNewProjectEnvironmentModalOpen, setIsNewProjectEnvironmentModalOpen] = useState(false);
  const [projectEnvironmentFilter, setProjectEnvironmentFilter] = useState('');

  // Start from the full list every time the dropdown is reopened.
  useEffect(() => {
    if (!isProjectPickerOpen) {
      setProjectEnvironmentFilter('');
    }
  }, [isProjectPickerOpen]);

  const getEnvironmentIcon = (isPrivate?: boolean): IconProp =>
    isPrivate
      ? 'lock'
      : isUsingGitSync
        ? ['fab', 'git-alt']
        : isUsingInsomniaCloudSync
          ? 'globe-americas'
          : 'file-arrow-down';

  // Flattened list of every project environment file plus its sub-environments, so picking
  // one is a single action instead of choosing a file first and then a sub-environment.
  const projectEnvironmentItems: ProjectEnvironmentItem[] = [
    { id: '', name: 'No Project Environment', icon: 'cancel', isBase: true },
    ...globalBaseEnvironments.flatMap(baseEnv => [
      {
        id: baseEnv._id,
        name: baseEnv.workspaceName || baseEnv.name,
        icon: getEnvironmentIcon(baseEnv.isPrivate),
        color: baseEnv.color,
        isBase: true,
        workspaceId: baseEnv.parentId,
      },
      ...globalSubEnvironments
        .filter(subEnv => subEnv.parentId === baseEnv._id)
        .map(subEnv => ({
          id: subEnv._id,
          name: subEnv.name,
          icon: getEnvironmentIcon(subEnv.isPrivate),
          color: subEnv.color,
          isBase: false,
          parentId: baseEnv._id,
        })),
    ]),
  ];

  const filteredProjectEnvironmentItems = filterProjectEnvironmentItems(
    projectEnvironmentItems,
    projectEnvironmentFilter,
  );

  return (
    <div className="flex items-center gap-1">
      {!isScratchpadProject && (
        <DialogTrigger isOpen={isProjectPickerOpen} onOpenChange={onProjectPickerOpenChange}>
          <Button aria-label="Select a Project Environment" className={triggerButtonClassName}>
            <Icon
              icon={
                activeGlobalEnvironment
                  ? activeGlobalEnvironment.isPrivate
                    ? 'lock'
                    : getEnvironmentIcon(false)
                  : 'cancel'
              }
              style={{ color: activeGlobalEnvironment?.color || '' }}
              className="w-4 shrink-0"
            />
            <EnvironmentLabel
              name={projectEnvironmentName}
              description="Project environment — shared by every collection in this project."
            />
            <Icon icon="caret-down" className="w-2.5 shrink-0 text-(--hl)" />
          </Button>
          <Popover className={popoverClassName} placement="bottom start" offset={8}>
            <Dialog className="flex h-full max-h-200 w-full flex-col overflow-hidden rounded-md border border-solid border-(--hl-sm) bg-(--color-bg) text-sm shadow-lg select-none focus:outline-hidden">
              <Heading className={headingClassName}>
                <Tooltip
                  position="top"
                  message="Shared by every collection in this project. Hover a row to edit its file."
                >
                  <span>Project Environments</span>
                </Tooltip>
                <div className="flex shrink-0 items-center gap-2">
                  <Tooltip position="top" message="Create a new project environment">
                    <Button
                      aria-label="Add Project Environment"
                      onPress={() => setIsNewProjectEnvironmentModalOpen(true)}
                      className="flex aspect-square h-6 shrink-0 items-center justify-center rounded-xs text-sm text-(--color-font) ring-1 ring-transparent transition-all hover:bg-(--hl-xs) focus:ring-(--hl-md) focus:ring-inset aria-pressed:bg-(--hl-sm)"
                    >
                      <Icon icon="plus" />
                    </Button>
                  </Tooltip>
                  <InheritanceTooltip />
                </div>
              </Heading>
              <div className="shrink-0 px-2 pt-1">
                <SearchField
                  aria-label="Filter project environments"
                  className="group relative"
                  value={projectEnvironmentFilter}
                  onChange={setProjectEnvironmentFilter}
                >
                  <Input
                    placeholder="Filter"
                    autoComplete="off"
                    className="w-full rounded-xs border border-solid border-(--hl-sm) bg-(--color-bg) py-1 pr-7 pl-2 text-(--color-font) transition-colors placeholder:italic focus:ring-1 focus:ring-(--hl-md) focus:outline-hidden"
                  />
                  <div className="absolute top-0 right-0 flex h-full items-center px-2">
                    <Button
                      aria-label="Clear filter"
                      className="flex aspect-square w-5 items-center justify-center rounded-xs text-sm text-(--color-font) ring-1 ring-transparent transition-all group-data-empty:hidden hover:bg-(--hl-xs) focus:ring-(--hl-md) focus:ring-inset aria-pressed:bg-(--hl-sm)"
                    >
                      <Icon icon="close" />
                    </Button>
                  </div>
                </SearchField>
              </div>
              <ListBox
                aria-label="Select a Project Environment"
                selectionMode="single"
                disallowEmptySelection
                items={filteredProjectEnvironmentItems}
                renderEmptyState={() => (
                  <div className="px-(--padding-sm) py-1 text-(--hl-md) italic">No matching environments</div>
                )}
                selectedKeys={[activeGlobalEnvironment?._id || activeGlobalBaseEnvironment?._id || '']}
                onSelectionChange={keys => {
                  if (keys === 'all' || !keys) {
                    return;
                  }
                  const [environmentId] = keys.values();

                  setActiveGlobalEnvironmentFetcher.submit({
                    organizationId,
                    projectId,
                    workspaceId,
                    environmentId: environmentId.toString(),
                  });
                }}
                className={listBoxClassName}
              >
                {item => (
                  <ListBoxItem
                    textValue={item.name}
                    className={`${listBoxItemClassName} ${itemIndentClassName(item.isBase)}`}
                  >
                    {({ isSelected }) => (
                      <Fragment>
                        <Icon
                          icon={item.icon}
                          className="w-5 shrink-0 text-xs"
                          style={{
                            color: item.color ?? 'var(--color-font)',
                          }}
                        />
                        <Text slot="label" className="min-w-0 flex-1 truncate">
                          {item.name}
                        </Text>
                        {isSelected && (
                          <Icon icon="check" className="shrink-0 justify-self-end px-2 text-(--color-success)" />
                        )}
                        {item.workspaceId && (
                          <Button
                            aria-label={`Edit ${item.name}`}
                            onPress={() =>
                              navigate(
                                `/organization/${organizationId}/project/${projectId}/workspace/${item.workspaceId}/environment`,
                              )
                            }
                            className="hide aspect-square h-5 shrink-0 items-center justify-center rounded-xs text-xs text-(--color-font) opacity-0 ring-1 ring-transparent transition-all group-hover:flex group-hover:opacity-100 group-focus:flex group-focus:opacity-100 hover:bg-(--hl-xs) focus:opacity-100 focus:ring-(--hl-md) focus:ring-inset"
                          >
                            <Icon icon="edit" />
                          </Button>
                        )}
                      </Fragment>
                    )}
                  </ListBoxItem>
                )}
              </ListBox>
            </Dialog>
          </Popover>
        </DialogTrigger>
      )}
      <DialogTrigger isOpen={isOpen} onOpenChange={onOpenChange}>
        <Button aria-label="Select an API Collection Environment" className={triggerButtonClassName}>
          <Icon
            icon={activeEnvironment.isPrivate ? 'lock' : 'code'}
            style={{ color: activeEnvironment.color || '' }}
            className="w-4 shrink-0"
          />
          <EnvironmentLabel
            name={activeCollectionEnvironmentName}
            description="Collection environment — used only by this API collection."
          />
          <Icon icon="caret-down" className="w-2.5 shrink-0 text-(--hl)" />
        </Button>
        <Popover className={popoverClassName} placement="bottom start" offset={8}>
          <Dialog className="flex h-full max-h-200 w-full flex-col overflow-hidden rounded-md border border-solid border-(--hl-sm) bg-(--color-bg) text-sm shadow-lg select-none focus:outline-hidden">
            <Heading className={headingClassName}>
              <Tooltip
                position="top"
                message="Used only by this API collection. Click the edit icon to manage its environments."
              >
                <span>Collection Environment</span>
              </Tooltip>
              <div className="flex shrink-0 items-center gap-2">
                <Button
                  onPress={onOpenEnvironmentSettingsModal}
                  aria-label="Manage API collection environments"
                  className="flex aspect-square h-6 shrink-0 items-center justify-center rounded-xs text-sm text-(--color-font) ring-1 ring-transparent outline-hidden transition-all hover:bg-(--hl-xs) focus:ring-(--hl-md) focus:ring-inset aria-pressed:bg-(--hl-sm)"
                >
                  <Icon icon="edit" />
                </Button>
                <InheritanceTooltip />
              </div>
            </Heading>
            <ListBox
              aria-label="Select an API Collection Environment"
              selectionMode="single"
              items={collectionEnvironmentList}
              selectedKeys={[activeEnvironment._id || baseEnvironment._id || '']}
              disallowEmptySelection
              onSelectionChange={keys => {
                if (keys === 'all' || !keys) {
                  return;
                }
                const [environmentId] = keys.values();
                setActiveEnvironmentFetcher.submit({
                  organizationId,
                  projectId,
                  workspaceId,
                  environmentId: environmentId.toString(),
                });
                uiEventBus.emit('CHANGE_ACTIVE_ENV', workspaceId);
              }}
              className={listBoxClassName}
            >
              {item => (
                <ListBoxItem
                  textValue={item.name}
                  className={`${listBoxItemClassName} ${itemIndentClassName(item.isBase)}`}
                >
                  {({ isSelected }) => (
                    <Fragment>
                      <Icon
                        icon={
                          item.isPrivate
                            ? 'lock'
                            : isUsingGitSync
                              ? ['fab', 'git-alt']
                              : isUsingInsomniaCloudSync
                                ? 'globe-americas'
                                : 'file-arrow-down'
                        }
                        className="w-5 shrink-0 text-xs"
                        style={{
                          color: item.color ?? 'var(--color-font)',
                        }}
                      />
                      <Text slot="label" className="min-w-0 flex-1 truncate">
                        {item.name}
                      </Text>
                      {isSelected && (
                        <Icon icon="check" className="shrink-0 justify-self-end px-2 text-(--color-success)" />
                      )}
                    </Fragment>
                  )}
                </ListBoxItem>
              )}
            </ListBox>
          </Dialog>
        </Popover>
      </DialogTrigger>
      {!isScratchpadProject && isNewProjectEnvironmentModalOpen && (
        <NewWorkspaceModal
          isOpen
          project={activeProject}
          storageRules={storageRules}
          scope="environment"
          source="environment-picker"
          redirectAfterCreate={false}
          onOpenChange={setIsNewProjectEnvironmentModalOpen}
        />
      )}
    </div>
  );
};
