import { config } from '@fortawesome/fontawesome-svg-core';
import type { IpcRendererEvent } from 'electron';
import { models, services } from 'insomnia-data';
import type { FC } from 'react';
import { useEffect, useRef, useState } from 'react';
import { Button } from 'react-aria-components';
import {
  href,
  isRouteErrorResponse,
  Link as RouterLink,
  Links,
  matchPath,
  Meta,
  Outlet,
  Scripts,
  ScrollRestoration,
  useFetchers,
  useNavigate,
  useParams,
  useRevalidator,
} from 'react-router';
import { useLatest } from 'react-use';

import { EXTERNAL_VAULT_PLUGIN_NAME, isDevelopment } from '~/common/constants';
import { parseDeepLinkUrl as parseImportDeepLinkUrl, resolveImportDeepLink } from '~/common/import-deep-link';
import { useAuthorizeActionFetcher } from '~/routes/auth.authorize';
import { useDefaultBrowserRedirectActionFetcher } from '~/routes/auth.default-browser-redirect';
import { useLogoutFetcher } from '~/routes/auth.logout';
import {
  GIT_PROVIDER_COMPLETE_SIGN_IN_FETCHER_KEY,
  useGitProviderCompleteSignInFetcher,
} from '~/routes/git-credentials.complete-sign-in';
import { useWorkspaceLoaderData } from '~/routes/organization.$organizationId.project.$projectId.workspace.$workspaceId';
import { useProjectNewActionFetcher } from '~/routes/organization.$organizationId.project.new';
import { isLoggedIn } from '~/ui/account/session';
import { AnalyticsEvent, PENDING_IMPORT_ATTRIBUTION_KEY, trackImportEvent } from '~/ui/analytics';
import { ensureSessionKeyPair, getLoginUrl } from '~/ui/auth-session-provider.client';
import { CopyButton } from '~/ui/components/base/copy-button';
import { Link } from '~/ui/components/base/link';
import { Icon } from '~/ui/components/icon';
import { showError, showModal } from '~/ui/components/modals';
import { AlertModal } from '~/ui/components/modals/alert-modal';
import { AskModal } from '~/ui/components/modals/ask-modal';
import { ImportModal, type ImportSource, validateCurl } from '~/ui/components/modals/import-modal/import-modal';
import { SettingsModal } from '~/ui/components/modals/settings-modal';
import { showToast, Toaster } from '~/ui/components/toast-notification';
import { VariableSourceTooltipHost } from '~/ui/components/variable-source-tooltip-host';
import { AppHooks } from '~/ui/containers/app-hooks';
import { AppDataCacheProvider } from '~/ui/context/app/insomnia-app-data-context';
import { ServerDataCacheProvider } from '~/ui/context/app/server-data-context';
import cssHref from '~/ui/css/styles.css?url';
import { useCreateCloudCredential } from '~/ui/hooks/data/use-cloud-credentials';
import { useGlobalCurlPasteImport } from '~/ui/hooks/use-global-curl-paste-import';
import { type RootLoaderData, useRootLoaderData } from '~/ui/hooks/use-root-loader-data';
import Modals from '~/ui/modals';
import { createPlugin } from '~/ui/plugins/create';
import { setTheme } from '~/ui/plugins/misc';
import { plugins } from '~/ui/plugins/renderer-bridge';
import { confirmOpenFolderTrust } from '~/ui/utils/git-folder-trust';

import type { Route } from './+types/root';

config.autoAddCss = false;

export const links: Route.LinksFunction = () => {
  return [
    { rel: 'stylesheet', href: cssHref, type: 'text/css' },
    { rel: 'icon', href: '/favicon.ico' },
    { rel: 'apple-touch-icon', href: '/apple-touch-icon.png' },
    { rel: 'mask-icon', href: '/safari-pinned-tab.svg', color: '#5bbad5' },
  ];
};

const locationHistoryMiddleware: Route.ClientMiddlewareFunction = async ({ request }, next) => {
  await next();

  try {
    const url = new URL(request.url);
    const match = matchPath('/organization/:organizationId/*', url.pathname);

    if (!match || !match.params.organizationId) {
      return;
    }

    const organizationId = match.params.organizationId;
    window.localStorage.setItem(`locationHistoryEntry:${organizationId}`, url.pathname);
    window.localStorage.setItem('lastVisitedOrganizationId', organizationId);
  } catch (err) {
    console.log('[locationHistoryMiddleware] Failed to store location history entry', err);
  }
};
export const clientMiddleware: Route.ClientMiddlewareFunction[] = [locationHistoryMiddleware];

const parseDeepLinkUrl = (url: string) => parseImportDeepLinkUrl(url, isDevelopment());

// Handles the auth/logout deep-link (insomnia://app/auth/login) independently
// of the Root component so that it continues to work even when Root is replaced
// by ErrorBoundary. Without this, an invalid session that causes an error before
// Root mounts would leave the IPC listener unregistered, blocking the API-
// triggered redirect to the logout page.
// Root calls this hook too, but skips the auth/login case in its own handler
// (see the early return below) to avoid double-handling.
const useAuthDeepLinkHandler = () => {
  const { submit: logoutSubmit } = useLogoutFetcher();
  useEffect(() => {
    return window.main.on('shell:open', async (_, url: string) => {
      const parsed = parseDeepLinkUrl(url);
      if (!parsed) return;
      const { urlWithoutParams, params } = parsed;

      if (urlWithoutParams === 'insomnia://app/auth/login') {
        if (params.message) {
          window.localStorage.setItem('logoutMessage', params.message);
        }

        return logoutSubmit();
      }
    });
  }, [logoutSubmit]);
};

export const ErrorBoundary: FC<Route.ErrorBoundaryProps> = ({ error }) => {
  const getErrorMessage = (err: any) => {
    if (isRouteErrorResponse(err)) {
      return typeof err.data === 'string' ? err.data : (err.data?.message ?? 'Unknown error');
    }
  };

  const getErrorStack = (err: any) => {
    if ('error' in err) {
      return err.error?.stack;
    }

    return err?.stack;
  };

  const errorMessage = getErrorMessage(error);
  const logoutFetcher = useLogoutFetcher();
  useAuthDeepLinkHandler();

  return (
    <div className="flex h-full w-full flex-col items-center justify-center gap-2 overflow-hidden">
      <h1 className="flex items-center gap-2 text-2xl text-(--color-font)">
        <Icon className="text-(--color-danger)" icon="exclamation-triangle" /> Application Error
      </h1>
      <p className="text-(--color-font)">
        Failed to render. Please report to{' '}
        <button
          className="font-bold underline"
          onClick={() => window.main.openInBrowser('https://github.com/Kong/insomnia/issues')}
        >
          our Github Issues
        </button>
      </p>
      {errorMessage && (
        <div className="p-6 text-(--color-font)">
          <code className="p-2 wrap-break-word">{errorMessage}</code>
        </div>
      )}
      <div className="flex items-center gap-2">
        <RouterLink
          reloadDocument
          className="flex items-center justify-center gap-2 rounded-xs border border-solid border-(--hl-md) px-4 py-1 text-base font-semibold text-(--color-font) ring-1 ring-transparent transition-all hover:bg-(--hl-xs) focus:ring-(--hl-md) focus:ring-inset aria-pressed:bg-(--hl-sm)"
          to="/organization"
        >
          Try to reload the app
        </RouterLink>
        <Button
          className="flex items-center justify-center gap-2 rounded-xs border border-solid border-(--hl-md) px-4 py-1 text-base font-semibold text-(--color-font) ring-1 ring-transparent transition-all hover:bg-(--hl-xs) focus:ring-(--hl-md) focus:ring-inset aria-pressed:bg-(--hl-sm)"
          onPress={() => logoutFetcher.submit()}
        >
          Logout{' '}
          <span>{logoutFetcher.state === 'loading' ? <Icon icon="spinner" className="animate-spin" /> : null}</span>
        </Button>
      </div>
      <div className="overflow-y-auto p-6 text-(--color-font)">
        <code className="p-2 break-all">{getErrorStack(error)}</code>
      </div>
    </div>
  );
};

export async function clientLoader(_args: Route.ClientLoaderArgs): Promise<RootLoaderData> {
  const settings = await services.settings.get();
  const userSession = await services.userSession.get();

  return {
    settings,
    userSession,
  };
}

export const Layout = ({ children }: { children: React.ReactNode }) => {
  return (
    <html lang="en" className="size-full overflow-hidden">
      <head>
        <meta charSet="utf-8" />
        <meta name="viewport" content="width=device-width, initial-scale=1" />
        <meta
          httpEquiv="Content-Security-Policy"
          content="
      font-src
            'self'
            data:
      ;
      connect-src
            'self'
            data:
            insomnia-event-source:
            insomnia-templating-worker-database:
            https:
            http:
      ;
      default-src
            *
            insomnia://*
      ;
      img-src
            blob:
            data:
            *
            insomnia://*
      ;
      frame-src
            blob:
            *
            insomnia://*
      ;
      script-src
            'self'
            'unsafe-eval'
            'unsafe-inline'
      ;
      style-src
            'self'
            'unsafe-inline'
      ;
      media-src
            blob:
            data:
            mediastream:
            *
            insomnia://*
      ;
      "
        />
        <Meta />
        <Links />
      </head>
      <body className="size-full">
        {children}
        <ScrollRestoration />
        <Scripts />
        <div id="graphql-explorer-container" />
        <div id="hints-container" className="theme--dropdown__menu" />
      </body>
    </html>
  );
};

export const HydrateFallback = () => {
  return (
    <div id="app-loading-indicator" className="fixed top-0 left-0 flex h-full w-full items-center justify-center">
      <div className="relative">
        <svg viewBox="0 0 378 378" xmlns="http://www.w3.org/2000/svg" fillRule="evenodd" clipRule="evenodd" width="100">
          <circle
            cx="36"
            cy="36"
            r="36"
            fill="none"
            stroke="var(--hl, rgb(130, 130, 130))"
            strokeOpacity="0.1"
            strokeWidth="4px"
            transform="translate(-323 -111) translate(359.016 147.016) scale(4.24956)"
          />
          <circle
            cx="36"
            cy="36"
            r="36"
            fill="none"
            stroke="var(--hl, rgb(130, 130, 130))"
            strokeOpacity="0.8"
            strokeWidth="4px"
            strokeDasharray="56,172,0,0"
            transform="translate(-323 -111) translate(359.016 147.016) scale(4.24956)"
          >
            <animateTransform
              attributeName="transform"
              type="rotate"
              from="0 36 36"
              to="360 36 36"
              dur="0.8s"
              repeatCount="indefinite"
              additive="sum"
            />
          </circle>
          <path
            d="M19 37.033c9.96 0 18.033-8.073 18.033-18.033S28.96.967 19 .967.967 9.04.967 19 9.04 37.033 19 37.033z"
            fill="#fff"
            fillRule="nonzero"
            transform="translate(-323 -111) translate(431.258 219.258) scale(4.24956)"
          />
          <path
            d="M19 0C8.506 0 0 8.506 0 19s8.506 19 19 19 19-8.506 19-19S29.494 0 19 0zm0 1.932c9.426 0 17.068 7.642 17.068 17.068 0 9.426-7.642 17.068-17.068 17.068-9.426 0-17.068-7.642-17.068-17.068C1.932 9.574 9.574 1.932 19 1.932z"
            fill="#4000bf"
            fillRule="nonzero"
            transform="translate(-323 -111) translate(431.258 219.258) scale(4.24956)"
          />
          <path
            d="M19.214 5.474c7.47 0 13.525 6.057 13.525 13.526 0 7.469-6.055 13.526-13.525 13.526-7.47 0-13.526-6.057-13.526-13.526 0-1.825.362-3.567 1.019-5.156a5.266 5.266 0 004.243 2.15c2.885 0 5.26-2.375 5.26-5.261a5.263 5.263 0 00-2.15-4.242 13.5 13.5 0 015.154-1.017z"
            fill="url(#_Linear1)"
            transform="translate(-323 -111) translate(431.258 219.258) scale(4.24956)"
          />
          <defs>
            <linearGradient
              id="_Linear1"
              x1="0"
              y1="0"
              x2="1"
              y2="0"
              gradientUnits="userSpaceOnUse"
              gradientTransform="rotate(-90 25.87 6.655) scale(27.0508)"
            >
              <stop offset="0" stopColor="#7400e1" />
              <stop offset="1" stopColor="#4000bf" />
            </linearGradient>
          </defs>
        </svg>
      </div>
    </div>
  );
};

const RootContent = () => {
  const { organizationId, projectId, workspaceId } = useParams() as {
    organizationId: string;
    projectId: string;
    workspaceId?: string;
  };

  // One record per import trigger: the source plus the context the trigger
  // knows. Deep-link imports carry no workspace context; pasting a cURL
  // inside a workspace carries its workspaceId.
  const [importTrigger, setImportTrigger] = useState<{
    source: ImportSource;
    workspaceId?: string;
  } | null>(null);

  // INS-3544: pasting a cURL while no editable surface has focus starts the
  // import flow. Inside a workspace the current collection is offered as the
  // default import target, which needs the workspace name for the modal header.
  const workspaceName = useWorkspaceLoaderData()?.activeWorkspace?.name;
  const handleCurlPaste = async (curl: string) => {
    // The Scratchpad project holds a single collection; keep the import flow
    // out of it so a paste cannot create extra collections there.
    if (!organizationId || (projectId && models.project.isScratchpadProject({ _id: projectId }))) {
      return;
    }
    const { isValid } = await validateCurl(curl);
    if (!isValid) {
      return;
    }
    setImportTrigger({
      source: {
        type: 'curl',
        defaultValue: curl,
        autoScan: true,
        startedAt: Date.now(),
      },
      workspaceId,
    });
  };
  // Only Root's own import modal state is tracked; Import modals opened from
  // other entry points are not, so pasting then can stack one more modal.
  useGlobalCurlPasteImport({ enabled: !importTrigger, onCurlPaste: handleCurlPaste });

  // Reload the renderer when a signed-in session ends, so no in-memory cache (query clients, workers, module state) survives into the next session.
  const sessionId = useRootLoaderData()?.userSession.id;
  const previousSessionId = useRef(sessionId);
  useEffect(() => {
    if (previousSessionId.current && !sessionId) {
      window.location.reload();
    }
    previousSessionId.current = sessionId;
  }, [sessionId]);

  const { mutateAsync: createCloudCredentials } = useCreateCloudCredential();
  const { submit: authorizeSubmit } = useAuthorizeActionFetcher();
  const { submit: redirectToDefaultBrowserSubmit } = useDefaultBrowserRedirectActionFetcher();
  const { submit: gitProviderCompleteSignInSubmit } = useGitProviderCompleteSignInFetcher({
    key: GIT_PROVIDER_COMPLETE_SIGN_IN_FETCHER_KEY,
  });
  const navigate = useNavigate();
  useAuthDeepLinkHandler();

  const { revalidate } = useRevalidator();
  // Used to adopt a folder opened from the OS — going through the project-creation
  // action (not a raw IPC) so React Router revalidates loaders afterwards.
  const openFolderFetcher = useProjectNewActionFetcher();
  const { submit: openFolderSubmit } = openFolderFetcher;
  const inflightFetchers = useFetchers();
  const ifInSubmission = inflightFetchers.some(f => f.formMethod === 'POST');
  const latestInSubmission = useLatest(ifInSubmission);

  useEffect(() => {
    const unsubLoggedIn = window.main.on('loggedIn', (_, isLoggedIn: boolean) => {
      if (!latestInSubmission.current) {
        if (!isLoggedIn) {
          // If the user just logged out, navigate to the login page
          navigate(href('/auth/login'));
        } else {
          navigate(href('/organization'));
        }
      }
    });
    const unsubGitDbSynced = window.main.on('git.db-synced', () => {
      if (!latestInSubmission.current) {
        revalidate();
      }
    });
    // Lives here rather than in renderer-listeners so the clear can revalidate loaders
    // afterwards - the response panes read their data from loaders, which a raw database
    // write does not refresh.
    const unsubClearResponseHistory = window.main.on('clear-all-response-history', () => {
      showModal(AlertModal, {
        title: 'Clear All Response History',
        message:
          'This will clear your local Response history across every project/collection. No functionality will be impacted, and this will not affect any other user. Do you wish to continue?',
        addCancel: true,
        okLabel: 'Continue',
        onConfirm: async () => {
          try {
            await services.helpers.removeAllResponseHistory();
            revalidate();
            showToast({ icon: 'trash', title: 'Response history cleared', status: 'success' });
          } catch (error) {
            // AlertModal does not await onConfirm, so an unreported failure would look exactly
            // like a successful clear. The clear can also stop part-way through, hence the
            // revalidate on this path too.
            revalidate();
            showError({ title: 'Failed to clear response history', error });
          }
        },
      });
    });
    return () => {
      unsubLoggedIn();
      unsubGitDbSynced();
      unsubClearResponseHistory();
    };
  }, [latestInSubmission, revalidate, navigate]);

  useEffect(() => {
    return window.main.on('shell:open', async (_: IpcRendererEvent, url: string) => {
      const parsed = parseDeepLinkUrl(url);
      if (!parsed) {
        return;
      }
      const { urlWithoutParams, params } = parsed;
      // Handled by useAuthDeepLinkHandler (registered in both Root and ErrorBoundary)
      if (urlWithoutParams === 'insomnia://app/auth/login') {
        return;
      }
      if (urlWithoutParams === 'insomnia://app/alert') {
        return showModal(AlertModal, {
          title: params.title,
          message: params.message,
        });
      }
      // Open a local folder as a Git project (from the OS: Finder "Open With",
      // `insomnia /path/to/folder`, or this deep link). The main process has
      // already verified the path is an existing directory
      if (urlWithoutParams === 'insomnia://app/open-folder') {
        const folderPath = params.path;
        if (!folderPath) {
          return;
        }
        const userSession = await services.userSession.get();
        if (!userSession.id) {
          window.sessionStorage.setItem('pendingDeepLinkAfterAuthorize', url);
          window.localStorage.setItem('logoutMessage', 'Please log in to open a folder in Insomnia.');
          return navigate(href('/auth/login'));
        }
        // Create the project in the currently active org, falling back to the
        // last-visited org (the running app always has one).
        const targetOrg =
          organizationId && organizationId !== models.organization.SCRATCHPAD_ORGANIZATION_ID
            ? organizationId
            : window.localStorage.getItem('lastVisitedOrganizationId') || '';
        if (!targetOrg) {
          return navigate(href('/organization'));
        }
        // Opening a folder from the OS adopts whatever it contains — confirm trust first.
        if (!(await confirmOpenFolderTrust(folderPath))) {
          return;
        }
        // Go through the project-creation action (not a raw IPC) so React Router
        // revalidates loaders and the sidebar/project list update; the action's
        // redirect navigates to the new project.
        return openFolderSubmit({
          organizationId: targetOrg,
          projectData: {
            name: window.path.basename(folderPath) || 'New Git Project',
            storageType: 'git',
            openExistingDirectory: folderPath,
          },
        });
      }
      // Supports params: uri, mcp, curl, clipboard, file, origin, endpoint, operationId
      if (urlWithoutParams === 'insomnia://app/import') {
        // Clean up the flag set during deep-link replay so it never leaks
        // into later modal evaluations within the same session.
        window.sessionStorage.removeItem('suppressWelcomeModals');

        const importSource = params.source?.trim() || undefined;
        const importSourceUrl = params.sourceUrl?.trim() || undefined;
        const hasAttribution = !!(importSource || importSourceUrl);
        if (hasAttribution) {
          window.sessionStorage.setItem(
            PENDING_IMPORT_ATTRIBUTION_KEY,
            JSON.stringify({ importSource, importSourceUrl }),
          );
        }
        const userSession = await services.userSession.get();
        if (!userSession.id) {
          window.sessionStorage.setItem('pendingDeepLinkAfterAuthorize', url);
          window.localStorage.setItem('logoutMessage', 'Please log in to import this resource.');
          trackImportEvent(AnalyticsEvent.importLoginRequired);
          return navigate(href('/auth/login'));
        }
        trackImportEvent(AnalyticsEvent.importStarted, { source: 'import-url' });

        const resource = resolveImportDeepLink(params);
        if (!resource) {
          return;
        }
        // Only value-bearing uri/mcp/cURL resources auto-scan; bare params
        // (e.g. `?clipboard`) just open the modal with the tab selected.
        const autoScan =
          !!resource.defaultValue &&
          (resource.type === 'curl'
            ? (await validateCurl(resource.defaultValue)).isValid
            : resource.type === 'uri' || resource.type === 'mcp');
        return setImportTrigger({
          source: {
            ...resource,
            autoScan,
            startedAt: Date.now(),
          },
        });
      }
      if (urlWithoutParams === 'insomnia://plugins/install') {
        if (!params.name || params.name.trim() === '') {
          return showError({
            title: 'Plugin Install',
            message: 'Plugin name is required',
          });
        }

        return showModal(AskModal, {
          title: 'Plugin Install',
          message: (
            <p className="text-(--hl)">
              Do you want to install <i className="font-bold text-(--hl)">{params.name}</i>?
            </p>
          ),
          yesText: 'Install',
          noText: 'Cancel',
          onDone: async (isYes: boolean) => {
            if (isYes) {
              try {
                // TODO (pavkout): Remove second parameter when we will decide about the @scoped packages name validation
                await window.main.installPlugin(params.name.trim(), true);
                showModal(SettingsModal, { tab: 'plugins' });
              } catch (err) {
                showError({
                  title: 'Plugin Install',
                  message: 'Failed to install plugin',
                  error: err.message,
                });
              }
            }
          },
        });
      }
      if (urlWithoutParams === 'insomnia://plugins/theme') {
        const parsedTheme = JSON.parse(decodeURIComponent(params.theme));
        showModal(AskModal, {
          title: 'Install Theme',
          message: (
            <>
              Do you want to install <code>{parsedTheme.displayName}</code>?
            </>
          ),
          yesText: 'Install',
          noText: 'Cancel',
          onDone: async (isYes: boolean) => {
            if (isYes) {
              const mainJsContent = `module.exports.themes = [${JSON.stringify(parsedTheme, null, 2)}];`;
              await createPlugin(`theme-${parsedTheme.name}`, mainJsContent);
              const settings = await services.settings.get();
              await services.settings.update(settings, {
                theme: parsedTheme.name,
              });
              await plugins.reloadPlugins();
              await setTheme(parsedTheme.name);
              showModal(SettingsModal, { tab: 'themes' });
            }
          },
        });
      }
      if (
        urlWithoutParams === 'insomnia://oauth/github/authenticate' ||
        urlWithoutParams === 'insomnia://oauth/github-app/authenticate'
      ) {
        const { code, state } = params;
        return gitProviderCompleteSignInSubmit({
          code,
          state,
          provider: 'github',
        });
      }
      if (urlWithoutParams === 'insomnia://oauth/gitlab/authenticate') {
        const { code, state } = params;
        return gitProviderCompleteSignInSubmit({
          code,
          state,
          provider: 'gitlab',
        });
      }
      if (urlWithoutParams === 'insomnia://app/auth/finish') {
        const code = params.box?.trim();
        if (!code) {
          window.localStorage.setItem(
            'logoutMessage',
            'Login redirect was missing an authentication code. Please paste the token manually on the authorize page.',
          );
          return navigate(href('/auth/authorize'));
        }
        return authorizeSubmit({
          code,
        });
      }
      if (urlWithoutParams === 'insomnia://app/open/organization') {
        // if user is logged out, navigate to authorize instead
        // gracefully handle open org in app from browser
        const userSession = await services.userSession.get();
        if (!userSession.id || userSession.id === '') {
          await ensureSessionKeyPair();
          const loginUrl = getLoginUrl();
          if (loginUrl) {
            window.main.openInBrowser(loginUrl);
          }
          window.localStorage.setItem('specificOrgRedirectAfterAuthorize', params.organizationId);
          return navigate(href('/auth/authorize'));
        }
        return navigate(`/organization/${params.organizationId}`);
      }
      if (urlWithoutParams === 'insomnia://system-browser-oauth/redirect') {
        const { url: redirectUrl, encryptedUrl: encryptedRedirectUrl, encryptedKey, iv } = params;
        if (redirectUrl) {
          return redirectToDefaultBrowserSubmit({
            redirectUrl,
          });
        } else if (encryptedRedirectUrl && encryptedKey && iv) {
          return redirectToDefaultBrowserSubmit({
            encryptedRedirectUrl,
            encryptedKey,
            iv,
          });
        }
        return;
      }
      if (urlWithoutParams === 'insomnia://oauth/azure/authenticate') {
        const { code, ...restParams } = params;
        if (code && typeof code === 'string') {
          const authResult = (await plugins.executePluginMainAction({
            pluginName: EXTERNAL_VAULT_PLUGIN_NAME,
            actionName: 'exchangeCode',
            params: { provider: 'azure', code },
          })) as any;
          const { success, result, error } = authResult;
          if (success) {
            const { account, uniqueId } = result!;
            const name = account?.username || uniqueId;
            createCloudCredentials({
              name,
              credentials: result,
              provider: 'azure',
              isAuthenticated: true,
            }).catch(error => showError({ title: 'Failed to save Azure credential', error }));
            const closeModalBtn = document.getElementById('close-add-cloud-credential-modal');
            if (closeModalBtn) {
              // close the modal to hint user Azure oauth url if exists
              closeModalBtn.click();
            }
            showModal(SettingsModal, { tab: 'credentials' });
          } else {
            showError({
              title: 'Azure Authorization Failed',
              message: error?.errorMessage,
            });
          }
        } else {
          const errorDetailKeys = Object.keys(restParams);
          const { error, error_description, error_uri } = restParams;
          if (error && error_description) {
            showError({
              title: 'Azure Authorization Failed',
              message: (
                <div className="flex flex-col gap-1 text-left">
                  <span className="text-lg font-bold">{error}</span>
                  <span className="whitespace-normal">{error_description}</span>
                  {error_uri && (
                    <div className="mt-2 flex items-center justify-center">
                      <Link button className="btn btn--clicky w-80" href={error_uri}>
                        View Document <i className="fa fa-external-link" />
                      </Link>
                    </div>
                  )}
                  <CopyButton
                    size="small"
                    className="absolute top-(--padding-sm) right-(--padding-sm)"
                    content={error_description}
                    title="Copy Description"
                    style={{ borderWidth: 0 }}
                  >
                    <i className="fa fa-copy" />
                  </CopyButton>
                </div>
              ),
            });
          } else {
            showError({
              title: 'Azure Authorization Failed',
              message: (
                <div className="flex flex-col gap-1 text-left">
                  {errorDetailKeys.length > 0
                    ? errorDetailKeys.map(k => (
                        <span key={k} className="whitespace-normal">
                          {k}: {restParams[k]}
                        </span>
                      ))
                    : 'Unknown error'}
                </div>
              ),
            });
          }
        }
      }
      console.log(`Unknown deep link: ${url}`);
    });
  }, [
    authorizeSubmit,
    createCloudCredentials,
    gitProviderCompleteSignInSubmit,
    navigate,
    openFolderSubmit,
    organizationId,
    projectId,
    redirectToDefaultBrowserSubmit,
  ]);

  // Surface failures from adopting an OS-opened folder (e.g. unreadable folder or
  // a collision with an existing project).
  useEffect(() => {
    if (openFolderFetcher.state === 'idle' && openFolderFetcher.data?.error) {
      showModal(AlertModal, { title: 'Could not open folder', message: openFolderFetcher.data.error });
    }
  }, [openFolderFetcher.data, openFolderFetcher.state]);

  // Replay a deep link that was queued before login (e.g. insomnia://app/import
  // clicked while signed out).  We wait for organizationId so that the full
  // redirect chain (org → project) has settled and the import modal can read
  // route params.  For users with no projects yet the "-- New Project --"
  // default in the import dialog is the correct behaviour.
  useEffect(() => {
    const pendingDeepLink = window.sessionStorage.getItem('pendingDeepLinkAfterAuthorize');
    if (pendingDeepLink && organizationId && organizationId !== models.organization.SCRATCHPAD_ORGANIZATION_ID) {
      window.sessionStorage.removeItem('pendingDeepLinkAfterAuthorize');
      window.sessionStorage.setItem('suppressWelcomeModals', 'true');
      trackImportEvent(AnalyticsEvent.importResumedAfterLogin);
      window.main.openDeepLink(pendingDeepLink);
    }
  }, [organizationId]);

  useEffect(() => {
    const STORAGE_KEY = 'plugin-system-changes-toast-shown';
    if (localStorage.getItem(STORAGE_KEY)) {
      return;
    }
    isLoggedIn().then(loggedIn => {
      if (!loggedIn) return;
      plugins.getPlugins().then(allPlugins => {
        const userPlugins = allPlugins.filter(p => p.directory !== '');
        if (userPlugins.length > 0) {
          showToast(
            {
              title: 'Plugin system updated',
              description: (
                <>
                  You are running at least one plug-in that may be impacted.{' '}
                  <Button
                    onClick={() => window.main.openInBrowser('https://insomnia.rest/breaking-changes')}
                    className="cursor-pointer border-0 bg-transparent p-0 text-(--color-link) underline"
                  >
                    Learn more
                  </Button>
                </>
              ),
              status: 'info',
            },
            { timeout: null },
          );
          localStorage.setItem(STORAGE_KEY, 'true');
        }
      });
    });
  }, []);

  return (
    <>
      <div className="app">
        <Outlet />
        <Toaster />
      </div>
      <Modals />
      <VariableSourceTooltipHost />
      <AppHooks />
      {/* triggered by insomnia://app/import and pasting a cURL with no focus */}
      {importTrigger && (
        <ImportModal
          key={importTrigger.source.startedAt}
          onHide={() => setImportTrigger(null)}
          defaultProjectId={projectId}
          organizationId={organizationId}
          workspaceName={workspaceName}
          defaultWorkspaceId={importTrigger.workspaceId}
          from={importTrigger.source}
        />
      )}
    </>
  );
};

// Providers must wrap RootContent (not just its JSX) because RootContent's own hooks use the query clients.
// The app-data provider stays inside the server-data one so it keeps shadowing it for bare `useQuery`.
const Root = () => (
  <ServerDataCacheProvider>
    <AppDataCacheProvider>
      <RootContent />
    </AppDataCacheProvider>
  </ServerDataCacheProvider>
);

export default Root;
