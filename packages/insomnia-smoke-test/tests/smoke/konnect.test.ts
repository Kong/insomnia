import { type APIRequestContext, expect, type Page } from '@playwright/test';

import type { InsomniaApp } from '../../playwright/pages';
import { test } from '../../playwright/test';

test.describe('Konnect plugin info', () => {
  const controlPlane = {
    id: 'cp-e2e',
    name: 'E2E Control Plane',
    description: 'Control plane used by the plugin tab smoke test',
    region: 'us',
    config: {
      cluster_type: 'CLUSTER_TYPE_CONTROL_PLANE',
      control_plane_endpoint: 'https://cp-e2e.example.com',
      cloud_gateway: false,
    },
    proxy_urls: null,
  };

  const service = {
    id: 'svc-e2e',
    name: 'flights-svc',
    protocol: 'http',
    host: 'flights.example.com',
    port: 80,
    path: null,
    enabled: true,
    tags: null,
  };

  const route = {
    id: 'route-e2e',
    name: 'flights-collection',
    methods: ['GET'],
    paths: ['/flights'],
    protocols: ['http'],
    hosts: null,
    headers: null,
    snis: null,
    expression: null,
    service: { id: 'svc-e2e' },
  };

  const wsRoute = {
    id: 'route-ws-e2e',
    name: 'echo-ws',
    methods: null,
    paths: ['/ws'],
    protocols: ['ws'],
    hosts: null,
    headers: null,
    snis: null,
    expression: null,
    service: { id: 'svc-e2e' },
  };

  const grpcRoute = {
    id: 'route-grpc-e2e',
    name: 'hello-grpc',
    methods: null,
    paths: ['/hello.HelloService/SayHello'],
    protocols: ['grpc'],
    hosts: null,
    headers: null,
    snis: null,
    expression: null,
    service: { id: 'svc-e2e' },
  };

  const plugin = (overrides: Record<string, unknown>) => ({
    instance_name: null,
    enabled: true,
    config: {},
    protocols: null,
    tags: null,
    condition: null,
    ordering: null,
    route: null,
    service: null,
    consumer: null,
    consumer_group: null,
    ...overrides,
  });

  const plugins = [
    plugin({ id: 'plugin-route-auth', name: 'key-auth', route: { id: 'route-e2e' } }),
    plugin({
      id: 'plugin-service-rate-limit',
      name: 'rate-limiting',
      service: { id: 'svc-e2e' },
      config: { minute: 5 },
    }),
    plugin({
      id: 'plugin-global-cors',
      name: 'cors',
      ordering: { before: { access: ['key-auth'] } },
    }),
    plugin({
      id: 'plugin-route-conditional',
      name: 'request-termination',
      route: { id: 'route-e2e' },
      condition: 'http.path == "/flights"',
      consumer: { id: 'consumer-e2e' },
    }),
    plugin({ id: 'plugin-ws-auth', name: 'key-auth', route: { id: 'route-ws-e2e' }, protocols: ['ws'] }),
    plugin({ id: 'plugin-grpc-auth', name: 'key-auth', route: { id: 'route-grpc-e2e' }, protocols: ['grpc'] }),
    plugin({ id: 'plugin-other-route', name: 'basic-auth', route: { id: 'route-other' } }),
    plugin({
      id: 'plugin-other-route-transformer',
      name: 'request-transformer',
      route: { id: 'route-other' },
    }),
    plugin({ id: 'plugin-global-auth', name: 'key-auth' }),
  ];

  const fixtures = {
    controlPlanes: [controlPlane],
    services: [service],
    routes: [route, grpcRoute, wsRoute],
    plugins,
  };

  async function setKonnectFixtures(
    request: APIRequestContext,
    overrides: Partial<typeof fixtures> & { failPlugins?: boolean; failAvailability?: boolean } = {},
  ) {
    await request.post('http://127.0.0.1:4010/v1/test-utils/konnect/fixtures', {
      data: { ...fixtures, ...overrides },
    });
  }

  async function dismissKonnectOnboarding(page: Page) {
    await page.getByRole('button', { name: 'Got It' }).click({ timeout: 3000 }).catch(() => {});
  }

  async function openPluginsTab(page: Page, insomnia: InsomniaApp, expectLoaded = true) {
    await page.getByRole('button', { name: 'Organizations' }).click();
    await page.getByRole('option', { name: 'Kong API Gateway' }).click();
    await page.getByRole('button', { name: 'Configure' }).click();
    await page.getByRole('tab', { name: 'Connect with Kong API Gateway Personal Access Token' }).click();
    await page.getByLabel('Personal Access Token', { exact: true }).fill('kpat_test');
    await page.getByRole('button', { name: 'Connect & Sync' }).click();

    await expect.soft(page.getByTestId('project-node-E2E Control Plane')).toBeVisible({ timeout: 30_000 });
    await dismissKonnectOnboarding(page);
    await page.getByTestId('project-node-E2E Control Plane').click();
    await page.getByTestId('workspace-node-flights-svc').click();
    await page
      .getByLabel('Expand flights-svc')
      .click({ timeout: 1000 })
      .catch(() => {});
    await page
      .getByLabel('Expand flights-collection')
      .click({ timeout: 1000 })
      .catch(() => {});

    await insomnia.navigationSidebar.ensureRequestOrFolderVisible('/flights');

    const requestRow = page.getByTestId('request-node-/flights').first();
    await requestRow.click();
    await dismissKonnectOnboarding(page);
    const tabs = page.getByRole('tablist', { name: 'Request pane tabs' });
    await tabs.getByRole('tab', { name: 'Plugins' }).click();
    if (!expectLoaded) {
      return;
    }
    await expect.soft(page.getByText('Kong API Gateway plugins')).toBeVisible();
    await tabs.getByRole('tab', { name: 'Docs' }).click();
    await tabs.getByRole('tab', { name: 'Plugins' }).click();
    await expect.soft(page.getByText('Kong API Gateway plugins')).toBeVisible();
  }

  test.beforeEach(async ({ request }) => {
    await setKonnectFixtures(request);
  });

  test.afterEach(async ({ request }) => {
    await setKonnectFixtures(request, { controlPlanes: [], services: [], routes: [], plugins: [] });
  });

  test('shows the plugins that apply to a synced request', async ({ page, insomnia }) => {
    test.setTimeout(90_000);
    const pluginRequests: string[] = [];
    const availablePluginRequests: string[] = [];
    page.on('request', request => {
      if (request.method() === 'GET' && request.url().includes('/core-entities/plugins')) {
        pluginRequests.push(request.url());
      }
      if (request.method() === 'GET' && request.url().includes('/core-entities/v1/available-plugins')) {
        availablePluginRequests.push(request.url());
      }
    });
    await page.getByRole('button', { name: 'Organizations' }).click();
    await page.getByRole('option', { name: 'Kong API Gateway' }).click();

    await page.getByRole('button', { name: 'Configure' }).click();
    await page.getByRole('tab', { name: 'Connect with Kong API Gateway Personal Access Token' }).click();
    await page.getByLabel('Personal Access Token', { exact: true }).fill('kpat_test');
    await page.getByRole('button', { name: 'Connect & Sync' }).click();

    await expect.soft(page.getByTestId('project-node-E2E Control Plane')).toBeVisible({ timeout: 30_000 });
    await dismissKonnectOnboarding(page);
    await page.getByTestId('project-node-E2E Control Plane').click();
    await page.getByTestId('workspace-node-flights-svc').click();

    await page
      .getByLabel('Expand flights-svc')
      .click({ timeout: 1000 })
      .catch(() => {});
    await page
      .getByLabel('Expand flights-collection')
      .click({ timeout: 1000 })
      .catch(() => {});

    await insomnia.navigationSidebar.ensureRequestOrFolderVisible('/flights');

    const requestRow = page.getByTestId('request-node-/flights').first();
    await requestRow.click();

    const pluginsTab = page.getByRole('tablist', { name: 'Request pane tabs' }).getByRole('tab', { name: 'Plugins' });
    await dismissKonnectOnboarding(page);
    await pluginsTab.click();

    await expect.soft(page.getByText('Kong API Gateway plugins')).toBeVisible();
    await expect.soft(page.getByText('key-auth', { exact: true })).toHaveCount(2);
    await expect.soft(page.getByText('rate-limiting', { exact: true })).toBeVisible();
    await expect.soft(page.getByText('cors', { exact: true })).toBeVisible();
    await expect.soft(page.getByText('request-termination', { exact: true })).toBeVisible();
    await expect.soft(page.getByText('Condition', { exact: true })).toBeVisible();
    await expect.soft(page.getByText('Consumer', { exact: true })).toBeVisible();
    await expect.soft(page.getByText('5 enabled plugin instances, 1 conditional.')).toBeVisible();
    await expect.soft(page.getByText('basic-auth')).toBeHidden();
    await expect.soft(page.getByText('Suggested plugins')).toBeVisible();
    await expect.soft(page.getByText('Datakit', { exact: true })).toBeVisible();
    await expect.soft(page.getByText('Request Transformer', { exact: true })).toBeVisible();

    await page.getByRole('tablist', { name: 'Request pane tabs' }).getByRole('tab', { name: 'Docs' }).click();
    await pluginsTab.click();
    await expect.soft(page.getByText('Kong API Gateway plugins')).toBeVisible();
    expect.soft(pluginRequests).toHaveLength(1);
    expect.soft(availablePluginRequests).toHaveLength(1);

    await page.getByRole('button', { name: 'Refresh' }).click();
    await expect.poll(() => pluginRequests.length).toBe(2);
    await expect.poll(() => availablePluginRequests.length).toBe(2);
  });

  test('shows the Plugins tab for a synced gRPC request', async ({ page, insomnia }) => {
    test.setTimeout(90_000);
    await page.getByRole('button', { name: 'Organizations' }).click();
    await page.getByRole('option', { name: 'Kong API Gateway' }).click();
    await page.getByRole('button', { name: 'Configure' }).click();
    await page.getByRole('tab', { name: 'Connect with Kong API Gateway Personal Access Token' }).click();
    await page.getByLabel('Personal Access Token', { exact: true }).fill('kpat_test');
    await page.getByRole('button', { name: 'Connect & Sync' }).click();

    await expect.soft(page.getByTestId('project-node-E2E Control Plane')).toBeVisible({ timeout: 30_000 });
    await dismissKonnectOnboarding(page);
    await page.getByTestId('project-node-E2E Control Plane').click();
    await page.getByTestId('workspace-node-flights-svc').click();
    await page
      .getByLabel('Expand flights-svc')
      .click({ timeout: 1000 })
      .catch(() => {});
    await page
      .getByLabel('Expand hello-grpc')
      .click({ timeout: 1000 })
      .catch(() => {});

    await insomnia.navigationSidebar.ensureRequestOrFolderVisible('/hello.HelloService/SayHello');

    const requestRow = page.getByTestId('request-node-/hello.HelloService/SayHello').first();
    await requestRow.click();

    const pluginsTab = page.getByRole('tablist', { name: 'Request pane tabs' }).getByRole('tab', { name: 'Plugins' });
    await dismissKonnectOnboarding(page);
    await pluginsTab.click();

    await expect.soft(page.getByText('Kong API Gateway plugins')).toBeVisible();
    await expect.soft(page.getByText('key-auth', { exact: true })).toHaveCount(2);
    await expect.soft(page.getByText('Route', { exact: true })).toBeVisible();
  });

  test('shows the Plugins tab for a synced WebSocket request', async ({ page, insomnia }) => {
    test.setTimeout(90_000);
    await page.getByRole('button', { name: 'Organizations' }).click();
    await page.getByRole('option', { name: 'Kong API Gateway' }).click();
    await page.getByRole('button', { name: 'Configure' }).click();
    await page.getByRole('tab', { name: 'Connect with Kong API Gateway Personal Access Token' }).click();
    await page.getByLabel('Personal Access Token', { exact: true }).fill('kpat_test');
    await page.getByRole('button', { name: 'Connect & Sync' }).click();

    await expect.soft(page.getByTestId('project-node-E2E Control Plane')).toBeVisible({ timeout: 30_000 });
    await dismissKonnectOnboarding(page);
    await page.getByTestId('project-node-E2E Control Plane').click();
    await page.getByTestId('workspace-node-flights-svc').click();
    await page
      .getByLabel('Expand flights-svc')
      .click({ timeout: 1000 })
      .catch(() => {});
    await page
      .getByLabel('Expand echo-ws')
      .click({ timeout: 1000 })
      .catch(() => {});

    await insomnia.navigationSidebar.ensureRequestOrFolderVisible('/ws');

    const requestRow = page.getByTestId('request-node-/ws').first();
    await requestRow.click();

    const pluginsTab = page.getByRole('tablist', { name: 'Request pane tabs' }).getByRole('tab', { name: 'Plugins' });
    await dismissKonnectOnboarding(page);
    await pluginsTab.click();

    await expect.soft(page.getByText('Kong API Gateway plugins')).toBeVisible();
    await expect.soft(page.getByText('key-auth', { exact: true })).toHaveCount(2);
    await expect.soft(page.getByText('Route', { exact: true })).toBeVisible();
  });

  test('shows ACL evidence from a Konnect WebSocket handshake in the plugins pane', async ({ page, request }) => {
    test.setTimeout(120_000);
    // Environments without an OS credential store show a blocking first-run notice.
    await page.addLocatorHandler(
      page.getByRole('dialog', { name: 'The local encryption key is not available' }),
      async () => page.getByTestId('field-encryption-continue').click(),
    );
    const wsPluginsRoute = { ...wsRoute, id: 'route-ws-plugins-e2e', name: 'ws-plugins', paths: ['/ws-plugins'] };
    const wsAclRoute = { ...wsRoute, id: 'route-ws-acl-e2e', name: 'ws-acl-denied', paths: ['/ws-acl-denied'] };
    await setKonnectFixtures(request, {
      controlPlanes: [{ ...controlPlane, proxy_urls: [{ host: '127.0.0.1', port: 4010, protocol: 'http' }] }],
      routes: [...fixtures.routes, wsPluginsRoute, wsAclRoute],
    });

    await page.getByRole('button', { name: 'Organizations' }).click();
    await page.getByRole('option', { name: 'Kong API Gateway' }).click();
    await page.getByRole('button', { name: 'Configure' }).click();
    await page.getByRole('tab', { name: 'Connect with Kong API Gateway Personal Access Token' }).click();
    await page.getByLabel('Personal Access Token', { exact: true }).fill('kpat_test');
    await page.getByRole('button', { name: 'Connect & Sync' }).click();

    await expect.soft(page.getByTestId('project-node-E2E Control Plane')).toBeVisible({ timeout: 30_000 });
    await dismissKonnectOnboarding(page);
    await page.getByTestId('project-node-E2E Control Plane').click();
    await page.getByTestId('workspace-node-flights-svc').click();
    await page
      .getByLabel('Expand flights-svc')
      .click({ timeout: 1000 })
      .catch(() => {});
    await page
      .getByLabel('Expand ws-plugins')
      .click({ timeout: 1000 })
      .catch(() => {});

    const pane = page.getByTestId('konnect-plugins-pane');

    // This stub handshake carries rate-limit and CORS headers Kong cannot emit on ws;
    // the pane must ignore plugins that do not run on the protocol.
    const pluginsRequestRow = page.getByTestId('request-node-/ws-plugins').first();
    await expect.soft(pluginsRequestRow).toBeVisible();
    await pluginsRequestRow.click();
    await dismissKonnectOnboarding(page);
    await expect.soft(page.getByText('ws://127.0.0.1:4010/ws-plugins')).toBeVisible();
    await page.getByRole('button', { name: 'Connect' }).click();
    await expect.soft(page.getByText('101 Switching Protocols')).toBeVisible({ timeout: 30_000 });
    await expect.soft(pane).toBeHidden();
    await page.getByRole('button', { name: 'Disconnect' }).click();

    // Kong's acl plugin rejects the upgrade with an HTTP 403 and the invariant message.
    await page
      .getByLabel('Expand ws-acl-denied')
      .click({ timeout: 1000 })
      .catch(() => {});
    const aclRequestRow = page.getByTestId('request-node-/ws-acl-denied').first();
    await expect.soft(aclRequestRow).toBeVisible();
    await aclRequestRow.click();
    await expect.soft(page.getByText('ws://127.0.0.1:4010/ws-acl-denied')).toBeVisible();

    await page.getByRole('button', { name: 'Connect' }).click();
    await expect.soft(page.getByText('403 Forbidden')).toBeVisible({ timeout: 30_000 });
    await expect.soft(pane).toBeVisible();
    await expect.soft(pane.getByText('Access restricted: You cannot consume this service (HTTP 403)')).toBeVisible();
    await pane.getByRole('button', { name: 'inferred' }).focus();
    await expect.soft(page.getByRole('tooltip')).toContainText('Inferred from the response status and body.');
  });

  test('shows plugin evidence from a Konnect gRPC call in the plugins pane', async ({ page, request }) => {
    test.setTimeout(120_000);
    // Environments without an OS credential store show a blocking first-run notice.
    await page.addLocatorHandler(
      page.getByRole('dialog', { name: 'The local encryption key is not available' }),
      async () => page.getByTestId('field-encryption-continue').click(),
    );
    const grpcPluginsRoute = {
      ...grpcRoute,
      id: 'route-grpc-plugins-e2e',
      name: 'grpc-plugins',
      paths: ['/routeguide.RouteGuide/GetFeature'],
      headers: { 'x-smoke-acl': ['1'] },
    };
    await setKonnectFixtures(request, {
      controlPlanes: [{ ...controlPlane, proxy_urls: [{ host: 'localhost', port: 50_051, protocol: 'grpc' }] }],
      routes: [...fixtures.routes, grpcPluginsRoute],
    });

    await page.getByRole('button', { name: 'Organizations' }).click();
    await page.getByRole('option', { name: 'Kong API Gateway' }).click();
    await page.getByRole('button', { name: 'Configure' }).click();
    await page.getByRole('tab', { name: 'Connect with Kong API Gateway Personal Access Token' }).click();
    await page.getByLabel('Personal Access Token', { exact: true }).fill('kpat_test');
    await page.getByRole('button', { name: 'Connect & Sync' }).click();

    await expect.soft(page.getByTestId('project-node-E2E Control Plane')).toBeVisible({ timeout: 30_000 });
    await dismissKonnectOnboarding(page);
    await page.getByTestId('project-node-E2E Control Plane').click();
    await page.getByTestId('workspace-node-flights-svc').click();
    await page
      .getByLabel('Expand flights-svc')
      .click({ timeout: 1000 })
      .catch(() => {});
    await page
      .getByLabel('Expand grpc-plugins')
      .click({ timeout: 1000 })
      .catch(() => {});

    const requestRow = page.getByTestId('request-node-/routeguide.RouteGuide/GetFeature').first();
    await expect.soft(requestRow).toBeVisible();
    await requestRow.click();
    await dismissKonnectOnboarding(page);

    // Load the method from server reflection before sending.
    await page.getByTestId('button-server-reflection').click();
    await page.getByRole('button', { name: 'Send' }).click();
    // The rejected call opens the app error dialog, which makes the rest of the app inert until
    // it is dismissed; the pane assertions and the tooltip below need the app interactive again.
    const errorDialog = page.getByRole('dialog').filter({ hasText: 'PERMISSION_DENIED' });
    await expect.soft(errorDialog).toBeVisible();
    await errorDialog.getByRole('button', { name: 'Ok' }).click();

    const pane = page.getByTestId('konnect-plugins-pane');
    await expect.soft(pane).toBeVisible({ timeout: 30_000 });
    await expect.soft(pane.getByText('16 of 20 left this minute')).toBeVisible();
    await expect.soft(pane.getByText('Allows: https://app.example.com')).toBeVisible();
    await expect
      .soft(pane.getByText('Access restricted: PermissionDenied (gRPC status 7)'))
      .toBeVisible();
    await pane.getByRole('button', { name: 'inferred' }).nth(2).focus();
    await expect.soft(page.getByRole('tooltip')).toContainText('Inferred from the gRPC status and trailers.');
  });

  test('keeps cached plugins when a refresh fails', async ({ page, request, insomnia }) => {
    test.setTimeout(90_000);
    await openPluginsTab(page, insomnia);
    await expect.soft(page.getByText('key-auth', { exact: true })).toHaveCount(2);

    await setKonnectFixtures(request, { failPlugins: true });
    await page.getByRole('button', { name: 'Refresh' }).click();

    await expect.soft(page.getByText('Failed to refresh plugins.')).toBeVisible();
    await expect.soft(page.getByText('key-auth', { exact: true })).toHaveCount(2);

    const alert = page.getByRole('alert');
    const alertBox = await alert.boundingBox();
    const retryBox = await alert.getByRole('button', { name: 'Retry' }).boundingBox();
    expect.soft(alertBox).not.toBeNull();
    expect.soft(retryBox).not.toBeNull();
    const alertCenter = (alertBox?.y ?? 0) + (alertBox?.height ?? 0) / 2;
    const retryCenter = (retryBox?.y ?? 0) + (retryBox?.height ?? 0) / 2;
    expect.soft(Math.abs(alertCenter - retryCenter)).toBeLessThan(3);
    expect
      .soft(await alert.evaluate(element => Number.parseFloat(getComputedStyle(element).marginBottom)))
      .toBeGreaterThanOrEqual(8);
  });

  test('shows a retry state when plugins fail to load', async ({ page, request, insomnia }) => {
    test.setTimeout(90_000);
    await setKonnectFixtures(request, { failPlugins: true });
    await openPluginsTab(page, insomnia, false);

    await expect.soft(page.getByText('Failed to load plugins')).toBeVisible();
    await expect.soft(page.getByRole('button', { name: 'Retry' })).toBeVisible();
  });

  test('hides suggestions when the availability check fails', async ({ page, request, insomnia }) => {
    test.setTimeout(90_000);
    const warnings: string[] = [];
    page.on('console', message => {
      if (message.type() === 'warning') {
        warnings.push(message.text());
      }
    });
    await openPluginsTab(page, insomnia);
    await expect.soft(page.getByText('Suggested plugins')).toBeVisible();

    await setKonnectFixtures(request, { failAvailability: true });
    await page.getByRole('button', { name: 'Refresh' }).click();

    await expect.soft(page.getByText('Suggested plugins')).toBeHidden();
    await expect.soft(page.getByText('key-auth', { exact: true })).toHaveCount(2);
    await expect
      .poll(() => warnings.some(message => message.includes('[konnect] Failed to check available plugins')))
      .toBe(true);
  });

  test('shows an empty notice when no plugins apply', async ({ page, request, insomnia }) => {
    test.setTimeout(90_000);
    await setKonnectFixtures(request, { plugins: [] });
    await openPluginsTab(page, insomnia);

    await expect.soft(page.getByText('No plugins apply to this request.')).toBeVisible();
  });

  test('shows rate limit quota from the last response in the plugins pane', async ({ page, request }) => {
    test.setTimeout(120_000);
    // Environments without an OS credential store show a blocking first-run notice.
    await page.addLocatorHandler(
      page.getByRole('dialog', { name: 'The local encryption key is not available' }),
      async () => page.getByTestId('field-encryption-continue').click(),
    );
    const corsMismatchRoute = {
      ...route,
      id: 'route-cors-mismatch-e2e',
      name: 'flights-cors-mismatch',
      paths: ['/flights-cors-mismatch'],
    };
    const aclDeniedRoute = {
      ...route,
      id: 'route-acl-denied-e2e',
      name: 'flights-acl-denied',
      paths: ['/flights-acl-denied'],
    };
    const plainRoute = { ...route, id: 'route-plain-e2e', name: 'flights-plain', paths: ['/flights-plain'] };
    await setKonnectFixtures(request, {
      controlPlanes: [{ ...controlPlane, proxy_urls: [{ host: '127.0.0.1', port: 4010, protocol: 'http' }] }],
      routes: [...fixtures.routes, corsMismatchRoute, aclDeniedRoute, plainRoute],
      plugins: [
        plugin({
          id: 'plugin-service-rate-limit',
          name: 'rate-limiting',
          service: { id: 'svc-e2e' },
          config: { minute: 999 },
        }),
      ],
    });

    await page.getByRole('button', { name: 'Organizations' }).click();
    await page.getByRole('option', { name: 'Kong API Gateway' }).click();
    await page.getByRole('button', { name: 'Configure' }).click();
    await page.getByRole('tab', { name: 'Connect with Kong API Gateway Personal Access Token' }).click();
    await page.getByLabel('Personal Access Token', { exact: true }).fill('kpat_test');
    await page.getByRole('button', { name: 'Connect & Sync' }).click();

    await expect.soft(page.getByTestId('project-node-E2E Control Plane')).toBeVisible({ timeout: 30_000 });
    await dismissKonnectOnboarding(page);
    await page.getByTestId('project-node-E2E Control Plane').click();
    await page.getByTestId('workspace-node-flights-svc').click();
    await page
      .getByLabel('Expand flights-svc')
      .click({ timeout: 1000 })
      .catch(() => {});
    await page
      .getByLabel('Expand flights-collection')
      .click({ timeout: 1000 })
      .catch(() => {});

    const requestRow = page.getByTestId('request-node-/flights').first();
    await expect.soft(requestRow).toBeVisible();
    await requestRow.click();
    await dismissKonnectOnboarding(page);

    await page.getByTestId('request-pane').getByRole('button', { name: 'Send' }).click();

    const pane = page.getByTestId('konnect-plugins-pane');
    await expect.soft(page.getByText('200 OK')).toBeVisible({ timeout: 30_000 });
    await expect.soft(pane).toBeVisible({ timeout: 30_000 });
    await expect.soft(pane.getByText('16 of 20 left this minute')).toBeVisible();
    await expect.soft(pane.getByText('Allows: https://app.example.com, credentials')).toBeVisible();
    // The configured limit is 999; a config-derived number would fail here.
    await expect.soft(pane.getByText(/999/)).toBeHidden();
    await pane.getByRole('button', { name: 'inferred' }).first().hover();
    await expect.soft(page.getByText('Inferred from the response headers.')).toBeVisible();
    await pane.getByRole('button', { name: 'inferred' }).nth(1).hover();
    await expect.soft(page.getByText('Access-Control-Allow-Origin')).toBeVisible();
    await expect.soft(page.getByText('Supported plugin:')).toBeVisible();

    await page.getByRole('button', { name: 'Hide Plugins' }).click();
    await expect.soft(pane).toBeHidden();
    await expect.soft(page.getByRole('button', { name: 'Show Plugins' })).toBeVisible();
    const storedPreference = await page.evaluate(() => window.localStorage.getItem('konnect-plugins-pane-hidden'));
    expect.soft(storedPreference).toBe('true');

    await page.getByRole('button', { name: 'Show Plugins' }).click();
    await expect.soft(pane).toBeVisible();

    await page
      .getByLabel('Expand flights-cors-mismatch')
      .click({ timeout: 1000 })
      .catch(() => {});
    const corsMismatchRequestRow = page.getByTestId('request-node-/flights-cors-mismatch').first();
    await expect.soft(corsMismatchRequestRow).toBeVisible();
    await corsMismatchRequestRow.click();
    await expect.soft(page.getByText('http://127.0.0.1:4010/flights-cors-mismatch')).toBeVisible();
    await page.getByTestId('request-pane').getByRole('button', { name: 'Send' }).click();

    await expect.soft(page.getByText('200 OK')).toBeVisible({ timeout: 30_000 });
    await expect.soft(pane).toBeVisible();
    await expect.soft(pane.getByText('Origin not matched (no Access-Control-Allow-Origin returned)')).toBeVisible();
    await expect.soft(pane.getByText('Rate Limiting')).toBeHidden();

    await page
      .getByLabel('Expand flights-acl-denied')
      .click({ timeout: 1000 })
      .catch(() => {});
    const aclDeniedRequestRow = page.getByTestId('request-node-/flights-acl-denied').first();
    await expect.soft(aclDeniedRequestRow).toBeVisible();
    await aclDeniedRequestRow.click();
    await expect.soft(page.getByText('http://127.0.0.1:4010/flights-acl-denied')).toBeVisible();
    await page.getByTestId('request-pane').getByRole('button', { name: 'Send' }).click();

    await expect.soft(page.getByText('403 Forbidden')).toBeVisible({ timeout: 30_000 });
    await expect.soft(pane).toBeVisible();
    await expect.soft(pane.getByText('Access restricted: You cannot consume this service (HTTP 403)')).toBeVisible();
    await pane.getByRole('button', { name: 'inferred' }).hover();
    await expect.soft(page.getByText('Inferred from the response status and body.')).toBeVisible();
    await expect.soft(page.getByText('HTTP 403 status')).toBeVisible();

    await page
      .getByLabel('Expand flights-plain')
      .click({ timeout: 1000 })
      .catch(() => {});
    const plainRequestRow = page.getByTestId('request-node-/flights-plain').first();
    await expect.soft(plainRequestRow).toBeVisible();
    await plainRequestRow.click();
    await expect.soft(page.getByText('http://127.0.0.1:4010/flights-plain')).toBeVisible();
    await page.getByTestId('request-pane').getByRole('button', { name: 'Send' }).click();

    await expect.soft(page.getByText('200 OK')).toBeVisible({ timeout: 30_000 });
    await expect.soft(pane).toBeHidden();
    await expect.soft(page.getByRole('button', { name: /^Show Plugins$/ })).toBeHidden();
    await expect.soft(page.getByRole('button', { name: /^Hide Plugins$/ })).toBeHidden();
  });

  test('hides the Plugins tab for a non-Konnect project', async ({ page, insomnia }) => {
    test.setTimeout(60_000);
    await insomnia.projectPage.createProject('Non-Konnect Project');
    await insomnia.projectPage.importFixture('simple.yaml');

    await page.getByTestId('request-node-example http').click();

    await expect
      .soft(page.getByRole('tablist', { name: 'Request pane tabs' }).getByRole('tab', { name: 'Plugins' }))
      .toBeHidden();
  });
});

test.describe('Kong API Gateway organization', () => {
  test('shows intro card without a PAT, configure it, then sync', async ({ page }) => {
    await page.getByRole('button', { name: 'Organizations' }).click();
    await page.getByRole('option', { name: 'Kong API Gateway' }).click();
    await expect.soft(page.getByText('Auto-sync your gateway service routes')).toBeVisible();

    await page.getByRole('button', { name: 'Configure' }).click();
    await page.getByRole('tab', { name: 'Connect with Kong API Gateway Personal Access Token' }).click();
    await page.getByLabel('Personal Access Token', { exact: true }).fill('kpat_test');
    await page.getByRole('button', { name: 'Connect & Sync' }).click();
    await expect.soft(page.getByRole('heading', { name: 'Kong API Gateway settings' })).toBeHidden();

    // The Sync button and settings gear are both available even with zero projects synced yet.
    await expect.soft(page.getByRole('button', { name: 'Sync Kong API Gateway' })).toBeVisible();
    await expect.soft(page.getByRole('button', { name: 'Kong API Gateway settings' })).toBeVisible();
    // The Konnect organization never offers manual project creation.
    await expect.soft(page.getByRole('button', { name: 'Create new Project' })).toBeHidden();
  });

  test.describe('without the Konnect control planes entitlement', () => {
    test.beforeEach(async ({ request }) => {
      await request.post('http://127.0.0.1:4010/v1/test-utils/user/entitlements', {
        data: { entitlements: [] },
      });
    });

    test.afterEach(async ({ request }) => {
      await request.post('http://127.0.0.1:4010/v1/test-utils/user/entitlements', { data: {} });
    });

    test('hides the Kong API Gateway organization', async ({ page }) => {
      await page.reload({ waitUntil: 'networkidle' });
      await page.getByRole('button', { name: 'Organizations' }).click();
      await expect.soft(page.getByRole('option', { name: 'Kong API Gateway' })).toBeHidden();
    });
  });
});
