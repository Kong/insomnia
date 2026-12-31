import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { expect, type Page } from '@playwright/test';

import { test } from '../../playwright/test';

// The Scratch Pad project is named after the product
const SCRATCHPAD_PROJECT_NAME = 'Insomnia';

const openScratchpad = async (page: Page) => {
  await page.getByTestId('user-dropdown').filter({ visible: true }).click();
  await page.getByText('Log Out').click();
  await page.getByRole('button', { name: 'Log Out' }).click();
  await page.getByLabel('Use local Scratch Pad').click();
};

test('can open scratchpad', async ({ page }) => {
  await openScratchpad(page);
  await page.getByText('Sync and collaborate').click();
});

test('can create a local project and a collection in scratchpad', async ({ page, insomnia }) => {
  await openScratchpad(page);

  await insomnia.projectPage.createProject('Scratch Project');
  await expect.soft(insomnia.navigationSidebar.projectRow('Scratch Project')).toBeVisible();

  // An empty project shows a welcome screen, so create from the sidebar project menu
  await insomnia.navigationSidebar.selectProjectDropdownOption({
    actionName: 'API Collection',
    projectName: 'Scratch Project',
  });
  await page.getByRole('dialog').getByPlaceholder('Enter a name for your API Collection').fill('Scratch Collection');
  await page.getByRole('dialog').getByRole('button', { name: 'Create' }).click();
  await expect.soft(insomnia.navigationSidebar.workspaceRow('Scratch Collection')).toBeVisible();
});

test('only local and Git projects can be created in scratchpad', async ({ page }) => {
  await openScratchpad(page);

  await page.getByRole('button', { name: 'Create new Project' }).click();
  const dialog = page.getByRole('dialog');
  await expect.soft(dialog.getByRole('radio', { name: 'Project Type: local' })).toBeEnabled();
  await expect.soft(dialog.getByRole('radio', { name: 'Project Type: remote' })).toBeDisabled();
  await expect.soft(dialog.getByRole('radio', { name: 'Project Type: git' })).toBeEnabled();
  await expect.soft(dialog.getByLabel('Project Storage Restriction Banner')).toBeHidden();
});

test('can create and commit to a Git project in scratchpad', async ({ page, insomnia }) => {
  test.slow();
  const folder = fs.mkdtempSync(path.join(os.tmpdir(), 'insomnia-scratchpad-git-'));
  try {
    // The Git Sync bar only connects to a repository with a remote, so give the folder an origin.
    // No Git credential is chosen, so the commit author comes from the repository config.
    execFileSync('git', ['init'], { cwd: folder });
    execFileSync('git', ['remote', 'add', 'origin', 'http://localhost:4010/git/git-server.git'], { cwd: folder });
    execFileSync('git', ['config', 'user.name', 'Scratch Pad'], { cwd: folder });
    execFileSync('git', ['config', 'user.email', 'scratchpad@example.com'], { cwd: folder });

    await openScratchpad(page);

    await insomnia.projectPage.openGitProjectFromFolder('Scratch Git Project', folder);
    await expect.soft(insomnia.navigationSidebar.projectRow('Scratch Git Project')).toBeVisible();

    await insomnia.navigationSidebar.selectProjectDropdownOption({
      actionName: 'Collection',
      projectName: 'Scratch Git Project',
    });
    await page.getByRole('textbox', { name: 'Name', exact: true }).fill('Scratch Git Collection');
    await page.getByRole('textbox', { name: 'File name' }).fill('scratch_git_collection');
    await page.getByRole('button', { name: 'Create', exact: true }).click();
    await page.getByText('Create a new API Collection').waitFor({ state: 'hidden' });

    // The Git Sync bar must stay available inside a workspace, not only on the project dashboard
    await page.getByTestId('git-dropdown').click();
    await page.getByRole('menuitemradio', { name: 'Commit' }).click();
    await page.locator('button[name="Stage all changes"]').click();
    await page.getByRole('textbox', { name: 'Message' }).fill('scratch commit');
    await page.getByRole('button', { name: 'Commit', exact: true }).click();
    await page.getByRole('heading', { name: 'Commit Changes' }).waitFor({ state: 'hidden' });
  } finally {
    fs.rmSync(folder, { recursive: true, force: true });
  }
});

test('can import multiple workspaces into scratchpad', async ({ page, insomnia }) => {
  await openScratchpad(page);

  await insomnia.navigationSidebar.selectProject(SCRATCHPAD_PROJECT_NAME);
  await insomnia.projectPage.importFixture('import/multiple-workspaces.yaml');

  await expect.soft(insomnia.projectPage.workspaceList.workspaceLocator('Collection 1')).toBeVisible();
  await expect.soft(insomnia.projectPage.workspaceList.workspaceLocator('Collection 2')).toBeVisible();
});

test('shows the project environment picker in scratchpad', async ({ page }) => {
  await openScratchpad(page);

  await expect.soft(page.getByLabel('Select a Project Environment')).toBeVisible();
});

test('the scratchpad project offers create actions but cannot be deleted', async ({ page, insomnia }) => {
  await openScratchpad(page);

  await insomnia.navigationSidebar.openProjectActionsDropdown(SCRATCHPAD_PROJECT_NAME);
  await expect.soft(page.getByRole('menuitemradio', { name: 'API Collection' })).toBeVisible();
  await expect.soft(page.getByRole('menuitemradio', { name: 'Settings' })).toBeHidden();
  await expect.soft(page.getByRole('menuitemradio', { name: 'Delete' })).toBeHidden();
});
