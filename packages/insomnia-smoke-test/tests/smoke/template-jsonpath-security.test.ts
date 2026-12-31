import { expect } from '@playwright/test';

import { test } from '../../playwright/test';

// INS-4039: the jsonpath and response template tags pass user-supplied filters to jsonpath-plus.
// 11.3.0 disables the Function-constructor escape used by the reported payload without disabling
// filter evaluation. Normal sends render in the templating web worker; a response tag resend makes
// the main process render the dependency request itself, so the payload must be rejected in both.
// Run: npm run test:smoke:dev -- template-jsonpath-security

test('JsonPath template tags reject the RCE payload in the templating worker and the main process', async ({ app, page, insomnia }) => {
  test.slow(process.platform === 'darwin' || process.platform === 'win32', 'Slow app start on these platforms');

  await insomnia.projectPage.importFixture('jsonpath-security-collection.yaml');

  const sendButton = page.getByTestId('request-pane').getByRole('button', { name: 'Send' });
  const renderError = page.getByRole('dialog').filter({ hasText: 'Unexpected Request Failure' });

  // The payload sets this global in whichever process evaluates the filter: the templating web
  // worker for a normal send, the main process when a chained send renders a dependency.
  const readRceMarker = async () => {
    const mainMarker = await app.evaluate(() =>
      Object.getOwnPropertyDescriptor(globalThis, '__INS4039_RCE__')?.value,
    );
    const workerMarkers = await Promise.all(
      page.workers().map(worker =>
        worker.evaluate(() => Object.getOwnPropertyDescriptor(globalThis, '__INS4039_RCE__')?.value),
      ),
    );
    return [mainMarker, ...workerMarkers].filter(value => value !== undefined);
  };
  const resetRceMarker = async () => {
    await app.evaluate(() => {
      Reflect.deleteProperty(globalThis, '__INS4039_RCE__');
    });
    await Promise.all(
      page.workers().map(worker =>
        worker.evaluate(() => {
          Reflect.deleteProperty(globalThis, '__INS4039_RCE__');
        }),
      ),
    );
  };

  // Response Tag RCE filters the stored response of this request.
  await insomnia.navigationSidebar.clickRequestOrFolder('CRUD Seed');
  await sendButton.click();
  await expect.soft(page.getByTestId('response-pane').getByTestId('response-status-tag')).toContainText('201');

  for (const requestName of ['JsonPath Tag RCE', 'Response Tag RCE']) {
    await resetRceMarker();
    await insomnia.navigationSidebar.clickRequestOrFolder(requestName);
    await sendButton.click();

    await expect.soft(renderError, `${requestName}: expected a render error dialog`).toBeVisible();
    await expect.soft(renderError, `${requestName}: expected the filter to be rejected`).toContainText('Invalid JSONPath query');
    await renderError.getByRole('button', { name: 'Ok' }).click();
    expect.soft(await readRceMarker(), `${requestName}: payload must not execute`).toEqual([]);
  }

  await resetRceMarker();
  await insomnia.navigationSidebar.clickRequestOrFolder('Chain Victim');
  await sendButton.click();
  await expect.soft(renderError).toBeVisible();

  // Read the marker before the dialog text assertion so a vulnerable build fails on the marker
  // instead of on dialog text.
  expect.soft(await readRceMarker(), 'Chain Victim: payload must not execute in the main process').toEqual([]);
  await expect.soft(renderError).toContainText('Invalid JSONPath query');
  await renderError.getByRole('button', { name: 'Ok' }).click();
});
