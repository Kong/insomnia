import { type ElectronApplication, expect } from '@playwright/test';

import { loadFixture } from '../../playwright/paths';
import { test } from '../../playwright/test';

const findWindowByTitle = async (app: ElectronApplication, title: string) => {
  for (const window of await app.windows()) {
    if ((await window.title().catch(() => '')) === title) {
      return window;
    }
  }

  throw new Error(`Window with title "${title}" not found`);
};

test.describe('test hidden window handling', () => {
  test('can cancel pre-request script', async ({ app, page, insomnia }) => {
    test.slow(process.platform === 'darwin' || process.platform === 'win32', 'Slow app start on these platforms');

    const text = await loadFixture('pre-request-collection.yaml');
    await app.evaluate(async ({ clipboard }, text) => clipboard.writeText(text), text);

    await page.getByLabel('Import').click();
    await page.locator('[data-test-id="import-from-clipboard"]').click();
    await page.getByRole('button', { name: 'Scan' }).click();
    await page.getByRole('dialog').getByRole('button', { name: 'Import' }).click();
    // Imported folders start collapsed
    await insomnia.navigationSidebar.expandAllFolders();

    await insomnia.navigationSidebar.openWorkspaceActionsDropdown('Pre-request Scripts');
    await page.getByRole('menuitemradio', { name: 'Export', exact: true }).click();
    await page.getByRole('button', { name: 'Export' }).click();
    await page.getByText('Which format would you like to export as?').click();
    await page.locator('.app').press('Escape');

    await insomnia.navigationSidebar.clickRequestOrFolder('Long running task');
    await page.getByTestId('request-pane').getByRole('button', { name: 'Send' }).click();

    await page.getByRole('button', { name: 'Cancel Request' }).click();

    // check the response pane message
    await page.click('text=Request was cancelled');

    await page.getByText('Special template tag format').click();
    await expect.soft(page.getByText(`_['examplehost']`)).toBeVisible();

    await page.getByTestId('request-pane').getByRole('button', { name: 'Send' }).click();
    await page.getByText('200 OK').click();

    await page.getByText('Multiple template tags format').click();
    await expect.soft(page.getByText(`_['a']['b']['c']['url']`)).toBeVisible();

    await page.getByTestId('request-pane').getByRole('button', { name: 'Send' }).click();
    await page.getByText('200 OK').click();
  });

  test('handle hidden browser window getting closed', async ({ app, page, insomnia }) => {
    test.slow(process.platform === 'darwin' || process.platform === 'win32', 'Slow app start on these platforms');

    const text = await loadFixture('pre-request-collection.yaml');
    await app.evaluate(async ({ clipboard }, text) => clipboard.writeText(text), text);

    await page.getByLabel('Import').click();
    await page.locator('[data-test-id="import-from-clipboard"]').click();
    await page.getByRole('button', { name: 'Scan' }).click();
    await page.getByRole('dialog').getByRole('button', { name: 'Import' }).click();
    // Imported folders start collapsed
    await insomnia.navigationSidebar.expandAllFolders();

    await page.getByTestId('settings-button').click();
    await page.getByLabel('Request timeout (ms)').fill('1000');
    await page.getByRole('button', { name: 'Modal Close Button' }).click();

    await insomnia.navigationSidebar.clickRequestOrFolder('Long running task - post');
    await page.getByTestId('request-pane').getByRole('button', { name: 'Send', exact: true }).click();

    await page.getByText('Executing script timeout').click();
    await page.getByRole('tab', { name: 'Console' }).click();
    await page.getByRole('tab', { name: 'Preview' }).click();

    const hiddenWindow = await findWindowByTitle(app, 'Hidden Browser Window');
    hiddenWindow.close();

    await page.getByTestId('settings-button').click();
    await page.getByLabel('Request timeout (ms)').fill('6000');
    await page.getByRole('button', { name: 'Modal Close Button' }).click();

    await page.getByTestId('request-pane').getByRole('button', { name: 'Send' }).click();

    // it should still work
    const statusTag = page.locator('[data-testid="response-status-tag"]:visible');
    await expect.soft(statusTag).toContainText('200 OK');
  });

  test('window should be restarted if it hangs', async ({ app, page, insomnia }) => {
    test.slow(process.platform === 'darwin' || process.platform === 'win32', 'Slow app start on these platforms');

    // load collection
    const text = await loadFixture('pre-request-collection.yaml');
    await app.evaluate(async ({ clipboard }, text) => clipboard.writeText(text), text);

    await page.getByLabel('Import').click();
    await page.locator('[data-test-id="import-from-clipboard"]').click();
    await page.getByRole('button', { name: 'Scan' }).click();
    await page.getByRole('dialog').getByRole('button', { name: 'Import' }).click();
    // Imported folders start collapsed
    await insomnia.navigationSidebar.expandAllFolders();

    // update timeout
    await page.getByTestId('settings-button').click();
    await page.getByLabel('Request timeout (ms)').fill('5000');
    await page.getByRole('button', { name: 'Modal Close Button' }).click();

    // send the request with infinite loop script
    await insomnia.navigationSidebar.clickRequestOrFolder('infinite loop');
    await page.getByTestId('request-pane').getByRole('button', { name: 'Send', exact: true }).click();
    // await page.getByText('Timeout: Hidden browser window is not responding').click();

    await page.getByText('Executing script timeout').click();

    // send the another script with normal script
    await insomnia.navigationSidebar.clickRequestOrFolder('simple log');

    const codeMirror = page.getByTestId('OneLineEditor').first().locator('.CodeMirror');
    await expect
      .soft(codeMirror.locator('.CodeMirror-line').getByRole('presentation'))
      .toHaveText('http://127.0.0.1:4010/echo?simple=true');
    await page.getByTestId('request-pane').getByRole('button', { name: 'Send', exact: true }).click();

    // it should still work
    const statusTag = page.locator('[data-testid="response-status-tag"]:visible');
    await expect.soft(statusTag).toContainText('200 OK');
  });
});
