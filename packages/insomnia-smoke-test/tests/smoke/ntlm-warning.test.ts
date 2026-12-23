import { expect } from '@playwright/test';

import { test } from '../../playwright/test';

test('shows NTLM warnings for existing requests and remembers global dismissal', async ({ insomnia }) => {
  test.slow(process.platform === 'darwin' || process.platform === 'win32', 'Slow app start on these platforms');
  // Environments without an OS credential store show a blocking first-run notice.
  const dismissEncryptionNotice = async () => {
    await insomnia.page.addLocatorHandler(
      insomnia.page.getByRole('dialog', { name: 'The local encryption key is not available' }),
      async () => insomnia.page.getByTestId('field-encryption-continue').click(),
    );
  };
  await dismissEncryptionNotice();

  await expect.soft(insomnia.page.getByTestId('ntlm-global-warning')).toBeHidden();

  await insomnia.projectPage.importFixture('ntlm-warning-collection.yaml');
  await expect.soft(insomnia.page.getByTestId('ntlm-global-warning')).toBeVisible({ timeout: 15_000 });

  await insomnia.navigationSidebar.clickRequestOrFolder('own ntlm request');
  await expect.soft(insomnia.page.getByTestId('ntlm-request-warning')).toBeVisible();

  await insomnia.navigationSidebar.clickRequestOrFolder('inherited ntlm request');
  await expect.soft(insomnia.page.getByTestId('ntlm-request-warning')).toBeVisible();

  await insomnia.navigationSidebar.clickRequestOrFolder('plain request');
  await expect.soft(insomnia.page.getByTestId('ntlm-request-warning')).toBeHidden();

  await insomnia.navigationSidebar.clickRequestOrFolder('overridden ntlm request');
  await expect.soft(insomnia.page.getByTestId('ntlm-request-warning')).toBeVisible();

  await insomnia.navigationSidebar.clickRequestOrFolder('own ntlm request');
  await insomnia.page.getByRole('button', { name: 'Got it' }).click();
  await expect.soft(insomnia.page.getByTestId('ntlm-global-warning')).toBeHidden();
  await expect.soft(insomnia.page.getByTestId('ntlm-request-warning')).toBeVisible();

  await insomnia.relaunch();
  await dismissEncryptionNotice();
  await insomnia.navigationSidebar.clickRequestOrFolder('inherited ntlm request');
  await expect.soft(insomnia.page.getByTestId('ntlm-request-warning')).toBeVisible();
  await expect.soft(insomnia.page.getByTestId('ntlm-global-warning')).toBeHidden();
});
