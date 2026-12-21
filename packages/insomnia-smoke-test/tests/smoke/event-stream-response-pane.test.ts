import type { Page } from '@playwright/test';
import { expect } from '@playwright/test';

import type { InsomniaApp } from '../../playwright/pages';
import { test } from '../../playwright/test';

// All three tests start the same way: an imported cURL command whose `Accept` header decides whether
// the request is plain HTTP or an Event Stream. Only the URL differs, so the import is setup shared
// here rather than repeated (and drifting) in each test.
const importCurl = async (page: Page, insomnia: InsomniaApp, curl: string) => {
  await page.getByRole('button', { name: 'Create request collection', exact: true }).click();
  await insomnia.navigationSidebar.openWorkspaceActionsDropdown('My first collection');
  await page.getByRole('menuitemradio', { name: 'From Curl' }).click();
  await page.getByRole('dialog').locator('.CodeMirror textarea').fill(curl);
  await page.getByRole('dialog').getByRole('button', { name: 'Import' }).click();
};

// An Event Stream (SSE) response stores its NDJSON event log in `bodyPath`, exactly where a plain
// HTTP response keeps its raw body, so what counts as an event has to come from the content. Flipping
// `Accept` to text/event-stream after sending used to feed that HTTP body to the events table, which
// threw `Could not determine key for item` and blanked the whole response pane.
test('Event Stream: an HTTP response is not re-read as an event log after flipping the Accept header', async ({
  page,
  insomnia,
}) => {
  test.slow(process.platform === 'darwin' || process.platform === 'win32', 'Slow app start on these platforms');

  const responsePane = page.getByTestId('response-pane').first();
  const responseBody = responsePane.locator('[data-testid="CodeEditor"]:visible');
  const requestPane = page.getByTestId('request-pane');

  // Compact single-line JSON: a pretty-printed body would fail to parse line by line, hiding the bug.
  await importCurl(page, insomnia, 'curl --url http://127.0.0.1:4010/pets/1');
  await expect.soft(requestPane.getByTestId('OneLineEditor').getByText('http://127.0.0.1:4010/pets/1')).toBeVisible();

  await requestPane.getByRole('button', { name: 'Send' }).click();
  await expect.soft(responsePane.getByTestId('response-status-tag')).toContainText('200', { timeout: 10_000 });
  await expect.soft(responseBody).toContainText('"id"');

  // Flip the request to an Event Stream by adding its Accept header.
  await requestPane.getByRole('tab', { name: 'Headers' }).click();
  const listbox = requestPane.getByRole('listbox', { name: 'Key-value pairs', exact: true });
  await listbox.getByRole('option').last().getByTestId('OneLineEditor').first().locator('.CodeMirror').click();
  await page.keyboard.type('Accept');
  // The tab badge counts persisted headers plus the read-only rows (3), so 4 means the commit landed.
  await expect.soft(requestPane.getByRole('tab', { name: 'Headers 4' })).toBeVisible();
  const acceptRow = listbox.getByRole('option').filter({ hasText: 'Accept' }).first();
  await acceptRow.getByTestId('OneLineEditor').nth(1).locator('.CodeMirror').click();
  await page.keyboard.type('text/event-stream');
  await expect.soft(requestPane.getByRole('button', { name: 'Connect' })).toBeVisible({ timeout: 5000 });

  // The request is an Event Stream now: its response is rendered by the stream pane, and the stored
  // HTTP body is not turned into events (only event shaped lines are). This used to throw in the
  // events table and blank the whole pane.
  await expect.soft(responsePane.getByRole('tab', { name: 'Events' })).toBeVisible();
  await expect.soft(responsePane.getByTestId('response-status-tag')).toContainText('200');
});

test('Event Stream: connecting shows the received events in the events view', async ({ page, insomnia }) => {
  test.slow(process.platform === 'darwin' || process.platform === 'win32', 'Slow app start on these platforms');

  const requestPane = page.getByTestId('request-pane');

  await importCurl(page, insomnia, `curl --url http://127.0.0.1:4010/sse -H 'Accept: text/event-stream'`);
  await expect.soft(requestPane.getByTestId('OneLineEditor').getByText('http://127.0.0.1:4010/sse')).toBeVisible();

  await requestPane.getByRole('button', { name: 'Connect' }).click();

  const responsePane = page.getByTestId('response-pane').first();
  await expect.soft(responsePane.getByTestId('response-status-tag')).toContainText('200', { timeout: 10_000 });
  // The events view is what renders a stream response - the raw body would only show the NDJSON log.
  await expect.soft(responsePane.getByRole('tab', { name: 'Events' })).toBeVisible();
  await expect.soft(responsePane.getByRole('columnheader', { name: 'Data' })).toBeVisible();
  await expect.soft(responsePane.getByText('hello-from-sse-1')).toBeVisible();
  await expect.soft(responsePane.getByText('hello-from-sse-2')).toBeVisible();
});

// The routes above write both events back to back, so they cannot show that an event is rendered while
// the connection is still open. `/sse-gated` holds the stream open and only writes the second event when
// the test releases it, which makes "event two has not arrived" a statement about server state rather
// than about elapsed time - hence no sleep anywhere in this test.
test('Event Stream: gated events render incrementally and end with a terminal state', async ({
  page,
  insomnia,
  request,
}) => {
  test.slow(process.platform === 'darwin' || process.platform === 'win32', 'Slow app start on these platforms');

  const requestPane = page.getByTestId('request-pane');
  const responsePane = page.getByTestId('response-pane').first();

  await importCurl(page, insomnia, `curl --url http://127.0.0.1:4010/sse-gated -H 'Accept: text/event-stream'`);
  await expect
    .soft(requestPane.getByTestId('OneLineEditor').getByText('http://127.0.0.1:4010/sse-gated'))
    .toBeVisible();
  // The Accept header is what makes this an Event Stream request, so `Connect` replaces `Send`.
  await expect.soft(requestPane.getByRole('button', { name: 'Connect' })).toBeVisible();

  try {
    await requestPane.getByRole('button', { name: 'Connect' }).click();

    await expect.soft(responsePane.getByTestId('response-status-tag')).toContainText('200', { timeout: 10_000 });
    // A curl stream writes no `open` event, so the url bar is what shows the connection is up.
    await expect.soft(requestPane.getByRole('button', { name: 'Disconnect' })).toBeVisible({ timeout: 10_000 });
    await expect.soft(responsePane.getByRole('tab', { name: 'Events' })).toBeVisible();

    // The incremental part: event one is on screen while the server is still holding the connection
    // open, and event two has not been written yet.
    await expect.soft(responsePane.getByText('gated-event-one')).toBeVisible({ timeout: 10_000 });
    await expect.soft(responsePane.getByText('gated-event-two')).toHaveCount(0);

    // Released through the server's control route, out-of-band from the app under test.
    const released = await request.post('http://127.0.0.1:4010/sse-gated/release?event=gated-event-two');
    expect.soft(released.ok(), await released.text()).toBe(true);

    await expect.soft(responsePane.getByText('gated-event-two')).toBeVisible({ timeout: 10_000 });

    // The main process reverses the event log before returning it, so the newest event is row 0.
    const rows = await responsePane.getByRole('row').allTextContents();
    const first = rows.findIndex(row => row.includes('gated-event-one'));
    const second = rows.findIndex(row => row.includes('gated-event-two'));
    expect.soft(second).toBeGreaterThanOrEqual(0);
    expect.soft(first).toBeGreaterThan(second);

    // Ending the stream from the server side.
    const closed = await request.post('http://127.0.0.1:4010/sse-gated/close');
    expect.soft(closed.ok(), await closed.text()).toBe(true);
    // The terminal state asserted here is readyState: the url bar goes back to Connect. Observed while
    // writing this test: after the stream ended the table was not re-read, so the `close` entry (which
    // is on disk in the event log) never showed up as a row. That difference is recorded in the PR
    // description and is deliberately not asserted here.
    await expect.soft(requestPane.getByRole('button', { name: 'Connect' })).toBeVisible({ timeout: 10_000 });
    await expect.soft(requestPane.getByRole('button', { name: 'Disconnect' })).toHaveCount(0);
  } finally {
    // Idempotent: answers 200 when there is nothing to close, so a failed assertion above cannot leave
    // the gated stream open for the rest of the run. A failure here must not mask the real assertion.
    await request.post('http://127.0.0.1:4010/sse-gated/close').catch(error => {
      console.error('[sse-gated] cleanup close failed', error);
    });
  }
});
