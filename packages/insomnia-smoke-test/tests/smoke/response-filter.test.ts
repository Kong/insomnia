import { expect } from '@playwright/test';

import { test } from '../../playwright/test';

// Response panel JSONPath filter, evaluated in the renderer through the same jsonpath-plus library.
// Run: npm run test:smoke:dev -- response-filter

test('filters the response body with a JSONPath expression', async ({ page, insomnia }) => {
  await insomnia.projectPage.importFixture('response-filter-collection.yaml');

  const sendButton = page.getByTestId('request-pane').getByRole('button', { name: 'Send' });
  const responsePane = page.getByTestId('response-pane');
  const statusTag = responsePane.getByTestId('response-status-tag');
  const responseBody = responsePane.locator('[data-testid="CodeEditor"]:visible');

  await insomnia.navigationSidebar.clickRequestOrFolder('Filter Response Body');
  await sendButton.click();
  await expect.soft(statusTag).toContainText('201');
  await expect.soft(responseBody).toContainText('cheap');

  const filterInput = responsePane.getByTitle('Filter response body');
  await filterInput.fill('$.items[?(@.price < 10)].title');
  await filterInput.press('Enter');
  await expect.soft(responseBody).toContainText('cheap');
  await expect.soft(responseBody).not.toContainText('expensive');

  await filterInput.fill('');
  await expect.soft(responseBody).toContainText('expensive');
});
