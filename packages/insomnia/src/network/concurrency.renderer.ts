import type { queueAsPromised } from 'fastq';
import * as fastq from 'fastq';
import type {
  ClientCertificate,
  CookieJar,
  Environment,
  Request,
  RequestTestResult,
  Settings,
  UserUploadEnvironment,
} from 'insomnia-data';

import type { RequestContext } from '../../../insomnia-scripting-environment/src/objects';
import { isQuickJsSandboxEnabled, runScriptInQuickJs } from '../scripting/run-script-quickjs';
import { cancellableExecution } from './cancellation.renderer';

export interface ExecuteScriptContext {
  request: Request;
  environment: {
    id: string;
    name: string;
    data: object;
  };
  baseEnvironment: {
    id: string;
    name: string;
    data: object;
  };
  clientCertificates: ClientCertificate[];
  settings: Settings;
  globals?: object;
  cookieJar: CookieJar;
  requestTestResults?: RequestTestResult[];
}

export interface TransformedExecuteScriptContext {
  error?: string;
  request: Request;
  environment: Environment;
  baseEnvironment: Environment;
  clientCertificates: ClientCertificate[];
  settings: Settings;
  globals?: Environment;
  baseGlobals?: Environment;
  cookieJar: CookieJar;
  requestTestResults?: RequestTestResult[];
  userUploadEnvironment?: UserUploadEnvironment;
  parentFolders: { id: string; name: string; environment: Record<string, any> }[];
}

interface Task {
  script: string;
  context: RequestContext;
}

const q: queueAsPromised<Task> = fastq.promise(asyncWorker, 1);

async function asyncWorker(arg: Task): Promise<any> {
  const timeoutValue = arg.context.settings.timeout || 30_000;
  const timeoutPromise = new Promise<{ error: string }>(resolve =>
    setTimeout(resolve, timeoutValue, { error: `Executing script timeout: ${timeoutValue}` }),
  );
  // Proof of concept: opt-in path that runs the script in a QuickJS-WASM sandbox instead of the
  // hidden Electron BrowserWindow. Defaults to off (see settings.useQuickJsScriptSandbox), and
  // gated behind isQuickJsSandboxEnabled() while sandbox support is paused.
  const useQuickJsSandbox = isQuickJsSandboxEnabled() && arg.context.settings.useQuickJsScriptSandbox;
  const runScript = useQuickJsSandbox
    ? runScriptInQuickJs({ script: arg.script, context: arg.context })
    : window.main.hiddenBrowserWindow.runScript({ script: arg.script, context: arg.context });
  const executionPromise = Promise.race([runScript, timeoutPromise]);
  const result = await cancellableExecution({ id: arg.context.request._id, fn: executionPromise });
  return result;
}

export const runScriptConcurrently = async (options: {
  script: string;
  context: RequestContext;
}): Promise<RequestContext | { error: string }> => {
  return await q.push(options);
};
