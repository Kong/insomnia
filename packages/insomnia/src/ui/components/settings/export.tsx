import { format } from 'date-fns';
import { convertApiSpecSyntax, detectApiSpecSyntax } from 'insomnia/src/common/api-specs';
import { getWorkspaceLabel } from 'insomnia/src/common/get-workspace-label';
import { getInsomniaV5DataExport, type InsomniaV5ExportResult } from 'insomnia/src/common/insomnia-v5';
import { AnalyticsEvent } from 'insomnia/src/ui/analytics';
import { showError, showModal } from 'insomnia/src/ui/components/modals';
import { AlertModal } from 'insomnia/src/ui/components/modals/alert-modal';
import { AskModal } from 'insomnia/src/ui/components/modals/ask-modal';
import { SelectModal } from 'insomnia/src/ui/components/modals/select-modal';
import type { BaseModel, Workspace } from 'insomnia-data';
import { services } from 'insomnia-data';
import { strings } from 'insomnia-data/common';
import React from 'react';

import { type ExportOutcome, showExportSkippedEntitiesToast } from './export-skipped-entities-toast';

const VALUE_YAML = 'yaml';
const VALUE_JSON = 'json';
const VALUE_HAR = 'har';

export type SelectedFormat = typeof VALUE_HAR | typeof VALUE_YAML;

const showSelectExportTypeModal = ({ onDone }: { onDone: (selectedFormat: SelectedFormat) => Promise<void> }) => {
  const options = [
    {
      name: 'Insomnia v5',
      value: VALUE_YAML,
    },
    {
      name: 'HAR – HTTP Archive Format',
      value: VALUE_HAR,
    },
  ];

  let lastFormat = window.localStorage.getItem('insomnia.lastExportFormat');
  if (lastFormat === 'json') {
    window.localStorage.setItem('insomnia.lastExportFormat', VALUE_YAML);
    lastFormat = VALUE_YAML;
  }

  const defaultValue = options.find(({ value }) => value === lastFormat) ? lastFormat : VALUE_YAML;

  showModal(SelectModal, {
    title: 'Select Export Type',
    value: defaultValue,
    options,
    message: 'Which format would you like to export as?',
    onDone: async selectedFormat => {
      if (selectedFormat) {
        window.localStorage.setItem('insomnia.lastExportFormat', selectedFormat);
        await onDone(selectedFormat as SelectedFormat);
      }
    },
  });
};

const showExportPrivateEnvironmentsModal = async () => {
  return new Promise<boolean>(resolve => {
    showModal(AskModal, {
      title: 'Export Private Environments?',
      message: 'Do you want to include private environments in your export?',
      onDone: async (isYes: boolean) => {
        if (isYes) {
          resolve(true);
        } else {
          resolve(false);
        }
      },
    });
  });
};

const showSaveExportedFileDialog = async ({
  exportedFileNamePrefix,
  selectedFormat,
}: {
  exportedFileNamePrefix: string;
  selectedFormat: SelectedFormat | typeof VALUE_JSON;
}) => {
  const date = format(Date.now(), 'yyyy-MM-dd-HH-mm-ss');
  const name = exportedFileNamePrefix.replace(/ /g, '-');
  const lastDir = window.localStorage.getItem('insomnia.lastExportPath');
  const dir = lastDir || window.app.getPath('desktop');
  const options = {
    title: 'Export Insomnia Data',
    buttonLabel: 'Export',
    defaultPath: `${window.path.join(dir, `${name}_${date}`)}.${selectedFormat}`,
  };
  const { filePath } = await window.dialog.showSaveDialog(options);
  return filePath || null;
};

const showSaveExportedFolderDialog = async () => {
  const lastDir = window.localStorage.getItem('insomnia.lastExportPath');
  const dir = lastDir || window.app.getPath('desktop');
  const options = {
    title: 'Export Insomnia Data',
    buttonLabel: 'Export',
    properties: ['openDirectory'],
    defaultPath: dir,
  } satisfies Electron.OpenDialogOptions;
  const { filePaths } = await window.dialog.showOpenDialog(options);
  const filePath = filePaths[0];

  return filePath || null;
};

async function writeExportedFileToFileSystem(filename: string, data: string) {
  // Remember last exported path
  window.localStorage.setItem('insomnia.lastExportPath', window.path.dirname(filename));
  await window.main.writeFile({
    path: filename,
    content: data,
  });
}

export const exportProjectToFile = (activeProjectName: string, workspacesForActiveProject: Workspace[]) => {
  if (!workspacesForActiveProject.length) {
    showModal(AlertModal, {
      title: 'Cannot export',
      message: (
        <>
          There are no workspaces to export in the <strong>{activeProjectName}</strong>{' '}
          {strings.project.singular.toLowerCase()}.
        </>
      ),
    });
    return;
  }

  showSelectExportTypeModal({
    onDone: async selectedFormat => {
      const baseEnvironments = await services.environment.list({
        parentId: { $in: workspacesForActiveProject.map(w => w._id) },
      });

      const subEnvironments = await services.environment.list({
        parentId: { $in: baseEnvironments.map(w => w._id) },
      });
      const shouldPrompt = subEnvironments.some(e => e.isPrivate);
      let shouldExportPrivateEnvironments = false;
      if (shouldPrompt) {
        shouldExportPrivateEnvironments = await showExportPrivateEnvironmentsModal();
      }

      try {
        let exportSucceeded = false;

        switch (selectedFormat) {
          case VALUE_HAR: {
            const fileName = await showSaveExportedFileDialog({
              exportedFileNamePrefix: activeProjectName,
              selectedFormat,
            });

            if (!fileName) {
              return;
            }
            const stringifiedExport = await window.main.exportWorkspacesHAR({
              workspaces: workspacesForActiveProject,
              includePrivateDocs: shouldExportPrivateEnvironments,
            });

            await writeExportedFileToFileSystem(fileName, stringifiedExport);
            exportSucceeded = true;

            break;
          }

          case VALUE_YAML: {
            const dirPath = await showSaveExportedFolderDialog();
            if (!dirPath) {
              return;
            }

            const projectName = activeProjectName.replace(/ /g, '-');
            const insomniaProjectExportFolder = window.path.join(
              dirPath,
              `insomnia-export.${projectName}.${Date.now()}`,
            );

            const outcomes: ExportOutcome[] = [];

            for (const workspace of workspacesForActiveProject) {
              const workspaceName = workspace.name.replace(/ /g, '-');
              const fileName = window.path.join(insomniaProjectExportFolder, `${workspaceName}-${workspace._id}.yaml`);
              const result = await getInsomniaV5DataExport({
                workspaceId: workspace._id,
                includePrivateEnvironments: shouldExportPrivateEnvironments,
              });

              // Each workspace stands on its own: one that cannot be exported must not cost
              // the others their file, and a failed export must not leave an empty file behind.
              if (result.yaml) {
                await writeExportedFileToFileSystem(fileName, result.yaml);
              }

              outcomes.push({ workspaceName: workspace.name, result });
            }

            showExportSkippedEntitiesToast(outcomes);
            exportSucceeded = outcomes.some(({ result }) => result.yaml !== '');
            break;
          }

          default: {
            throw new Error(`selected export format "${selectedFormat}" is invalid`);
          }
        }

        if (exportSucceeded) {
          window.main.trackAnalyticsEvent({ event: AnalyticsEvent.exportCompleted });
        }
      } catch (err) {
        showError({
          title: 'Export Failed',
          error: err,
          message: 'Export failed due to an unexpected error',
        });
        return;
      }
    },
  });
};

export const exportMockServerToFile = async (workspace: Workspace) => {
  const fileName = await showSaveExportedFileDialog({
    exportedFileNamePrefix: workspace.name,
    selectedFormat: 'yaml',
  });
  if (!fileName) {
    return;
  }

  try {
    const result = await getInsomniaV5DataExport({
      workspaceId: workspace._id,
      includePrivateEnvironments: false,
    });

    if (result.yaml) {
      await writeExportedFileToFileSystem(fileName, result.yaml);
      window.main.trackAnalyticsEvent({
        event: AnalyticsEvent.dataExport,
        properties: { type: 'yaml', scope: 'mock-server' },
      });
    }

    showExportSkippedEntitiesToast([{ result }]);
  } catch (err) {
    showError({
      title: 'Export Failed',
      error: err,
      message: 'Export failed due to an unexpected error',
    });
    return;
  }
};

export const exportGlobalEnvironmentToFile = async (workspace: Workspace) => {
  const fileName = await showSaveExportedFileDialog({
    exportedFileNamePrefix: workspace.name,
    selectedFormat: 'yaml',
  });
  if (!fileName) {
    return;
  }

  const baseEnvironments = await services.environment.listByParentId(workspace._id);

  const subEnvironments = await services.environment.list({
    parentId: { $in: baseEnvironments.map(w => w._id) },
  });
  const shouldPrompt = subEnvironments.some(e => e.isPrivate);
  let shouldExportPrivateEnvironments = false;
  if (shouldPrompt) {
    shouldExportPrivateEnvironments = await showExportPrivateEnvironmentsModal();
  }

  try {
    const result = await getInsomniaV5DataExport({
      workspaceId: workspace._id,
      includePrivateEnvironments: shouldExportPrivateEnvironments,
    });

    if (result.yaml) {
      await writeExportedFileToFileSystem(fileName, result.yaml);
      window.main.trackAnalyticsEvent({
        event: AnalyticsEvent.dataExport,
        properties: { type: 'yaml', scope: 'environment' },
      });
    }

    showExportSkippedEntitiesToast([{ result }]);
  } catch (err) {
    showError({
      title: 'Export Failed',
      error: err,
      message: 'Export failed due to an unexpected error',
    });
    return;
  }
};

export const exportRequestsToFile = (
  workspaceId: string,
  requestIds: string[],
  {
    includeCookies = true,
    includeEnvironments = true,
  }: { includeCookies?: boolean; includeEnvironments?: boolean } = {},
) => {
  showSelectExportTypeModal({
    onDone: async selectedFormat => {
      const requests: BaseModel[] = [];
      for (const requestId of requestIds) {
        const request = await services.helpers.getRequestById(requestId);
        if (request) {
          requests.push(request);
        }
      }
      const baseEnvironment = await services.environment.getByParentId(workspaceId);

      const subEnvironments = baseEnvironment ? await services.environment.listByParentId(baseEnvironment._id) : [];
      // includeEnvironments only applies to the Insomnia format; HAR always prompts when private environments exist
      const shouldPrompt =
        (selectedFormat === VALUE_HAR || includeEnvironments) && subEnvironments.some(e => e.isPrivate);
      let shouldExportPrivateEnvironments = false;
      if (shouldPrompt) {
        shouldExportPrivateEnvironments = await showExportPrivateEnvironmentsModal();
      }
      const fileName = await showSaveExportedFileDialog({
        exportedFileNamePrefix: 'Insomnia',
        selectedFormat,
      });

      if (!fileName) {
        return;
      }

      let stringifiedExport = '';
      let exportResult: InsomniaV5ExportResult | null = null;

      try {
        switch (selectedFormat) {
          case VALUE_HAR: {
            stringifiedExport = await window.main.exportRequestsHAR({
              requests,
              includePrivateDocs: shouldExportPrivateEnvironments,
            });
            break;
          }

          case VALUE_YAML: {
            exportResult = await getInsomniaV5DataExport({
              workspaceId,
              includePrivateEnvironments: shouldExportPrivateEnvironments,
              requestIds,
              includeCookies,
              includeEnvironments,
            });
            stringifiedExport = exportResult.yaml;
            break;
          }

          default: {
            throw new Error(`selected export format "${selectedFormat}" is invalid`);
          }
        }

        if (stringifiedExport) {
          await writeExportedFileToFileSystem(fileName, stringifiedExport);
          window.main.trackAnalyticsEvent({ event: AnalyticsEvent.dataExport, properties: { type: selectedFormat } });
        }

        if (exportResult) {
          showExportSkippedEntitiesToast([{ result: exportResult }]);
        }
      } catch (err) {
        showError({
          title: 'Export Failed',
          error: err,
          message: 'Export failed due to an unexpected error',
        });
        return;
      }
    },
  });
};

export const exportSpecificationToFile = async (workspace: Workspace) => {
  const apiSpec = await services.apiSpec.getByParentId(workspace._id);
  if (!apiSpec?.contents) {
    showModal(AlertModal, {
      title: 'Cannot export',
      message: (
        <>
          This <strong>{getWorkspaceLabel(workspace).singular.toLowerCase()}</strong> does not contain an OpenAPI
          specification to export.
        </>
      ),
    });
    return;
  }

  showModal(SelectModal, {
    title: 'Select Specification Format',
    value: VALUE_YAML,
    options: [
      {
        name: 'YAML',
        value: VALUE_YAML,
      },
      {
        name: 'JSON',
        value: VALUE_JSON,
      },
    ],
    message: 'Which format would you like to export as?',
    onDone: async selectedFormat => {
      if (selectedFormat !== VALUE_YAML && selectedFormat !== VALUE_JSON) {
        return;
      }

      let specification = apiSpec.contents;
      if (detectApiSpecSyntax(specification) !== selectedFormat) {
        try {
          specification = convertApiSpecSyntax(specification, selectedFormat);
        } catch {
          showError({
            title: 'Export Failed',
            message: `The specification is not valid, cannot convert to ${selectedFormat.toUpperCase()}`,
          });
          return;
        }
      }

      const fileName = await showSaveExportedFileDialog({
        exportedFileNamePrefix: workspace.name,
        selectedFormat,
      });
      if (!fileName) {
        return;
      }

      try {
        await writeExportedFileToFileSystem(fileName, specification);
        window.main.trackAnalyticsEvent({
          event: AnalyticsEvent.dataExport,
          properties: { type: selectedFormat, scope: workspace.scope },
        });
      } catch {
        showError({
          title: 'Export Failed',
          message: 'Export failed due to an unexpected error',
        });
      }
    },
  });
};

export const exportMcpClientToFile = async (workspace: Workspace) => {
  const fileName = await showSaveExportedFileDialog({
    exportedFileNamePrefix: workspace.name,
    selectedFormat: 'yaml',
  });
  if (!fileName) {
    return;
  }

  try {
    const result = await getInsomniaV5DataExport({
      workspaceId: workspace._id,
      includePrivateEnvironments: false,
    });

    if (result.yaml) {
      await writeExportedFileToFileSystem(fileName, result.yaml);
      window.main.trackAnalyticsEvent({
        event: AnalyticsEvent.dataExport,
        properties: { type: 'yaml', scope: 'mcp' },
      });
    }

    showExportSkippedEntitiesToast([{ result }]);
  } catch (err) {
    showError({
      title: 'Export Failed',
      error: err,
      message: 'Export failed due to an unexpected error',
    });
    return;
  }
};

export async function exportWorkspaceData({
  workspace,
  dirPath,
  includePrivateEnvironments,
}: {
  workspace: Workspace;
  dirPath: string;
  includePrivateEnvironments: boolean;
}): Promise<ExportOutcome> {
  const result = await getInsomniaV5DataExport({ workspaceId: workspace._id, includePrivateEnvironments });

  try {
    // A failed export writes nothing; an empty file would look like a successful export.
    if (result.yaml) {
      const workspaceName = workspace.name.replace(/ /g, '-');
      const filePath = window.path.join(dirPath, `${workspaceName}-${workspace._id}.yaml`);
      await writeExportedFileToFileSystem(filePath, result.yaml);
    }
  } catch (error) {
    console.error(error);
  }

  return { workspaceName: workspace.name, result };
}

export async function exportAllData({ dirPath }: { dirPath: string }): Promise<ExportOutcome[]> {
  const workspaces = await services.workspace.list();

  const baseEnvironments = await services.environment.list({
    parentId: { $in: workspaces.map(w => w._id) },
  });

  const subEnvironments = await services.environment.list({
    parentId: { $in: baseEnvironments.map(w => w._id) },
  });
  const shouldPrompt = subEnvironments.some(e => e.isPrivate);
  let includePrivateEnvironments = false;
  if (shouldPrompt) {
    includePrivateEnvironments = await showExportPrivateEnvironmentsModal();
  }

  const insomniaExportFolder = window.path.join(dirPath, `insomnia-export.${Date.now()}`);

  const outcomes: ExportOutcome[] = [];

  for (const workspace of workspaces) {
    outcomes.push(
      await exportWorkspaceData({
        workspace,
        dirPath: insomniaExportFolder,
        includePrivateEnvironments,
      }),
    );
  }

  showExportSkippedEntitiesToast(outcomes);

  return outcomes;
}
