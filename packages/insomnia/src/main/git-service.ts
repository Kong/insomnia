/**
 * Git Service - Main Git Operations Handler
 *
 * This module provides the main Git service for Insomnia, handling all Git operations
 * including cloning, pushing, pulling, branching, and merging. It integrates with
 * isomorphic-git to provide Git functionality within the Electron app.
 *
 * Key responsibilities:
 * - Repository management (clone, init, update, reset)
 * - Branch operations (create, checkout, merge, delete)
 * - Sync operations (push, pull, fetch)
 * - OAuth integration with GitHub and GitLab
 * - Legacy migration support
 *
 */
import fs from 'node:fs';
import path from 'node:path';

import { app, BrowserWindow } from 'electron/main';
import { fromUrl } from 'hosted-git-info';
import type {
  BaseModel,
  GitProject,
  GitRemoteProviderType,
  GitRepository,
  Workspace,
  WorkspaceMeta,
  WorkspaceScope,
} from 'insomnia-data';
import { models, services } from 'insomnia-data';
import { slugify } from 'insomnia-data/common';
import type { AutoResolvedConflict, MergeConflict } from 'insomnia-vcs';
import { Errors, type PromiseFsClient } from 'isomorphic-git';
import YAML, { parse } from 'yaml';

import { invariant } from '~/common/utils/invariant';
import { GitVCSOperationErrors } from '~/sync/git/git-vcs-operation-errors';
import {
  initializeGitRemoteProviders,
  type ProviderEmail,
  type ProviderRepository,
} from '~/sync/git/providers';
import { gitRemoteProviderRegistry } from '~/sync/git/providers/registry';
import type { FileIssue, WorkspaceFileIssue } from '~/sync/git/repo-file-watcher';

import { getAppVersion, INSOMNIA_GITLAB_API_URL } from '../common/constants';
import { database } from '../common/database';
import { InsomniaFileSchema, InsomniaFileTypeValues } from '../common/import-v5-parser';
import { migrateToLatestYaml } from '../common/insomnia-schema-migrations';
import { insomniaSchemaTypeToScope } from '../common/insomnia-v5';
import { buildInsomniaChangeReport, type InsomniaChangeReport } from '../common/insomnia-v5-change-report';
import { checkStrictSchemaMatch } from '../common/zod/check-schema-mismatch';
import { findUnknownFieldRanges, type UnknownFieldRange } from '../common/zod/find-unknown-field-ranges';
import {
  canonicalizeInsomniaFileContent,
  getInsomniaFileFormatIssue,
  type InsomniaFileFormatIssue,
  isUndiscardableChange,
} from '../sync/git/canonical-file';
import { type BlockedWrite, type BlockedWriteHandler, fsClient } from '../sync/git/fs-client';
import { CURRENT_MIGRATION_VERSION, migrateRepoStructureIfNeeded } from '../sync/git/git-repo-migration';
import GitVCS, {
  fetchRemoteBranches,
  GIT_CLONE_DIR,
  GIT_INSOMNIA_DIR,
  GIT_INSOMNIA_DIR_NAME,
  GIT_INTERNAL_DIR,
  type GitFileStatus,
  type GitFileStatusSymbol,
  GitVCS as GitVCSClass,
  MergeConflictError,
  type Status,
} from '../sync/git/git-vcs';
import { MemClient } from '../sync/git/mem-client';
import { NeDBClient } from '../sync/git/ne-db-client';
import { projectRoutableFSClient } from '../sync/git/project-routable-fs-client';
import { RepoFileWatcherRegistry, type WatcherNotifier } from '../sync/git/repo-file-watcher';
import { routableFSClient } from '../sync/git/routable-fs-client';
import { shallowClone } from '../sync/git/shallow-clone';
import { AnalyticsEvent, trackAnalyticsEvent } from './analytics';
import { enforceGitRepoPolicy, notifyGitRepoPolicyUnverified, readGitOriginUrl } from './git-repo-policy';
import { ipcMainHandle } from './ipc/electron';
import { writeFileWithinDir } from './safe-fs-write';

// Initialize Git Remote Providers on module load
initializeGitRemoteProviders();

/**
 * Set of repo IDs for which conflict problems should be suppressed in the
 * file-problems-changed IPC broadcast.  Active while the user is resolving
 * conflicts via SyncMergeModal so the generic "CLI conflict" blocking modal
 * does not appear on top of the interactive resolver.
 */
const suppressedConflictRepos = new Set<string>();

function createElectronNotifier(): WatcherNotifier {
  return {
    onDbSynced: () => {
      for (const w of BrowserWindow.getAllWindows()) {
        w.webContents.send('git.db-synced');
      }
    },
    onProblemsChanged: payload => {
      for (const w of BrowserWindow.getAllWindows()) {
        w.webContents.send('git.file-problems-changed', payload);
      }
    },
  };
}

const _electronNotifier = createElectronNotifier();
const conflictFilteringNotifier: WatcherNotifier = {
  onDbSynced: () => _electronNotifier.onDbSynced(),
  onExternalFileChange: payload => trackAnalyticsEvent(AnalyticsEvent.externalFileChangeDetected, { ...payload }),
  onProblemsChanged: payload => {
    _electronNotifier.onProblemsChanged({
      ...payload,
      conflictsSuppressed: suppressedConflictRepos.has(payload.repoId),
    });
  },
};

const repoFileWatcherRegistry = new RepoFileWatcherRegistry(conflictFilteringNotifier);

function suppressConflictProblems(repoId: string): void {
  suppressedConflictRepos.add(repoId);
}

function clearConflictSuppression(repoId: string): void {
  suppressedConflictRepos.delete(repoId);
}

type PushPull = 'push' | 'pull';
type VCSAction =
  | PushPull
  | `force_${PushPull}`
  | 'create_branch'
  | 'merge_branch'
  | 'delete_branch'
  | 'checkout_branch'
  | 'commit'
  | 'stage_all'
  | 'stage'
  | 'unstage_all'
  | 'unstage'
  | 'rollback'
  | 'rollback_all'
  | 'update'
  | 'setup'
  | 'clone';

/**
 * Converts various error types into user-friendly error messages
 * Handles network errors, Git-specific errors, and unknown errors
 *
 * @param error - The error object to convert
 * @returns A user-friendly error message
 */
export function getErrorMessage(error: unknown): string {
  if (error instanceof Error) {
    const message = error.message || '';

    // Check for network-related errors.
    if (
      message.includes('net::ERR_UNEXPECTED') ||
      message.includes('net::ERR_INTERNET_DISCONNECTED') ||
      message.includes('net::ERR_NAME_NOT_RESOLVED')
    ) {
      return 'A network error occurred.';
    }

    // Isomorphic-git return this error when it cannot find the remote branch
    // TODO: Handle this error more gracefully
    if (message.includes("Cannot read properties of null (reading 'length')")) {
      return 'Cannot find remote branch.';
    }

    // Default fallback
    return message;
  }

  // Non-Error objects
  return 'Unknown Error';
}
export function vcsEventProperties(type: 'git', action: VCSAction, error?: string) {
  return { type, action, error };
}

interface GetProjectGitFileIssuesOptions {
  projectId: string;
  workspaceId?: string;
  gitRepositoryId?: string;
}

/**
 * Converts various Git URL formats to HTTPS URLs
 * Handles SSH URLs, Git URLs, and self-hosted Git servers
 *
 * @param s - The Git URL to convert
 * @returns The converted HTTPS URL
 */
export function parseGitToHttpsURL(url: string) {
  // try to convert any git URL to https URL
  let parsed = fromUrl(url)?.https({ noGitPlus: true }) || '';

  // fallback for self-hosted git servers, see https://github.com/Kong/insomnia/issues/5967
  // and https://github.com/npm/hosted-git-info/issues/11
  if (parsed === '') {
    let tempURL = url;
    // handle "shorter scp-like syntax"
    tempURL = tempURL.replace(/^git@([^:]+):/, 'https://$1/');
    // handle proper SSH URLs
    tempURL = tempURL.replace(/^ssh:\/\//, 'https://');

    // final URL fallback for any other git URL
    tempURL = (URL.canParse(tempURL) ? URL.parse(tempURL)?.href : url) || '';
    parsed = tempURL;
  }

  return parsed;
}

async function getGitRepository({ projectId, workspaceId }: { projectId: string; workspaceId?: string }) {
  if (workspaceId) {
    const workspace = await services.workspace.getById(workspaceId);
    invariant(workspace, 'Workspace not found');
    const workspaceMeta = await services.workspaceMeta.getByParentId(workspaceId);
    invariant(workspaceMeta, 'Workspace meta not found');
    if (!workspaceMeta.gitRepositoryId) {
      throw new Error('Workspace is not linked to a git repository');
    }

    const gitRepository = await services.gitRepository.getById(workspaceMeta.gitRepositoryId);
    invariant(gitRepository, 'Git Repository not found');

    return gitRepository;
  }

  invariant(projectId, 'Project ID is required');
  const project = await services.project.getById(projectId);
  invariant(project, 'Project not found');
  invariant(models.project.isConnectedGitProject(project), 'Project is not linked to a git repository');
  const repoId = models.project.getEffectiveRepoId(project);
  invariant(repoId, 'Project is not linked to a git repository');
  const gitRepository = await services.gitRepository.getById(repoId);
  invariant(gitRepository, 'Git Repository not found');
  return gitRepository;
}

function toPosixRelPath(relPath: string) {
  return relPath.split(path.sep).join(path.posix.sep);
}

async function getProjectWorkspacesWithMeta(projectId: string) {
  const workspaces = await services.workspace.listByParentId(projectId);
  const metas = await Promise.all(
    workspaces.map(async workspace => ({
      workspace,
      meta: await services.workspaceMeta.getByParentId(workspace._id),
    })),
  );

  return metas;
}

export function mapWorkspaceFileIssues({
  issues,
  repoId,
  metas,
  workspaceId,
}: {
  issues: FileIssue[];
  repoId: string;
  metas: { workspace: Workspace; meta: WorkspaceMeta | null | undefined }[];
  workspaceId?: string;
}) {
  const relPathToWorkspaceId = new Map<string, string>();

  for (const { workspace, meta } of metas) {
    if (workspaceId && workspace._id !== workspaceId) {
      continue;
    }

    if (!meta?.gitFilePath) {
      continue;
    }

    relPathToWorkspaceId.set(toPosixRelPath(meta.gitFilePath), workspace._id);
  }

  return issues.flatMap<WorkspaceFileIssue>(issue => {
    const matchedWorkspaceId = relPathToWorkspaceId.get(toPosixRelPath(issue.relPath));
    if (!matchedWorkspaceId) {
      return [];
    }

    return [
      {
        workspaceId: matchedWorkspaceId,
        gitRepositoryId: repoId,
        relPath: issue.relPath,
        kind: issue.kind,
        message: issue.message,
      },
    ];
  });
}

export async function getProjectGitFileIssues({
  projectId,
  workspaceId,
  gitRepositoryId,
}: GetProjectGitFileIssuesOptions): Promise<WorkspaceFileIssue[]> {
  const project = await services.project.getById(projectId);
  if (!project || !models.project.isConnectedGitProject(project)) {
    return [];
  }

  const effectiveRepoId = models.project.getEffectiveRepoId(project);
  if (gitRepositoryId && gitRepositoryId !== effectiveRepoId) {
    return [];
  }

  return mapWorkspaceFileIssues({
    issues: repoFileWatcherRegistry.getProblems(effectiveRepoId!),
    repoId: effectiveRepoId!,
    metas: await getProjectWorkspacesWithMeta(projectId),
    workspaceId,
  });
}

/**
 * Return the current import problem message for the project's Spectral
 * ruleset (`.spectral.yaml`), or null if the ruleset is valid/absent. Used by
 * the spec page to passively surface a git-imported ruleset that was rejected
 * as invalid.
 */
export async function getProjectRulesetImportIssue({
  projectId,
  gitRepositoryId,
}: {
  projectId: string;
  gitRepositoryId: string;
}): Promise<string | null> {
  const project = await services.project.getById(projectId);
  if (!project || !models.project.isConnectedGitProject(project)) {
    return null;
  }

  const effectiveRepoId = models.project.getEffectiveRepoId(project);
  if (effectiveRepoId !== gitRepositoryId) {
    return null;
  }

  const issue = repoFileWatcherRegistry
    .getProblems(effectiveRepoId)
    .find(problem => problem.relPath === '.spectral.yaml');
  return issue?.message ?? null;
}

export interface BranchRemoteInfo {
  trackingRemote: string | null;
  isOrigin: boolean;
  remoteUrl: string | null;
  remotes: { remote: string; url: string }[];
}

export const getBranchRemoteInfo = async ({
  projectId,
  workspaceId,
}: {
  projectId: string;
  workspaceId?: string;
}): Promise<BranchRemoteInfo> => {
  await getGitRepository({ projectId, workspaceId });
  const branchInfo = await GitVCS.getBranchRemoteInfo();
  const remotes = await GitVCS.listRemotes();
  return { ...branchInfo, remotes };
};

async function assertBranchOnOrigin(context: string): Promise<void> {
  const { trackingRemote, isOrigin, remoteUrl } = await GitVCS.getBranchRemoteInfo();
  if (!isOrigin) {
    const branch = await GitVCS.getCurrentBranch();
    throw new Error(
      `Cannot ${context}: branch "${branch}" tracks remote "${trackingRemote}" (${remoteUrl}), ` +
        `but Insomnia only manages the "origin" remote. ` +
        `Use the git CLI to ${context} this branch, or run: ` +
        `git branch --set-upstream-to=origin/${branch}`,
    );
  }
}

function getManagedGitRoot(): string {
  return path.join(process.env['INSOMNIA_DATA_PATH'] || app.getPath('userData'), 'version-control', 'git');
}

/**
 * Joins `folderName` onto `gitRoot` and refuses to return a path that would
 * escape it, returning `null` instead. `folderName` comes from
 * `models.gitRepository.getGitRepoFolderName`, which already restricts
 * `folderSlug` to `[a-z0-9-]` — this is a second, independent guard at the
 * point the path is actually used on disk, in case that invariant is ever
 * broken upstream. (`path.join`/`path.normalize` alone would silently collapse
 * a `..` segment instead of rejecting it.)
 */
function resolveWithinGitRoot(gitRoot: string, folderName: string): string | null {
  const resolvedGitRoot = path.resolve(gitRoot);
  const resolvedPath = path.resolve(gitRoot, folderName);
  const relative = path.relative(resolvedGitRoot, resolvedPath);
  if (relative.startsWith('..') || path.isAbsolute(relative)) {
    return null;
  }
  return resolvedPath;
}

/**
 * Resolves the absolute base directory where a Git repository's working tree and
 * .git directory live on disk.
 *
 * - When the repository has a user-chosen `directory`, that path is used as-is
 *   (the user owns it; Insomnia must not delete it on project removal).
 * - Otherwise the repository lives in the app-managed location
 *   `{INSOMNIA_DATA_PATH || userData}/version-control/git/{folder}`, where
 *   `folder` is computed by `models.gitRepository.getGitRepoFolderName` (the
 *   bare id, or `git_<slug>_<hex>` once a `folderSlug` has been set).
 *
 * This is the single source of truth for repo paths. Callers that already have
 * the GitRepository document should pass `directory`/`folderSlug` to avoid a DB
 * lookup; otherwise both are resolved from the database by id.
 */
async function getRepoBaseDir(
  gitRepositoryId: string,
  directory?: string | null,
  folderSlug?: string | null,
): Promise<string> {
  let dir = directory;
  let slug = folderSlug;
  if (dir === undefined) {
    const repo = await services.gitRepository.getById(gitRepositoryId);
    dir = repo?.directory ?? null;
    slug = repo?.folderSlug ?? null;
  }

  if (dir) {
    return dir;
  }

  const gitRoot = getManagedGitRoot();
  const folderName = models.gitRepository.getGitRepoFolderName({ _id: gitRepositoryId, folderSlug: slug ?? null });
  const resolved = resolveWithinGitRoot(gitRoot, folderName);
  if (!resolved) {
    // Should be unreachable — getGitRepoFolderName already validates folderSlug — but
    // fall back to the safe bare-id path rather than ever returning one outside gitRoot.
    // Re-validate the fallback too: never return a path derived from untrusted input
    // without confirming it still resolves inside gitRoot.
    console.warn('[git] Computed managed repo folder path escaped the git root, falling back to bare id:', folderName);
    const fallback = resolveWithinGitRoot(gitRoot, gitRepositoryId);
    if (!fallback) {
      throw new Error(`Unable to resolve a safe on-disk path for git repository "${gitRepositoryId}"`);
    }
    return fallback;
  }
  return resolved;
}

/**
 * Delete a repository's on-disk folder, but ONLY when Insomnia owns it.
 *
 * Insomnia owns the app-managed location (`directory === null`). A user-chosen
 * `directory` belongs to the user and must never be deleted when the project is
 * removed. Failures are logged, not thrown — losing a project record should not be blocked by a stale folder.
 */
async function deleteManagedRepoFolderIfOwned(repo: Pick<GitRepository, '_id' | 'directory' | 'folderSlug'>) {
  if (repo.directory) {
    // User-owned folder — leave it on disk.
    return;
  }

  const baseDir = await getRepoBaseDir(repo._id, null, repo.folderSlug);
  try {
    await fs.promises.rm(baseDir, { recursive: true, force: true });
  } catch (e) {
    console.warn('[git] Failed to remove managed repo folder', baseDir, e);
  }
}

// Defensive in-process guard against calling this twice for the same repo
// concurrently (only matters if `backfillAllManagedGitFolderSlugs` is ever
// invoked more than once in a process) — the second call reuses the first
// call's in-flight result instead of racing it on the same rename.
const foldersBeingBackfilled = new Map<string, Promise<GitRepository>>();

/**
 * One-time, best-effort backfill: gives an app-managed repo folder a
 * human-readable name derived from its owning project's name.
 *
 * MUST only be called from `backfillAllManagedGitFolderSlugs` at main-process
 * startup, before the app window/renderer exists. Renaming a folder that any
 * other code might concurrently read (a file watcher, a route loader's git
 * call) is unsafe: a reader holding the old path can recreate it via the FS
 * client's auto-mkdir-on-write behavior microseconds after the rename,
 * silently forking the repo's files across both directories. Before startup
 * completes, nothing else can be touching these folders yet, so no such
 * reader exists.
 *
 * No-ops (returns `repo` unchanged) when there's nothing on disk yet to rename,
 * the target name is already taken, the project has no usable name, or any I/O
 * error occurs — callers keep working against the legacy (unslugged) folder
 * name via `getRepoBaseDir`'s fallback. Never throws.
 */
async function backfillManagedFolderSlug(repo: GitRepository, projectId: string): Promise<GitRepository> {
  const inFlight = foldersBeingBackfilled.get(repo._id);
  if (inFlight) {
    return inFlight;
  }

  const promise = (async () => {
    try {
      const project = await services.project.getById(projectId);
      const slug = project ? slugify(project.name) : '';
      if (!slug) {
        return repo;
      }

      const gitRoot = getManagedGitRoot();
      const oldDir = resolveWithinGitRoot(gitRoot, models.gitRepository.getGitRepoFolderName(repo));
      const newDir = resolveWithinGitRoot(
        gitRoot,
        models.gitRepository.getGitRepoFolderName({ _id: repo._id, folderSlug: slug }),
      );
      if (!oldDir || !newDir) {
        // Should be unreachable — getGitRepoFolderName already validates folderSlug — but
        // never rename into/out of a path outside gitRoot.
        console.warn('[git] Computed managed repo folder path escaped the git root, skipping backfill for', repo._id);
        return repo;
      }

      const oldDirExists = await fs.promises
        .stat(oldDir)
        .then(stat => stat.isDirectory())
        .catch(() => false);
      if (!oldDirExists) {
        // Nothing on disk yet — just record the slug so it's used from now on.
        return await services.gitRepository.update(repo, { folderSlug: slug });
      }

      const newDirExists = await fs.promises
        .access(newDir)
        .then(() => true)
        .catch(() => false);
      if (newDirExists) {
        console.warn('[git] Skipping managed repo folder rename — target already exists:', newDir);
        return repo;
      }

      await fs.promises.rename(oldDir, newDir);
      return await services.gitRepository.update(repo, { folderSlug: slug });
    } catch (e) {
      console.warn('[git] Failed to give managed repo folder a readable name', e);
      return repo;
    }
  })();

  foldersBeingBackfilled.set(repo._id, promise);
  try {
    return await promise;
  } finally {
    foldersBeingBackfilled.delete(repo._id);
  }
}

/**
 * Creates a file system client for Git operations
 * Returns different clients based on whether we're working with a workspace or project
 *
 * @param projectId - The project ID
 * @param workspaceId - Optional workspace ID (if provided, uses workspace-specific client)
 * @param gitRepositoryId - The Git repository ID
 * @param directory - Optional user-chosen repo directory (resolved from DB when omitted)
 * @param folderSlug - Optional pre-fetched `GitRepository.folderSlug` (resolved from DB when omitted)
 * @returns File system client configured for the appropriate context
 */

async function getGitFSClient({
  projectId,
  workspaceId,
  gitRepositoryId,
  directory,
  folderSlug,
  requireExisting,
}: {
  projectId: string;
  workspaceId?: string;
  gitRepositoryId: string;
  directory?: string | null;
  folderSlug?: string | null;
  /**
   * When true, refuses to hand back an fs client for a user-owned folder
   * (`directory` set) that isn't currently on disk, throwing instead.
   *
   * Every `fsClient()` below `mkdir -p`s its base path on construction — fine
   * for a brand-new clone/adopt into a not-yet-existing folder, but for any
   * caller that's just *reading* an already-established repo (branch lookups,
   * the file-tree view, etc.) that eager mkdir would silently resurrect a
   * folder the user moved, renamed, or deleted outside Insomnia (or whose
   * drive is unmounted) — with no clone/relocate action from the user at all.
   * Callers that legitimately create the folder (clone, adopt, relocate)
   * must leave this unset. Irrelevant for app-managed folders, which are
   * always safe to lazily create.
   */
  requireExisting?: boolean;
}) {
  let dir = directory;
  let slug = folderSlug;
  if (dir === undefined) {
    const repo = await services.gitRepository.getById(gitRepositoryId);
    dir = repo?.directory ?? null;
    slug = repo?.folderSlug ?? null;
  }

  // Base directory where Git data is stored
  const baseDir = await getRepoBaseDir(gitRepositoryId, dir, slug);

  if (requireExisting && dir) {
    let isAvailable = false;
    try {
      isAvailable = (await fs.promises.stat(baseDir)).isDirectory();
    } catch {
      isAvailable = false;
    }
    if (!isAvailable) {
      throw new Error(
        `Repository folder not found at "${baseDir}". It may have been moved, renamed, or deleted outside Insomnia. Use "Move to another folder" to reconnect it to its new location.`,
      );
    }
  }

  // While a pull is in flight, GitVCS.pullWithConflictSupport collects
  // blocked writes via startCollectBlockedWrites to fold into that pull's own
  // result. Otherwise (branch checkout, clone, merge), report it as a file
  // problem so it's still visible via the Git-Sync dropdown's listener.
  let blockedWrites: BlockedWrite[] | null = null;
  // `relPath` is relative to whichever client's own base reported it (e.g.
  // the "other" data client below is rooted at `baseDir/other`, not
  // `baseDir`) — bind the handler to that base so the recorded absolute
  // path matches the real target.
  const makeOnBlockedWrite = (clientBase: string): BlockedWriteHandler => (relPath, message) => {
    if (blockedWrites) {
      blockedWrites.push({ relPath, message });
    } else {
      repoFileWatcherRegistry.reportWriteBlocked(gitRepositoryId, path.join(clientBase, relPath), relPath, message);
    }
  };
  const onBlockedWrite = makeOnBlockedWrite(baseDir);
  const collectBlockedWrites = {
    startCollectBlockedWrites: (target: BlockedWrite[]) => {
      blockedWrites = target;
    },
    stopCollectBlockedWrites: () => {
      blockedWrites = null;
    },
  };

  // Workspace FS Client - used when working with a specific workspace
  if (workspaceId) {
    // All app data is stored within a namespaced GIT_INSOMNIA_DIR directory at the root of the repository and is read/written from the local NeDB database
    const neDbClient = NeDBClient.createClient(workspaceId, projectId);

    // All git metadata in the GIT_INTERNAL_DIR directory is stored in a git/ directory on the filesystem
    const gitDataClient = fsClient(baseDir, onBlockedWrite);

    // All data outside the directories listed below will be stored in an 'other' directory. This is so we can support files that exist outside the ones the app is specifically in charge of.
    const otherBaseDir = path.join(baseDir, 'other');
    const otherDataClient = fsClient(otherBaseDir, makeOnBlockedWrite(otherBaseDir));

    // The routable FS client directs isomorphic-git to read/write from the database or from the correct directory on the file system while performing git operations.
    const routableFS = routableFSClient(otherDataClient, {
      [GIT_INSOMNIA_DIR]: neDbClient,
      [GIT_INTERNAL_DIR]: gitDataClient,
    });

    return { ...routableFS, ...collectBlockedWrites };
  }

  // Project FS Client
  // All git metadata in the GIT_INTERNAL_DIR directory is stored in a .git/ directory on the filesystem
  const gitDataClient = fsClient(baseDir, onBlockedWrite);

  // All files (YAML + non-YAML) are stored at the repository root so that
  // native Git tools can operate directly on the repository directory.
  // The RepoFileWatcher is solely responsible for syncing YAML ↔ NeDB.
  const diskClient = fsClient(baseDir, onBlockedWrite);

  // The routable FS client routes prefix-matched paths (e.g. .git) to
  // specialised FS clients; everything else goes to the disk client.
  const routableFS = projectRoutableFSClient(diskClient, {
    [GIT_INTERNAL_DIR]: gitDataClient,
  });

  return { ...routableFS, ...collectBlockedWrites };
}

/**
 * Validate that the stored Git credential is currently accepted by the remote.
 *
 * For GitHub credentials the GitHub REST API (`GET /user`) is used because the
 * git wire protocol (`listServerRefs`) can succeed anonymously on public repos
 * even after a token has been revoked or a GitHub App has been uninstalled.
 * The REST endpoint reliably returns HTTP 401 in those cases.
 *
 * For providers that do not implement `validateCredentials` we fall back to
 * `fetchRemoteBranches`, which uses the git wire protocol and performs a
 * basic authentication check against the remote.
 *
 * Throws an error starting with `HTTP Error: 4xx` on auth failures so the
 * existing `shouldShowHttp40OAuthReauthHint` banner logic is triggered.
 */
async function validateGitCredentials({
  credentialsId,
  uri,
}: {
  credentialsId?: string | null;
  uri: string;
}): Promise<void> {
  if (!credentialsId) return;

  const credentials = await services.gitCredentials.getById(credentialsId);
  if (!credentials) return;

  if (!models.gitCredentials.isGitCredentialsV2(credentials)) {
    // V1 (legacy) credentials may have provider 'githubapp', which is no longer
    // registered. Falling back to fetchRemoteBranches would silently "pass" on
    // public repos even when the token has been revoked, so we bail with a clear error.
    throw new Error('Legacy git credentials are no longer supported. Please re-authenticate.');
  }

  const provider = gitRemoteProviderRegistry.get(credentials.provider);

  await (provider?.validateCredentials
    ? provider.validateCredentials(credentials)
    : fetchRemoteBranches({ uri: parseGitToHttpsURL(uri), credentialsId }));
}

export async function validateGitRepositoryCredentials({
  projectId,
  workspaceId,
}: {
  projectId: string;
  workspaceId?: string;
}): Promise<{ errors?: string[] }> {
  try {
    const gitRepository = await getGitRepository({ projectId, workspaceId });
    await validateGitCredentials({
      credentialsId: gitRepository.credentialsId,
      uri: gitRepository.uri,
    });
    return {};
  } catch (e) {
    const errorMessage = e instanceof Error ? e.message : 'Error validating git credentials.';
    return { errors: [errorMessage] };
  }
}

/**
 * Validates a credential by its ID without requiring a repo URI.
 * Works for OAuth providers (GitHub, GitLab) which have a dedicated validate endpoint.
 * PAT/custom credentials are skipped since they require a repo URI to validate.
 */
export async function validateGitCredentialById({
  credentialsId,
}: {
  credentialsId: string;
}): Promise<{ errors?: string[] }> {
  try {
    const credentials = await services.gitCredentials.getById(credentialsId);
    if (!credentials) {
      return { errors: ['Credential not found.'] };
    }
    if (!models.gitCredentials.isGitCredentialsV2(credentials)) {
      return { errors: ['Legacy git credentials are no longer supported. Please re-authenticate.'] };
    }
    const provider = gitRemoteProviderRegistry.get(credentials.provider);
    if (provider?.validateCredentials) {
      await provider.validateCredentials(credentials);
    }
    return {};
  } catch (e) {
    const errorMessage = e instanceof Error ? e.message : 'Error validating git credentials.';
    return { errors: [errorMessage] };
  }
}

export async function loadGitRepository({ projectId, workspaceId }: { projectId: string; workspaceId?: string }) {
  try {
    const gitRepository = await getGitRepository({ workspaceId, projectId });

    const baseDir = await getRepoBaseDir(gitRepository._id, gitRepository.directory, gitRepository.folderSlug);

    // For a user-owned folder, detect that it has been moved/renamed/deleted (or
    // its drive unmounted) BEFORE creating the FS client — `fsClient` auto-creates
    // its base dir, which would silently resurrect a deleted folder as empty and
    // let the watcher wipe the database. We surface an "unavailable" state and let
    // the user re-locate or remove the project; we never auto-remove it.
    if (gitRepository.directory) {
      let isAvailable = false;
      try {
        isAvailable = (await fs.promises.stat(gitRepository.directory)).isDirectory();
      } catch {
        isAvailable = false;
      }
      if (!isAvailable) {
        return {
          errors: [
            `Repository folder not found at "${gitRepository.directory}". It may have been moved, renamed, or deleted, or its drive may not be mounted.`,
          ],
          repositoryUnavailable: true,
          directory: gitRepository.directory,
          gitRepository,
        };
      }
    }

    const bufferId = await database.bufferChanges();
    const fsClient = await getGitFSClient({
      gitRepositoryId: gitRepository._id,
      projectId,
      workspaceId,
      directory: gitRepository.directory,
      folderSlug: gitRepository.folderSlug,
      requireExisting: true,
    });

    if (GitVCS.isInitializedForRepo(gitRepository._id) && !gitRepository.needsFullClone) {
      let legacyInsomniaWorkspace;
      if (!workspaceId) {
        legacyInsomniaWorkspace = await containsLegacyInsomniaDir({ fsClient });
        // Ensure watcher is running (idempotent)
        await repoFileWatcherRegistry.startWatcher(gitRepository._id, baseDir, projectId);
      }

      return {
        branch: await GitVCS.getCurrentBranch(),
        branches: await GitVCS.listBranches(),
        gitRepository: gitRepository,
        legacyInsomniaWorkspace,
        branchRemoteInfo: {
          ...(await GitVCS.getBranchRemoteInfo()),
          remotes: await GitVCS.listRemotes(),
        },
      };
    }

    // Init VCS
    const { credentialsId, uri } = gitRepository;
    if (gitRepository.needsFullClone) {
      await GitVCS.initFromClone({
        repoId: gitRepository._id,
        url: uri,
        credentialsId,
        directory: GIT_CLONE_DIR,
        fs: fsClient,
        gitDirectory: GIT_INTERNAL_DIR,
        repoPath: baseDir,
      });

      await services.gitRepository.update(gitRepository, {
        needsFullClone: false,
      });
    } else {
      await GitVCS.init({
        repoId: gitRepository._id,
        uri,
        directory: GIT_CLONE_DIR,
        fs: fsClient,
        gitDirectory: GIT_INTERNAL_DIR,
        credentialsId,
        legacyDiff: Boolean(workspaceId),
        repoPath: baseDir,
      });

      // GitVCS.init() opens the local repo without a network call, so explicitly
      // verify credentials here to surface revoked tokens as HTTP 4xx errors.
      // Local-only repositories have no remote to validate.
      if (uri) {
        await validateGitCredentials({ credentialsId, uri });
      }
    }

    // Configure basic info
    await GitVCS.setAuthor();
    if (uri) {
      await GitVCS.addRemote(uri);
    }

    // Start file watcher for project-scoped repos so external YAML edits
    // (native git CLI, VS Code, etc.) flow back into the database.
    // The watcher automatically imports all YAML files during creation.
    if (!workspaceId) {
      await repoFileWatcherRegistry.startWatcher(gitRepository._id, baseDir, projectId);
    }

    let legacyInsomniaWorkspace;
    if (!workspaceId) {
      legacyInsomniaWorkspace = await containsLegacyInsomniaDir({ fsClient });
    }

    await database.flushChanges(bufferId);

    return {
      branch: await GitVCS.getCurrentBranch(),
      branches: await GitVCS.listBranches(),
      gitRepository,
      legacyInsomniaWorkspace,
      branchRemoteInfo: {
        ...(await GitVCS.getBranchRemoteInfo()),
        remotes: await GitVCS.listRemotes(),
      },
    };
  } catch (e) {
    const errorMessage = e instanceof Error ? e.message : 'Error while fetching git repository.';
    return {
      errors: [errorMessage],
    };
  }
}

export type GitBranchesLoaderData =
  | {
      branches: string[];
      remoteBranches: string[];
    }
  | {
      errors: string[];
    };

export const getGitBranches = async ({
  projectId,
  workspaceId,
}: {
  projectId: string;
  workspaceId?: string;
}): Promise<GitBranchesLoaderData> => {
  try {
    await getGitRepository({ projectId, workspaceId });
    const branches = await GitVCS.listBranches();
    const remoteBranches = await GitVCS.fetchRemoteBranches();

    return {
      branches,
      remoteBranches,
    };
  } catch (e) {
    const errorMessage = e instanceof Error ? e.message : 'Could not fetch remote branches.';
    return {
      errors: [errorMessage],
    };
  }
};

export const gitFetchAction = async ({
  projectId,
  workspaceId,
  background = false,
}: {
  projectId: string;
  workspaceId?: string;
  /** Periodic fetch without user action: must not start interactive sign-ins. */
  background?: boolean;
}) => {
  try {
    await assertBranchOnOrigin('fetch');
    const gitRepository = await getGitRepository({ projectId, workspaceId });
    await GitVCS.fetch({
      singleBranch: true,
      depth: 1,
      credentialsId: gitRepository.credentialsId,
      interactive: !background,
    });

    return {
      errors: [],
      success: true,
    };
  } catch (e) {
    console.error(e);
    if (
      e instanceof Errors.UserCanceledError ||
      (e instanceof Errors.HttpError && (e.data.statusCode === 401 || e.data.statusCode === 403))
    ) {
      return {
        errors: [GitVCSOperationErrors.AuthenticationRequiredError],
      };
    }
    return {
      errors: ['Failed to fetch from remote'],
    };
  }
};

export const gitLogLoader = async ({ projectId, workspaceId }: { projectId: string; workspaceId?: string }) => {
  try {
    await getGitRepository({ projectId, workspaceId });
    const log = await GitVCS.log({ depth: 35 });

    return {
      log,
    };
  } catch (e) {
    console.error(e);
    return {
      log: [],
      errors: ['Failed to fetch log'],
    };
  }
};

export interface ChangeEntry {
  name: string;
  path: string;
  status: Status;
  type: GitFileStatus;
  symbol: GitFileStatusSymbol;
  originHasUnknownFields?: boolean;
}

export interface GitChangesLoaderData {
  changes: {
    staged: ChangeEntry[];
    unstaged: ChangeEntry[];
  };
  branch: string;
  gitRepository?: GitRepository | null;
  errors?: string[];
}

export const gitChangesLoader = async ({
  projectId,
  workspaceId,
}: {
  projectId: string;
  workspaceId?: string;
}): Promise<GitChangesLoaderData> => {
  try {
    const gitRepository = await getGitRepository({ projectId, workspaceId });
    // Flush DB changes to disk before checking git status
    await repoFileWatcherRegistry.flushNow(gitRepository._id);
    const branch = await GitVCS.getCurrentBranch();

    const { changes, hasUncommittedChanges } = await getGitChanges();

    await services.gitRepository.update(gitRepository, {
      hasUncommittedChanges,
    });

    // Check HEAD version of YAML files containing unknown fields.
    const addUnknownFieldsCheck = async (entries: ChangeEntry[]) =>
      Promise.all(
        entries.map(async entry => {
          if (!entry.path.endsWith('.yaml') || entry.type === 'deleted') {
            return entry;
          }
          const originContents = await GitVCS.readFileAtHead(entry.path);
          let originHasUnknownFields = false;
          if (originContents) {
            try {
              const document = parse(migrateToLatestYaml(originContents));
              // Only Insomnia files carry unknown fields; unrelated YAML (e.g. OpenAPI specs) must not be flagged.
              if (InsomniaFileSchema.safeParse(document).success) {
                originHasUnknownFields = checkStrictSchemaMatch(InsomniaFileSchema, document).mismatch;
              }
            } catch {
              originHasUnknownFields = false;
            }
          }
          return {
            ...entry,
            originHasUnknownFields,
          };
        }),
      );

    return {
      branch,
      changes: {
        staged: await addUnknownFieldsCheck(changes.staged),
        unstaged: await addUnknownFieldsCheck(changes.unstaged),
      },
      gitRepository,
    };
  } catch {
    return {
      branch: '',
      changes: {
        staged: [],
        unstaged: [],
      },
      errors: ['Failed to get changes'],
    };
  }
};

export interface GitCanPushLoaderData {
  canPush: boolean;
}

export const canPushLoader = async ({
  projectId,
  workspaceId,
}: {
  projectId: string;
  workspaceId?: string;
}): Promise<GitCanPushLoaderData> => {
  try {
    const { isOrigin } = await GitVCS.getBranchRemoteInfo();
    if (!isOrigin) {
      return { canPush: false };
    }
    let hasUnpushedChanges = false;
    const gitRepository = await getGitRepository({ workspaceId, projectId });
    hasUnpushedChanges = await GitVCS.canPush(gitRepository.credentialsId);

    await services.gitRepository.update(gitRepository, {
      hasUnpushedChanges,
    });

    return { canPush: hasUnpushedChanges };
  } catch {
    return { canPush: false };
  }
};

async function containsLegacyInsomniaDir({ fsClient }: { fsClient: PromiseFsClient }): Promise<
  | {
      scope: WorkspaceScope;
      name: string;
      path: string;
    }
  | undefined
> {
  try {
    const legacyInsomniaFolderStat = await fsClient.promises.lstat(GIT_INSOMNIA_DIR_NAME);

    if (!legacyInsomniaFolderStat.isDirectory()) {
      return;
    }

    const legacyInsomniaWorkspaceFolderPath = path.join(GIT_INSOMNIA_DIR_NAME, models.workspace.type);

    const [workspaceFile] = await fsClient.promises.readdir(legacyInsomniaWorkspaceFolderPath);
    const workspaceFilePath = path.join(legacyInsomniaWorkspaceFolderPath, workspaceFile);

    const workspaceFileContents = await fsClient.promises.readFile(workspaceFilePath, 'utf8');
    const workspaceDocument = YAML.parse(workspaceFileContents);

    const workspaceName = workspaceDocument.name || 'Untitled';
    const workspaceScope = workspaceDocument.scope;

    return {
      name: workspaceName,
      scope: workspaceScope,
      path: GIT_INSOMNIA_DIR_NAME,
    };
  } catch {
    return;
  }
}

/**
 * The legacy git sync functionality stores one `.insomnia` directory in the root of the repository.
 * The structure looks like this:
 *
 * ROOT_REPOSITORY_DIR/
 * └── .insomnia/
 *     ├── Workspace/
 *     │   └── wrk-{{UUID}}.yaml
 *     ├── Request/
 *     │   ├── req-{{UUID}}.yaml
 *     │   └── req-{{UUID}}.yaml
 *     └── OtherModel/
 *         └── other-{{UUID}}.yaml
 *
 * All entities are stored inside a subdirectory named after the model it represents (e.g., `Request`),
 * and each file is named with the database ID as its name, with the `.yaml` extension.
 *
 * This function migrates the legacy structure to the new v5 file format.
 *
 * @param fsClient - File system client for reading the repository
 * @param projectId - The project ID to associate migrated workspaces with
 * @returns Object containing changes made during migration or errors
 */
export async function importLegacyInsomniaFolder({
  fsClient,
  projectId,
}: {
  fsClient: PromiseFsClient;
  projectId: string;
}) {
  const changes: { path: string; status: Status }[] = [];
  try {
    // Check if the legacy .insomnia directory exists
    const legacyInsomniaFolderStat = await fsClient.promises.lstat(GIT_INSOMNIA_DIR_NAME);

    if (!legacyInsomniaFolderStat.isDirectory()) {
      return {};
    }

    // Get all model type folders (Workspace, Request, etc.)
    const legacyInsomniaModelFolders = await fsClient.promises.readdir(GIT_INSOMNIA_DIR_NAME);

    const legacyInsomniaFiles: { filePath: string; type: string }[] = [];

    // Recursively collect all YAML files from each model folder
    for (const folder of legacyInsomniaModelFolders) {
      const folderPath = path.join(GIT_INSOMNIA_DIR_NAME, folder);
      const folderStat = await fsClient.promises.lstat(folderPath);

      if (folderStat.isDirectory()) {
        const folderFiles = await fsClient.promises.readdir(folderPath);

        for (const file of folderFiles) {
          const filePath = path.join(folderPath, file);
          const fileStat = await fsClient.promises.lstat(filePath);

          if (fileStat.isFile()) legacyInsomniaFiles.push({ filePath, type: folder });
        }
      }
    }

    if (legacyInsomniaFiles.length === 0) {
      return {};
    }

    // Process each legacy file and migrate it to the database
    for (const legacyInsomniaFile of legacyInsomniaFiles) {
      const fileContents = await fsClient.promises.readFile(legacyInsomniaFile.filePath, 'utf8');

      const type = legacyInsomniaFile.type;

      // Skip the file if there is a conflict marker (Git merge conflict)
      if (fileContents.split('\n').includes('=======')) {
        return {
          errors: [`File ${legacyInsomniaFile.filePath} contains a merge conflict`],
        };
      }

      // Parse the YAML file to get the document
      const doc: BaseModel = YAML.parse(fileContents);

      // Validate that the document ID matches the file path
      if (!legacyInsomniaFile.filePath.includes(doc._id)) {
        throw new Error(`Doc _id does not match file path [${doc._id} - ${legacyInsomniaFile.filePath}]`);
      }

      // Validate that the document type matches the folder name
      if (type !== doc.type) {
        throw new Error(`Doc type does not match file path [${doc.type} != ${type || 'null'}]`);
      }

      // Only types explicitly marked as syncable may be migrated from a legacy
      // .insomnia folder. A folder named after a non-syncable/global-singleton
      // type (e.g. Settings) is skipped, even though its path and id/type
      // fields are well-formed.
      if (!models.canSync(doc)) {
        console.log(`[git] Ignoring non-syncable document type ${doc.type} at ${legacyInsomniaFile.filePath}`);
        continue;
      }

      // Special handling for workspaces: ensure they're associated with the correct project
      if (models.workspace.isWorkspace(doc)) {
        console.log('[git] setting workspace parent to be that of the active project', {
          original: doc.parentId,
          new: projectId,
        });
        // Whenever we write a workspace into nedb we should set the parentId to be that of the current project
        // This is because the parentId (or a project) is not synced into git, so it will be cleared whenever git writes the workspace into the db, thereby removing it from the project on the client
        // In order to reproduce this bug, comment out the following line, then clone a repository into a local project, then open the workspace, you'll notice it will have moved into the default project
        doc.parentId = projectId;

        // Create workspace metadata and set the new Git file path
        const workspaceMeta = await services.workspaceMeta.getOrCreateByParentId(doc._id);

        const gitFilePath = `insomnia.${doc._id}.yaml`;
        await services.workspaceMeta.update(workspaceMeta, { gitFilePath });

        // Track the change for Git staging
        changes.push({
          path: gitFilePath,
          status: [0, 1, 0], // Added to working directory
        });
      }

      // Update the document in the database
      await database.update(doc);

      // Track the removal of the legacy file
      changes.push({
        path: legacyInsomniaFile.filePath,
        // It existed and was removed from the git repository
        status: [1, 0, 1], // Deleted from working directory
      });
    }

    // Remove the legacy folder
    await fsClient.promises.rmdir(GIT_INSOMNIA_DIR_NAME, { recursive: true });

    return {
      changes,
    };
  } catch (e) {
    return {
      errors: [`Failed to import legacy Insomnia folder: ${e.message}`],
    };
  }
}

async function isInsomniaFile(fullPath: string, fsClient: PromiseFsClient) {
  if (!fullPath.endsWith('.yaml')) {
    return false;
  }

  const fileContents = await fsClient.promises.readFile(fullPath, 'utf8');
  const fileTypeStr = fileContents.split('\n')[0].trim();
  const doesFileContainInsomniaV5FormatTypeString = InsomniaFileTypeValues.some(fileType =>
    fileTypeStr.includes(fileType),
  );

  return doesFileContainInsomniaV5FormatTypeString;
}

// Recursively finds all .yaml files in a repository that are Insomnia files and returns their paths relative to the repo root.
// Insomnia files are defined as files that contain the string 'insomnia.rest' in the first line.
const recursivelyFindInsomniaFiles = async (
  fsClient: PromiseFsClient,
  dir: string,
  files: string[] = [],
): Promise<string[]> => {
  const dirFiles = await fsClient.promises.readdir(dir);
  for (const file of dirFiles) {
    const repoRelativePath = path.join(dir, file);
    const isDirectory = (await fsClient.promises.stat(repoRelativePath)).isDirectory();

    if (isDirectory) {
      await recursivelyFindInsomniaFiles(fsClient, repoRelativePath, files);
    }

    if (!isDirectory && (await isInsomniaFile(repoRelativePath, fsClient))) {
      files.push(repoRelativePath);
    }
  }

  return files;
};

// Actions
export const initGitRepoCloneAction = async ({
  organizationId,
  uri,
  credentialsId,
  ref,
}: {
  organizationId: string;
  uri: string;
  credentialsId?: string;
  ref?: string;
}): Promise<
  | {
      files: {
        scope: WorkspaceScope;
        name: string;
        path: string;
        hasUnknownFields?: boolean;
      }[];
      legacyInsomniaFile?: {
        scope: WorkspaceScope;
        name: string;
      };
    }
  | {
      errors: string[];
    }
> => {
  const policy = await enforceGitRepoPolicy({ organizationId, uri });
  if (policy.errors) {
    return { errors: policy.errors };
  }

  const repoSettingsPatch: Partial<GitRepository> = {};
  repoSettingsPatch.uri = parseGitToHttpsURL(uri);

  repoSettingsPatch.credentialsId = credentialsId;

  repoSettingsPatch.needsFullClone = true;

  const inMemoryFsClient = MemClient.createClient();

  try {
    await shallowClone({
      ref,
      fsClient: inMemoryFsClient,
      gitRepository: repoSettingsPatch as GitRepository,
    });
  } catch (e) {
    console.error(e);

    if (e instanceof Errors.HttpError) {
      return {
        errors: [`${e.message}, ${e.data.response}`],
      };
    }

    return {
      errors: [e.message],
    };
  }

  const insomniaFiles = await recursivelyFindInsomniaFiles(inMemoryFsClient, GIT_CLONE_DIR);
  // Get all files that start with 'insomnia.' recursively in the root directory

  const files: {
    scope: WorkspaceScope;
    name: string;
    path: string;
    hasUnknownFields?: boolean;
  }[] = [];

  for (const file of insomniaFiles) {
    const fileContents = await inMemoryFsClient.promises.readFile(path.join(GIT_CLONE_DIR, file), 'utf8');
    // Apply schema migration before parsing to handle older schema versions
    const migratedContents = migrateToLatestYaml(fileContents);
    const yamlDocument = parse(migratedContents);
    const fileSchemaParser = InsomniaFileSchema.safeParse(yamlDocument);
    // Validate that the file conforms to the Insomnia file schema
    if (fileSchemaParser.success) {
      const insomniaFile = fileSchemaParser.data;
      files.push({
        scope: insomniaSchemaTypeToScope(insomniaFile.type),
        name: insomniaFile.name || 'Untitled',
        path: file,
        hasUnknownFields: checkStrictSchemaMatch(InsomniaFileSchema, yamlDocument).mismatch,
      });
    }
  }

  const legacyInsomniaFile = await containsLegacyInsomniaDir({ fsClient: inMemoryFsClient });

  if (legacyInsomniaFile) {
    // Add the legacy Insomnia file on the top of the list
    files.unshift(legacyInsomniaFile);
  }

  return { files };
};

export const cloneGitRepoAction = async ({
  organizationId,
  projectId,
  cloneIntoProjectId,
  credentialsId,
  name,
  uri,
  ref,
  selectedAuthorEmail,
  directory,
}: {
  organizationId: string;
  projectId?: string;
  cloneIntoProjectId?: string;
  credentialsId: string | null;
  name?: string;
  uri: string;
  ref?: string;
  selectedAuthorEmail?: string | null;
  /**
   * Optional absolute path to a user-chosen folder to clone into. When omitted,
   * the repository is stored in the app-managed location.
   */
  directory?: string | null;
}) => {
  try {
    const policy = await enforceGitRepoPolicy({ organizationId, uri });
    if (policy.errors) {
      return { errors: policy.errors };
    }
    if (policy.unverified) {
      notifyGitRepoPolicyUnverified();
    }

    const repoSettingsPatch: Partial<GitRepository> = {};
    repoSettingsPatch.uri = parseGitToHttpsURL(uri);

    repoSettingsPatch.credentialsId = credentialsId;
    if (selectedAuthorEmail !== undefined) {
      repoSettingsPatch.selectedAuthorEmail = selectedAuthorEmail;
    }

    // When a user-chosen clone location is provided, validate it and guard
    // against two projects targeting the same folder.
    if (directory) {
      if (!path.isAbsolute(directory)) {
        return { errors: ['Clone location must be an absolute path.'] };
      }
      const resolvedDirectory = path.resolve(directory);

      const existing = await services.gitRepository.getByDirectory(resolvedDirectory);
      if (existing) {
        return {
          errors: [`A project is already connected to this folder: ${resolvedDirectory}`],
        };
      }

      repoSettingsPatch.directory = resolvedDirectory;
    }

    let provider = 'custom';
    if (credentialsId) {
      const credentials = await services.gitCredentials.getById(credentialsId);
      invariant(credentials, 'Git Credentials not found');
      if (!models.gitCredentials.isGitCredentialsV2(credentials)) {
        throw new Error('Invalid Git Credentials');
      }
      provider = credentials.provider;
    }

    if (!projectId) {
      trackAnalyticsEvent(AnalyticsEvent.vcsSyncStart, {
        ...vcsEventProperties('git', 'clone'),
        provider,
        repoId: repoSettingsPatch._id,
      });
      repoSettingsPatch.needsFullClone = true;

      const inMemoryFsClient = MemClient.createClient();

      let providerName = 'custom';
      if (repoSettingsPatch.credentialsId) {
        const credentials = await services.gitCredentials.getById(repoSettingsPatch.credentialsId);
        invariant(credentials, 'Git Credentials not found');
        providerName = credentials.provider;
      }

      try {
        await shallowClone({
          ref,
          fsClient: inMemoryFsClient,
          gitRepository: repoSettingsPatch as GitRepository,
        });
      } catch (e) {
        console.error(e);

        if (e instanceof Errors.HttpError) {
          return {
            errors: [`${e.message}, ${e.data.response}`],
            gitRepository: repoSettingsPatch,
          };
        }

        return {
          errors: [e.message],
          gitRepository: repoSettingsPatch,
        };
      }

      const rootDirFiles: string[] = await inMemoryFsClient.promises.readdir(GIT_CLONE_DIR);
      const insomniaFiles = rootDirFiles.filter(fileOrFolder => fileOrFolder.startsWith('insomnia.'));
      const insomniaFilesIds = insomniaFiles.map(file => file.split('.')[1]);

      if (insomniaFilesIds.length > 0) {
        // Check for existing workspaces with the same IDs (currently commented out)
        const existingWorkspaces = await services.workspace.list({
          _id: { $in: insomniaFilesIds },
        });

        if (existingWorkspaces.length > 0) {
          return {
            errors: ['The repository being cloned contains workspaces that already exist in Insomnia.'],
          };
        }
      }
      const bufferId = await database.bufferChanges();

      let gitRepository = await services.gitRepository.create(repoSettingsPatch);

      async function getProject() {
        if (cloneIntoProjectId) {
          const project = await services.project.getById(cloneIntoProjectId);
          invariant(project, 'Project not found');

          await services.project.update(project, {
            remoteId: null,
            gitRepositoryId: models.project.toProtectedRepoId(gitRepository._id),
          });

          return project;
        }

        const project = await services.project.create({
          name: name || gitRepository.uri.split('/').pop() || 'New Git Project',
          parentId: organizationId,
          gitRepositoryId: models.project.toProtectedRepoId(gitRepository._id),
        });

        return project;
      }

      const project = await getProject();

      // Give the app-managed folder a readable name derived from the project's
      // name up front, instead of leaving it as the bare-id `git_<hex>` folder
      // until the next app-startup backfill pass (see `backfillManagedFolderSlug`).
      // Irrelevant when the user picked a `directory` — that folder name is theirs.
      if (!gitRepository.directory) {
        const slug = slugify(project.name);
        if (slug) {
          gitRepository = await services.gitRepository.update(gitRepository, { folderSlug: slug });
        }
      }

      const fsClient = await getGitFSClient({
        projectId: project._id,
        gitRepositoryId: gitRepository._id,
        directory: gitRepository.directory,
        folderSlug: gitRepository.folderSlug,
      });

      const repoBaseDir = await getRepoBaseDir(gitRepository._id, gitRepository.directory, gitRepository.folderSlug);

      if (gitRepository.needsFullClone) {
        // The watcher isn't started until after this block, so blocked-write
        // reports would otherwise be dropped silently (reportWriteBlocked is
        // a no-op with no watcher registered yet). Collect them directly so
        // a clone whose commit holds an escaping symlink/path is reported as
        // a failure instead of silently dropping the file and reporting success.
        const cloneBlockedWrites: BlockedWrite[] = [];
        fsClient.startCollectBlockedWrites(cloneBlockedWrites);
        try {
          await GitVCS.initFromClone({
            repoId: gitRepository._id,
            url: uri,
            credentialsId: gitRepository.credentialsId,
            directory: GIT_CLONE_DIR,
            fs: fsClient,
            gitDirectory: GIT_INTERNAL_DIR,
            ref,
            repoPath: repoBaseDir,
          });
        } finally {
          fsClient.stopCollectBlockedWrites();
        }

        if (cloneBlockedWrites.length > 0) {
          const errors =
            cloneBlockedWrites.length === 1
              ? [`Blocked write outside the repository: ${path.basename(cloneBlockedWrites[0].relPath)}`]
              : [`Blocked ${cloneBlockedWrites.length} writes outside the repository`];
          return { errors, gitRepository: repoSettingsPatch };
        }

        await services.gitRepository.update(gitRepository, {
          needsFullClone: false,
        });
      } else {
        await GitVCS.init({
          repoId: gitRepository._id,
          uri,
          directory: GIT_CLONE_DIR,
          fs: fsClient,
          gitDirectory: GIT_INTERNAL_DIR,
          credentialsId: gitRepository.credentialsId,
          repoPath: repoBaseDir,
        });
      }

      await GitVCS.setAuthor();
      await GitVCS.addRemote(uri);

      const hasLegacyInsomniaDir = await containsLegacyInsomniaDir({ fsClient: inMemoryFsClient });
      if (hasLegacyInsomniaDir) {
        await migrateLegacyInsomniaFolderToFile({ projectId: project._id });
      }

      // Start watcher — it automatically imports all YAML files during creation
      const cloneBaseDir = repoBaseDir;

      // If the project already has a ruleset in the DB (e.g. cloud → git migration),
      // write it to disk now so its mtime is newer than the cloned file. This ensures
      // the cloud ruleset is preserved and it shows up as a diff in the commit modal rather than being silently replaced by the repo's file.
      const existingRuleset = await services.projectLintRuleset.getByParentId(project._id);
      if (existingRuleset) {
        const rulesetPath = path.join(cloneBaseDir, '.spectral.yaml');
        await writeFileWithinDir(cloneBaseDir, rulesetPath, existingRuleset.rulesetContent);
      }

      await repoFileWatcherRegistry.startWatcher(gitRepository._id, cloneBaseDir, project._id);

      const updateRepository = await services.gitRepository.getById(gitRepository._id);
      invariant(updateRepository, 'Git Repository not found');

      await services.gitRepository.update(updateRepository, {
        cachedGitLastCommitTime: Date.now(),
        cachedGitRepositoryBranch: await GitVCS.getCurrentBranch(),
      });

      await database.flushChanges(bufferId);
      trackAnalyticsEvent(AnalyticsEvent.vcsSyncComplete, {
        ...vcsEventProperties('git', 'clone'),
        providerName,
        repoId: repoSettingsPatch._id,
      });

      return {
        organizationId,
        projectId: project._id,
      };
    }

    const project = await services.project.getById(projectId);
    invariant(project, 'Project not found');

    // Give the app-managed folder a readable name up front (see the
    // `folderSlug`-at-clone-time comment above) — irrelevant when the user
    // picked a `directory`.
    if (!repoSettingsPatch.directory) {
      const slug = slugify(project.name);
      if (slug) {
        repoSettingsPatch.folderSlug = slug;
      }
    }

    trackAnalyticsEvent(AnalyticsEvent.vcsSyncStart, {
      ...vcsEventProperties('git', 'clone'),
      provider,
      repoId: repoSettingsPatch._id,
    });
    repoSettingsPatch.needsFullClone = true;

    const inMemoryFsClient = MemClient.createClient();

    try {
      await shallowClone({
        ref,
        fsClient: inMemoryFsClient,
        gitRepository: repoSettingsPatch as GitRepository,
      });
    } catch (e) {
      console.error(e);

      if (e instanceof Errors.HttpError) {
        return {
          errors: [`${e.message}, ${e.data.response}`],
        };
      }

      return {
        errors: [e.message],
      };
    }

    const containsInsomniaDir = async (fsClient: Record<string, any>): Promise<boolean> => {
      const rootDirs: string[] = await fsClient.promises.readdir(GIT_CLONE_DIR);
      return rootDirs.includes(GIT_INSOMNIA_DIR_NAME);
    };

    const containsInsomniaWorkspaceDir = async (fsClient: Record<string, any>): Promise<boolean> => {
      if (!(await containsInsomniaDir(fsClient))) {
        return false;
      }

      const rootDirs: string[] = await fsClient.promises.readdir(GIT_INSOMNIA_DIR);
      return rootDirs.includes(models.workspace.type);
    };

    // Stop the DB from pushing updates to the UI temporarily
    const bufferId = await database.bufferChanges();
    let workspaceId = '';
    let scope: 'design' | 'collection' = models.workspace.WorkspaceScopeKeys.design;
    // If no workspace exists we create a new one
    if (!(await containsInsomniaWorkspaceDir(inMemoryFsClient))) {
      // Create a new workspace

      const workspace = await services.workspace.create({
        name: repoSettingsPatch.uri?.split('/').pop(),
        scope: scope,
        parentId: project._id,
        description: `Insomnia Workspace for ${repoSettingsPatch.uri}}`,
      });
      await services.apiSpec.getOrCreateForParentId(workspace._id);

      trackAnalyticsEvent(AnalyticsEvent.vcsSyncComplete, {
        ...vcsEventProperties('git', 'clone', 'no directory found'),
        providerName: provider,
        repoId: repoSettingsPatch._id,
      });

      workspaceId = workspace._id;

      const newRepo = await services.gitRepository.create(repoSettingsPatch);
      const meta = await services.workspaceMeta.getOrCreateByParentId(workspaceId);
      await services.workspaceMeta.update(meta, {
        gitRepositoryId: newRepo._id,
      });
    } else {
      // Clone all entities from the repository
      const workspaceBase = path.join(GIT_INSOMNIA_DIR, models.workspace.type);
      const workspaces = await inMemoryFsClient.promises.readdir(workspaceBase);

      if (workspaces.length === 0) {
        trackAnalyticsEvent(AnalyticsEvent.vcsSyncComplete, {
          ...vcsEventProperties('git', 'clone', 'no workspaces found'),
          providerName: provider,
          repoId: repoSettingsPatch._id,
        });

        return {
          errors: ['No workspaces found in repository'],
        };
      }

      if (workspaces.length > 1) {
        trackAnalyticsEvent(AnalyticsEvent.vcsSyncComplete, {
          ...vcsEventProperties('git', 'clone', 'multiple workspaces found'),
          providerName: provider,
          repoId: repoSettingsPatch._id,
        });

        return {
          errors: ['Multiple workspaces found in repository. Expected one.'],
        };
      }

      // Only one workspace
      const workspacePath = path.join(workspaceBase, workspaces[0]);
      const workspaceJson = await inMemoryFsClient.promises.readFile(workspacePath);
      const workspace = YAML.parse(workspaceJson.toString());
      workspaceId = workspace._id;
      scope =
        workspace.scope === models.workspace.WorkspaceScopeKeys.collection
          ? models.workspace.WorkspaceScopeKeys.collection
          : models.workspace.WorkspaceScopeKeys.design;
      // Check if the workspace already exists
      const existingWorkspace = await services.workspace.getById(workspace._id);

      if (existingWorkspace) {
        const project = await services.project.getById(existingWorkspace.parentId);
        if (!project) {
          return {
            errors: [
              'It seems that the repository being cloned is connected to an orphaned workspace. Please move that workspace to a project and try again.',
            ],
          };
        }

        const organizationId = project?.parentId;

        return {
          existingWorkspace: {
            organizationId,
            workspaceId: existingWorkspace._id,
            projectId: project._id,
          },
        };
      }

      // Store GitRepository settings and set it as active
      const gitRepository = await services.gitRepository.create(repoSettingsPatch);
      const meta = await services.workspaceMeta.getOrCreateByParentId(workspaceId);
      await services.workspaceMeta.update(meta, {
        gitRepositoryId: gitRepository._id,
      });

      const routableFS = await getGitFSClient({
        projectId,
        workspaceId,
        gitRepositoryId: gitRepository._id,
      });
      const wsRepoBaseDir = await getRepoBaseDir(gitRepository._id);

      // Configure basic info
      if (gitRepository.needsFullClone) {
        await GitVCS.initFromClone({
          repoId: gitRepository._id,
          url: uri,
          credentialsId: gitRepository.credentialsId,
          directory: GIT_CLONE_DIR,
          fs: routableFS,
          gitDirectory: GIT_INTERNAL_DIR,
          repoPath: wsRepoBaseDir,
        });

        await services.gitRepository.update(gitRepository, {
          needsFullClone: false,
        });
      } else {
        await GitVCS.init({
          repoId: gitRepository._id,
          uri,
          directory: GIT_CLONE_DIR,
          fs: routableFS,
          gitDirectory: GIT_INTERNAL_DIR,
          credentialsId: gitRepository.credentialsId,
          legacyDiff: true,
          repoPath: wsRepoBaseDir,
        });
      }

      await GitVCS.setAuthor();
      await GitVCS.addRemote(uri);
    }

    // Flush DB changes
    await database.flushChanges(bufferId);
    trackAnalyticsEvent(AnalyticsEvent.vcsSyncComplete, {
      ...vcsEventProperties('git', 'clone'),
      providerName: provider,
      repoId: repoSettingsPatch._id,
    });

    invariant(workspaceId, 'Workspace ID is required');

    return {
      workspaceId,
      scope,
    };
  } catch (e) {
    return {
      errors: [e.message],
    };
  }
};

/**
 * Open/adopt an existing local folder as a Git project.
 *
 * Unlike {@link cloneGitRepoAction} this performs no network clone — it points
 * Insomnia at a folder already on disk:
 *   - If the folder is not yet a git repo, `GitVCS.init` runs `git init`.
 *   - Existing Insomnia YAML is imported by the watcher; a repo with no Insomnia
 *     data simply yields an empty project ready to populate.
 *   - Two projects may not target the same folder.
 */
export const openGitRepoAction = async ({
  organizationId,
  name,
  directory,
  credentialsId = null,
}: {
  organizationId: string;
  name?: string;
  directory: string;
  /**
   * Optional Git credentials to associate with the adopted repository so it can
   * fetch/push to its remote. Null when the user opens a local-only folder or
   * defers credentials to the project settings.
   */
  credentialsId?: string | null;
}) => {
  try {
    if (!directory || !path.isAbsolute(directory)) {
      return { errors: ['A valid absolute folder path is required.'] };
    }
    const resolvedDirectory = path.resolve(directory);

    // Validate the folder exists, is a directory and is readable/writable.
    try {
      const stats = await fs.promises.stat(resolvedDirectory);
      if (!stats.isDirectory()) {
        return { errors: [`Not a folder: ${resolvedDirectory}`] };
      }
      await fs.promises.access(resolvedDirectory, fs.constants.R_OK | fs.constants.W_OK);
    } catch {
      return {
        errors: [`Folder is not accessible (check it exists and you have read/write permission): ${resolvedDirectory}`],
      };
    }

    // Hard-block if another project already owns this folder.
    const existing = await services.gitRepository.getByDirectory(resolvedDirectory);
    if (existing) {
      return { errors: [`A project is already connected to this folder: ${resolvedDirectory}`] };
    }

    // Checked read-only before anything is created, so a denied folder is left untouched.
    const policy = await enforceGitRepoPolicy({
      organizationId,
      uri: await readGitOriginUrl(resolvedDirectory),
    });
    if (policy.errors) {
      return { errors: policy.errors };
    }
    if (policy.unverified) {
      notifyGitRepoPolicyUnverified();
    }

    const bufferId = await database.bufferChanges();

    const gitRepository = await services.gitRepository.create({
      uri: '',
      credentialsId,
      needsFullClone: false,
      directory: resolvedDirectory,
    });

    const project = await services.project.create({
      name: name || path.basename(resolvedDirectory) || 'New Git Project',
      parentId: organizationId,
      gitRepositoryId: models.project.toProtectedRepoId(gitRepository._id),
    });

    const fsClient = await getGitFSClient({
      projectId: project._id,
      gitRepositoryId: gitRepository._id,
      directory: resolvedDirectory,
    });

    // Opens the existing repo, or runs `git init` when there is no .git yet.
    await GitVCS.init({
      repoId: gitRepository._id,
      uri: '',
      directory: GIT_CLONE_DIR,
      fs: fsClient,
      gitDirectory: GIT_INTERNAL_DIR,
      credentialsId,
      repoPath: resolvedDirectory,
    });

    await GitVCS.setAuthor();

    // Adopt the folder's existing origin remote (if any) as the repo URI so
    // future fetch/push targets the right place.
    let originUri = '';
    try {
      const remotes = await GitVCS.listRemotes();
      originUri = remotes.find(remote => remote.remote === 'origin')?.url || '';
    } catch {
      // No remotes configured — a local-only repository.
    }
    if (originUri) {
      await services.gitRepository.update(gitRepository, { uri: parseGitToHttpsURL(originUri) });
    }

    // Migrate a legacy `.insomnia/` directory if one is present on disk.
    const hasLegacyInsomniaDir = await containsLegacyInsomniaDir({ fsClient });
    if (hasLegacyInsomniaDir) {
      await migrateLegacyInsomniaFolderToFile({ projectId: project._id });
    }

    // Start the watcher — it imports any existing Insomnia YAML from disk into NeDB.
    await repoFileWatcherRegistry.startWatcher(gitRepository._id, resolvedDirectory, project._id);

    const updateRepository = await services.gitRepository.getById(gitRepository._id);
    invariant(updateRepository, 'Git Repository not found');

    let currentBranch: string | null = null;
    try {
      currentBranch = await GitVCS.getCurrentBranch();
    } catch {
      // A freshly-initialised repo may not have an active branch yet.
    }
    await services.gitRepository.update(updateRepository, {
      cachedGitLastCommitTime: Date.now(),
      cachedGitRepositoryBranch: currentBranch,
    });

    await database.flushChanges(bufferId);

    trackAnalyticsEvent(AnalyticsEvent.vcsSyncComplete, {
      ...vcsEventProperties('git', 'clone'),
      providerName: 'custom',
      repoId: gitRepository._id,
    });

    return { organizationId, projectId: project._id };
  } catch (e) {
    return { errors: [e instanceof Error ? e.message : String(e)] };
  }
};

/**
 * Release a Git repository's runtime/disk resources when its project is being
 * deleted (called from the renderer delete flow). Stops the file watcher and
 * deletes the on-disk folder only when Insomnia owns it — user-chosen folders
 * are left untouched.
 *
 * The DB document removal stays in the renderer action so it participates in the
 * same buffered change-set; this only handles the main-process-only concerns.
 */
export const cleanupGitRepoStorageAction = async ({ gitRepositoryId }: { gitRepositoryId: string }) => {
  const repo = await services.gitRepository.getById(gitRepositoryId);
  repoFileWatcherRegistry.stopWatcher(gitRepositoryId);
  clearConflictSuppression(gitRepositoryId);
  if (repo) {
    await deleteManagedRepoFolderIfOwned(repo);
  }
  return {};
};

/**
 * Point a Git project at a user-chosen folder and record the new location on
 * `GitRepository.directory`. The picked folder IS the new location itself
 * (not a parent to nest a repo-named subfolder under), so this doubles as two
 * different operations depending on what's found there:
 *
 * - Empty (or non-existent) folder: the whole repository (working tree +
 *   `.git`) is MOVED there, preserving history and uncommitted changes. If the
 *   previous location was the managed folder it is left empty by the move
 *   (rename) or removed (cross-device copy).
 * - Folder that already contains a `.git`: ADOPTED in place instead — only
 *   `directory` is repointed, nothing is moved or copied. This is the
 *   "reconnect" path for when the repo's folder was renamed or moved outside
 *   Insomnia: the data already lives there, so there's nothing to move.
 * - Folder that exists, is non-empty, and has no `.git`: refused, to never
 *   clobber unrelated user data.
 */
export const relocateGitRepoAction = async ({
  gitRepositoryId,
  projectId,
  newDirectory,
}: {
  gitRepositoryId: string;
  projectId: string;
  newDirectory: string;
}) => {
  if (!newDirectory || !path.isAbsolute(newDirectory)) {
    return { errors: ['A valid absolute folder path is required.'] };
  }
  const targetDir = path.resolve(newDirectory);

  const repo = await services.gitRepository.getById(gitRepositoryId);
  invariant(repo, 'Git Repository not found');

  const currentBaseDir = await getRepoBaseDir(repo._id, repo.directory, repo.folderSlug);
  if (path.resolve(currentBaseDir) === targetDir) {
    const currentIsAvailable = await fs.promises
      .stat(currentBaseDir)
      .then(stat => stat.isDirectory())
      .catch(() => false);
    if (currentIsAvailable) {
      return { errors: ['The repository is already in that folder.'] };
    }
    // Same path, but nothing is there right now (e.g. the folder was renamed
    // away and back, or this happens to be the parent the recovery flow tried)
    // — fall through instead of refusing; the checks below handle it correctly.
  }

  // Hard-block if another project already owns the target.
  const existing = await services.gitRepository.getByDirectory(targetDir);
  if (existing && existing._id !== repo._id) {
    return { errors: [`A project is already connected to this folder: ${targetDir}`] };
  }

  // Adopt in place when the target already contains a git repo — see the
  // "reconnect" case in the doc comment above. No files are moved or copied.
  const targetHasGitRepo = await fs.promises
    .access(path.join(targetDir, '.git'))
    .then(() => true)
    .catch(() => false);

  if (targetHasGitRepo) {
    repoFileWatcherRegistry.stopWatcher(repo._id);
    await services.gitRepository.update(repo, { directory: targetDir });

    const adoptedFsClient = await getGitFSClient({ projectId, gitRepositoryId: repo._id, directory: targetDir });
    if (GitVCS.isInitializedForRepo(repo._id)) {
      await GitVCS.init({
        repoId: repo._id,
        uri: repo.uri,
        directory: GIT_CLONE_DIR,
        fs: adoptedFsClient,
        gitDirectory: GIT_INTERNAL_DIR,
        credentialsId: repo.credentialsId,
      });
    }
    await repoFileWatcherRegistry.startWatcher(repo._id, targetDir, projectId);

    return { directory: targetDir };
  }

  // Not a git repo — refuse to move onto it unless it's empty, to never
  // clobber unrelated user data. macOS's auto-generated `.DS_Store` doesn't
  // count against "empty".
  try {
    const stat = await fs.promises.stat(targetDir);
    if (!stat.isDirectory()) {
      return { errors: [`That path exists and is not a folder: ${targetDir}`] };
    }
    const entries = await fs.promises.readdir(targetDir);
    if (entries.some(entry => entry !== '.DS_Store')) {
      return {
        errors: [
          `That folder already has files in it and isn't a git repository: ${targetDir}. Choose an empty folder, or the folder containing the repository you want to reconnect.`,
        ],
      };
    }
    // Exists and is (effectively) empty — clear it so the move below can
    // create it fresh; fs.rename's cross-platform behaviour when the target
    // already exists is inconsistent.
    await fs.promises.rm(targetDir, { recursive: true, force: true });
  } catch {
    // Either the destination does not exist at all (the common case), or some
    // other stat/readdir error — either way, fall through and let the parent
    // writable check and the move below surface anything that's actually wrong.
  }

  // The destination's parent must exist and be writable.
  try {
    await fs.promises.access(path.dirname(targetDir), fs.constants.W_OK);
  } catch {
    return { errors: [`Cannot write to ${path.dirname(targetDir)}. Choose a different location.`] };
  }

  // Stop the watcher before touching files on disk.
  repoFileWatcherRegistry.stopWatcher(repo._id);

  try {
    let currentExists = false;
    try {
      currentExists = (await fs.promises.stat(currentBaseDir)).isDirectory();
    } catch {
      // Nothing on disk yet (e.g. an empty managed repo) — just create the target.
    }

    if (currentExists) {
      try {
        await fs.promises.rename(currentBaseDir, targetDir);
      } catch (e) {
        // Cross-device moves (e.g. to an external drive) can't be renamed.
        if ((e as NodeJS.ErrnoException)?.code === 'EXDEV') {
          await fs.promises.cp(currentBaseDir, targetDir, { recursive: true });
          await fs.promises.rm(currentBaseDir, { recursive: true, force: true });
        } else {
          throw e;
        }
      }
    } else {
      await fs.promises.mkdir(targetDir, { recursive: true });
    }
  } catch (e) {
    // Move failed — leave the repo where it was and resume watching it.
    await repoFileWatcherRegistry.startWatcher(repo._id, currentBaseDir, projectId);
    return { errors: [`Failed to move repository: ${e instanceof Error ? e.message : String(e)}`] };
  }

  // Persist the new location and re-point the in-memory VCS + watcher at it.
  await services.gitRepository.update(repo, { directory: targetDir });

  const newFsClient = await getGitFSClient({ projectId, gitRepositoryId: repo._id, directory: targetDir });
  // Re-init only when this repo is the one currently loaded in the singleton VCS;
  // otherwise the next loadGitRepository will initialise it at the new location.
  if (GitVCS.isInitializedForRepo(repo._id)) {
    await GitVCS.init({
      repoId: repo._id,
      uri: repo.uri,
      directory: GIT_CLONE_DIR,
      fs: newFsClient,
      gitDirectory: GIT_INTERNAL_DIR,
      credentialsId: repo.credentialsId,
    });
  }
  await repoFileWatcherRegistry.startWatcher(repo._id, targetDir, projectId);

  return { directory: targetDir };
};

export const updateGitRepoAction = async ({
  projectId,
  workspaceId,
  credentialsId,
  uri,
  ref,
  selectedAuthorEmail,
}: {
  projectId: string;
  workspaceId?: string;
  credentialsId: string | null;
  uri: string;
  ref?: string;
  selectedAuthorEmail?: string | null;
}) => {
  try {
    let gitRepositoryId: string | null | undefined = null;
    let organizationId: string | undefined;
    const gitURI = parseGitToHttpsURL(uri);

    if (workspaceId) {
      const workspace = await services.workspace.getById(workspaceId);
      invariant(workspace, 'Workspace not found');
      organizationId = (await services.project.getById(workspace.parentId))?.parentId;

      const workspaceMeta = await services.workspaceMeta.getByParentId(workspaceId);
      gitRepositoryId = workspaceMeta?.gitRepositoryId;
    } else if (projectId) {
      const project = await services.project.getById(projectId);
      invariant(project, 'Project not found');
      gitRepositoryId = project.gitRepositoryId;
      organizationId = project.parentId;
    }

    const enforcePolicy = async () => {
      if (!organizationId) {
        return null;
      }
      const policy = await enforceGitRepoPolicy({ organizationId, uri });
      if (!policy.errors && policy.unverified) {
        notifyGitRepoPolicyUnverified();
      }
      return policy.errors ?? null;
    };

    let gitRepository: GitRepository | undefined;

    if (gitRepositoryId && gitRepositoryId !== models.project.EMPTY_GIT_PROJECT_ID) {
      const effectiveId = models.project.decodeRepoId(gitRepositoryId);
      gitRepository = await services.gitRepository.getById(effectiveId);
      invariant(gitRepository, 'GitRepository not found');

      // Only enforce the policy when the repo URL changes, so credential or author updates on existing repos are not blocked
      if (gitRepository.uri !== gitURI) {
        const errors = await enforcePolicy();
        if (errors) {
          return { errors };
        }
      }
    } else {
      const errors = await enforcePolicy();
      if (errors) {
        return { errors };
      }

      const newRepo: Partial<GitRepository> = {
        uri: gitURI,
        credentialsId: credentialsId,
        needsFullClone: true,
      };
      if (selectedAuthorEmail !== undefined) {
        newRepo.selectedAuthorEmail = selectedAuthorEmail;
      }
      gitRepository = await services.gitRepository.create(newRepo);
    }

    if (workspaceId) {
      await services.workspaceMeta.updateByParentId(workspaceId, {
        gitRepositoryId: gitRepository._id,
      });
    } else if (projectId) {
      const project = await services.project.getById(projectId);
      invariant(project, 'Project not found');
      await services.project.update(project, {
        gitRepositoryId: models.project.toProtectedRepoId(gitRepository._id),
      });
    }

    await GitVCS.init({
      repoId: gitRepository._id,
      uri,
      directory: GIT_CLONE_DIR,
      fs: await getGitFSClient({ projectId, workspaceId, gitRepositoryId: gitRepository._id }),
      gitDirectory: GIT_INTERNAL_DIR,
      credentialsId: credentialsId,
      legacyDiff: Boolean(workspaceId),
      ref,
      repoPath: await getRepoBaseDir(gitRepository._id, gitRepository.directory, gitRepository.folderSlug),
    });

    await GitVCS.setAuthor();
    await GitVCS.addRemote(uri);

    const { hasUncommittedChanges } = await getGitChanges();
    const hasUnpushedChanges = await GitVCS.canPush(credentialsId);

    const updatePatch: Partial<GitRepository> = {
      uri: gitURI,
      credentialsId: credentialsId,
      hasUncommittedChanges,
      hasUnpushedChanges,
    };

    if (selectedAuthorEmail !== undefined) {
      updatePatch.selectedAuthorEmail = selectedAuthorEmail;
    }

    await services.gitRepository.update(gitRepository, updatePatch);
    await database.flushChanges();

    return null;
  } catch (e) {
    return {
      errors: [e.message],
    };
  }
};

export const checkGitRepoPolicyAction = async ({ organizationId, uri }: { organizationId: string; uri: string }) => {
  const { errors } = await enforceGitRepoPolicy({ organizationId, uri });
  return { errors: errors ?? null };
};

export const resetGitRepoAction = async ({ projectId, workspaceId }: { projectId: string; workspaceId?: string }) => {
  const repo = await getGitRepository({ projectId, workspaceId });

  invariant(repo, 'Git Repository not found');

  const flushId = await database.bufferChanges();

  if (workspaceId) {
    const workspaceMeta = await services.workspaceMeta.getByParentId(workspaceId);
    invariant(workspaceMeta, 'Workspace meta not found');
    await services.workspaceMeta.update(workspaceMeta, {
      gitRepositoryId: null,
    });
  } else if (projectId) {
    const project = await services.project.getById(projectId);
    invariant(project, 'Project not found');
    await services.project.update(project, {
      gitRepositoryId: models.project.EMPTY_GIT_PROJECT_ID,
    });
  }

  await services.gitRepository.remove(repo);
  // Stop the file watcher for this repository (project-scoped flow only).
  repoFileWatcherRegistry.stopWatcher(repo._id);
  clearConflictSuppression(repo._id);
  // Remove the on-disk folder only when Insomnia owns it (never a user folder).
  await deleteManagedRepoFolderIfOwned(repo);

  await database.flushChanges(flushId);

  return null;
};

export interface CommitToGitRepoResult {
  errors?: string[];
  /**
   * True when the local commit succeeded but the subsequent push failed (e.g. a
   * protected branch rejected it). The user's work is safe in a local commit —
   * callers should offer a way to retry the push rather than implying data loss.
   */
  pushFailedAfterCommit?: boolean;
}

export const commitToGitRepoAction = async ({
  projectId,
  workspaceId,
  message,
}: {
  projectId: string;
  workspaceId?: string;
  message: string;
}): Promise<CommitToGitRepoResult> => {
  try {
    const gitRepository = await getGitRepository({ workspaceId, projectId });
    // Flush DB changes to disk before committing
    await repoFileWatcherRegistry.flushNow(gitRepository._id);
    await GitVCS.setAuthor();
    await GitVCS.commit(message);

    let providerName = 'custom';
    if (gitRepository?.credentialsId) {
      const credentials = await services.gitCredentials.getById(gitRepository.credentialsId);
      invariant(credentials, 'Git Credentials not found');
      providerName = credentials.provider;
    }

    trackAnalyticsEvent(AnalyticsEvent.vcsAction, {
      ...vcsEventProperties('git', 'commit'),
      providerName,
      repoId: gitRepository._id,
    });

    const hasUnpushedChanges = await GitVCS.canPush(gitRepository.credentialsId);
    // update workspace meta with git sync data, use for show unpushed changes on collection card
    await services.gitRepository.update(gitRepository, {
      hasUnpushedChanges,
      cachedGitLastCommitTime: Date.now(),
    });
  } catch (e) {
    const message = e instanceof Error ? e.message : 'Error while committing changes';
    return { errors: [message] };
  }

  return {
    errors: [],
  };
};

export const multipleCommitToGitRepoAction = async ({
  projectId,
  workspaceId,
  commits,
}: {
  projectId: string;
  workspaceId?: string;
  commits: {
    message: string;
    files: string[];
  }[];
}) => {
  const gitRepository = await getGitRepository({ projectId, workspaceId });
  // Flush DB changes to disk before committing
  await repoFileWatcherRegistry.flushNow(gitRepository._id);
  await GitVCS.setAuthor();

  for (const commit of commits) {
    // Get current git status
    const { changes } = await getGitChanges();

    // First, unstage everything to start with a clean slate for this commit
    if (changes.staged.length > 0) {
      await GitVCS.unstageChanges(changes.staged);
    }

    // Now stage only the files that should be included in this commit
    const filesToStageForCommit: { path: string; status: [any, any, any] }[] = [];

    // Refresh changes after unstaging everything
    const { changes: currentChanges } = await getGitChanges();

    for (const file of commit.files) {
      const fileChange = currentChanges.unstaged.find(c => c.path === file);
      if (fileChange) {
        filesToStageForCommit.push(fileChange);
      }
    }

    // Stage the files for this commit
    if (filesToStageForCommit.length > 0) {
      await GitVCS.stageChanges(filesToStageForCommit);

      // Commit the staged files
      await GitVCS.commit(commit.message);
    }
  }

  return null;
};

export const migrateLegacyInsomniaFolderToFile = async ({ projectId }: { projectId: string }) => {
  const gitRepository = await getGitRepository({ projectId });

  const fsClient = await getGitFSClient({ projectId, gitRepositoryId: gitRepository._id });

  const result = await importLegacyInsomniaFolder({ fsClient, projectId });

  if (result.errors) {
    console.error('Failed to import legacy Insomnia folder', result.errors);
    return;
  }

  if (result.changes) {
    await GitVCS.setAuthor();
    await GitVCS.stageChanges(result.changes);
    await commitToGitRepoAction({
      projectId,
      message: 'Migrated legacy .insomnia folder to file',
    });
  }
};

export const commitAndPushToGitRepoAction = async ({
  projectId,
  workspaceId,
  message,
}: {
  projectId: string;
  workspaceId?: string;
  message: string;
}): Promise<CommitToGitRepoResult> => {
  await assertBranchOnOrigin('push');
  const repo = await getGitRepository({ workspaceId, projectId });

  // Validate credentials before committing to prevent orphaned local commits
  // when the subsequent push would fail due to authentication issues.
  try {
    await validateGitCredentials({ credentialsId: repo.credentialsId, uri: repo.uri });
  } catch (e) {
    const errorMessage = e instanceof Error ? e.message : 'Authentication failed';
    return { errors: [errorMessage] };
  }

  try {
    // Flush DB changes to disk before committing
    await repoFileWatcherRegistry.flushNow(repo._id);
    await GitVCS.setAuthor();
    await GitVCS.commit(message);

    let providerName = 'custom';
    if (repo.credentialsId) {
      const credentials = await services.gitCredentials.getById(repo.credentialsId);
      invariant(credentials, 'Git Credentials not found');
      providerName = credentials.provider;
    }

    trackAnalyticsEvent(AnalyticsEvent.vcsAction, {
      ...vcsEventProperties('git', 'commit'),
      providerName,
      repoId: repo._id,
    });
  } catch (e) {
    const message = e instanceof Error ? e.message : 'Error while committing changes';
    return { errors: [message] };
  }

  let canPush = false;
  try {
    canPush = await GitVCS.canPush(repo.credentialsId);
  } catch (err) {
    // The commit above already succeeded — a failure here is just the
    // pushability check, so persist that the commit is still unpushed.
    await services.gitRepository.update(repo, {
      hasUnpushedChanges: true,
    });

    if (err instanceof Errors.HttpError) {
      return {
        errors: [`${err.message}, ${err.data.response}`],
        pushFailedAfterCommit: true,
      };
    }
    const errorMessage = getErrorMessage(err);

    return { errors: [errorMessage], pushFailedAfterCommit: true };
  }
  // If nothing to push, display that to the user
  if (!canPush) {
    return {
      errors: ['Nothing to push'],
    };
  }

  const bufferId = await database.bufferChanges();
  let providerName = 'custom';
  if (repo.credentialsId) {
    const credentials = await services.gitCredentials.getById(repo.credentialsId);
    invariant(credentials, 'Git Credentials not found');
    providerName = credentials.provider;
  }
  try {
    await GitVCS.push(repo.credentialsId);

    trackAnalyticsEvent(AnalyticsEvent.vcsAction, {
      ...vcsEventProperties('git', 'push'),
      providerName,
      repoId: repo._id,
    });

    const hasUnpushedChanges = await GitVCS.canPush(repo.credentialsId);

    await services.gitRepository.update(repo, {
      hasUnpushedChanges,
      cachedGitLastCommitTime: Date.now(),
    });
  } catch (err: unknown) {
    // The commit above already succeeded and is safe on disk — only the push
    // failed. Reflect that in the persisted repo state so indicators elsewhere
    // in the app (e.g. the unpushed-changes badge) stay accurate, and flag it
    // for the UI so it can offer a retry instead of implying data loss.
    await services.gitRepository.update(repo, {
      hasUnpushedChanges: true,
    });

    if (err instanceof Errors.PushRejectedError && err.data.reason === 'not-fast-forward') {
      return {
        errors: [GitVCSOperationErrors.RequiredPullRemoteChangesError],
        pushFailedAfterCommit: true,
      };
    }

    if (err instanceof Errors.PushRejectedError && err.data.reason === 'tag-exists') {
      return {
        errors: [
          'Push Rejected. It seems that the tag you are trying to push already exists in the remote repository.',
        ],
        pushFailedAfterCommit: true,
      };
    }

    if (err instanceof Errors.HttpError) {
      return {
        errors: [`${err.message}, ${err.data.response}`],
        pushFailedAfterCommit: true,
      };
    }
    const errorMessage = getErrorMessage(err);

    trackAnalyticsEvent(AnalyticsEvent.vcsAction, {
      ...vcsEventProperties('git', 'push', errorMessage),
      providerName,
      repoId: repo._id,
    });

    return {
      errors: [`Error Pushing Repository, ${errorMessage}`],
      pushFailedAfterCommit: true,
    };
  }

  await database.flushChanges(bufferId);

  return {
    errors: [],
  };
};

export interface CreateNewGitBranchResult {
  errors?: string[];
}

export const createNewGitBranchAction = async ({
  projectId,
  workspaceId,
  branch,
}: {
  projectId: string;
  workspaceId?: string;
  branch: string;
}): Promise<CreateNewGitBranchResult> => {
  const gitRepository = await getGitRepository({ workspaceId, projectId });
  invariant(typeof branch === 'string', 'Branch name is required');

  try {
    // `GitVCS.checkout()` silently falls back to checking out an existing branch
    // of the same name instead of branching from HEAD (see its implementation) —
    // which would strand any local commits on the branch the user is leaving,
    // with no indication anything happened differently than a real "create".
    // Since this action's whole contract is "create a NEW branch", refuse up
    // front rather than let that ambiguity through.
    const [localBranches, syncedBranches, remoteBranches] = await Promise.all([
      GitVCS.listBranches(),
      GitVCS.listRemoteBranches(),
      GitVCS.fetchRemoteBranches(),
    ]);
    if ([...localBranches, ...syncedBranches, ...remoteBranches].includes(branch)) {
      return {
        errors: [`A branch named "${branch}" already exists. Choose a different name, or use "Switch branch" instead.`],
      };
    }

    let providerName = 'custom';
    if (gitRepository?.credentialsId) {
      const credentials = await services.gitCredentials.getById(gitRepository.credentialsId);
      invariant(credentials, 'Git Credentials not found');
      providerName = credentials.provider;
    }
    // Create directly rather than GitVCS.checkout(branch) — the collision
    // check above already ruled out an existing branch of this name, so
    // checkout()'s own re-check (which repeats the same local/synced/remote
    // lookups, including a network round-trip) would just be redundant work.
    await GitVCS.branch(branch, true);
    trackAnalyticsEvent(AnalyticsEvent.vcsAction, {
      ...vcsEventProperties('git', 'create_branch'),
      providerName,
      repoId: gitRepository._id,
    });

    const { hasUncommittedChanges } = await getGitChanges();

    let hasUnpushedChanges = false;
    try {
      hasUnpushedChanges = await GitVCS.canPush(gitRepository.credentialsId);
    } catch (err) {
      console.error('Error checking for unpushed changes', err);
      hasUnpushedChanges = false;
    }

    await services.gitRepository.update(gitRepository, {
      hasUncommittedChanges,
      hasUnpushedChanges,
      cachedGitRepositoryBranch: branch,
    });
  } catch (err) {
    if (err instanceof Errors.HttpError) {
      return {
        errors: [`${err.message}, ${err.data.response}`],
      };
    }
    const errorMessage = err instanceof Error ? err.message : 'Something went wrong while creating a new branch';
    return {
      errors: [errorMessage],
    };
  }

  return {};
};

export interface CheckoutGitBranchResult {
  errors?: string[];
  success?: boolean;
  warnings?: string[];
}

export const checkoutGitBranchAction = async ({
  projectId,
  workspaceId,
  branch,
}: {
  projectId: string;
  workspaceId?: string;
  branch: string;
}): Promise<CheckoutGitBranchResult> => {
  try {
    const gitRepository = await getGitRepository({ workspaceId, projectId });

    // Capture the branch being left, and whether it has commits that haven't
    // been pushed, before switching away from it — those commits aren't lost,
    // but they won't be reachable again until the user switches back.
    const previousBranch = await GitVCS.getCurrentBranch();
    let hadUnpushedChangesOnPreviousBranch = false;
    try {
      hadUnpushedChangesOnPreviousBranch = await GitVCS.canPush(gitRepository.credentialsId);
    } catch (err) {
      console.error('Error checking for unpushed changes before branch switch', err);
    }

    const bufferId = await database.bufferChanges();
    await GitVCS.checkout(branch);

    // Import all YAML files from disk into the DB after checkout
    await repoFileWatcherRegistry.importAllFiles(gitRepository._id);

    const log = (await GitVCS.log({ depth: 1 })) || [];

    const author = log[0] ? log[0].commit.author : null;
    const cachedGitLastCommitTime = author ? author.timestamp * 1000 : Date.now();

    const { hasUncommittedChanges } = await getGitChanges();

    let hasUnpushedChanges = false;
    try {
      hasUnpushedChanges = await GitVCS.canPush(gitRepository.credentialsId);
    } catch (err) {
      console.error('Error checking for unpushed changes', err);
      hasUnpushedChanges = false;
    }

    await services.gitRepository.update(gitRepository, {
      cachedGitLastCommitTime,
      cachedGitRepositoryBranch: branch,
      cachedGitLastAuthor: author?.name || null,
      hasUncommittedChanges,
      hasUnpushedChanges,
    });

    await database.flushChanges(bufferId);

    const warnings: string[] = [];

    if (hadUnpushedChangesOnPreviousBranch && previousBranch !== branch) {
      warnings.push(
        `"${previousBranch}" has commits that haven't been pushed. They're safe — switch back to "${previousBranch}" to push them.`,
      );
    }

    const branchRemoteInfo = await GitVCS.getBranchRemoteInfo(branch);
    if (!branchRemoteInfo.isOrigin) {
      warnings.push(
        `Branch "${branch}" tracks remote "${branchRemoteInfo.trackingRemote}". ` +
          `Push, pull, and fetch will not work from Insomnia. Use the git CLI to sync this branch.`,
      );
    }

    return {
      success: true,
      ...(warnings.length > 0 ? { warnings } : {}),
    };
  } catch (err) {
    if (err instanceof Errors.HttpError) {
      return {
        errors: [`${err.message}, ${err.data.response}`],
      };
    }

    if (err instanceof Errors.CheckoutConflictError) {
      try {
        const { hasUncommittedChanges } = await getGitChanges();

        if (!hasUncommittedChanges) {
          // Retry checkout with force if there are no uncommitted changes
          await GitVCS.checkout(branch, { force: true });
          return {
            success: true,
          };
        }
      } catch (error) {
        const errorMessage = error instanceof Error ? error.message : error.toString();
        return {
          errors: [errorMessage],
        };
      }

      return {
        errors: [`${err.message} - Please commit or discard your changes before switching branches.`],
      };
    }

    const errorMessage = err instanceof Error ? err.message : err.toString();

    return {
      errors: [getErrorMessage(errorMessage)],
    };
  }
};

export const mergeGitBranch = async ({
  projectId,
  workspaceId,
  theirsBranch,
  allowUncommittedChangesBeforeMerge = false,
}: {
  theirsBranch: string;
  projectId: string;
  workspaceId?: string;
  allowUncommittedChangesBeforeMerge?: boolean;
}) => {
  const gitRepository = await getGitRepository({ workspaceId, projectId });
  let providerName = 'custom';
  if (gitRepository?.credentialsId) {
    const credentials = await services.gitCredentials.getById(gitRepository.credentialsId);
    invariant(credentials, 'Git Credentials not found');
    providerName = credentials.provider;
  }

  invariant(typeof theirsBranch === 'string', 'Branch name is required');

  const bufferId = await database.bufferChanges();

  try {
    suppressConflictProblems(gitRepository._id);
    await GitVCS.merge({
      theirsBranch,
      allowUncommittedChangesBeforeMerge,
    });
    // isomorphic-git does not update the working area after merge, we need to do it manually by checking out the current branch
    const currentBranch = await GitVCS.getCurrentBranch();
    await GitVCS.checkout(currentBranch);

    // Import all YAML files from disk into the DB after merge + checkout
    const gitRepoId = gitRepository._id;
    await repoFileWatcherRegistry.importAllFiles(gitRepoId);
    clearConflictSuppression(gitRepository._id);

    trackAnalyticsEvent(AnalyticsEvent.vcsAction, {
      ...vcsEventProperties('git', 'merge_branch'),
      providerName,
      repoId: gitRepository._id,
    });

    const log = (await GitVCS.log({ depth: 1 })) || [];

    const author = log[0] ? log[0].commit.author : null;
    const cachedGitLastCommitTime = author ? author.timestamp * 1000 : Date.now();
    await services.gitRepository.update(gitRepository, {
      cachedGitLastCommitTime,
      cachedGitRepositoryBranch: await GitVCS.getCurrentBranch(),
    });

    await database.flushChanges(bufferId, true);
    return {};
  } catch (err) {
    if (err instanceof MergeConflictError) {
      // Keep suppression active — user will resolve via SyncMergeModal.
      return err.data;
    }
    clearConflictSuppression(gitRepository._id);
    let errorMessage = getErrorMessage(err);

    if (err instanceof Errors.HttpError) {
      errorMessage = `${err.message}, ${err.data.response}`;
    }

    trackAnalyticsEvent(AnalyticsEvent.vcsAction, {
      ...vcsEventProperties('git', 'merge_branch', errorMessage),
      providerName,
      repoId: gitRepository._id,
    });

    return {
      errors: [errorMessage],
    };
  }
};

export interface DeleteGitBranchResult {
  errors?: string[];
}

export const deleteGitBranchAction = async ({
  projectId,
  workspaceId,
  branch,
}: {
  projectId: string;
  workspaceId?: string;
  branch: string;
}): Promise<DeleteGitBranchResult> => {
  try {
    const repo = await getGitRepository({ workspaceId, projectId });
    await GitVCS.deleteBranch(branch);

    let providerName = 'custom';
    if (repo.credentialsId) {
      const credentials = await services.gitCredentials.getById(repo.credentialsId);
      invariant(credentials, 'Git Credentials not found');
      providerName = credentials.provider;
    }

    trackAnalyticsEvent(AnalyticsEvent.vcsAction, {
      ...vcsEventProperties('git', 'delete_branch'),
      providerName,
      repoId: repo._id,
    });
    return {};
  } catch (err) {
    const errorMessage = getErrorMessage(err);
    return { errors: [errorMessage] };
  }
};

export interface PushToGitRemoteResult {
  errors?: string[];
  success?: boolean;
  gitRepository?: GitRepository;
  /**
   * True when the push failed but local commits exist and are safe on disk
   * (i.e. this wasn't "nothing to push" or an upfront auth/connectivity check
   * failure). Callers should offer a way to retry the push.
   */
  pushFailedAfterCommit?: boolean;
}

export const pushToGitRemoteAction = async ({
  projectId,
  workspaceId,
  // @TODO - Force is never used
  force,
}: {
  projectId: string;
  workspaceId?: string;
  force?: boolean;
}): Promise<PushToGitRemoteResult> => {
  await assertBranchOnOrigin('push');
  const gitRepository = await getGitRepository({ projectId, workspaceId });

  // Flush DB changes to disk before pushing
  await repoFileWatcherRegistry.flushNow(gitRepository._id);

  // Check if there is anything to push
  let canPush = false;
  try {
    canPush = await GitVCS.canPush(gitRepository.credentialsId);
  } catch (err) {
    if (
      err instanceof Errors.UserCanceledError ||
      (err instanceof Errors.HttpError && (err.data.statusCode === 401 || err.data.statusCode === 403))
    ) {
      return {
        errors: [GitVCSOperationErrors.AuthenticationRequiredError],
        gitRepository,
      };
    }

    if (err instanceof Errors.HttpError) {
      return {
        errors: [`${err.message}, ${err.data.response}`],
        gitRepository,
      };
    }
    const errorMessage = getErrorMessage(err);

    return { errors: [errorMessage], gitRepository };
  }
  // If nothing to push, display that to the user
  if (!canPush) {
    return {
      errors: ['Nothing to push'],
      gitRepository,
    };
  }

  let providerName = 'custom';
  if (gitRepository?.credentialsId) {
    const credentials = await services.gitCredentials.getById(gitRepository.credentialsId);
    invariant(credentials, 'Git Credentials not found');
    providerName = credentials.provider;
  }
  try {
    const bufferId = await database.bufferChanges();
    await GitVCS.push(gitRepository.credentialsId);

    trackAnalyticsEvent(AnalyticsEvent.vcsAction, {
      ...vcsEventProperties('git', force ? 'force_push' : 'push'),
      providerName,
      repoId: gitRepository._id,
    });

    await services.gitRepository.update(gitRepository, {
      hasUnpushedChanges: false,
    });
    await database.flushChanges(bufferId);
  } catch (err: unknown) {
    // The local commit(s) that made canPush true above are untouched by a
    // failed push — persist that so indicators elsewhere in the app stay
    // accurate, and flag it for the UI so it can offer a retry.
    await services.gitRepository.update(gitRepository, {
      hasUnpushedChanges: true,
    });

    if (err instanceof Errors.PushRejectedError && err.data.reason === 'not-fast-forward') {
      return {
        errors: [GitVCSOperationErrors.RequiredPullRemoteChangesError],
        gitRepository,
        pushFailedAfterCommit: true,
      };
    }

    if (err instanceof Errors.PushRejectedError && err.data.reason === 'tag-exists') {
      return {
        errors: [
          'Push Rejected. It seems that the tag you are trying to push already exists in the remote repository.',
        ],
        pushFailedAfterCommit: true,
      };
    }

    if (
      err instanceof Errors.UserCanceledError ||
      (err instanceof Errors.HttpError && (err.data.statusCode === 401 || err.data.statusCode === 403))
    ) {
      return {
        errors: [GitVCSOperationErrors.AuthenticationRequiredError],
        gitRepository,
        pushFailedAfterCommit: true,
      };
    }

    if (err instanceof Errors.HttpError) {
      return {
        errors: [`${err.message}, ${err.data.response}`],
        gitRepository,
        pushFailedAfterCommit: true,
      };
    }
    const errorMessage = getErrorMessage(err);

    trackAnalyticsEvent(AnalyticsEvent.vcsAction, {
      ...vcsEventProperties('git', 'push', errorMessage),
      providerName,
      repoId: gitRepository._id,
    });

    return {
      errors: [`Error Pushing Repository, ${errorMessage}`],
      gitRepository,
      pushFailedAfterCommit: true,
    };
  }

  return {
    success: true,
  };
};

export async function fetchGitRemoteBranches({
  uri,
  credentialsId,
}: {
  uri: string;
  credentialsId?: string;
}): Promise<{ branches: string[]; errors?: string[] }> {
  try {
    if (!credentialsId) {
      return { branches: [] };
    }

    const credentials = await services.gitCredentials.getById(credentialsId);

    if (!credentials) {
      return { branches: [] };
    }
    const gitProvider = gitRemoteProviderRegistry.get(credentials.provider as GitRemoteProviderType);
    const validateResult = await gitProvider?.validateUrl(uri);
    if (!validateResult?.valid) {
      throw new Error('Invalid Git Repository URL');
    }
    const branches = await fetchRemoteBranches({
      uri: parseGitToHttpsURL(uri),
      credentialsId,
    });

    return { branches };
  } catch (err) {
    const errorMessage = `Could not fetch remote branches: ${getErrorMessage(err)}`;
    return { branches: [], errors: [errorMessage] };
  }
}

export async function pullFromGitRemote({ projectId, workspaceId }: { projectId: string; workspaceId?: string }) {
  let repoId: string | null = null;
  try {
    await assertBranchOnOrigin('pull');
    const gitRepository = await getGitRepository({ projectId, workspaceId });
    repoId = gitRepository._id;
    suppressConflictProblems(repoId);
    invariant(gitRepository.credentialsId, 'Git Credentials ID is required');
    const credentials = await services.gitCredentials.getById(gitRepository.credentialsId);
    invariant(credentials, 'Git Credentials not found');

    const bufferId = await database.bufferChanges();
    const pullResult = await GitVCS.pullWithConflictSupport(gitRepository.credentialsId);
    const hasBlockedWrites = 'blockedWrites' in pullResult && !!pullResult.blockedWrites?.length;

    // Import all YAML files from disk. Skip orphan removal on blocked writes,
    // as disk state may be left inconsistent by refused replacements.
    await repoFileWatcherRegistry.importAllFiles(gitRepository._id, { skipOrphanRemoval: hasBlockedWrites });
    clearConflictSuppression(repoId);

    trackAnalyticsEvent(AnalyticsEvent.vcsAction, {
      ...vcsEventProperties('git', 'pull'),
      providerName: credentials.provider,
      repoId: gitRepository._id,
    });

    const log = (await GitVCS.log({ depth: 1 })) || [];

    const author = log[0] ? log[0].commit.author : null;
    const cachedGitLastCommitTime = author ? author.timestamp * 1000 : Date.now();
    await services.gitRepository.update(gitRepository, {
      cachedGitLastCommitTime,
      cachedGitRepositoryBranch: await GitVCS.getCurrentBranch(),
    });

    await database.flushChanges(bufferId);

    if ('blockedWrites' in pullResult && pullResult.blockedWrites?.length) {
      const { blockedWrites } = pullResult;
      const errors =
        blockedWrites.length === 1
          ? [`Blocked write outside the repository: ${path.basename(blockedWrites[0].relPath)}`]
          : [`Blocked ${blockedWrites.length} writes outside the repository`];

      return {
        success: false,
        errors,
      };
    }

    return {
      success: true,
      // Non-Insomnia files whose conflicts were resolved without asking the user, so the UI can tell them
      autoResolvedConflicts: 'autoResolvedConflicts' in pullResult ? pullResult.autoResolvedConflicts : undefined,
    };
  } catch (err: unknown) {
    if (err instanceof MergeConflictError) {
      // Keep suppression active — user will resolve via SyncMergeModal.
      // clearConflictSuppression is called by continueMerge or abortMergeAction.
      return err.data;
    }

    if (repoId) clearConflictSuppression(repoId);

    if (
      err instanceof Errors.UserCanceledError ||
      (err instanceof Errors.HttpError && (err.data.statusCode === 401 || err.data.statusCode === 403))
    ) {
      return {
        success: false,
        errors: [GitVCSOperationErrors.AuthenticationRequiredError],
      };
    }

    let errorMessage = getErrorMessage(err);

    if (err instanceof Errors.HttpError) {
      errorMessage = `${err.message}, ${err.data.response}`;
    }

    const gitRepository = await getGitRepository({ projectId, workspaceId });
    let providerName = 'custom';
    if (gitRepository?.credentialsId) {
      const credentials = await services.gitCredentials.getById(gitRepository.credentialsId);
      invariant(credentials, 'Git Credentials not found');
      providerName = credentials.provider;
    }

    trackAnalyticsEvent(AnalyticsEvent.vcsAction, {
      ...vcsEventProperties('git', 'pull', errorMessage),
      providerName,
      repoId: gitRepository._id,
    });

    return {
      success: false,
      errors: [errorMessage],
    };
  }
}

export const continueMerge = async ({
  projectId,
  workspaceId,
  handledMergeConflicts,
  autoResolvedConflicts,
  commitMessage,
  commitParent,
}: {
  projectId: string;
  workspaceId?: string;
  handledMergeConflicts: MergeConflict[];
  autoResolvedConflicts?: AutoResolvedConflict[];
  commitMessage: string;
  commitParent: string[];
}) => {
  try {
    const gitRepository = await getGitRepository({ workspaceId, projectId });
    const bufferId = await database.bufferChanges();

    await GitVCS.continueMerge({
      handledMergeConflicts,
      autoResolvedConflicts,
      commitMessage,
      commitParent,
    });

    // Import all YAML files from disk into the DB after merge resolution
    await repoFileWatcherRegistry.importAllFiles(gitRepository._id);
    // Files are clean now — lift the conflict suppression so any remaining
    // issues (parse errors etc.) are reported normally.
    clearConflictSuppression(gitRepository._id);

    const log = (await GitVCS.log({ depth: 1 })) || [];

    const author = log[0] ? log[0].commit.author : null;
    const cachedGitLastCommitTime = author ? author.timestamp * 1000 : Date.now();
    await services.gitRepository.update(gitRepository, {
      cachedGitLastCommitTime,
      cachedGitRepositoryBranch: await GitVCS.getCurrentBranch(),
    });

    await database.flushChanges(bufferId);

    return {};
  } catch (err) {
    return {
      errors: [err instanceof Error ? err.message : 'Error while continuing merge'],
    };
  }
};

export interface GitChange {
  path: string;
  type: string;
  status: string;
  staged: boolean;
  added: boolean;
  editable: boolean;
}

async function getGitChanges() {
  const changes = await GitVCS.status();
  return {
    changes,
    hasUncommittedChanges: changes.staged.length > 0 || changes.unstaged.length > 0,
  };
}

async function diff() {
  const diff = await GitVCS.diff();
  return diff;
}

export const discardChangesAction = async ({
  projectId,
  workspaceId,
  paths,
}: {
  projectId: string;
  workspaceId?: string;
  paths: string[];
}): Promise<{
  success?: boolean;
  errors?: string[];
}> => {
  try {
    const gitRepository = await getGitRepository({ workspaceId, projectId });
    const { changes } = await getGitChanges();

    const files = changes.unstaged.filter(change => paths.includes(change.path));

    await GitVCS.discardChanges(files);

    // Discarding an untracked, never-committed workspace deletes its YAML from disk.
    // Remove the orphaned workspace from the DB instead of resurrecting it, otherwise
    // the discarded change reappears immediately.
    await repoFileWatcherRegistry.importAllFiles(gitRepository._id, { removeLocalOnlyOrphans: true });

    await services.gitRepository.update(gitRepository, {
      cachedGitLastCommitTime: Date.now(),
    });

    return {
      success: true,
    };
  } catch (e) {
    const errorMessage = e instanceof Error ? e.message : 'Error while rolling back changes';
    return {
      success: false,
      errors: [errorMessage],
    };
  }
};

export const abortMergeAction = async ({ projectId, workspaceId }: { projectId: string; workspaceId?: string }) => {
  const gitRepository = await getGitRepository({ projectId, workspaceId });
  clearConflictSuppression(gitRepository._id);
  return GitVCS.abortMerge();
};

export interface GitStatusResult {
  status: {
    localChanges: number;
  };
}

export const gitStatusAction = async ({
  projectId,
  workspaceId,
}: {
  projectId: string;
  workspaceId?: string;
}): Promise<GitStatusResult> => {
  try {
    const gitRepository = await getGitRepository({ workspaceId, projectId });
    // Flush DB changes to disk before checking git status
    await repoFileWatcherRegistry.flushNow(gitRepository._id);
    const { hasUncommittedChanges, changes } = await getGitChanges();
    const localChanges = changes.staged.length + changes.unstaged.length;

    await services.gitRepository.update(gitRepository, {
      hasUncommittedChanges,
    });

    return {
      status: {
        localChanges,
      },
    };
  } catch (e) {
    console.error(e);
    return {
      status: {
        localChanges: 0,
      },
    };
  }
};

export const stageChangesAction = async ({
  projectId,
  workspaceId,
  paths,
}: {
  projectId: string;
  workspaceId?: string;
  paths: string[];
}): Promise<{
  errors?: string[];
}> => {
  try {
    await getGitRepository({ workspaceId, projectId });
    const { changes } = await getGitChanges();

    const files = changes.unstaged.filter(change => paths.includes(change.path));

    await GitVCS.stageChanges(files);
    return {};
  } catch (e) {
    const errorMessage = e instanceof Error ? e.message : 'Error while staging changes';
    return {
      errors: [errorMessage],
    };
  }
};

export const unstageChangesAction = async ({
  projectId,
  workspaceId,
  paths,
}: {
  projectId: string;
  workspaceId?: string;
  paths: string[];
}): Promise<{
  errors?: string[];
}> => {
  try {
    await getGitRepository({ workspaceId, projectId });
    const { changes } = await getGitChanges();

    const files = changes.staged.filter(change => paths.includes(change.path));

    await GitVCS.unstageChanges(files);
    return {};
  } catch (e) {
    const errorMessage = e instanceof Error ? e.message : 'Error while unstaging changes';
    return {
      errors: [errorMessage],
    };
  }
};

export const stagePartialContentAction = async ({
  projectId,
  workspaceId,
  filepath,
  content,
}: {
  projectId: string;
  workspaceId?: string;
  filepath: string;
  // `null` removes the file from the index
  content: string | null;
}): Promise<{
  errors?: string[];
}> => {
  try {
    await getGitRepository({ workspaceId, projectId });
    // `content` is spliced together by the visual diff; write it the way Git Sync would export it.
    await GitVCS.stagePartialContent(
      filepath,
      content === null ? null : await canonicalizeInsomniaFileContent(content),
    );
    return {};
  } catch (e) {
    const errorMessage = e instanceof Error ? e.message : 'Error while staging changes';
    return {
      errors: [errorMessage],
    };
  }
};

export const discardPartialContentAction = async ({
  projectId,
  workspaceId,
  filepath,
  content,
}: {
  projectId: string;
  workspaceId?: string;
  filepath: string;
  content: string;
}): Promise<{
  errors?: string[];
}> => {
  try {
    const gitRepository = await getGitRepository({ workspaceId, projectId });
    // `content` is spliced together by the visual diff; write it the way Git Sync would export it.
    await GitVCS.discardPartialContent(filepath, await canonicalizeInsomniaFileContent(content));
    // Sync the rewritten YAML back into the DB, otherwise the watcher's next
    // DB -> disk flush would resurrect the discarded change.
    await repoFileWatcherRegistry.importAllFiles(gitRepository._id);
    return {};
  } catch (e) {
    const errorMessage = e instanceof Error ? e.message : 'Error while discarding changes';
    return {
      errors: [errorMessage],
    };
  }
};

function getPreviewItemNameAndScope(previewDiffItem: { before: string; after: string }) {
  let prevName = '';
  let nextName = '';

  let prevScope: WorkspaceScope = 'collection';
  let nextScope: WorkspaceScope = 'collection';

  try {
    const prev = parse(previewDiffItem.before);

    if ((prev && 'fileName' in prev) || 'name' in prev) {
      prevName = prev.fileName || prev.name;
    }
    if ('type' in prev) {
      prevScope = insomniaSchemaTypeToScope(prev.type);
    }
  } catch {
    // Nothing to do
  }

  try {
    const next = parse(previewDiffItem.after);
    if ((next && 'fileName' in next) || 'name' in next) {
      nextName = next.fileName || next.name;
    }
    if ('type' in next) {
      nextScope = insomniaSchemaTypeToScope(next.type);
    }
  } catch {
    // Nothing to do
  }

  return {
    name: nextName || prevName,
    scope: nextScope || prevScope,
  };
}

export interface GitDiffDiagnostics {
  appVersion: string;
  filepath: string;
  staged: boolean;
  comparing: string;
  beforeOid: string | null;
  afterOid: string | null;
  /**
   * The diff editor renders HEAD/index after schema migration and property-order
   * normalization against the working copy, which can hide reordering. True when
   * that rewrite changed what is displayed.
   */
  displayNormalized: boolean;
  /** Untouched committed blob, for support to export and share verbatim. */
  committedYaml: string | null;
  report: InsomniaChangeReport;
}

export type GitDiffResult =
  | {
      name: string;
      diff?: {
        before: string;
        after: string;
      };
      diagnostics?: GitDiffDiagnostics;
      // Lines of `diff.before` holding fields this version of Insomnia doesn't recognize.
      unknownFieldRanges: UnknownFieldRange[];
      filepath: string;
      scope: WorkspaceScope;
      staged: boolean;
      /** True when the unstaged change reappears after every discard and can only be resolved by committing it */
      undiscardable?: boolean;
    }
  | {
      errors: string[];
    };

export const diffFileLoader = async ({
  projectId,
  workspaceId,
  filepath,
  staged,
}: {
  projectId: string;
  workspaceId?: string;
  filepath: string;
  staged: boolean;
}): Promise<GitDiffResult> => {
  try {
    await getGitRepository({ workspaceId, projectId });
    const fileStatus = await GitVCS.fileStatus(filepath);

    const diff = staged
      ? {
          before: fileStatus.head,
          after: fileStatus.stage,
        }
      : {
          before: fileStatus.stage || fileStatus.head,
          after: fileStatus.workdir,
        };

    // The change analysis parses both files, so only pay for it when Debug Mode is on.
    let diagnostics: GitDiffDiagnostics | undefined;
    if ((await services.settings.get()).debugMode) {
      // Analyse the untouched blobs so reordering isn't masked by the normalization
      // applied for rendering.
      const rawBefore = staged ? fileStatus.rawHead : fileStatus.rawStage || fileStatus.rawHead;
      const rawAfter = staged ? fileStatus.rawStage : fileStatus.workdir;

      diagnostics = {
        appVersion: getAppVersion(),
        filepath,
        staged,
        comparing: staged ? 'HEAD (last commit) → index (staged)' : 'index/HEAD (committed) → working copy (on disk)',
        beforeOid: (staged ? fileStatus.oids.head : fileStatus.oids.stage || fileStatus.oids.head) ?? null,
        afterOid: (staged ? fileStatus.oids.stage : fileStatus.oids.workdir) ?? null,
        displayNormalized: (rawBefore ?? '') !== (diff.before ?? ''),
        committedYaml: rawBefore ?? null,
        report: buildInsomniaChangeReport(rawBefore, rawAfter),
      };
    }

    const { name, scope } = getPreviewItemNameAndScope(diff);

    let undiscardable = false;
    if (!staged) {
      try {
        // `diff.before` is migrated and reordered for display, but discard restores the raw index/HEAD content
        undiscardable = await isUndiscardableChange({
          filepath,
          baselineContent: fileStatus.rawStage || fileStatus.rawHead,
          workingCopyContent: fileStatus.workdir,
        });
      } catch (err) {
        console.warn('[git] Failed to check whether the change can be discarded', filepath, err);
      }
    }

    return {
      name: name || filepath,
      diff,
      diagnostics,
      // Unknown fields live on the original side: saving from this version drops them from the modified side.
      // When the whole file was removed there is nothing to be dropped, so skip the calculation.
      unknownFieldRanges: diff.before && diff.after ? findUnknownFieldRanges(diff.before, InsomniaFileSchema) : [],
      filepath,
      scope,
      staged,
      undiscardable,
    };
  } catch (e) {
    const errorMessage = e instanceof Error ? e.message : 'Error while unstaging changes';
    return {
      errors: [errorMessage],
    };
  }
};

/**
 * Whether either side of a file's diff isn't a file as Insomnia writes it (eg. edited by hand), which the
 * Visual view can't reliably show or act on. Kept out of `diffFileLoader` so the import -> export replay it
 * takes doesn't hold up showing the diff.
 */
export const fileFormatIssueLoader = async ({
  projectId,
  workspaceId,
  filepath,
  staged,
}: {
  projectId: string;
  workspaceId?: string;
  filepath: string;
  staged: boolean;
}): Promise<InsomniaFileFormatIssue | null> => {
  try {
    await getGitRepository({ workspaceId, projectId });
    const fileStatus = await GitVCS.fileStatus(filepath);
    // The raw contents: the diff's `before` is migrated and reordered for display
    const sides = staged
      ? [fileStatus.rawHead, fileStatus.rawStage]
      : [fileStatus.rawStage || fileStatus.rawHead, fileStatus.workdir];
    const issues = await Promise.all(sides.map(getInsomniaFileFormatIssue));
    return issues.includes('invalid') ? 'invalid' : issues.includes('non-canonical') ? 'non-canonical' : null;
  } catch (err) {
    console.warn('[git] Failed to check the format of the file', filepath, err);
    return null;
  }
};

interface GitRepoFile {
  id: string;
  name: string;
  type: 'file';
}

interface GitRepoDirectory {
  id: string;
  name: string;
  type: 'directory';
  children: (GitRepoDirectory | GitRepoFile)[];
}

type FileTree =
  | {
      id: string;
      name: string;
      type: 'root';
      children: (GitRepoDirectory | GitRepoFile)[];
    }
  | GitRepoDirectory
  | GitRepoFile;

const getRepositoryDirectoryTree = async ({
  projectId,
}: {
  projectId: string;
}): Promise<{
  repositoryTree: FileTree;
  folderList: Record<string, string[]>;
}> => {
  const project = await services.project.getById(projectId);

  if (project && models.project.isEmptyGitProject(project)) {
    return {
      repositoryTree: {
        id: '',
        name: 'Repository',
        type: 'root',
        children: [],
      },
      folderList: {},
    };
  }

  const gitRepository = await getGitRepository({ projectId });

  const emptyTree = {
    repositoryTree: { id: '', name: 'Repository', type: 'root' as const, children: [] },
    folderList: {},
  };

  let fs: Awaited<ReturnType<typeof getGitFSClient>>;
  try {
    fs = await getGitFSClient({ projectId, gitRepositoryId: gitRepository._id, requireExisting: true });
  } catch (e) {
    console.warn('[git] Could not read repository directory tree:', e);
    return emptyTree;
  }

  // Never expose the `.git` directory (or a submodule's `.git` file): it must not be selectable as a
  // destination for workspace files, and walking its object store is expensive for large repositories.
  const withoutGitDir = (entries: string[]) => entries.filter(entry => entry !== '.git');

  const rootContents = withoutGitDir(await fs.promises.readdir(GIT_CLONE_DIR));

  const folderList: Record<string, string[]> = {
    '': rootContents,
  };

  const recursivelyGetDirectoryTree = async (directoryContents: string[], parentPath: string) => {
    const tree: (GitRepoDirectory | GitRepoFile)[] = await Promise.all(
      directoryContents.map(async (file: string) => {
        const fileOrDirPath = path.join(parentPath, file);
        const stats = await fs.promises.lstat(fileOrDirPath);
        if (await stats.isDirectory()) {
          const subDirectoryContents = withoutGitDir(await fs.promises.readdir(fileOrDirPath));
          folderList[fileOrDirPath] = subDirectoryContents;
          return {
            id: fileOrDirPath,
            name: file,
            type: 'directory',
            children: await recursivelyGetDirectoryTree(subDirectoryContents, fileOrDirPath),
          };
        }
        return {
          id: fileOrDirPath,
          name: file,
          type: 'file',
        };
      }),
    );

    return tree;
  };

  const tree = await recursivelyGetDirectoryTree(rootContents, GIT_CLONE_DIR);

  return {
    repositoryTree: {
      id: '',
      name: gitRepository.uri.split('/').pop()?.replace('.git', '').toUpperCase() || 'Repository',
      type: 'root',
      children: tree,
    } satisfies FileTree,
    folderList,
  };
};

async function listGitProviders() {
  const providers = gitRemoteProviderRegistry.listProviderOptions();

  return providers;
}

async function initSignInToGitProvider({
  provider,
  credentialId,
}: {
  provider: GitRemoteProviderType;
  credentialId?: string;
}) {
  const gitProvider = gitRemoteProviderRegistry.get(provider);

  invariant(gitProvider, `Git provider ${provider} not found`);

  invariant(gitProvider.initiateOAuth, `Git provider ${provider} does not support OAuth`);

  try {
    await gitProvider.initiateOAuth(credentialId);

    return {};
  } catch (error) {
    console.error(`Failed to initiate the ${provider} OAuth flow:`, error);
    return { errors: [`Failed to initiate the ${provider} OAuth flow. ${getErrorMessage(error)}`] };
  }
}

async function completeSignInToGitProvider({
  provider,
  code,
  state,
  isEditing,
}: {
  provider: GitRemoteProviderType;
  code: string;
  state: string;
  isEditing?: boolean;
}) {
  const gitProvider = gitRemoteProviderRegistry.get(provider);

  invariant(gitProvider, `Git provider ${provider} not found`);
  invariant(gitProvider.completeOAuth, `Git provider ${provider} does not support OAuth`);

  try {
    const result = await gitProvider.completeOAuth(code, state);

    if (!result.success) {
      return { errors: [result.error || `Failed to complete the ${provider} OAuth flow`] };
    }

    if (isEditing) {
      trackAnalyticsEvent(AnalyticsEvent.gitAuthenticationUpdated, { provider });
    } else {
      trackAnalyticsEvent(AnalyticsEvent.gitAuthenticationCompleted, { provider });
    }

    return {};
  } catch (error) {
    console.error('Failed to complete OAuth flow:', provider, error);
    return { errors: [`Failed to complete the ${provider} OAuth flow. ${getErrorMessage(error)}`] };
  }
}

async function getGitProviderRepositories({
  credentialsId,
  refresh,
}: {
  credentialsId: string;
  refresh?: boolean;
}): Promise<{
  repos: ProviderRepository[];
  errors: string[];
}> {
  try {
    const credentials = await services.gitCredentials.getById(credentialsId);
    invariant(credentials, 'Git credentials not found');
    invariant(models.gitCredentials.isGitCredentialsV2(credentials), 'Invalid Git credentials');

    // Use the appropriate provider for fetching repositories
    const provider = gitRemoteProviderRegistry.get(credentials.provider);
    if (!provider?.supportsFetchRepos || !provider.fetchRepositories) {
      return {
        errors: [`${credentials.provider} provider not available.`],
        repos: [],
      };
    }

    const providerRepos = await provider.fetchRepositories(credentials, refresh);

    return { repos: providerRepos, errors: [] };
  } catch (error) {
    const errorMessage = `Failed to fetch repositories from Git provider. ${getErrorMessage(error)}`;
    return { repos: [], errors: [errorMessage] };
  }
}

async function getGitProviderEmails({ credentialsId }: { credentialsId: string }): Promise<{
  emails: ProviderEmail[];
  errors: string[];
}> {
  try {
    const credentials = await services.gitCredentials.getById(credentialsId);
    invariant(credentials, 'Git credentials not found');
    invariant(models.gitCredentials.isGitCredentialsV2(credentials), 'Invalid Git credentials');

    const provider = gitRemoteProviderRegistry.get(credentials.provider);
    if (!provider?.supportsFetchEmails || !provider.fetchUserEmails) {
      return {
        errors: [`${credentials.provider} provider does not support fetching emails.`],
        emails: [],
      };
    }

    const emails = await provider.fetchUserEmails(credentials);

    if (credentials.provider !== 'native' && credentials.credentials) {
      await services.gitCredentials.update(credentials, {
        credentials: {
          ...credentials.credentials,
          emails,
        },
      } as any);
    }

    return { emails, errors: [] };
  } catch (error) {
    const errorMessage = `Failed to fetch emails from Git provider. ${getErrorMessage(error)}`;
    return { emails: [], errors: [errorMessage] };
  }
}

export const getGitLabOauthApiURL = () => INSOMNIA_GITLAB_API_URL || 'https://gitlab.com';

async function getCurrentBranchByRepositoryId({
  repositoryId,
  projectId,
}: {
  repositoryId: string;
  projectId: string;
}): Promise<any> {
  try {
    const fs = await getGitFSClient({ gitRepositoryId: repositoryId, projectId, requireExisting: true });
    return await GitVCSClass.getRepoCurrentBranch({
      fs,
    });
  } catch (e) {
    console.warn('[git] Could not read current branch:', e);
    return '';
  }
}

/**
 * Best-effort startup pass: gives every app-managed git folder that predates
 * `folderSlug` a human-readable name.
 *
 * MUST be awaited before the app window/renderer is created (see
 * `entry.main.ts`) and MUST NOT be called again afterwards. Renaming these
 * folders is only safe while nothing else — a file watcher, a route loader's
 * git call — can be concurrently reading or writing them; once the renderer
 * exists, it can trigger exactly that, and a rename racing a reader can
 * silently fork a repo's files across the old and new folder (a reader that
 * already resolved the old path can recreate it via the FS client's
 * auto-mkdir-on-write behavior microseconds after the rename moves it away).
 *
 * Skips user-owned `directory` repos and already-slugged repos. Failures are
 * logged, never thrown — this is a purely cosmetic upgrade, not worth failing
 * startup over.
 */
export async function backfillAllManagedGitFolderSlugs(): Promise<void> {
  try {
    const allProjects = await services.project.list();
    const gitProjects = allProjects.filter((p): p is GitProject => models.project.isConnectedGitProject(p));
    if (gitProjects.length === 0) {
      return;
    }

    const repoIds = gitProjects.map(p => models.project.getEffectiveRepoId(p)).filter(Boolean) as string[];
    const gitRepositories = await database.find<GitRepository>(models.gitRepository.type, {
      _id: { $in: repoIds },
    });
    const repoById = new Map(gitRepositories.map(r => [r._id, r]));

    await Promise.all(
      gitProjects.map(async project => {
        const repoId = models.project.getEffectiveRepoId(project);
        const repo = repoId ? repoById.get(repoId) : undefined;
        if (!repo || repo.directory || repo.folderSlug || GitVCS.isInitializedForRepo(repo._id)) {
          return;
        }
        await backfillManagedFolderSlug(repo, project._id);
      }),
    );
  } catch (e) {
    console.warn('[git] Failed to backfill managed repo folder names on startup', e);
  }
}

export interface MigrationSummary {
  logs: string[];
  failedProjects: { id: string; name: string }[];
  totalProjects: number;
}

export async function runAllGitRepoMigrations(): Promise<MigrationSummary> {
  const logs: string[] = [];
  const failedProjects: { id: string; name: string }[] = [];

  const allProjects = await services.project.list();
  const gitProjects = allProjects.filter((p): p is GitProject => models.project.isConnectedGitProject(p));

  if (gitProjects.length === 0) return { logs, failedProjects, totalProjects: 0 };

  // Batch-fetch all git repositories in one query instead of N individual lookups.
  const repoIds = gitProjects.map(p => models.project.getEffectiveRepoId(p)).filter(Boolean) as string[];
  const gitRepositories = await database.find<GitRepository>(models.gitRepository.type, {
    _id: { $in: repoIds },
  });
  const repoById = new Map(gitRepositories.map(r => [r._id, r]));

  // Hoist — same value for every repo.
  const baseDataPath = process.env['INSOMNIA_DATA_PATH'] || app.getPath('userData');

  const ts = () => new Date().toISOString();
  const projectList = gitProjects.map(p => `"${p.name}"`).join(', ');
  logs.push(
    `${ts()} [INFO] Starting migration v${CURRENT_MIGRATION_VERSION} for ${gitProjects.length} repo(s): ${projectList}`,
  );

  let migratedCount = 0;

  await Promise.all(
    gitProjects.map(async project => {
      const gitRepository = repoById.get(models.project.getEffectiveRepoId(project)!);
      if (!gitRepository) return;

      const repoId = gitRepository._id;
      const logger = (level: 'info' | 'warn' | 'error', message: string) => {
        logs.push(`${ts()} [${level.toUpperCase()}] ["${project.name}"] ${message}`);
      };

      let baseDir: string;
      if (gitRepository.directory) {
        // User-located repos are created in the new on-disk layout, so the
        // legacy-structure migration is a no-op for them. Use their directory
        // directly — the managed-path traversal guard does not apply.
        baseDir = gitRepository.directory;
      } else {
        const allowedBase = path.resolve(baseDataPath);
        baseDir = path.resolve(allowedBase, 'version-control', 'git', repoId);
        if (!baseDir.startsWith(allowedBase + path.sep)) {
          logger('warn', `Skipping repo with unsafe path — repoId may contain path traversal: ${repoId}`);
          return;
        }
      }

      const success = await migrateRepoStructureIfNeeded(baseDir, project._id, repoId, logger);
      if (!success) {
        failedProjects.push({ id: project._id, name: project.name });
      } else {
        migratedCount++;
      }
    }),
  );

  // In case we have any failed projects, convert them to local projects.
  await Promise.all(
    failedProjects.map(async ({ id, name }) => {
      logs.push(`${ts()} [INFO] ["${name}"] Converting to local project`);
      try {
        const project = await services.project.getById(id);
        if (!project || !models.project.isConnectedGitProject(project)) {
          logs.push(`${ts()} [WARN] ["${name}"] Project not found or already local — skipping`);
          return;
        }

        const effectiveRepoId = models.project.getEffectiveRepoId(project as GitProject);
        const gitRepository = effectiveRepoId ? await services.gitRepository.getById(effectiveRepoId) : null;
        if (gitRepository) {
          await services.gitRepository.remove(gitRepository);
          logs.push(`${ts()} [INFO] ["${name}"] Removed git repository ${effectiveRepoId}`);
        }

        await services.project.update(project, { name, gitRepositoryId: null });
        logs.push(`${ts()} [INFO] ["${name}"] Successfully converted to local`);
      } catch (err) {
        const message = err instanceof Error ? err.message : String(err);
        const stack = err instanceof Error && err.stack ? `\n${err.stack}` : '';
        logs.push(`${ts()} [ERROR] ["${name}"] Failed to convert to local: ${message}${stack}`);
      }
    }),
  );

  return { logs, failedProjects, totalProjects: migratedCount };
}

/**
 * Look up whether a folder is already adopted by an existing Git project. Used
 * by the project creation form to warn the user at folder-pick time (before they
 * try to open it) and to offer opening the existing project instead.
 */
export const checkGitRepoDirectoryAction = async ({
  directory,
}: {
  directory: string;
}): Promise<{ project: { _id: string; name: string; organizationId: string } | null }> => {
  try {
    if (!directory || !path.isAbsolute(directory)) {
      return { project: null };
    }
    const resolvedDirectory = path.resolve(directory);
    const existing = await services.gitRepository.getByDirectory(resolvedDirectory);
    if (!existing) {
      return { project: null };
    }

    const projects = await database.find<GitProject>('Project', {});
    const project = projects.find(
      p => models.project.isConnectedGitProject(p) && models.project.getEffectiveRepoId(p) === existing._id,
    );
    if (!project) {
      return { project: null };
    }

    return {
      project: { _id: project._id, name: project.name, organizationId: project.parentId },
    };
  } catch {
    return { project: null };
  }
};

/**
 * Resolves the on-disk path for a Git repository's "Open in file system" /
 * "Open folder" actions, WITHOUT creating anything. Unlike the generic
 * `openPath` IPC handler (which eagerly `mkdir -p`s to support opening
 * arbitrary app-output locations that may not exist yet), a git repo's folder
 * must already exist — silently recreating it as an empty directory when it
 * was renamed, moved, or deleted outside Insomnia would hide that from the
 * user (and risk the watcher treating the resurrected empty folder as a
 * legitimately empty repo). Callers should surface `errors` instead of opening
 * anything when the folder is missing.
 */
export const resolveGitRepoFolderPathAction = async ({
  gitRepositoryId,
}: {
  gitRepositoryId: string;
}): Promise<{ path?: string; errors?: string[] }> => {
  try {
    const gitRepository = await services.gitRepository.getById(gitRepositoryId);
    if (!gitRepository) {
      return { errors: ['Git repository not found.'] };
    }

    const baseDir = await getRepoBaseDir(gitRepository._id, gitRepository.directory, gitRepository.folderSlug);

    let isAvailable = false;
    try {
      isAvailable = (await fs.promises.stat(baseDir)).isDirectory();
    } catch {
      isAvailable = false;
    }

    if (!isAvailable) {
      return {
        errors: [
          `Repository folder not found at "${baseDir}". It may have been moved, renamed, or deleted outside Insomnia. Use "Move to another folder" to reconnect it to its new location.`,
        ],
      };
    }

    return { path: baseDir };
  } catch (e) {
    return { errors: [e instanceof Error ? e.message : 'Error resolving git repository folder.'] };
  }
};

export interface GitServiceAPI {
  loadGitRepository: typeof loadGitRepository;
  getGitBranches: typeof getGitBranches;
  gitFetchAction: typeof gitFetchAction;
  gitLogLoader: typeof gitLogLoader;
  gitChangesLoader: typeof gitChangesLoader;
  canPushLoader: typeof canPushLoader;
  initGitRepoClone: typeof initGitRepoCloneAction;
  cloneGitRepo: typeof cloneGitRepoAction;
  openGitRepo: typeof openGitRepoAction;
  checkGitRepoDirectory: typeof checkGitRepoDirectoryAction;
  resolveGitRepoFolderPath: typeof resolveGitRepoFolderPathAction;
  cleanupGitRepoStorage: typeof cleanupGitRepoStorageAction;
  relocateGitRepo: typeof relocateGitRepoAction;
  updateGitRepo: typeof updateGitRepoAction;
  checkGitRepoPolicy: typeof checkGitRepoPolicyAction;
  resetGitRepo: typeof resetGitRepoAction;
  commitToGitRepo: typeof commitToGitRepoAction;
  commitAndPushToGitRepo: typeof commitAndPushToGitRepoAction;
  multipleCommitToGitRepo: typeof multipleCommitToGitRepoAction;
  createNewGitBranch: typeof createNewGitBranchAction;
  checkoutGitBranch: typeof checkoutGitBranchAction;
  mergeGitBranch: typeof mergeGitBranch;
  deleteGitBranch: typeof deleteGitBranchAction;
  pushToGitRemote: typeof pushToGitRemoteAction;
  pullFromGitRemote: typeof pullFromGitRemote;
  continueMerge: typeof continueMerge;
  discardChanges: typeof discardChangesAction;
  abortMerge: typeof abortMergeAction;
  gitStatus: typeof gitStatusAction;
  diff: typeof diff;
  stageChanges: typeof stageChangesAction;
  unstageChanges: typeof unstageChangesAction;
  stagePartialContent: typeof stagePartialContentAction;
  discardPartialContent: typeof discardPartialContentAction;
  diffFileLoader: typeof diffFileLoader;
  fileFormatIssueLoader: typeof fileFormatIssueLoader;
  getRepositoryDirectoryTree: typeof getRepositoryDirectoryTree;
  migrateLegacyInsomniaFolderToFile: typeof migrateLegacyInsomniaFolderToFile;
  fetchGitRemoteBranches: typeof fetchGitRemoteBranches;
  validateGitRepositoryCredentials: typeof validateGitRepositoryCredentials;
  validateGitCredentialById: typeof validateGitCredentialById;
  getProjectGitFileIssues: typeof getProjectGitFileIssues;
  getProjectRulesetImportIssue: typeof getProjectRulesetImportIssue;

  initSignInToGitProvider: typeof initSignInToGitProvider;
  completeSignInToGitProvider: typeof completeSignInToGitProvider;
  getCurrentBranchByRepositoryId: typeof getCurrentBranchByRepositoryId;

  getGitProviderRepositories: typeof getGitProviderRepositories;
  getGitProviderEmails: typeof getGitProviderEmails;
  listGitProviders: typeof listGitProviders;
  getBranchRemoteInfo: typeof getBranchRemoteInfo;
  runAllGitRepoMigrations: typeof runAllGitRepoMigrations;
}

export const registerGitServiceAPI = () => {
  ipcMainHandle('git.loadGitRepository', (_, options: Parameters<typeof loadGitRepository>[0]) =>
    loadGitRepository(options),
  );
  ipcMainHandle('git.getGitBranches', (_, options: Parameters<typeof getGitBranches>[0]) => getGitBranches(options));
  ipcMainHandle('git.fetchGitRemoteBranches', (_, options: Parameters<typeof fetchGitRemoteBranches>[0]) =>
    fetchGitRemoteBranches(options),
  );
  ipcMainHandle(
    'git.validateGitRepositoryCredentials',
    (_, options: Parameters<typeof validateGitRepositoryCredentials>[0]) => validateGitRepositoryCredentials(options),
  );
  ipcMainHandle('git.validateGitCredentialById', (_, options: Parameters<typeof validateGitCredentialById>[0]) =>
    validateGitCredentialById(options),
  );
  ipcMainHandle('git.getProjectGitFileIssues', (_, options: Parameters<typeof getProjectGitFileIssues>[0]) =>
    getProjectGitFileIssues(options),
  );
  ipcMainHandle('git.getProjectRulesetImportIssue', (_, options: Parameters<typeof getProjectRulesetImportIssue>[0]) =>
    getProjectRulesetImportIssue(options),
  );
  ipcMainHandle('git.gitFetchAction', (_, options: Parameters<typeof gitFetchAction>[0]) => gitFetchAction(options));
  ipcMainHandle('git.gitLogLoader', (_, options: Parameters<typeof gitLogLoader>[0]) => gitLogLoader(options));
  ipcMainHandle('git.gitChangesLoader', (_, options: Parameters<typeof gitChangesLoader>[0]) =>
    gitChangesLoader(options),
  );
  ipcMainHandle('git.canPushLoader', (_, options: Parameters<typeof canPushLoader>[0]) => canPushLoader(options));
  ipcMainHandle('git.cloneGitRepo', (_, options: Parameters<typeof cloneGitRepoAction>[0]) =>
    cloneGitRepoAction(options),
  );
  ipcMainHandle('git.openGitRepo', (_, options: Parameters<typeof openGitRepoAction>[0]) => openGitRepoAction(options));
  ipcMainHandle('git.checkGitRepoDirectory', (_, options: Parameters<typeof checkGitRepoDirectoryAction>[0]) =>
    checkGitRepoDirectoryAction(options),
  );
  ipcMainHandle('git.resolveGitRepoFolderPath', (_, options: Parameters<typeof resolveGitRepoFolderPathAction>[0]) =>
    resolveGitRepoFolderPathAction(options),
  );
  ipcMainHandle('git.cleanupGitRepoStorage', (_, options: Parameters<typeof cleanupGitRepoStorageAction>[0]) =>
    cleanupGitRepoStorageAction(options),
  );
  ipcMainHandle('git.relocateGitRepo', (_, options: Parameters<typeof relocateGitRepoAction>[0]) =>
    relocateGitRepoAction(options),
  );
  ipcMainHandle('git.initGitRepoClone', (_, options: Parameters<typeof initGitRepoCloneAction>[0]) =>
    initGitRepoCloneAction(options),
  );
  ipcMainHandle('git.updateGitRepo', (_, options: Parameters<typeof updateGitRepoAction>[0]) =>
    updateGitRepoAction(options),
  );
  ipcMainHandle('git.checkGitRepoPolicy', (_, options: Parameters<typeof checkGitRepoPolicyAction>[0]) =>
    checkGitRepoPolicyAction(options),
  );
  ipcMainHandle('git.resetGitRepo', (_, options: Parameters<typeof resetGitRepoAction>[0]) =>
    resetGitRepoAction(options),
  );
  ipcMainHandle('git.commitToGitRepo', (_, options: Parameters<typeof commitToGitRepoAction>[0]) =>
    commitToGitRepoAction(options),
  );
  ipcMainHandle('git.commitAndPushToGitRepo', (_, options: Parameters<typeof commitAndPushToGitRepoAction>[0]) =>
    commitAndPushToGitRepoAction(options),
  );
  ipcMainHandle('git.multipleCommitToGitRepo', (_, options: Parameters<typeof multipleCommitToGitRepoAction>[0]) =>
    multipleCommitToGitRepoAction(options),
  );
  ipcMainHandle('git.createNewGitBranch', (_, options: Parameters<typeof createNewGitBranchAction>[0]) =>
    createNewGitBranchAction(options),
  );
  ipcMainHandle('git.checkoutGitBranch', (_, options: Parameters<typeof checkoutGitBranchAction>[0]) =>
    checkoutGitBranchAction(options),
  );
  ipcMainHandle('git.mergeGitBranch', (_, options: Parameters<typeof mergeGitBranch>[0]) => mergeGitBranch(options));
  ipcMainHandle('git.deleteGitBranch', (_, options: Parameters<typeof deleteGitBranchAction>[0]) =>
    deleteGitBranchAction(options),
  );
  ipcMainHandle('git.pushToGitRemote', (_, options: Parameters<typeof pushToGitRemoteAction>[0]) =>
    pushToGitRemoteAction(options),
  );
  ipcMainHandle('git.pullFromGitRemote', (_, options: Parameters<typeof pullFromGitRemote>[0]) =>
    pullFromGitRemote(options),
  );
  ipcMainHandle('git.continueMerge', (_, options: Parameters<typeof continueMerge>[0]) => continueMerge(options));
  ipcMainHandle('git.discardChanges', (_, options: Parameters<typeof discardChangesAction>[0]) =>
    discardChangesAction(options),
  );
  ipcMainHandle('git.abortMerge', (_, options: Parameters<typeof abortMergeAction>[0]) => abortMergeAction(options));
  ipcMainHandle('git.gitStatus', (_, options: Parameters<typeof gitStatusAction>[0]) => gitStatusAction(options));
  ipcMainHandle('git.diff', () => diff());
  ipcMainHandle('git.stageChanges', (_, options: Parameters<typeof stageChangesAction>[0]) =>
    stageChangesAction(options),
  );
  ipcMainHandle('git.unstageChanges', (_, options: Parameters<typeof unstageChangesAction>[0]) =>
    unstageChangesAction(options),
  );
  ipcMainHandle('git.stagePartialContent', (_, options: Parameters<typeof stagePartialContentAction>[0]) =>
    stagePartialContentAction(options),
  );
  ipcMainHandle('git.discardPartialContent', (_, options: Parameters<typeof discardPartialContentAction>[0]) =>
    discardPartialContentAction(options),
  );
  ipcMainHandle('git.diffFileLoader', (_, options: Parameters<typeof diffFileLoader>[0]) => diffFileLoader(options));
  ipcMainHandle('git.fileFormatIssueLoader', (_, options: Parameters<typeof fileFormatIssueLoader>[0]) =>
    fileFormatIssueLoader(options),
  );
  ipcMainHandle('git.getRepositoryDirectoryTree', (_, options: Parameters<typeof getRepositoryDirectoryTree>[0]) =>
    getRepositoryDirectoryTree(options),
  );
  ipcMainHandle(
    'git.migrateLegacyInsomniaFolderToFile',
    (_, options: Parameters<typeof migrateLegacyInsomniaFolderToFile>[0]) => migrateLegacyInsomniaFolderToFile(options),
  );

  ipcMainHandle('git.initSignInToGitProvider', (_, options: Parameters<typeof initSignInToGitProvider>[0]) =>
    initSignInToGitProvider(options),
  );
  ipcMainHandle('git.completeSignInToGitProvider', (_, options: Parameters<typeof completeSignInToGitProvider>[0]) =>
    completeSignInToGitProvider(options),
  );

  ipcMainHandle('git.listGitProviders', () => listGitProviders());
  ipcMainHandle('git.getGitProviderRepositories', (_, options: Parameters<typeof getGitProviderRepositories>[0]) =>
    getGitProviderRepositories(options),
  );
  ipcMainHandle('git.getGitProviderEmails', (_, options: Parameters<typeof getGitProviderEmails>[0]) =>
    getGitProviderEmails(options),
  );
  ipcMainHandle(
    'git.getCurrentBranchByRepositoryId',
    (_, options: Parameters<typeof getCurrentBranchByRepositoryId>[0]) => getCurrentBranchByRepositoryId(options),
  );
  ipcMainHandle('git.getBranchRemoteInfo', (_, options: Parameters<typeof getBranchRemoteInfo>[0]) =>
    getBranchRemoteInfo(options),
  );
  ipcMainHandle('git.runAllGitRepoMigrations', () => runAllGitRepoMigrations());
};
