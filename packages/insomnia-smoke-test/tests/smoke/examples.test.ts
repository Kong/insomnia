import { type ElectronApplication, expect, type Page } from '@playwright/test';

import { loadFixture } from '../../playwright/paths';
import { test } from '../../playwright/test';

const importSimpleCollection = async (page: Page, app: ElectronApplication) => {
  const text = await loadFixture('simple.yaml');
  await app.evaluate(async ({ clipboard }, text) => clipboard.writeText(text), text);
  await page.getByLabel('Import').click();
  await page.locator('[data-test-id="import-from-clipboard"]').click();
  await page.getByRole('button', { name: 'Scan' }).click();
  await page.getByRole('dialog').getByRole('button', { name: 'Import' }).click();
};

test.describe('Examples', () => {
  test.slow(process.platform === 'darwin' || process.platform === 'win32', 'Slow app start on these platforms');

  test('Add, open, duplicate and delete an example', async ({ page, app, insomnia }) => {
    await importSimpleCollection(page, app);

    // Add an example from the request actions menu
    await insomnia.navigationSidebar.openRequestActionsDropdown('example http');
    await page.getByRole('menuitemradio', { name: 'Add Example' }).click();

    // Adding an example opens it, and the sidebar expands the request's examples
    // section so the selected row is visible.
    const exampleToggle = page.getByTestId('example-toggle-example http');
    const exampleNode = page.getByTestId('example-node-200 OK');
    await expect.soft(exampleToggle).toBeVisible();
    await expect.soft(page).toHaveURL(/\/example\/exp_/);
    await expect.soft(exampleNode).toBeVisible();

    // Try it: send the example snapshot without persisting a Response. The actual
    // response replaces the canned view and can be applied onto the example.
    await page.getByRole('button', { name: 'Try it' }).click();
    await expect.soft(page.getByRole('button', { name: 'Update Example Response' })).toBeVisible({ timeout: 30_000 });
    await expect.soft(page.getByTestId('response-status-tag')).toContainText('200');
    // Regression: the in-memory Response must carry its body buffer, or the
    // viewer reports a filesystem read failure instead of the preview.
    await expect.soft(page.getByText('Failed to read response body from filesystem')).toHaveCount(0);
    await expect.soft(page.getByText('No body returned for response')).toHaveCount(0);
    // The actual view renders the live response headers.
    await page.getByTestId('response-pane').getByRole('tab', { name: 'Headers' }).click();
    await expect
      .soft(page.getByTestId('response-pane').getByRole('tabpanel'))
      .toContainText('X-Powered-By', { timeout: 15_000 });
    await page.getByRole('button', { name: 'Update Example Response' }).click();

    // Applying switches back to the saved view; the canned header inputs now hold
    // the live response's values.
    const updateButton = page.getByRole('button', { name: 'Update Example Response' });
    await expect.soft(updateButton).toHaveCount(0);
    await page.getByTestId('response-pane').getByRole('tab', { name: 'Headers' }).click();
    const appliedHeaderNames = page.getByTestId('response-pane').locator('input[aria-label^="Header name"]');
    await expect.soft(appliedHeaderNames.filter({ hasValue: 'X-Powered-By' }).first()).toBeVisible();

    // Collapse the request's examples section; the example nodes disappear until expanded again
    await exampleToggle.click();
    await expect.soft(page.getByTestId('example-node-200 OK')).toHaveCount(0);
    await exampleToggle.click();
    await expect.soft(page.getByTestId('example-node-200 OK')).toHaveCount(1);

    // Clicking the request's own row collapses and expands the section too, like a folder.
    const requestRow = page.getByTestId('request-node-example http');
    await requestRow.click();
    await expect.soft(requestRow).toHaveAttribute('data-selected', 'true');
    await requestRow.click();
    await expect.soft(page.getByTestId('example-node-200 OK')).toHaveCount(0);
    await requestRow.click();
    await expect.soft(page.getByTestId('example-node-200 OK')).toHaveCount(1);

    // Duplicate the example via its context menu
    await page.getByTestId('example-node-200 OK').first().click({ button: 'right' });
    await page.getByRole('menuitemradio', { name: 'Duplicate' }).click();
    await page.getByRole('dialog').locator('#prompt-input').fill('Duplicated Example');
    await page.getByRole('dialog').getByRole('button', { name: 'Create' }).click();
    await expect.soft(page.getByTestId('example-node-Duplicated Example')).toBeVisible();
    await expect.soft(page.getByTestId('example-node-Duplicated Example')).toHaveCount(1);

    // Save the real response as a second example
    await insomnia.navigationSidebar.clickRequestOrFolder('example http');
    await page.getByRole('button', { name: 'Send' }).click();
    await expect.soft(page.getByTestId('response-status-tag')).toContainText('200', { timeout: 30_000 });
    await page.getByTestId('button-save-as-example').click();
    await expect.soft(page.getByTestId('example-node-200 OK')).toHaveCount(2);

    // Delete one example via its context menu
    await page.getByTestId('example-node-200 OK').first().click({ button: 'right' });
    await page.getByRole('menuitemradio', { name: 'Delete' }).click();
    await page.getByRole('dialog').getByRole('button', { name: 'Delete' }).click();
    // "Save as example" produced a second "200 OK"; deleting one leaves the other.
    await expect.soft(page.getByTestId('example-node-200 OK')).toHaveCount(1);

    // Promote an example into a standalone request via its context menu
    await page.getByTestId('example-node-200 OK').first().click({ button: 'right' });
    await page.getByRole('menuitemradio', { name: 'Create Request from Example' }).click();
    // The created request is a normal request: the example editor is left and
    // the request pane with its Send button is shown.
    await expect.soft(page).toHaveURL(/\/debug\/request\/req_/);
    await expect.soft(page.getByRole('button', { name: 'Send' })).toBeVisible();
    // Drag-to-reorder between sibling examples is not covered here: react-aria
    // uses native HTML5 drag events, which Playwright cannot synthesize with
    // mouse primitives. Verify manually: drag one example row onto another in
    // the same request and check the order persists after a reload.
  });
});
