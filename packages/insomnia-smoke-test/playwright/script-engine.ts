import type { Page } from '@playwright/test';
import { expect } from '@playwright/test';

import type { InsomniaApp } from './pages';

export type SandboxEngine = 'hidden-window' | 'quickjs';

export const SANDBOX_ENGINES: SandboxEngine[] = ['hidden-window', 'quickjs'];

/**
 * Script capabilities QuickJS does not bridge yet, each with the PR that bridges it. A case lists the
 * ones its scripts use and runs under QuickJS only when none are left. Delete an entry when its PR lands.
 */
export type UnbridgedCapability =
  | 'requestObjectModel' // PR 4c
  | 'responseObjectModel' // PR 4d
  | 'require' // no PR yet
  | 'lodash' // global `_`, no PR yet
  | 'timers' // no PR yet
  | 'environmentScopes' // baseEnvironment, collectionVariables, globals: PR 5
  | 'parentFolders' // no PR yet
  | 'sendRequestCallbackPromise' // sendRequest(url, callback) also returning a promise: PR 2 follow-up
  | 'clientCertificates'; // PR 6

export const canRunUnder = (engine: SandboxEngine, requires: UnbridgedCapability[]): boolean =>
  engine === 'hidden-window' || requires.length === 0;

/**
 * Checks which engine ran the "engine canary" request, so a mis-wired engine switch cannot make both
 * runs use the hidden window. It relies on `typeof require`, which only the hidden window has.
 */
export const expectScriptEngine = async (page: Page, insomnia: InsomniaApp, engine: SandboxEngine) => {
  await insomnia.navigationSidebar.clickRequestOrFolder('engine canary');
  await page.getByTestId('request-pane').getByRole('button', { name: 'Send' }).click();
  await expect(page.locator('[data-testid="response-status-tag"]:visible')).toContainText('200 OK');
  // The status tag can render before the response body does, so poll until the echoed body parses.
  const lines = page.getByTestId('response-pane').getByTestId('CodeEditor').locator('.CodeMirror-line');
  await expect
    .poll(async () => {
      try {
        return JSON.parse(JSON.parse((await lines.allInnerTexts()).join(' ')).data);
      } catch {
        return null;
      }
    })
    .toEqual({ scriptEngine: engine });
};
