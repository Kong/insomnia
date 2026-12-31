/// <reference types="vite/client" />
import type { HiddenBrowserWindowToMainBridgeAPI } from '../src/entry.hidden-window-preload';
import type { RendererToMainBridgeAPI } from '../src/main/ipc/main';
import type { DatabaseBridgeAPI } from '../src/main/ipc/database';
import type { DiffMatchPatch, DiffOp } from 'diff-match-patch-ts';
import type { Services } from 'insomnia-data';

type RendererEnv = {
  INSOMNIA_GITLAB_REDIRECT_URI: string | undefined;
  INSOMNIA_GITLAB_CLIENT_ID: string | undefined;
  INSOMNIA_GITLAB_API_URL: string | undefined;
  PLAYWRIGHT_TEST: string | undefined;
  INSOMNIA_E2E_ENABLE_QUICKJS_SANDBOX: string | undefined;
  INSOMNIA_SKIP_ONBOARDING: string | undefined;
  INSOMNIA_SESSION: string | undefined;
  INSOMNIA_SECRET_KEY: string | undefined;
  INSOMNIA_PUBLIC_KEY: string | undefined;
  INSOMNIA_VAULT_SALT: string | undefined;
  INSOMNIA_VAULT_KEY: string | undefined;
  INSOMNIA_VAULT_SRP_SECRET: string | undefined;
  INSOMNIA_ENV: string | undefined;
  INSOMNIA_DATA_PATH: string | undefined;
  BUILD_DATE: string | undefined;
  PORTABLE_EXECUTABLE_DIR: string | undefined;
  ALLOW_UPDATES_IN_DEV: string | undefined;
  OAUTH_REDIRECT_URL: string | undefined;
  OAUTH_RELAY_URL: string | undefined;
  INSOMNIA_API_URL: string | undefined;
  INSOMNIA_API_LANE: string | undefined;
  INSOMNIA_MOCK_API_URL: string | undefined;
  INSOMNIA_AI_URL: string | undefined;
  KONNECT_API_URL: string | undefined;
  KONNECT_API_REGIONS: string | undefined;
  KONNECT_CLOUD_ORIGIN: string | undefined;
  KONNECT_GLOBAL_AUTH_SERVER: string | undefined;
  KONG_DOCS_ORIGIN: string | undefined;
  INSOMNIA_APP_WEBSITE_URL: string | undefined;
  INSOMNIA_GITHUB_REST_API_URL: string | undefined;
  INSOMNIA_GITHUB_API_URL: string | undefined;
};

declare global {
  interface Window {
    env: RendererEnv;
    main: RendererToMainBridgeAPI;
    bridge: HiddenBrowserWindowToMainBridgeAPI;
    database: DatabaseBridgeAPI;
    // This is a temporary measure to provide access to services on the global window object. It will be removed in the future once all usages are updated to import services directly from the insomnia-data package.
    _dataServices?: Services;
    // Under contextIsolation the services Proxy can't cross the bridge; the preload exposes this flat invoke instead and the renderer rebuilds the Proxy.
    _dataServicesInvoke?: (serviceName: string, methodName: string, ...args: unknown[]) => Promise<unknown>;
    _mainInvoke?: (domain: string, methodName: string, ...args: unknown[]) => Promise<unknown>;
    dialog: Pick<Electron.Dialog, 'showOpenDialog' | 'showSaveDialog'>;
    app: Pick<Electron.App, 'getPath' | 'getAppPath'> & { process: { platform: NodeJS.Platform } };
    shell: Pick<Electron.Shell, 'showItemInFolder' | 'openPath'>;
    clipboard: Pick<Electron.Clipboard, 'readText' | 'writeText' | 'clear'>;
    webUtils: Pick<Electron.WebUtils, 'getPathForFile'>;
    path: {
      resolve: (...paths: string[]) => string;
      dirname: (p: string) => string;
      basename: (p: string) => string;
      join: (...paths: string[]) => string;
    };
    showAlert: (options?: Record<string, any>) => void;
    showWrapper: (options?: Record<string, any>) => void;
    showPrompt: (options?: Record<string, any>) => void;

    // Required by codemirror merge addon
    diff_match_patch: typeof DiffMatchPatch;
    DIFF_DELETE: DiffOp;
    DIFF_INSERT: DiffOp;
    DIFF_EQUAL: DiffOp;
  }
}

declare const __DEV__: boolean;
declare const __IS_RENDERER__: boolean;

declare namespace NodeJS {
  interface Global {
    __DEV__: boolean;
    /** this is required by codemirror/addon/lint/yaml-lint */
    jsyaml: any;
  }
}
