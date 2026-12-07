import path from 'node:path';

import { expect } from '@playwright/test';

import { getFixturePath, loadFixture } from '../../playwright/paths';
import { test } from '../../playwright/test';

test('can send request with custom ca root certificate', async ({ app, page, insomnia }) => {
  const text = await loadFixture('smoke-test-collection.yaml');
  await app.evaluate(async ({ clipboard }, text) => clipboard.writeText(text), text);

  await page.getByTestId('settings-button').click();
  await page.getByTestId('dataFolders').fill(getFixturePath(path.join('certificates', 'rootCA.pem')));
  await page.getByTestId('dataFolders-btn').click();
  await expect.soft(page.getByText('rootCA.pem')).toBeVisible();
  await page.locator('.app').press('Escape');

  await page.getByLabel('Import').click();
  await page.locator('[data-test-id="import-from-clipboard"]').click();
  await page.getByRole('button', { name: 'Scan' }).click();
  await page.getByRole('dialog').getByRole('button', { name: 'Import' }).click();

  await insomnia.navigationSidebar.clickRequestOrFolder('sends request with certs');

  await page.getByRole('button', { name: 'Send', exact: true }).click();
  await page.getByText('Error: SSL peer certificate or SSH remote key was not OK').click();

  const fixturePath = getFixturePath('certificates');

  await page.getByRole('button', { name: 'Add Certificates' }).click();

  const fileChooserPromise = page.waitForEvent('filechooser');
  await page.getByRole('button', { name: 'Add CA Certificate' }).click();

  const fileChooser = await fileChooserPromise;
  await fileChooser.setFiles(path.join(fixturePath, 'rootCA.pem'));

  await page.getByRole('button', { name: 'Done' }).click();

  // test request with certs
  await page.getByRole('button', { name: 'Send', exact: true }).click();
  await page.getByText('200 OK').click();
  await page.locator('pre').filter({ hasText: '"id": "1"' }).click();
});

test('can name and rename a client certificate', async ({ app, page, insomnia }) => {
  const text = await loadFixture('smoke-test-collection.yaml');
  await app.evaluate(async ({ clipboard }, text) => clipboard.writeText(text), text);

  await page.getByLabel('Import').click();
  await page.locator('[data-test-id="import-from-clipboard"]').click();
  await page.getByRole('button', { name: 'Scan' }).click();
  await page.getByRole('dialog').getByRole('button', { name: 'Import' }).click();
  await page.getByRole('dialog').waitFor({ state: 'hidden' });

  await insomnia.navigationSidebar.clickRequestOrFolder('sends request with certs');

  const fixturePath = getFixturePath('certificates');
  const nameLabel = page.locator('[data-editable][aria-label="Client certificate name"]');
  const nameInput = page.getByRole('textbox', { name: 'Client certificate name' });
  const hostLine = page.getByTestId('client-certificate-host');

  await page.getByRole('button', { name: 'Add Certificates' }).click();
  await page.getByRole('button', { name: 'Add client certificate' }).click();
  await page.getByTestId('client-certificate-name-input').fill('Staging cert');
  await page.locator('[name="host"]').fill('localhost');

  let fileChooser = page.waitForEvent('filechooser');
  await page.locator('[data-test-id="add-client-certificate-file-chooser"]').click();
  await (await fileChooser).setFiles(path.join(fixturePath, 'client.crt'));

  fileChooser = page.waitForEvent('filechooser');
  await page.locator('[data-test-id="add-client-certificate-key-file-chooser"]').click();
  await (await fileChooser).setFiles(path.join(fixturePath, 'client.key'));

  await page.getByRole('dialog').getByRole('button', { name: 'Add certificate' }).click();

  // the name is shown with the host underneath
  await expect.soft(nameLabel).toHaveText('Staging cert');
  await expect.soft(hostLine).toHaveText('localhost');

  // rename it
  await nameLabel.dblclick();
  await nameInput.fill('Production cert');
  await nameInput.press('Enter');
  await expect.soft(nameLabel).toHaveText('Production cert');
  await expect.soft(hostLine).toHaveText('localhost');

  // clearing the name shows an "Add name" placeholder, and the host stays in place
  await nameLabel.dblclick();
  await nameInput.fill('');
  await nameInput.press('Enter');
  const addNameButton = page.getByRole('button', { name: 'Add name' });
  await expect.soft(addNameButton).toBeVisible();
  await expect.soft(nameLabel).toBeHidden();
  await expect.soft(hostLine).toHaveText('localhost');

  // a name can be added from the placeholder
  await addNameButton.click();
  await nameInput.fill('Dev cert');
  await nameInput.press('Enter');
  await expect.soft(nameLabel).toHaveText('Dev cert');
  await expect.soft(hostLine).toHaveText('localhost');
});
