import type { Page } from '@playwright/test';
import { expect } from '@playwright/test';

import type { InsomniaApp } from './pages';

/** The engines pre-request and after-response scripts can run in; see the `sandboxEngine` fixture option. */
export type SandboxEngine = 'hidden-window' | 'quickjs';

export const SANDBOX_ENGINES: SandboxEngine[] = ['hidden-window', 'quickjs'];

/**
 * Script capabilities a smoke case needs that the QuickJS sandbox does not bridge yet. A case lists
 * the ones its scripts use (collection and folder scripts included); under the QuickJS engine it runs
 * only once all of them are bridged, so one case list serves both engines instead of being copied.
 * Remove a capability from here, and from the cases, when the PR that bridges it lands.
 */
export type UnbridgedCapability =
  /** `insomnia.request` as the hidden window's object model, with writes reaching the sent request: PR 4c. */
  | 'requestObjectModel'
  /** `insomnia.response` and its assertions: PR 4d. */
  | 'responseObjectModel'
  /** `require()` and its modules: not owned by any PR yet. */
  | 'require'
  /** The global `_`: not owned by any PR yet. */
  | 'lodash'
  /** `setTimeout` and the other timers, and waiting for them: not owned by any PR yet. */
  | 'timers'
  /** `insomnia.baseEnvironment`, `collectionVariables`, `globals`, `baseGlobals`: PR 5. */
  | 'environmentScopes'
  /** `insomnia.parentFolders`: not owned by any PR yet. */
  | 'parentFolders'
  /** `insomnia.sendRequest(url, callback)` also returning a promise, as in the hidden window: PR 2 follow-up. */
  | 'sendRequestCallbackPromise'
  /** Client certificates: PR 6. */
  | 'clientCertificates';

/** Whether a case that needs `requires` can run under `engine`. */
export const canRunUnder = (engine: SandboxEngine, requires: UnbridgedCapability[]): boolean =>
  engine === 'hidden-window' || requires.length === 0;

/**
 * Sends the fixture's "engine canary" request and checks which engine ran its pre-request script.
 * Run it first under every engine: if the engine switch were mis-wired, both runs would use the
 * hidden window and a parity assertion would pass without testing anything.
 *
 * The canary tells the engines apart by `typeof require`: the hidden window passes `require` to
 * every script, QuickJS has none. It cannot read the template-tag sandbox's
 * `INSOMNIA_TEMPLATE_SANDBOX` marker, which the script sandbox does not set. When QuickJS gains
 * `require`, this check fails loudly rather than passing, and the canary needs a new signal.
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
