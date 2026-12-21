import type { DiscoverableGitProject, StorageRules } from 'insomnia-api';
import type { GitCredentials } from 'insomnia-data';
import type { FC } from 'react';
import React, { useEffect, useId, useRef, useState } from 'react';
import { Button, Form, Input, Label, TextField } from 'react-aria-components';
import { useNavigate, useParams } from 'react-router';

import { useGitProjectInitCloneActionFetcher } from '~/routes/git.init-clone';
import { useProjectNewActionFetcher } from '~/routes/organization.$organizationId.project.new';
import type { GitProviderOption } from '~/sync/git/providers/types';
import { MiddleTruncate } from '~/ui/components/base/middle-truncate';
import { GitCredentialSelect } from '~/ui/components/git-credentials/git-credential-select';
import {
  getGitProjectShareMode,
  pickCredentialForRepo,
  shouldShareWithOrganization,
} from '~/ui/components/project/git-project-discovery';
import { GitRepoForm } from '~/ui/components/project/git-repo-form';
import { GitRepoScanResult } from '~/ui/components/project/git-repo-scan-result';
import { ProjectTypeSelect } from '~/ui/components/project/project-type-select';
import { ProjectTypeWarning } from '~/ui/components/project/project-type-warning';
import {
  getLastCloneParentDir,
  type ProjectData,
  type ProjectType,
  resolveCloneFolderName,
  useActiveView,
} from '~/ui/components/project/utils';
import { useOrganizations } from '~/ui/hooks/use-account-server-data';
import { useDiscoverableGitProjects } from '~/ui/hooks/use-discoverable-git-projects';
import { useIsGitSyncEnabled } from '~/ui/hooks/use-organization-features';
import { confirmOpenFolderTrust } from '~/ui/utils/git-folder-trust';
import { selectFileOrFolder } from '~/ui/utils/select-file-or-folder';

import { Icon } from '../icon';

interface Props {
  storageRules: StorageRules;
  defaultProjectName?: string;
  onCancel?(): void;
  activeViewObj?: ReturnType<typeof useActiveView>;
  credentials: GitCredentials[];
  providers: GitProviderOption[];
  onDirtyChange?: (dirty: boolean) => void;
  // Clone a Git project another member shared with the organization.
  sharedProject?: DiscoverableGitProject;
}

export const ProjectCreateForm: FC<Props> = ({
  storageRules,
  defaultProjectName = 'My Project',
  onCancel,
  activeViewObj,
  credentials,
  providers,
  onDirtyChange,
  sharedProject,
}) => {
  const { organizationId } = useParams() as { organizationId: string };
  const navigate = useNavigate();
  const gitFormId = useId();
  const upsertFormId = useId();

  const isGitSyncEnabled = useIsGitSyncEnabled(organizationId);
  const discoverableGitProjects = useDiscoverableGitProjects(organizationId);
  const organizationName = useOrganizations().find(o => o.id === organizationId)?.name || '';

  const [storageType, setStorageType] = useState<ProjectType | undefined>(sharedProject ? 'git' : undefined);

  let { activeView, setActiveView } = useActiveView();
  if (activeViewObj) {
    activeView = activeViewObj.activeView;
    setActiveView = activeViewObj.setActiveView;
  }

  const [error, setError] = useState<string | null>(null);
  const [isGitCredentialInvalid, setIsGitCredentialInvalid] = useState(false);
  // Git projects can either clone from a URL or adopt an existing local folder.
  const [gitMode, setGitMode] = useState<'clone' | 'open'>('clone');
  const [openExistingDir, setOpenExistingDir] = useState('');
  // Set when the picked folder is already adopted by another project; blocks
  // continuing and offers to open that project instead.
  const [existingFolderProject, setExistingFolderProject] = useState<{
    _id: string;
    name: string;
    organizationId: string;
  } | null>(null);

  // Local repositories default to the native (system git) credentials, which
  // are always present as a seeded singleton and need no remote configuration.
  const nativeCredentialsId = credentials.find(c => c.provider === 'native')?._id;

  const [projectData, setProjectData] = useState<ProjectData>({
    name: defaultProjectName,
    uri: '',
    credentialsId: undefined,
    connectRepositoryLater: false,
    // Default to the folder the user last cloned into so repeated clones land in
    // the same place without re-picking.
    cloneParentDir: getLastCloneParentDir() || undefined,
    ...(sharedProject
      ? {
          uri: sharedProject.remoteUrl,
          credentialsId: pickCredentialForRepo(credentials, sharedProject.repo)?._id,
          discoverableGitProjectId: sharedProject.id,
        }
      : {}),
  });

  const initCloneGitRepositoryFetcher = useGitProjectInitCloneActionFetcher();
  const newProjectFetcher = useProjectNewActionFetcher();

  const insomniaFiles =
    initCloneGitRepositoryFetcher.data && 'files' in initCloneGitRepositoryFetcher.data
      ? initCloneGitRepositoryFetcher.data.files
      : [];
  const insomniaFilesContainUnknownFields = insomniaFiles?.filter(file => file.hasUnknownFields) || [];

  const changedFieldCount = [
    projectData.name !== defaultProjectName,
    !!storageType,
    projectData.uri && projectData.uri.length > 0,
    !!projectData.credentialsId,
    projectData.connectRepositoryLater !== false,
  ].filter(Boolean).length;

  useEffect(() => {
    if (onDirtyChange) onDirtyChange(changedFieldCount > 1);
  }, [changedFieldCount, onDirtyChange]);

  // A failed scan (e.g. repo blocked by the org's git policy) is shown in the form's error area, on the form view,
  // rather than falling through to the "no Insomnia files found" results view.
  useEffect(() => {
    if (initCloneGitRepositoryFetcher.state !== 'idle') {
      setError(null);
      return;
    }
    const scanData = initCloneGitRepositoryFetcher.data;
    if (scanData && 'errors' in scanData && scanData.errors?.length) {
      setError(scanData.errors.join(' '));
      setActiveView('project');
    }
  }, [initCloneGitRepositoryFetcher.data, initCloneGitRepositoryFetcher.state, setActiveView]);

  useEffect(() => {
    if (newProjectFetcher.state === 'idle' && newProjectFetcher.data && newProjectFetcher.data?.error) {
      setError(newProjectFetcher.data.error);
    }
  }, [newProjectFetcher.data, newProjectFetcher.state]);

  const isGitOpen = storageType === 'git' && gitMode === 'open';
  const isGitClone = storageType === 'git' && gitMode === 'clone' && !projectData.connectRepositoryLater;
  const shareMode = isGitClone
    ? getGitProjectShareMode(discoverableGitProjects, projectData.uri, Boolean(sharedProject))
    : 'none';

  // Preselect native git credentials when adopting a local folder so the user
  // isn't forced to pick before continuing.
  useEffect(() => {
    if (isGitOpen && !projectData.credentialsId && nativeCredentialsId) {
      setProjectData(prev => ({ ...prev, credentialsId: nativeCredentialsId }));
    }
  }, [isGitOpen, projectData.credentialsId, nativeCredentialsId]);

  const onUpsertProject = async () => {
    if (!storageType) {
      return;
    }

    // Never adopt a folder that's already owned by another project.
    if (isGitOpen && existingFolderProject) {
      return;
    }

    // Opening an arbitrary local folder pulls in whatever it contains, so ask
    // the user to confirm they trust it first.
    if (isGitOpen && openExistingDir && !(await confirmOpenFolderTrust(openExistingDir))) {
      return;
    }

    // For a custom clone location, the picked folder is the parent — clone into
    // `<parent>/<folder-name>`, matching `git clone` behaviour. The folder name
    // defaults to the repo's own name but can be overridden in the form.
    const directory =
      storageType === 'git' && !isGitOpen && !projectData.connectRepositoryLater && projectData.cloneParentDir
        ? window.path.join(
            projectData.cloneParentDir,
            resolveCloneFolderName(projectData.cloneFolderName, projectData.uri),
          )
        : undefined;

    newProjectFetcher.submit({
      organizationId,
      projectData: {
        ...projectData,
        storageType,
        directory,
        shareWithOrganization: shouldShareWithOrganization(shareMode, projectData.shareWithOrganization),
        // Adopting a folder takes its own path — never treat it as connect-later.
        ...(isGitOpen ? { openExistingDirectory: openExistingDir, connectRepositoryLater: false } : {}),
      },
    });
  };

  const onChooseExistingFolder = async () => {
    const { canceled, filePath } = await selectFileOrFolder({
      itemTypes: ['directory'],
      defaultPath: openExistingDir || window.app.getPath('home'),
    });
    if (canceled || !filePath) {
      return;
    }
    setOpenExistingDir(filePath);
    // Check for an existing project right after picking, so the warning shows
    // before the user tries to open the folder.
    const { project } = await window.main.git.checkGitRepoDirectory({ directory: filePath });
    setExistingFolderProject(project);
  };

  // Credentials are only required for the clone flow; opening a folder needs none.
  const hideActionButtons =
    storageType === 'git' && gitMode === 'clone' && !projectData.connectRepositoryLater && credentials.length === 0;

  // Local/cloud projects (and the git "connect later"/"open folder" variants) create
  // directly; a fresh git clone scans the remote for files first.
  const isUpsertPrimaryAction = storageType !== 'git' || projectData.connectRepositoryLater || isGitOpen;
  const isAdoptingInvalidFolder = isGitOpen && (!openExistingDir || !!existingFolderProject);
  const canUpsertProject = !!storageType && newProjectFetcher.state === 'idle' && !isAdoptingInvalidFolder;
  const canScanForFiles = isGitSyncEnabled && !isGitCredentialInvalid;
  const canCloneAfterScan = newProjectFetcher.state === 'idle' && initCloneGitRepositoryFetcher.state === 'idle';

  // Choosing a type collapses the type list, unmounting the focused radio. The
  // child restores focus to its collapsed summary, but Enter there would just
  // reopen the list — put focus back on the name field so Enter runs the CTA.
  // Child effects run before parent effects, so this wins.
  const nameInputRef = useRef<HTMLInputElement>(null);
  useEffect(() => {
    if (storageType) {
      nameInputRef.current?.focus();
    }
  }, [storageType]);

  const handleUpsertFormSubmit = (event: React.FormEvent) => {
    event.preventDefault();
    // for cloud / local projects CTA trigger (create)
    if (isUpsertPrimaryAction) {
      if (canUpsertProject) {
        onUpsertProject();
      }
      return;
    }
    // for fresh git projects CTA trigger (scan for files)
    if (canScanForFiles) {
      // GitRepoForm's scan logic lives inside its own <Form onSubmit>, reading
      // field values via `new FormData(e.currentTarget)` — there's no exposed
      // callback to call directly. requestSubmit() dispatches a real `submit`
      // event on that form (unlike `.submit()`, which skips it entirely), so
      // this reruns GitRepoForm's own onSubmit as if its button were clicked.
      (document.getElementById(gitFormId) as HTMLFormElement | null)?.requestSubmit();
    }
  };

  // No input fields on this results screen, so there's nothing for native form
  // submission to key off — focus the primary action button once it's ready.
  const cloneButtonRef = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    if (activeView === 'git-results' && initCloneGitRepositoryFetcher.state === 'idle') {
      cloneButtonRef.current?.focus();
    }
  }, [activeView, initCloneGitRepositoryFetcher.state]);

  return (
    <>
      {/* Content */}
      <div className="flex flex-col gap-2 overflow-y-auto">
        {error && (
          <div className="flex items-center gap-2 rounded-xs bg-[rgba(var(--color-danger-rgb),0.5)] px-2 py-1 text-sm text-(--color-font-danger)">
            <Icon icon="triangle-exclamation" />
            <span>{error}</span>
          </div>
        )}

        {/* Important Note: We want to keep the state of the components so we only hide the contents */}
        <div
          className={`flex w-full flex-col justify-start gap-4 pb-2 text-left ${activeView === 'project' ? '' : 'hidden'}`}
        >
          <Form id={upsertFormId} className="contents" onSubmit={handleUpsertFormSubmit}>
            <TextField
              autoFocus
              name="name"
              value={projectData.name}
              onChange={name => setProjectData({ ...projectData, name })}
              className="group relative flex flex-col gap-2 px-0.5"
            >
              <Label className="pt-0 text-sm text-(--color-font)">Project name</Label>
              <Input
                ref={nameInputRef}
                placeholder={defaultProjectName}
                className="w-full rounded-xs border border-solid border-(--hl-sm) bg-(--color-bg) py-1 pr-7 pl-2 text-(--color-font) transition-colors placeholder:italic focus:ring-1 focus:ring-(--hl-md) focus:outline-hidden"
              />
            </TextField>
            <ProjectTypeSelect
              storageRules={storageRules}
              value={storageType}
              onChange={v => setStorageType(v as ProjectType)}
            />
            <ProjectTypeWarning
              isGitSyncEnabled={isGitSyncEnabled}
              storageType={storageType}
              storageRules={storageRules}
            />
          </Form>
          {storageType === 'git' && isGitSyncEnabled && (
            <>
              <div className="flex w-full gap-2">
                {(['clone', 'open'] as const).map(mode => (
                  <Button
                    key={mode}
                    onPress={() => setGitMode(mode)}
                    className={`flex flex-1 items-center justify-center gap-2 rounded-xs border border-solid px-3 py-1.5 text-sm transition-colors ${
                      gitMode === mode
                        ? 'border-(--color-surprise) bg-(--hl-xs) text-(--color-font)'
                        : 'border-(--hl-md) text-(--color-font) hover:bg-(--hl-xs)'
                    }`}
                  >
                    <Icon icon={mode === 'clone' ? 'cloud-arrow-down' : 'folder-open'} />
                    {mode === 'clone' ? 'Clone from Remote' : 'Open local folder'}
                  </Button>
                ))}
              </div>

              {gitMode === 'clone' ? (
                <GitRepoForm
                  formId={gitFormId}
                  projectData={projectData}
                  setProjectData={setProjectData}
                  initCloneGitRepositoryFetcher={initCloneGitRepositoryFetcher}
                  organizationId={organizationId}
                  setActiveView={setActiveView}
                  credentials={credentials}
                  providers={providers}
                  onCredentialValidationChange={setIsGitCredentialInvalid}
                  organizationName={organizationName}
                  discoverableGitProjects={discoverableGitProjects}
                  sharedProject={sharedProject}
                  shareMode={shareMode}
                />
              ) : (
                <div className="flex flex-col gap-2 px-0.5">
                  <Label className="text-sm text-(--color-font)">Folder</Label>
                  <p className="text-xs">
                    Insomnia will open this folder as a Git project. If it isn't a git repository yet, one will be
                    initialized.
                  </p>
                  <div className="flex items-center gap-2">
                    {openExistingDir ? (
                      <MiddleTruncate
                        value={openExistingDir}
                        className="h-(--line-height-xs) flex-1 rounded-xs border border-solid border-(--hl-sm) bg-(--color-bg) px-2 text-(--color-font)"
                      />
                    ) : (
                      <div className="flex h-(--line-height-xs) flex-1 items-center truncate rounded-xs border border-solid border-(--hl-sm) bg-(--color-bg) px-2 text-(--color-font)">
                        No folder selected
                      </div>
                    )}
                    <Button
                      onPress={onChooseExistingFolder}
                      className="flex h-(--line-height-xs) items-center justify-center gap-2 rounded-xs border border-solid border-(--hl-md) px-3 text-sm text-(--color-font) transition-colors hover:bg-(--hl-xs) aria-pressed:bg-(--hl-xs)"
                    >
                      Choose folder…
                    </Button>
                  </div>
                  {existingFolderProject && (
                    <div className="flex flex-col gap-1 text-sm text-(--color-danger)">
                      <span>
                        A project ("{existingFolderProject.name}") is already connected to this folder. Please select
                        another folder, or open the existing project.
                      </span>
                      <Button
                        onPress={() => {
                          navigate(
                            `/organization/${existingFolderProject.organizationId}/project/${existingFolderProject._id}`,
                          );
                          onCancel?.();
                        }}
                        className="self-start underline"
                      >
                        Open project
                      </Button>
                    </div>
                  )}
                  <GitCredentialSelect
                    credentials={credentials}
                    providers={providers}
                    selectedCredentialsId={projectData.credentialsId ?? nativeCredentialsId}
                    onChange={credentialsId => setProjectData(prev => ({ ...prev, credentialsId }))}
                    label="Git credentials"
                  />
                </div>
              )}
            </>
          )}
        </div>

        <div className={activeView === 'git-results' ? '' : 'hidden'}>
          <GitRepoScanResult
            initCloneGitRepositoryFetcher={initCloneGitRepositoryFetcher}
            insomniaFiles={insomniaFiles}
            repoURI={projectData.uri}
          />
          {initCloneGitRepositoryFetcher.state === 'idle' && insomniaFilesContainUnknownFields.length > 0 && (
            <div
              data-testid="project-settings-unknown-fields-warning"
              className={
                'mt-4 flex max-h-75 flex-col items-start gap-2 overflow-y-auto rounded-xs border border-solid border-(--color-warning) px-3 py-2 text-left text-sm text-(--color-font)'
              }
            >
              <h3 className="font-semibold">
                <Icon icon="triangle-exclamation" className="mr-2 shrink-0 text-(--color-warning)" />
                Unknown Fields Detected
              </h3>
              <span>
                The files listed below contain fields not recognized by this version of Insomnia (i.e. fields added by a
                newer version of Insomnia, or manual edits).
              </span>
              <ul className="flex list-disc flex-col gap-2 pl-5 font-bold">
                {insomniaFilesContainUnknownFields.map(f => (
                  <li className="break-all" key={f.path}>
                    {f.path}
                  </li>
                ))}
              </ul>

              <span>
                You can safely open and work with these files, but committing changes to these files from this version
                of Insomnia may break or remove functionality for your collaborators. We recommend upgrading. Best
                practice is to collaborate from the same major version.
              </span>
            </div>
          )}
        </div>
      </div>

      {/* Actions */}

      {activeView === 'project' && !hideActionButtons && (
        <div className="flex w-full flex-col gap-3 px-0.5">
          <div className="flex items-center gap-2 self-end">
            {onCancel && (
              <Button
                onPress={onCancel}
                className="flex h-full items-center justify-center gap-2 rounded-md border border-solid border-(--hl-md) px-4 py-2 text-sm text-(--color-font) transition-colors hover:bg-(--hl-xs) aria-pressed:bg-(--hl-xs)"
              >
                Cancel
              </Button>
            )}
            {isUpsertPrimaryAction ? (
              <Button
                type="submit"
                form={upsertFormId}
                isDisabled={!canUpsertProject}
                className="flex h-full w-[10ch] items-center justify-center gap-2 rounded-md border border-solid border-(--hl-md) bg-(--color-surprise) px-4 py-2 text-sm font-semibold text-(--color-font-surprise) ring-1 ring-transparent transition-all hover:bg-(--color-surprise)/80 focus:ring-(--hl-md) focus:ring-inset aria-pressed:opacity-80"
              >
                {newProjectFetcher.state !== 'idle' && <Icon icon="spinner" className="animate-spin" />}
                <span>{isGitOpen ? 'Open' : 'Create'}</span>
              </Button>
            ) : (
              <Button
                type="submit"
                form={gitFormId}
                isDisabled={!canScanForFiles}
                className="flex h-full items-center justify-center gap-2 rounded-md border border-solid border-(--hl-md) bg-(--color-surprise) px-4 py-2 text-sm font-semibold text-(--color-font-surprise) ring-1 ring-transparent transition-all hover:bg-(--color-surprise)/80 focus:ring-(--hl-md) focus:ring-inset aria-pressed:opacity-80"
              >
                <span>Scan for files</span>
              </Button>
            )}
          </div>
        </div>
      )}

      {activeView === 'git-results' && (
        <div className="flex items-center justify-end gap-2">
          <Button
            isDisabled={!canCloneAfterScan}
            onPress={() => {
              setActiveView('project');
              setError(null);
            }}
            className="flex h-full items-center justify-center gap-2 rounded-md border border-solid border-(--hl-md) px-4 py-2 text-sm text-(--color-font) transition-colors hover:bg-(--hl-xs) aria-pressed:bg-(--hl-xs)"
          >
            Back
          </Button>

          {initCloneGitRepositoryFetcher.state !== 'idle' ? (
            <Button
              isDisabled={true}
              type="button"
              className="flex h-full w-[10ch] items-center justify-center gap-2 rounded-md border border-solid border-(--hl-md) bg-(--color-surprise) px-4 py-2 text-sm font-semibold text-(--color-font-surprise) ring-1 ring-transparent transition-all hover:bg-(--color-surprise)/80 focus:ring-(--hl-md) focus:ring-inset aria-pressed:opacity-80"
            >
              Create
            </Button>
          ) : (
            <Button
              ref={cloneButtonRef}
              isDisabled={newProjectFetcher.state !== 'idle'}
              onPress={onUpsertProject}
              className="flex h-full items-center justify-center gap-2 rounded-md border border-solid border-(--hl-md) bg-(--color-surprise) px-4 py-2 text-sm font-semibold text-(--color-font-surprise) ring-1 ring-transparent transition-all hover:bg-(--color-surprise)/80 focus:ring-(--hl-md) focus:ring-inset aria-pressed:opacity-80"
            >
              {newProjectFetcher.state !== 'idle' && <Icon icon="spinner" className="animate-spin" />}
              <span>
                {(() => {
                  if (insomniaFiles) {
                    if (insomniaFiles.length > 0) {
                      if (insomniaFiles.some(file => file.path === '.insomnia')) {
                        return 'Clone and Migrate';
                      }
                      return 'Clone Project';
                    }
                    return 'Create Blank Project';
                  }
                  return 'Create';
                })()}
              </span>
            </Button>
          )}
        </div>
      )}
    </>
  );
};
