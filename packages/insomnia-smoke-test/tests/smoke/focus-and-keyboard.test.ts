import { expect, type Page } from '@playwright/test';

import { loadFixture } from '../../playwright/paths';
import { test } from '../../playwright/test';

// Regression coverage for the focus / keyboard-navigation rules:
// - creating a request focuses the URL bar
// - adding a param/header focuses the new row's Name cell
// - opening the KV environment editor focuses the trailing blank row's Name
// - create/rename/settings dialogs focus the Name field
// - the navigation sidebar expands/collapses folders with Left/Right arrows
// - Cmd/Ctrl-N adds the new request inside the selected folder
// - Shift+Left collapses the expanded children of the selected or focused row
// - Delete on a focused sidebar row asks to delete it; Backspace never does
//
// CodeMirror-backed editors (OneLineEditor) expose focus via `data-focused="on"` on their
// `.editor__container`, which is what these tests assert against.

const focusedEditorWithChild = (childIdPrefix: string) =>
  `.editor__container:has([id^="${childIdPrefix}"]) .CodeMirror-focused`;

test.describe('Focus and keyboard navigation', () => {
  test.slow(process.platform === 'darwin' || process.platform === 'win32', 'Slow app start on these platforms');

  test('creating a request focuses the URL bar', async ({ page, insomnia }) => {
    await page.getByRole('button', { name: 'Create request collection', exact: true }).click();

    // Create a fresh HTTP request (this goes through the create -> redirect path that focuses the URL).
    await insomnia.navigationSidebar.openWorkspaceActionsDropdown('My first collection');
    await page.getByRole('menuitemradio', { name: 'Http Request' }).click();

    // The URL bar should be focused so the user can start typing immediately.
    await expect.soft(page.locator(focusedEditorWithChild('request-url-bar'))).toHaveCount(1);
  });

  test('adding a query parameter focuses the Name cell', async ({ page }) => {
    await page.getByRole('button', { name: 'Create request collection', exact: true }).click();

    await page.getByRole('tab', { name: 'Params' }).click();
    await page.getByTestId('request-pane').getByRole('button', { name: 'Add', exact: true }).click();

    await expect.soft(page.locator(focusedEditorWithChild('key-value-editor__name'))).toHaveCount(1);
  });

  test('adding a header focuses the Name cell', async ({ page }) => {
    await page.getByRole('button', { name: 'Create request collection', exact: true }).click();

    await page.getByRole('tab', { name: 'Headers' }).click();
    await page.getByTestId('request-pane').getByRole('button', { name: 'Add', exact: true }).click();

    await expect.soft(page.locator(focusedEditorWithChild('key-value-editor__name'))).toHaveCount(1);
  });

  test('clicking Add moves focus off the Add button so typing lands in the new Name cell', async ({ page }) => {
    await page.getByRole('button', { name: 'Create request collection', exact: true }).click();

    await page.getByRole('tab', { name: 'Params' }).click();
    const addButton = page.getByTestId('request-pane').getByRole('button', { name: 'Add', exact: true });
    await addButton.click();

    // The Add button keeps focus until the new editor takes it; the autofocus re-grab must not treat
    // it as the user having deliberately moved to another control.
    await expect.soft(page.locator(focusedEditorWithChild('key-value-editor__name'))).toHaveCount(1);
    await expect.soft(addButton).not.toBeFocused();

    await page.keyboard.type('smoke-key');
    await expect.soft(page.locator('.editor__container:has([id^="key-value-editor__name"]) .CodeMirror-code').first()).toHaveText('smoke-key');
  });

  test('the KV environment editor focuses the blank row Name', async ({ page }) => {
    await page.getByRole('button', { name: 'Create request collection', exact: true }).click();

    await page.getByLabel('Select an API Collection Environment').click();
    await page.getByRole('button', { name: 'Manage API collection environments' }).click();
    await page.getByTestId('AddSubEnvironment').click();

    // New environments default to KV mode, so selecting the new (empty) environment renders the KV
    // editor whose trailing blank row's Name should be focused.
    const newEnvironmentRow = page.getByRole('row', { name: 'New Environment' });
    await newEnvironmentRow.waitFor({ state: 'visible' });
    // Click the painted name cell rather than the row's center: the row's flexible middle leaves a
    // gap that the modal's pane container reports as intercepting the click, and the blank-row
    // autofocus churns focus/scroll right after the editor mounts.
    await newEnvironmentRow.locator('[data-editable=true]').click();

    await expect.soft(page.locator(focusedEditorWithChild('environment-kv-editor-name'))).toHaveCount(1);
  });

  test('workspace settings dialog focuses the Name field', async ({ page, insomnia }) => {
    await page.getByRole('button', { name: 'Create request collection', exact: true }).click();

    await insomnia.navigationSidebar.openWorkspaceActionsDropdown('My first collection');
    await page.getByRole('menuitemradio', { name: 'Settings' }).click();

    await expect.soft(page.getByRole('dialog').getByRole('textbox', { name: 'Name' })).toBeFocused();
  });

  test('tabbing onto the params grid focuses the Name cell', async ({ page }) => {
    await page.getByRole('button', { name: 'Create request collection', exact: true }).click();

    await page.getByRole('tab', { name: 'Params' }).click();
    // Move focus onto the params grid the way Tab would: React Aria lands focus on a row, which the
    // editor forwards into the trailing blank row's Name editor so the user can start typing a new pair.
    await page.getByRole('listbox', { name: 'Key-value pairs' }).getByRole('option').first().focus();

    await expect.soft(page.locator(focusedEditorWithChild('key-value-editor__name'))).toHaveCount(1);
  });

  test('Tab from the URL bar moves focus to Send', async ({ page, insomnia }) => {
    await page.getByRole('button', { name: 'Create request collection', exact: true }).click();

    await insomnia.navigationSidebar.openWorkspaceActionsDropdown('My first collection');
    await page.getByRole('menuitemradio', { name: 'Http Request' }).click();

    // Fresh request focuses the URL bar; Tab should advance to the Send button. (The URL autofocus
    // re-grab loop must not yank focus back when Tab lands on the Send button.)
    await expect.soft(page.locator(focusedEditorWithChild('request-url-bar'))).toHaveCount(1);
    await page.keyboard.press('Tab');
    await expect.soft(page.getByRole('button', { name: 'Send', exact: true })).toBeFocused();
  });

  test('Tab reaches the request tabs and they show a keyboard focus ring', async ({ page, insomnia }) => {
    await page.getByRole('button', { name: 'Create request collection', exact: true }).click();

    await insomnia.navigationSidebar.openWorkspaceActionsDropdown('My first collection');
    await page.getByRole('menuitemradio', { name: 'Http Request' }).click();
    await expect.soft(page.locator(focusedEditorWithChild('request-url-bar'))).toHaveCount(1);

    // Tab order out of the URL bar: Send -> send dropdown -> request tablist (Params).
    await page.keyboard.press('Tab');
    await page.keyboard.press('Tab');
    await page.keyboard.press('Tab');

    const paramsTab = page.getByRole('tab', { name: 'Params' });
    await expect.soft(paramsTab).toBeFocused();
    // React Aria marks keyboard focus with data-focus-visible, which drives the visible focus ring.
    await expect.soft(paramsTab).toHaveAttribute('data-focus-visible', 'true');

    // Arrow keys move between the request tabs.
    await page.keyboard.press('ArrowRight');
    await expect.soft(page.getByRole('tab', { name: 'Body' })).toBeFocused();
  });

  test.describe('with an imported collection', () => {
    test.beforeEach(async ({ app, page }) => {
      const text = await loadFixture('simple.yaml');
      await app.evaluate(async ({ clipboard }, text) => clipboard.writeText(text), text);
      await page.getByLabel('Import').click();
      await page.locator('[data-test-id="import-from-clipboard"]').click();
      await page.getByRole('button', { name: 'Scan' }).click();
      await page.getByRole('dialog').getByRole('button', { name: 'Import' }).click();
      await page.getByRole('dialog').waitFor({ state: 'hidden' });
      // Import lands in the imported collection's debug view; wait for its folder to appear in the sidebar.
      await page.getByTestId('request-node-test folder').waitFor({ state: 'visible' });
    });

    test('Left/Right arrows collapse and expand a folder', async ({ page }) => {
      const folderRow = page.locator('[role="row"]:has([data-testid="request-node-test folder"])');

      // Imported folders start collapsed
      await expect.soft(page.getByLabel('Expand test folder')).toBeVisible();

      // ArrowRight always expands (no-op if already expanded), ArrowLeft always collapses.
      await folderRow.press('ArrowRight');
      await expect.soft(page.getByLabel('Collapse test folder')).toBeVisible();

      await folderRow.press('ArrowLeft');
      await expect.soft(page.getByLabel('Expand test folder')).toBeVisible();

      await folderRow.press('ArrowRight');
      await expect.soft(page.getByLabel('Collapse test folder')).toBeVisible();
    });

    test('Delete on a focused sidebar row opens the delete confirmation, Backspace does not', async ({ page }) => {
      const folderRow = page.locator('[role="row"]:has([data-testid="request-node-test folder"])');
      const deleteDialog = page.getByRole('dialog').filter({ hasText: 'Delete Folder' });

      // Backspace must not delete (it's reserved for editing text), even with a row focused.
      await folderRow.focus();
      await folderRow.press('Backspace');
      await expect.soft(deleteDialog).toBeHidden();

      // Delete on the focused row asks for confirmation; cancelling keeps the folder.
      await folderRow.press('Delete');
      await expect.soft(deleteDialog).toBeVisible();
      await deleteDialog.getByRole('button', { name: 'Cancel' }).click();
      await expect.soft(deleteDialog).toBeHidden();
      await expect.soft(page.getByTestId('request-node-test folder')).toBeVisible();

      // Confirming removes it.
      await folderRow.press('Delete');
      await deleteDialog.getByRole('button', { name: 'Delete' }).click();
      await expect.soft(page.getByTestId('request-node-test folder')).toBeHidden();
    });

    test('Delete inside the sidebar filter edits text and does not open the delete confirmation', async ({
      page,
      insomnia,
    }) => {
      await insomnia.navigationSidebar.fillFilter('test');
      await insomnia.navigationSidebar.filterInput.press('Delete');
      await expect.soft(page.getByRole('dialog')).toBeHidden();
    });

    test('Cmd/Ctrl-N adds the request inside the selected folder', async ({ page }) => {
      const folderRow = page.locator('[role="row"]:has([data-testid="request-node-test folder"])');

      // Collapse the folder (ArrowLeft is a no-op if already collapsed) so its later auto-expansion
      // is a clean signal that the new request was nested inside it.
      await folderRow.press('ArrowLeft');
      await expect.soft(page.getByLabel('Expand test folder')).toBeVisible();

      // Select the folder (no request active), then create a request via the keyboard shortcut.
      await page.getByTestId('request-node-test folder').click();
      await page.locator('.app').press('ControlOrMeta+n');

      // Navigating to the new request auto-expands its ancestor folder, proving it was created inside.
      await expect.soft(page.getByLabel('Collapse test folder')).toBeVisible();
    });

    test('request settings dialog focuses the Name field', async ({ page, insomnia }) => {
      await insomnia.navigationSidebar.selectRequestDropdownOption({
        actionName: 'Settings',
        requestName: 'example http',
      });

      await expect.soft(page.getByRole('dialog').getByRole('textbox', { name: 'Name' })).toBeFocused();
    });

    test('folder settings dialog focuses the Name field', async ({ page, insomnia }) => {
      await insomnia.navigationSidebar.selectRequestGroupDropdownOption({
        actionName: 'Settings',
        requestGroupName: 'test folder',
      });

      await expect.soft(page.getByRole('dialog').getByRole('textbox', { name: 'Name' })).toBeFocused();
    });
  });

  test.describe('Collapse All shortcut (Shift+Left)', () => {
    const rowOf = (page: Page, testId: string) => page.locator(`[role="row"]:has([data-testid="${testId}"])`);

    test.beforeEach(async ({ app, page }) => {
      const text = await loadFixture('environment-cascade-collection.yaml');
      await app.evaluate(async ({ clipboard }, text) => clipboard.writeText(text), text);
      await page.getByLabel('Import').click();
      await page.locator('[data-test-id="import-from-clipboard"]').click();
      await page.getByRole('button', { name: 'Scan' }).click();
      await page.getByRole('dialog').getByRole('button', { name: 'Import' }).click();
      await page.getByRole('dialog').waitFor({ state: 'hidden' });

      // ArrowRight only ever expands, so this works whether the imported folders start expanded or collapsed
      await rowOf(page, 'request-node-cascadeFolder').press('ArrowRight');
      await page.getByTestId('request-node-cascadeFolder').and(page.locator('[data-expanded="true"]')).waitFor();
      await rowOf(page, 'request-node-innerFolder').press('ArrowRight');
      await page.getByTestId('request-node-innerFolder').and(page.locator('[data-expanded="true"]')).waitFor();
    });

    test('collapses the collections of the focused project', async ({ page }) => {
      const collectionNode = page.getByTestId('workspace-node-Environment Cascade');
      await collectionNode.and(page.locator('[data-expanded="true"]')).waitFor();
      const projectName = await collectionNode.getAttribute('data-project');

      // Keyboard focus, not a click: clicking a project opens the project page, which moves focus to its request input
      await rowOf(page, `project-node-${projectName}`).focus();
      await page.keyboard.press('Shift+ArrowLeft');

      await expect.soft(collectionNode).toHaveAttribute('data-expanded', 'false');
    });

    test('collapses the top-level folders of the selected collection', async ({ page }) => {
      await page.getByTestId('workspace-node-Environment Cascade').click();
      await page.keyboard.press('Shift+ArrowLeft');

      await expect.soft(page.getByTestId('request-node-cascadeFolder')).toHaveAttribute('data-expanded', 'false');
    });

    test('collapses the sub-folders of the focused folder but not the folder itself', async ({ page }) => {
      await rowOf(page, 'request-node-cascadeFolder').focus();
      await page.keyboard.press('Shift+ArrowLeft');

      await expect.soft(page.getByTestId('request-node-innerFolder')).toHaveAttribute('data-expanded', 'false');
      await expect.soft(page.getByTestId('request-node-cascadeFolder')).toHaveAttribute('data-expanded', 'true');
    });
  });
});
