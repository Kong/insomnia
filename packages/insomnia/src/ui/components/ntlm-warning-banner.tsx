import type { Request, WorkspaceScope } from 'insomnia-data';
import { models, services } from 'insomnia-data';
import { useEffect, useState } from 'react';
import { Button, Dialog, Heading, Modal, ModalOverlay } from 'react-aria-components';
import { href, Link, useParams } from 'react-router';

import { scopeToBgColorMap, scopeToIconMap, scopeToTextColorMap } from '~/common/get-workspace-label';

import {
  NTLM_GLOBAL_WARNING_MESSAGE,
  NTLM_WARNING_MESSAGE,
  useShowNtlmWarning,
  useShowNtlmWarningForRequest,
} from '../hooks/use-show-ntlm-warning';
import { Icon } from './icon';
import { formatMethodName,getRequestBadgeClassName } from './tags/method-tag';
import { WarningBanner } from './warning-banner';

const fullWidthBannerClassName = 'shrink-0 rounded-none border-0 border-b border-solid border-b-(--hl-md)';

interface NtlmAuthResource {
  id: string;
  type: 'request' | 'requestGroup' | 'workspace';
  name: string;
  method?: string;
  organizationId: string;
  organizationName: string;
  projectId: string;
  projectName: string;
  workspaceId: string;
  workspaceName: string;
  workspaceScope: WorkspaceScope;
}

const resourceOpenLabels: Record<NtlmAuthResource['type'], string> = {
  request: 'Open Request',
  requestGroup: 'Open Folder',
  workspace: 'Open Workspace',
};

const getResourceHref = (resource: NtlmAuthResource) => {
  const params = {
    organizationId: resource.organizationId,
    projectId: resource.projectId,
    workspaceId: resource.workspaceId,
  };
  if (resource.type === 'workspace') {
    const activity = models.workspace.scopeToActivity(resource.workspaceScope);
    const base = `/organization/${resource.organizationId}/project/${resource.projectId}/workspace/${resource.workspaceId}/${activity}`;
    return activity === 'debug' ? `${base}?collectionActiveTab=auth` : base;
  }
  if (resource.type === 'requestGroup') {
    return `${href('/organization/:organizationId/project/:projectId/workspace/:workspaceId/debug/request-group/:requestGroupId', { ...params, requestGroupId: resource.id })}?tab=auth`;
  }
  return `${href('/organization/:organizationId/project/:projectId/workspace/:workspaceId/debug/request/:requestId', { ...params, requestId: resource.id })}?tab=auth`;
};

export const NtlmRequestWarning = ({ request }: { request: Request }) => {
  const warning = useShowNtlmWarningForRequest(request);
  const { organizationId, projectId, workspaceId } = useParams() as {
    organizationId: string;
    projectId: string;
    workspaceId: string;
  };
  if (!warning.show) {
    return null;
  }
  const { source } = warning;
  const sourceHref = source
    ? source.type === 'workspace'
      ? `${href('/organization/:organizationId/project/:projectId/workspace/:workspaceId/debug', { organizationId, projectId, workspaceId })}?collectionActiveTab=auth`
      : `${href('/organization/:organizationId/project/:projectId/workspace/:workspaceId/debug/request-group/:requestGroupId', { organizationId, projectId, workspaceId, requestGroupId: source.id })}?tab=auth`
    : undefined;

  return (
    <WarningBanner data-testid="ntlm-request-warning" className={fullWidthBannerClassName}>
      {NTLM_WARNING_MESSAGE}
      {sourceHref && (
        <Link to={sourceHref} className="ml-1 underline hover:no-underline">
          View source
        </Link>
      )}
    </WarningBanner>
  );
};

const NtlmGlobalWarningBanner = ({
  onDismiss,
  onViewConfigs,
}: {
  onDismiss: () => void;
  onViewConfigs: () => void;
}) => (
  <WarningBanner
    data-testid="ntlm-global-warning"
    role="status"
    className={fullWidthBannerClassName}
    action={
      <span className="flex shrink-0 items-center gap-1">
        <Button
          className="h-6 shrink-0 rounded-xs px-2 text-sm text-(--color-font) hover:bg-(--hl-xs) focus:ring-1 focus:ring-(--hl-md) focus:outline-hidden"
          onPress={onViewConfigs}
        >
          See All NTLM usage
        </Button>
        <Button
          className="h-6 shrink-0 rounded-xs px-2 text-sm text-(--color-font) hover:bg-(--hl-xs) focus:ring-1 focus:ring-(--hl-md) focus:outline-hidden"
          onPress={onDismiss}
        >
          Got it
        </Button>
      </span>
    }
  >
    {NTLM_GLOBAL_WARNING_MESSAGE}
  </WarningBanner>
);

const NtlmConfigsModal = ({
  organizations,
  onClose,
}: {
  organizations: { id: string; name: string }[];
  onClose: () => void;
}) => {
  const [resources, setResources] = useState<NtlmAuthResource[] | null>(null);
  const organizationsKey = JSON.stringify(organizations);

  useEffect(() => {
    let active = true;
    setResources(null);
    const currentOrganizations = JSON.parse(organizationsKey) as { id: string; name: string }[];
    services.helpers
      .listNtlmAuthResources(
        currentOrganizations.map(organization => organization.id),
        Object.fromEntries(currentOrganizations.map(organization => [organization.id, organization.name])),
      )
      .then(nextResources => {
        if (active) {
          setResources(nextResources);
        }
      })
      .catch(error => {
        console.warn('Failed to list NTLM configurations', error);
        if (active) {
          setResources([]);
        }
      });
    return () => {
      active = false;
    };
  }, [organizationsKey]);

  return (
    <ModalOverlay
      isOpen
      onOpenChange={onClose}
      isDismissable
      className="fixed top-0 left-0 z-10 flex h-(--visual-viewport-height) w-full items-center justify-center bg-black/30"
    >
      <Modal className="max-h-[80vh] w-full max-w-3xl overflow-hidden rounded-md border border-solid border-(--hl-sm) bg-(--color-bg) p-0 text-(--color-font)">
        <Dialog className="flex max-h-[75vh] flex-col outline-hidden">
          <div className="flex items-start justify-between gap-4 border-b border-solid border-(--hl-sm) px-5 py-4">
            <div className="min-w-0">
              <Heading slot="title" className="text-xl">
                NTLM usage
              </Heading>
              <p className="mt-1 text-sm text-(--hl)">
                These resources explicitly configure NTLM authentication, which is no longer supported. Select one to
                update it.
              </p>
            </div>
            <Button
              className="flex aspect-square h-6 shrink-0 items-center justify-center rounded-xs text-sm text-(--color-font) ring-1 ring-transparent transition-all hover:bg-(--hl-xs) focus:ring-(--hl-md) focus:ring-inset"
              onPress={onClose}
              aria-label="Close"
            >
              <Icon icon="x" />
            </Button>
          </div>
          <div className="min-h-0 flex-1 overflow-y-auto p-2">
            {resources === null ? (
              <div className="flex items-center gap-2 px-3 py-6 text-sm text-(--hl)">
                <Icon icon="spinner" className="animate-spin" />
                Scanning local resources...
              </div>
            ) : resources.length === 0 ? (
              <p className="px-3 py-6 text-sm text-(--hl)">No NTLM usage was found.</p>
            ) : (
              <ul className="flex flex-col">
                {resources.map(resource => (
                  <li key={`${resource.type}:${resource.id}`}>
                    <Link
                      to={getResourceHref(resource)}
                      onClick={onClose}
                      className="group flex h-9 items-center gap-3 rounded-sm px-3 text-sm transition-colors hover:bg-(--hl-xs)"
                    >
                      <span className="flex w-10 shrink-0 items-center justify-center">
                        {resource.type === 'request' ? (
                          <span
                            className={`flex w-10 items-center justify-center rounded-xs border border-solid border-(--hl-sm) text-[0.65rem] ${getRequestBadgeClassName(formatMethodName(resource.method || 'GET'))}`}
                          >
                            {formatMethodName(resource.method || 'GET')}
                          </span>
                        ) : resource.type === 'workspace' ? (
                          <span
                            className={`flex aspect-square h-6 items-center justify-center rounded-sm ${scopeToBgColorMap[resource.workspaceScope]} ${scopeToTextColorMap[resource.workspaceScope]}`}
                          >
                            <Icon icon={scopeToIconMap[resource.workspaceScope]} className="w-4" />
                          </span>
                        ) : (
                          <Icon icon="folder" className="w-4 text-(--hl)" />
                        )}
                      </span>
                      <span className="min-w-0 max-w-[45%] shrink-0 truncate">{resource.name}</span>
                      <span className="min-w-0 flex-1 truncate text-(--hl-md)">
                        {resource.organizationName} / {resource.projectName} / {resource.workspaceName}
                      </span>
                      <span className="flex shrink-0 items-center gap-2 text-xs text-(--hl) transition-colors group-hover:text-(--color-font)">
                        <span>{resourceOpenLabels[resource.type]}</span>
                        <Icon icon="chevron-right" className="w-3" />
                      </span>
                    </Link>
                  </li>
                ))}
              </ul>
            )}
          </div>
        </Dialog>
      </Modal>
    </ModalOverlay>
  );
};

export const NtlmGlobalWarning = ({ organizations }: { organizations: { id: string; name: string }[] }) => {
  const [isModalOpen, setIsModalOpen] = useState(false);
  const organizationIds = organizations.map(organization => organization.id);
  const { showNtlmWarning, dismissNtlmWarning, refreshNtlmWarning } = useShowNtlmWarning(organizationIds);

  useEffect(() => {
    if (!showNtlmWarning) {
      setIsModalOpen(false);
    }
  }, [showNtlmWarning]);

  if (!showNtlmWarning) {
    return null;
  }

  return (
    <>
      <NtlmGlobalWarningBanner
        onDismiss={dismissNtlmWarning}
        onViewConfigs={async () => {
          if (await refreshNtlmWarning()) {
            setIsModalOpen(true);
          }
        }}
      />
      {isModalOpen && <NtlmConfigsModal organizations={organizations} onClose={() => setIsModalOpen(false)} />}
    </>
  );
};
