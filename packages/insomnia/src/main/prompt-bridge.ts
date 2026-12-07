import { randomUUID } from 'node:crypto';

import { ipcMain } from 'electron';

import type { DialogRequest } from '~/common/plugins/dialog-payload';
import type { AppPromptOptions } from '~/common/templating/types';

import { getMainWindow } from './window-registry';

export interface PromptRequestOptions extends AppPromptOptions {
  title: string;
}

const promptPendingRequests = new Map<string, (value: string | null) => void>();

export function requestPromptFromRenderer(options: PromptRequestOptions): Promise<string | null> {
  const mainWindow = getMainWindow();
  if (!mainWindow) {
    return Promise.resolve(null);
  }
  const id = randomUUID();
  return new Promise(resolve => {
    const timeout = setTimeout(() => {
      promptPendingRequests.delete(id);
      resolve(null);
    }, 60_000);
    promptPendingRequests.set(id, value => {
      clearTimeout(timeout);
      resolve(value);
    });
    mainWindow.webContents.send('ui.prompt', id, options);
  });
}

/**
 * Show a plugin dialog in the app window. Electron's native message box can only render plain text,
 * so plugin content (which arrives as HTML) has to go through the renderer's WrapperModal. No-op when
 * there is no app window, e.g. in the CLI.
 */
export function showDialogInRenderer(request: DialogRequest): void {
  getMainWindow()?.webContents.send('plugins.uiDialog', request);
}

ipcMain.on('ui.promptResult', (event, { id, value }: { id: string; value: string | null }) => {
  if (event.sender !== getMainWindow()?.webContents) {
    return;
  }
  const resolve = promptPendingRequests.get(id);
  if (!resolve) {
    return;
  }
  promptPendingRequests.delete(id);
  resolve(value);
});
