import type { BinaryToTextEncoding } from 'node:crypto';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';

import { app } from 'electron';

import { type PluginExportManifest, stripDangerousKeysReviver } from './marshal';
import type { HostCrypto } from './plugin-tag-sandbox';

// The plugin's own source, either a single entry string (single-file plugins/tests) or a full
// module map read from disk (M4 multi-file plugins).
export type PluginModuleSource = string | { moduleFiles: Record<string, string>; entryModuleKey: string };

// node:crypto is synchronous and available in main, so back the sandbox's require('crypto') shim with
// it via sync host functions rather than the async bridge. Stateless, so shared across sandbox runs.
export const SANDBOX_HOST_CRYPTO: HostCrypto = {
  hash: (algo: string, data: string, inputEncoding: string, outputEncoding: string) =>
    crypto
      .createHash(algo)
      .update(data, inputEncoding as crypto.Encoding)
      .digest(outputEncoding as BinaryToTextEncoding),
  hmac: (algo: string, key: string, data: string, outputEncoding: string) =>
    crypto
      .createHmac(algo, key)
      .update(data, 'utf8')
      .digest(outputEncoding as BinaryToTextEncoding),
  randomBytes: (size: number) => crypto.randomBytes(size).toString('base64'),
  randomUUID: () => crypto.randomUUID(),
};

// Read a plugin's entry-point source as text so it can be evaluated inside the QuickJS sandbox.
// User plugins resolve via their on-disk directory + package.json "main"; we avoid require.resolve
// because the bundled main process shims it via createRequire(import.meta.url) where import.meta.url
// is undefined, which throws "filename ... Received undefined". Bundle plugins (no directory) fall
// back to require.resolve by name.
export const getPluginEntrySource = ({ directory, name }: { directory: string; name: string }): string => {
  try {
    let entryPath: string;
    if (directory) {
      const base = path.resolve(directory);
      const pkg = JSON.parse(fs.readFileSync(path.join(base, 'package.json'), 'utf8'));
      // Contain the entry point inside the plugin's own directory — a hostile "main" must not be
      // able to read (and then execute) a file outside the plugin folder.
      entryPath = path.resolve(base, pkg.main || 'index.js');
      const relative = path.relative(base, entryPath);
      if (relative.startsWith('..') || path.isAbsolute(relative)) {
        throw new Error(`plugin entry point escapes plugin directory: ${pkg.main}`);
      }
      // Re-check after resolving symlinks, since a symlinked entry can point outside `base`.
      const realRelative = path.relative(fs.realpathSync(base), fs.realpathSync(entryPath));
      if (realRelative.startsWith('..') || path.isAbsolute(realRelative)) {
        throw new Error(`plugin entry point escapes plugin directory: ${pkg.main}`);
      }
    } else {
      // Bundle plugins resolve by bare package name only — never a path.
      if (name.includes('..') || path.isAbsolute(name)) {
        throw new Error(`invalid bundled plugin name: ${name}`);
      }
      entryPath = require.resolve(name);
    }
    return fs.readFileSync(entryPath, 'utf8');
  } catch (err) {
    throw new Error(
      `Failed to load sandbox source for plugin '${name}': ${err instanceof Error ? err.message : String(err)}`,
    );
  }
};

// True when `target` is `base` itself or lives inside it (after both are realpath-resolved).
export const isContainedIn = (base: string, target: string): boolean => {
  const rel = path.relative(base, target);
  return rel === '' || (!rel.startsWith('..') && !path.isAbsolute(rel));
};

// Bounds so a pathological plugin directory can't exhaust memory when read into the module map.
const MAX_PLUGIN_MODULE_FILES = 500;
const MAX_PLUGIN_MODULE_BYTES = 10 * 1024 * 1024;

// Read a plugin's own source files into a module map for the sandbox's relative-require loader (M4).
// Walks ONLY within the plugin's directory — `node_modules` and dot-dirs are skipped and symlinked
// files whose real path escapes the directory are dropped — so the plugin's own dependencies are
// never loaded (bare `require('x')` always routes to the vetted registry, never the plugin's copy).
// Bundle (first-party) plugins have no directory and stay single-file.
export const readPluginModuleMap = ({
  directory,
  name,
}: {
  directory: string;
  name: string;
}): { moduleFiles: Record<string, string>; entryModuleKey: string } => {
  if (!directory) {
    return { moduleFiles: { 'index.js': getPluginEntrySource({ directory: '', name }) }, entryModuleKey: 'index.js' };
  }
  try {
    const base = fs.realpathSync(path.resolve(directory));
    const pkg = JSON.parse(fs.readFileSync(path.join(base, 'package.json'), 'utf8'));
    const entryAbs = path.resolve(base, pkg.main || 'index.js');
    // Check the plain resolved path first (catches traversal even if the target doesn't exist),
    // then the realpath (catches a symlinked entry pointing outside the dir).
    if (!isContainedIn(base, entryAbs) || !isContainedIn(base, fs.realpathSync(entryAbs))) {
      throw new Error(`plugin entry point escapes plugin directory: ${pkg.main}`);
    }
    const toKey = (abs: string) => path.relative(base, abs).split(path.sep).join('/');
    const moduleFiles: Record<string, string> = {};
    let totalBytes = 0;
    let fileCount = 0;
    // Count UTF-8 bytes (not source.length, which is UTF-16 code units and undercounts multi-byte
    // characters) so the limit reflects the real payload shipped into the sandbox envelope.
    const addModule = (key: string, source: string): void => {
      totalBytes += Buffer.byteLength(source, 'utf8');
      if (totalBytes > MAX_PLUGIN_MODULE_BYTES) {
        throw new Error('plugin source exceeds the sandbox size limit');
      }
      moduleFiles[key] = source;
      fileCount++;
    };
    const walk = (dir: string): void => {
      for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
        if (entry.name === 'node_modules' || entry.name.startsWith('.')) {
          continue;
        }
        const abs = path.join(dir, entry.name);
        if (entry.isDirectory()) {
          walk(abs);
          continue;
        }
        // package.json is plugin metadata, not a requireable module — keep it out of the map.
        if (!entry.isFile() || entry.name === 'package.json' || !/\.(js|json)$/.test(entry.name)) {
          continue;
        }
        if (!isContainedIn(base, fs.realpathSync(abs))) {
          continue; // symlink whose target escapes the plugin dir
        }
        if (fileCount >= MAX_PLUGIN_MODULE_FILES) {
          throw new Error(`plugin has too many source files (> ${MAX_PLUGIN_MODULE_FILES})`);
        }
        addModule(toKey(abs), fs.readFileSync(abs, 'utf8'));
      }
    };
    walk(base);
    const entryModuleKey = toKey(entryAbs);
    if (!Object.prototype.hasOwnProperty.call(moduleFiles, entryModuleKey)) {
      // The entry may sit outside the walk (e.g. a custom package.json "main"); still count it
      // against the size limit rather than adding it unbounded.
      addModule(entryModuleKey, fs.readFileSync(entryAbs, 'utf8'));
    }
    return { moduleFiles, entryModuleKey };
  } catch (err) {
    throw new Error(
      `Failed to load sandbox source for plugin '${name}': ${err instanceof Error ? err.message : String(err)}`,
    );
  }
};

// L1 load-time discovery: evaluate a user plugin's source inside the sandbox and return a manifest of
// its exports, instead of nodeRequire-ing it on the host. The plugin's top-level code runs in the
// sandbox (default-deny require, no host reach), so installing/enabling it can't execute host code.
export const discoverPluginExportsInSandbox = async (
  pluginModule: PluginModuleSource,
  opts: { pluginName: string; grantedModules: string[]; grantedCapabilities: string[] },
): Promise<PluginExportManifest> => {
  // Lazy-import so loading this module from `main/templating-worker-database` at startup does not
  // eagerly evaluate `module-registry` and the vendored ajv/uuid bundles before a plugin runs.
  const { runTagInSandbox } = await import('./plugin-tag-sandbox');
  const { moduleFiles, entryModuleKey } =
    typeof pluginModule === 'string'
      ? { moduleFiles: { 'index.js': pluginModule }, entryModuleKey: 'index.js' }
      : pluginModule;
  const json = await runTagInSandbox({
    tagName: '',
    discover: true,
    hostCrypto: SANDBOX_HOST_CRYPTO,
    envelope: {
      args: [],
      context: {},
      appInfo: { version: app.getVersion(), platform: process.platform, arch: process.arch },
      pluginName: opts.pluginName,
      renderDepth: 0,
      grantedModules: opts.grantedModules,
      grantedCapabilities: opts.grantedCapabilities,
      moduleFiles,
      entryModuleKey,
    },
  });
  return JSON.parse(json, stripDangerousKeysReviver);
};

// Discover a user plugin's exports from its on-disk source, resolving the template-tag surface grant
// from its manifest. Lives in its own sandbox module (not in `main/templating-worker-database`) so
// both `plugins/index.ts` and `main/templating-worker-database.ts` can import it directly without a
// circular dependency or module-load registration ordering coupling.
export const discoverUserPluginExportsForLoader = async (body: {
  directory: string;
  name: string;
  permissions?: { modules?: string[]; capabilities?: string[] };
}): Promise<PluginExportManifest> => {
  const { directory, name, permissions } = body;
  // Lazy-import to match `discoverPluginExportsInSandbox` and avoid startup evaluation of sandbox profiles.
  const { resolveTemplateTagModules, resolveTemplateTagCapabilities } = await import('./surface-profiles');
  return discoverPluginExportsInSandbox(readPluginModuleMap({ directory, name }), {
    pluginName: name,
    grantedModules: resolveTemplateTagModules(permissions?.modules),
    grantedCapabilities: resolveTemplateTagCapabilities(permissions?.capabilities),
  });
};
