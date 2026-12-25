import type { StorageRules } from 'insomnia-api';
import { models } from 'insomnia-data';
import { useState } from 'react';
import { Button, Tooltip, TooltipTrigger } from 'react-aria-components';

import { ProjectDropdown, type WorkspaceSortOrder } from '~/ui/components/dropdowns/sidebar-project-dropdown';
import { useInsomniaEventStreamContext } from '~/ui/context/app/insomnia-event-stream-context';
import { useServerQuery } from '~/ui/hooks/use-query';
import { useRootLoaderData } from '~/ui/hooks/use-root-loader-data';
import { git } from '~/ui/ipc';

import { AvatarGroup } from '../../avatar';
import { Icon } from '../../icon';
import { KonnectProjectIcon } from './konnect-project-icon/konnect-project-icon';
import { ACTIVE_BORDER_CLASS, ICON_CLASS, ROW_CLASS, TOGGLE_BTN_CLASS } from './styles';
import { type ProjectFlatItem } from './types';
import { UncommittedChangesIndicator } from './uncommitted-changes-indicator';
interface ProjectNodeProps {
  item: ProjectFlatItem;
  storageRules: StorageRules;
  onToggle: (projectId: string) => void;
  sortOrder: WorkspaceSortOrder;
  onSortOrderChange: (newSortOrder: WorkspaceSortOrder) => void;
  // Collapse the project's collections; omitted when none are expanded
  onCollapseAll?: () => void;
  onDelete: () => void;
}

export const ProjectNode = ({
  item,
  storageRules,
  onToggle,
  sortOrder,
  onSortOrderChange,
  onCollapseAll,
  onDelete,
}: ProjectNodeProps) => {
  const { doc, collapsed, organizationId, showSyncStatus = false } = item;
  const { userSession } = useRootLoaderData()!;
  const { presence } = useInsomniaEventStreamContext();
  const { name: projectName, _id: projectId } = doc;
  const [isContextMenuOpen, setIsContextMenuOpen] = useState(false);

  const hasUncommittedOrUnpushedChanges =
    showSyncStatus || doc.gitRepository?.hasUncommittedChanges || doc.gitRepository?.hasUnpushedChanges;

  const gitUri = models.project.isGitProject(doc) ? doc.gitRepository?.uri : undefined;
  const { data: policyResult } = useServerQuery({
    queryKey: ['git-repo-policy', organizationId, gitUri],
    queryFn: () => git.checkGitRepoPolicy({ organizationId, uri: gitUri! }),
    enabled: Boolean(gitUri),
    staleTime: 5 * 60 * 1000,
    retry: false,
  });
  const policyErrors = policyResult?.errors;

  const projectPresence = presence
    .filter(p => p.project === doc.remoteId)
    .filter(p => p.acct !== userSession.accountId)
    .map(user => {
      return {
        key: user.acct,
        alt: user.firstName || user.lastName ? `${user.firstName} ${user.lastName}` : user.acct,
        src: user.avatar,
      };
    });

  return (
    <div
      onContextMenu={e => {
        e.preventDefault();
        setIsContextMenuOpen(true);
      }}
      className={ROW_CLASS}
      style={{ paddingLeft: '1em' }}
      data-testid={`project-node-${projectName}`}
    >
      <span className={ACTIVE_BORDER_CLASS} />
      <Button slot="drag" className="hidden" />
      <Button
        aria-label={`${collapsed ? 'Expand' : 'Collapse'} ${projectName}`}
        onPress={() => onToggle(projectId)}
        className={TOGGLE_BTN_CLASS}
      >
        <Icon icon={collapsed ? 'chevron-right' : 'chevron-down'} className={ICON_CLASS} />
      </Button>
      <div className="flex min-w-0 flex-1 items-center gap-2 overflow-hidden rounded-xs px-2 py-1 text-left transition-colors">
        {doc.konnectControlPlaneId ? (
          <KonnectProjectIcon konnectDeploymentType={doc.konnectDeploymentType} />
        ) : (
          <Icon
            icon={
              models.project.isRemoteProject(doc)
                ? 'globe-americas'
                : models.project.isGitProject(doc)
                  ? ['fab', 'git-alt']
                  : 'laptop'
            }
          />
        )}
        <span className="min-w-0 flex-1 truncate text-base text-[rgb(var(--color-font-rgb),0.8)]">{projectName}</span>
        {policyErrors && (
          <TooltipTrigger>
            <Button aria-label="Repository policy warning" className="flex items-center text-(--color-warning)">
              <Icon icon="exclamation-triangle" />
            </Button>
            <Tooltip
              offset={8}
              className="max-w-xs rounded-md border border-solid border-(--hl-sm) bg-(--color-bg) px-2 py-1 text-base text-(--color-font) shadow-lg select-none focus:outline-hidden"
            >
              {policyErrors.join(' ')}
            </Tooltip>
          </TooltipTrigger>
        )}
      </div>
      {projectPresence.length > 0 && <AvatarGroup size="small" maxAvatars={3} items={projectPresence} />}
      {hasUncommittedOrUnpushedChanges && <UncommittedChangesIndicator />}
      {projectId !== models.project.SCRATCHPAD_PROJECT_ID && (
        <ProjectDropdown
          organizationId={organizationId}
          project={doc}
          storageRules={storageRules}
          sortOrder={sortOrder}
          onSortOrderChange={onSortOrderChange}
          isOpen={isContextMenuOpen}
          onOpenChange={setIsContextMenuOpen}
          onCollapseAll={onCollapseAll}
          onDelete={onDelete}
        />
      )}
    </div>
  );
};
