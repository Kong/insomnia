import fs from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import path from 'node:path';

// Everything in this file answers one question: is the thing under test the real addon, running on
// the ABI the L2 suite is supposed to measure? A "yes" that is wrong is the worst failure mode of
// this whole layer, because the suite then stays green against a mock for months.

type RuntimeKind = 'electron-abi' | 'node-abi' | 'electron-main';

class PreflightError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'PreflightError';
  }
}

export const runtimeKind = (): RuntimeKind => {
  if (process.versions.electron) {
    // Electron's own binary running as plain Node: same V8/ABI as the app, no browser process.
    return process.env.ELECTRON_RUN_AS_NODE === '1' ? 'electron-abi' : 'electron-main';
  }

  return 'node-abi';
};

// The mock's exact version string, hardcoded: importing it from the mock would let a mock change
// silently disarm the check.
const MOCK_VERSION = 'libcurl/7.54.0 LibreSSL/2.0.20 zlib/1.2.11 nghttp2/1.24.0';

const CURL_VERSION_RE = /^libcurl\/(\d+)\.(\d+)\.(\d+)/;

interface CurlInstance {
  // Present on both the real addon and the mock; optional so a stub cannot crash the diagnostic.
  close?: () => void;
}

interface VersionInfo {
  features: string[];
  version: string;
}

interface CurlLike {
  new (): CurlInstance;
  getVersion: () => string;
  getVersionInfo: () => VersionInfo;
  option: Record<string, unknown>;
  info: Record<string, unknown>;
}

// `require` is not defined in the ESM-transformed test module, and a static import of the addon
// would turn a load failure into a collect-time crash that bypasses preflight's diagnostics.
const addonRequire = createRequire(import.meta.url);

const abiMismatchMessage = () =>
  'The addon asset does not match this runtime ABI (modules=' +
  process.versions.modules +
  '). L2 only runs on the Electron ABI: `ELECTRON_RUN_AS_NODE=1 node_modules/.bin/electron`. ' +
  'Switching the addon to the node ABI (`npm run install-libcurl-node`) is not a substitute - restore ' +
  'the Electron asset with `npm run install-libcurl-electron`.';

const loadAddon = (): { Curl: CurlLike } => {
  try {
    return addonRequire('@getinsomnia/node-libcurl') as { Curl: CurlLike };
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);

    if (
      message.includes('NODE_MODULE_VERSION') ||
      message.includes('was compiled against a different Node.js version')
    ) {
      throw new PreflightError(abiMismatchMessage());
    }

    throw new PreflightError(`cannot load @getinsomnia/node-libcurl: ${message}`);
  }
};

// Two independent signals, because either one alone can be defeated:
// - the version string catches the mock as it exists today, but a mock author could copy the real one;
// - `_options` is an own field of the mock's Curl instance (where setOpt accumulates), and the real
//   addon keeps its state inside NAN, so the key can never exist there.
const assertNotMock = (Curl: CurlLike): void => {
  if (Curl.getVersion() === MOCK_VERSION) {
    throw new PreflightError(
      '@getinsomnia/node-libcurl is the vitest mock (its version string matches the mock exactly). ' +
        'The L2 layer must load the real addon: check that setupFiles does not pull in setup-vitest.ts.',
    );
  }

  const instance = new Curl();

  try {
    if ('_options' in instance) {
      throw new PreflightError(
        '@getinsomnia/node-libcurl is the mock: its instances carry the mock-only `_options` field. ' +
          'The L2 layer must load the real addon.',
      );
    }
  } finally {
    // A real Curl handle owns native memory; leaking one per preflight call is small but real, and
    // this path runs from more than one entry point.
    instance.close?.();
  }
};

// `electron.app.getPath` does not exist under ELECTRON_RUN_AS_NODE, so the data directory has to come
// from the environment; `curlRequest` also writes response bodies under it.
const TEMP_DATA_PREFIX = 'insomnia-l2-';

const ensureDataPath = (): void => {
  process.env.INSOMNIA_DATA_PATH ??= fs.mkdtempSync(path.join(tmpdir(), TEMP_DATA_PREFIX));
};

// `curlRequest` writes one file per response under the data path, and preflight creates it, so the run
// has to clean up after itself. Only a directory this module created is removed: `INSOMNIA_DATA_PATH`
// can be set by a developer to a real profile, and deleting that would be catastrophic.
export const cleanupDataPath = (): void => {
  const dataPath = process.env.INSOMNIA_DATA_PATH;

  if (!dataPath) {
    return;
  }

  const resolved = path.resolve(dataPath);
  const insideTemp = resolved.startsWith(`${path.resolve(tmpdir())}${path.sep}`);
  const ownedName = path.basename(resolved).startsWith(TEMP_DATA_PREFIX);

  if (insideTemp && ownedName) {
    fs.rmSync(resolved, { recursive: true, force: true });
  }
};

let cachedCurl: CurlLike | null = null;

const getCurl = (): CurlLike => {
  if (!cachedCurl) {
    const { Curl } = loadAddon();
    assertNotMock(Curl);
    cachedCurl = Curl;
  }

  return cachedCurl;
};

// The metadata snapshot. Platform and versions live here rather than in every case file so that a
// curl upgrade produces one readable line of diff instead of the same noise repeated per case.
export const buildMeta = (): Record<string, unknown> => {
  const Curl = getCurl();
  const info = Curl.getVersionInfo();
  // The addon's package.json is untyped at this boundary; only `version` is read from it.
  const addonPackage = addonRequire('@getinsomnia/node-libcurl/package.json') as { version: string };

  return {
    platform: `${process.platform}-${process.arch}`,
    arch: process.arch,
    // The baseline is only meaningful under the app's ABI; a node-ABI recording would be unusable.
    abi: runtimeKind() === 'electron-abi' ? 'electron' : runtimeKind(),
    curl: `libcurl/${info.version}`,
    addon: `@getinsomnia/node-libcurl@${addonPackage.version}`,
    electron: process.versions.electron,
    node: process.versions.node,
    // Capability list, not the version string: it is what actually changes between builds (HTTP2,
    // zstd, brotli, alt-svc), and it is sorted so a different enumeration order is not a diff.
    features: [...new Set(info.features)].sort(),
  };
};

// Fail fast, with a diagnosis a human can act on. Called from both the global setup (main process,
// where `process.exit` is not intercepted) and the per-file setup (the worker's module graph).
// The suite measures the binary the app ships, so only Electron's ABI counts. Reaching the addon through
// the node ABI would work (a different asset can load there) and would then record baselines under the
// wrong runtime, which `meta.l2.ts` would only notice after an author run had already written files.
const assertElectronAbi = (): void => {
  const kind = runtimeKind();

  if (kind === 'electron-abi') {
    return;
  }

  const howTo =
    'Run it as `ELECTRON_RUN_AS_NODE=1 node_modules/.bin/electron` (what `npm run -w insomnia test:l2` does).';

  throw new PreflightError(
    kind === 'electron-main'
      ? `L2 is running inside a full Electron process, where the addon cannot be driven headlessly. ${howTo}`
      : `L2 is running on the node ABI (modules=${process.versions.modules}). ${howTo}`,
  );
};

export const preflight = (): void => {
  assertElectronAbi();

  const Curl = getCurl();

  if (!CURL_VERSION_RE.test(Curl.getVersion())) {
    throw new PreflightError(`unexpected addon version string: ${JSON.stringify(Curl.getVersion())}`);
  }

  // Not an anti-mock signal (a mock can fake a table): this catches a wrong or truncated build, where
  // the option table comes up empty for a library that certainly defines these.
  if (!('PATH_AS_IS' in Curl.option) || !('SIZE_DOWNLOAD' in Curl.info)) {
    throw new PreflightError('the addon option table is incomplete, so this is probably not the expected build');
  }

  ensureDataPath();
};
