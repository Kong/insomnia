# libcurl L2 contract

Snapshot-based behaviour tests for the bundled native `@getinsomnia/node-libcurl` (and the libcurl
inside it). They exist for one moment: the curl 7.86 → 8.x upgrade. Before that upgrade we record how
the current binary behaves; after it, the same cases must produce the same facts, and every
difference is a line of review.

Everything here runs the **real addon under Electron's ABI**: plain HTTP, plus loopback TLS against a
test CA generated at run time (no key material is committed). No external network; the proxies are
loopback fixtures defined inside the case file.

## Running

```bash
# gate run: compare only, never writes. This is what CI runs.
npm run test:l2 -w insomnia

# authoring: write the snapshots this platform is missing, keep comparing the rest.
npm run test:l2:author -w insomnia
```

The write policy is enforced by `expectSnapshot()` (`helpers/snapshot.ts`), not by vitest: with
`L2_AUTHOR=1` a missing snapshot file is written, otherwise a missing file fails the test; a file
that already exists is _only ever compared_. So an author run can never overwrite — and therefore
never "fix" — a baseline that already exists. (vitest 3.2.4 does not expose `updateSnapshot` as a
config option, so nothing here depends on it.)

> **Do not use `env -u CI`.** The mode is not derived from `CI`. GitHub Actions makes
> `std-env`'s `isCI` true through provider detection even when `CI` is unset, so "no CI = write
> snapshots" is false exactly where it matters. The mode is selected only by `L2_AUTHOR=1` (set by
> the `test:l2:author` script) plus the presence of `__snapshots__/meta/<platform>.json`.
>
> `-u` / `test:l2:update` do not exist on purpose: `-u` maps to vitest's "rewrite everything" mode,
> which would replace every baseline in one go. Do not set `UPDATE_SNAPSHOT=1` either; the harness
> owns snapshot writes and only allows additions from an explicit author run.

Never hand-edit a snapshot. Baselines are produced by a run, reviewed as a diff, and committed.

## Layout

```
test/libcurl-l2/
  cases/core.l2.ts             basic request/response round-trips and decompression
  cases/http.l2.ts             methods, bodies, uploads, redirects, path handling, headers, cookies
  cases/encoding.l2.ts         deflate / brotli / chained content-encoding decoding
  cases/errors.l2.ts           redirect limit and oversized-response-header failures
  cases/tls.l2.ts              certificate validation, custom CA, mutual TLS (PKI generated per run)
  cases/version.l2.ts          HTTP/1.0, HTTP/2 (ALPN, fallback, prior knowledge), HTTP/3 request
  cases/socket.l2.ts           unix domain socket (excluded on Windows)
  cases/proxy.l2.ts            manual proxies: forwarding, CONNECT tunnelling, SOCKS5 (proxies are
                               defined inside the case file)
  cases/timing.l2.ts           transfer timeouts and the timeline data cap (no wall-clock assertions)
  cases/meta.l2.ts             platform/version metadata (one file per platform)
  fixtures/upload.txt          the 15-byte file used by the multipart and upload cases
  manifest.l2.ts               registry <-> snapshot tree consistency
  helpers/                     loopback server, TLS/h2 servers, runtime PKI (certs.ts), request builder,
                               normalisation, mode gate
  __snapshots__/meta/<platform>.json          "this platform is recorded" flag + versions
  __snapshots__/cases/<platform>/<group>/<case>.json
```

`<platform>` is `process.platform-process.arch` (e.g. `darwin-arm64`): the addon binary is fetched
per architecture, so a mac arm64 and a mac x64 baseline may legitimately differ.

The registry (`helpers/registry.ts`) lists every case id. `manifest.l2.ts` checks it against the
snapshot tree in both directions, so a renamed case shows up as an orphan file rather than as a test
that quietly stopped running.

## Recording a new platform

Platforms are recorded from CI, because the baseline must describe the binary CI actually loads:

1. Run the **libcurl contract** workflow with `mode=author` and the platforms that are _not_ recorded
   yet — passing an already-recorded one fails the job, because an author run that adds nothing is not
   a success:
   ```bash
   gh workflow run libcurl-contract.yml --ref <branch> \
     -f mode=author -f platforms='<platform>[,<platform>]'
   ```
   The allowed values are the job matrix's platforms; one that already has
   `__snapshots__/meta/<platform>.json` must be left out of the list.
   Until the workflow is merged into the default branch, the Actions UI's *Run workflow* button does
   not list it; `--ref` through the CLI (or the API) is the way to trigger it from a feature branch.
2. Each job runs `npm run test:l2:author -w insomnia` and uploads
   `l2-snapshots-<platform>` (one `meta/<platform>.json` plus one snapshot per runnable case). A job
   fails if anything other than a new file appears — authoring cannot rewrite.
3. Download the artifacts, unzip each one into `/tmp/l2/<artifact-name>`, and merge with `rsync -a`.
   An artifact's root is the deepest directory its uploaded paths share, which here is
   `packages/insomnia/test/libcurl-l2/__snapshots__/` — so the artifact contains `meta/<platform>.json`
   and `cases/<platform>/…`, without the repository prefix:
   ```bash
   rsync -a /tmp/l2/l2-snapshots-linux-x64/ \
            packages/insomnia/test/libcurl-l2/__snapshots__/
   ```
   (`rsync`, not `cp -R`: the latter nests the directory on macOS.)
4. Sanity-check: one meta file plus one snapshot per _runnable_ case - 47 runnable cases today, so 48
   files (47 on `win32-x64`, where `socket/unix` is excluded through `PLATFORM_SKIPS`), `jq -r .platform` /
   `.abi` / `.curl` as expected, no CRLF (`grep -c $'\r'` must be 0), and `git status` showing additions
   only.
5. Commit. The gate workflow then re-runs on that commit, this time comparing.

If the platform turns out to be fully recorded already, the author job fails at the
`Only additions are allowed, and there is one` step: nothing was written, so there is no new file to
upload (the artifact paths exist in the tree regardless, which is exactly why that step asserts an
untracked file appeared). That is the expected signal, not a problem — skip authoring and verify the
platform with the gate run instead.

Locally you can author your own platform the same way (`npm run test:l2:author -w insomnia`); the new
files appear as untracked and are committed after review.

## Reading a failure

A gate failure names the case and prints an `old → new` diff. Three outcomes are possible:

- **A fact changed** (`bytesRead`, a header name, `timeline.names`, an error code) — treat it as a
  behaviour change of the runtime. If it is intended, delete the snapshot (`git rm`) and re-record: the
  PR diff still shows the file as modified, and the `git rm` is what stops the old baseline from being
  silently overwritten.
- **A snapshot is missing** — the platform was never recorded, or a file was removed. Run the author
  workflow; do not hand-write the file.
- **`manifest` complains** — the registry and the snapshot tree disagree: an orphan snapshot, a
  registered case without a snapshot, case files without a `meta` flag, or a snapshot for a case that
  is excluded on this platform. Fix the tree, do not edit the registry to match a mistake.

## Upgrade day (Electron)

`meta/<platform>.json` records the platform, ABI, curl version, addon version, and capability list.
It does not record exact Electron or Node versions, so an Electron upgrade does not invalidate the
baselines by itself. Re-record only if the curl or addon version changes.

## Upgrade day (curl 7.86 → 8.x)

1. Land the addon bump. The gate will fail on `meta` first (`curl` line) and then on whichever
   behaviour actually moved.
2. Read the diff **before** re-recording. Facts that are expected to change: `curl` and `features` in
   `meta`, possibly `bytesRead` (download counting) and `timeline.names` (debug callback granularity).
   Facts that must _not_ change silently: body digests, header names, status line, retry count.
3. Re-record only the affected files (`git rm <snapshot>` then run the author workflow), and put the
   old → new values in the PR description. A rewritten snapshot without that diff is unreviewable.
4. Add a case when the upgrade introduces a behaviour worth pinning.

## Known blind spots

- **One platform per baseline.** A platform without `__snapshots__/meta/<platform>.json` is skipped
  with a warning; CI sets `L2_REQUIRE_BASELINE=1`, which turns that skip into a failure so the gap
  cannot last.
- **Cancellation is not covered**: `cancelCurlRequest()` closes the handle, but the pending request then
  never settles (the `error` callback does not deliver a result and the handler entry is never removed).
  A case would hang the suite, so this is tracked as a product issue rather than a test gap.
- **No wall-clock assertions**: the timeout cases record the error constant, the patch key set and whether
  a data chunk arrived — never a duration. The timeline is not snapshotted (its timeout message embeds
  milliseconds and byte counts).
- **Timeline cap granularity**: `timeline/data-out-cap` records how curl chunks the debug payload, so a
  change in chunking shows up as drift: two 1024 B chunks give `(1024 B hidden)` with `dataOutEvents: 2`
  instead of `(2 KB hidden)` with `1`, and a chunk below the cap flips `hidden` to `false`.
- **Manual proxies only**: `httpProxy` / `httpsProxy` / `noProxy` and SOCKS5. `proxy/socks5-refused`
  pins the SOCKS5 _reply_ path: curl 7.86 reports a non-zero REP as "proxy handshake error"
  (`CURLE_PROXY`), not as a connection error. The system-proxy path
  (`electron.session.resolveProxy`, PAC files) cannot run under `ELECTRON_RUN_AS_NODE`, so it stays with
  the `@libcurl` e2e jobs. SOCKS4 is not covered either: the manual path only passes a URL string, so
  there is no Insomnia-side mapping to observe. `helpers/normalize.ts` grows a rule only together with a
  selftest.
- **TLS is loopback-only**: the suite trusts a CA it generates in a temporary directory at startup
  (`helpers/certs.ts`, RSA-2048, 100-year validity), never the public store, and never talks to a real
  host. Certificate _chain_ validation against real roots is therefore a blind spot, and the key material
  is throwaway by construction: regenerating it changes bytes, never the recorded facts.
- **TLS errors are recorded exactly**: `curl_easy_strerror` text is a libcurl constant shared by every
  TLS backend, so recording it after `normalizeError` makes a CURLcode change visible. A backend can
  still map the same handshake failure to a different CURLcode (OpenSSL vs Schannel), which shows up as
  a snapshot diff rather than being hidden by a class. `tlsProtocol` is whatever that backend negotiated.
  Recorded fact: all three platforms (darwin-arm64, linux-x64, win32-x64) negotiate `TLSv1.3`, and
  `tls/client-cert-pem` succeeds on `win32-x64` too (200, `peerCertCN: l2-client`). The backend notes
  here only matter for a _new_ platform or a different addon build; `tls/client-cert-pem` asserts a
  decision rather than success so such a build fails visibly in its snapshot instead of erroring out.
- **Hostname mismatch is not a separate case**: the generated server certificate carries `IP:127.0.0.1`
  and `DNS:localhost`; a certificate without an IP SAN produces exactly the same client facts as an
  untrusted CA (`Error: SSL peer certificate or SSH remote key was not OK`), so it would add a certificate pair without adding a
  signal.
- **`V2_0` negotiates, it does not force**: a server without h2 ALPN falls back to HTTP/1.1 (see
  `version/http-2-fallback`), so there is deliberately no "forcing h2 fails" case.
- **HTTP/3 is request-only**: this build has no h3, and the case records the silent fallback to 1.1.
- **`pfx` client certificates are not covered**: `tls/client-cert-pem` sends a PEM pair through `cert`+
  `key`. The addon's `pfx` + `passphrase` branch needs a password-protected PKCS#12 bundle, which the
  fixture does not generate yet, so a regression there would only surface in production.
- **`V1_1` is not a separate case**: the default request already negotiates HTTP/1.1 against these
  servers (`version/http-1-0` forces `V1_0`), so an explicit `V1_1` case would record the same facts.
- **Unix sockets are excluded on Windows** (`PLATFORM_SKIPS`): `listen(path)` creates a named pipe there.
- **Loopback only.** Anything that needs a real remote endpoint belongs in the `@libcurl` e2e jobs.
- **Normalisation is lossy by design**: ports, volatile headers, absolute paths and negotiated curl
  versions are masked. `normalize.selftest.l2.ts` pins each mask and its inverse.
