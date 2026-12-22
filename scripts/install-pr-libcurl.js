// Temporary pre-release override for testing the libcurl 8.24 build in Insomnia.
// Replaces the @getinsomnia/node-libcurl native binary with the asset from the
// v3.3.3-ver.4 pre-release. Remove this script and the postinstall hook when the
// dependency is bumped to the published 3.3.3 package.
//
//   node scripts/install-pr-libcurl.js

'use strict';

const { execFileSync } = require('child_process');
const fs = require('fs');
const os = require('os');
const path = require('path');

const RELEASE = 'v3.3.3-ver.4';
const ASSET_PACKAGE_VERSION = '3.3.2';
const ELECTRON_ABI = 'electron-v43.2';
const EXPECTED_LIBCURL = '8.24.0';
const EXPECTED_OPENSSL = '3.5.10';

const repoRoot = path.join(__dirname, '..');
const bindingPath = path.join(repoRoot, 'node_modules/@getinsomnia/node-libcurl/lib/binding/node_libcurl.node');

function hasVersion(contents, version) {
  const escaped = version.replace(/\./g, '\\.');
  return new RegExp(`(^|[^0-9.])${escaped}([^0-9.]|$)`).test(contents);
}

function target() {
  const arch = process.arch === 'x64' ? 'x64' : process.arch;
  if (process.platform === 'darwin') {
    return `darwin-${arch}-unknown`;
  }
  if (process.platform === 'linux') {
    return `linux-${arch}-glibc`;
  }
  if (process.platform === 'win32') {
    return `win32-${arch}-unknown`;
  }
  throw new Error(`[pr-libcurl] unsupported platform ${process.platform}-${process.arch}`);
}

function assetUrl() {
  const name = `node_libcurl-v${ASSET_PACKAGE_VERSION}-${ELECTRON_ABI}-${target()}.tar.gz`;
  return `https://github.com/Kong/node-libcurl/releases/download/${RELEASE}/${name}`;
}

async function main() {
  const url = assetUrl();
  console.log(`[pr-libcurl] downloading ${url}`);

  const response = await fetch(url);
  if (!response.ok) {
    throw new Error(`[pr-libcurl] download failed: HTTP ${response.status} for ${url}`);
  }
  const archive = path.join(os.tmpdir(), path.basename(url));
  fs.writeFileSync(archive, Buffer.from(await response.arrayBuffer()));

  const extracted = fs.mkdtempSync(path.join(os.tmpdir(), 'pr-libcurl-'));
  execFileSync('tar', ['-xzf', archive, '-C', extracted], { stdio: 'inherit' });

  const built = path.join(extracted, 'binding', 'node_libcurl.node');
  if (!fs.existsSync(built)) {
    throw new Error(`[pr-libcurl] archive does not contain binding/node_libcurl.node: ${archive}`);
  }

  const contents = fs.readFileSync(built).toString('latin1');
  if (!hasVersion(contents, EXPECTED_LIBCURL)) {
    throw new Error(`[pr-libcurl] downloaded binary does not contain libcurl ${EXPECTED_LIBCURL}`);
  }
  if (!hasVersion(contents, EXPECTED_OPENSSL)) {
    throw new Error(`[pr-libcurl] downloaded binary does not contain OpenSSL ${EXPECTED_OPENSSL}`);
  }

  fs.copyFileSync(built, bindingPath);
  console.log(`[pr-libcurl] installed ${fs.statSync(bindingPath).size} bytes into ${bindingPath}`);
}

main().catch(err => {
  console.error(err.message || err);
  process.exitCode = 1;
});
