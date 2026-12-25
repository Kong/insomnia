# libcurl L2 contract

Snapshot-based behaviour tests for the bundled native `@getinsomnia/node-libcurl` (and the libcurl
inside it). They exist for one moment: the curl 7.86 → 8.x upgrade. Before that upgrade we record how
the current binary behaves; after it, the same cases must produce the same facts, and every
difference is a line of review.

Everything here runs the **real addon under Electron's ABI**, plain HTTP against a loopback server.
No network, no TLS, no proxy.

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
> which would replace every baseline in one go.

Never hand-edit a snapshot. Baselines are produced by a run, reviewed as a diff, and committed.

## Layout

```
test/libcurl-l2/
  cases/core.l2.ts             the cases (facts + assertions)
  cases/meta.l2.ts             platform/version metadata (one file per platform)
  manifest.l2.ts               registry <-> snapshot tree consistency
  helpers/                     loopback server, request builder, normalisation, mode gate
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
   `l2-snapshots-<platform>` (one `meta/<platform>.json` plus the three case files). A job fails if
   anything other than a new file appears — authoring cannot rewrite.
3. Download the artifacts, unzip each one into `/tmp/l2/<artifact-name>`, and merge with `rsync -a`.
   An artifact's root is the deepest directory its uploaded paths share, which here is
   `packages/insomnia/test/libcurl-l2/__snapshots__/` — so the artifact contains `meta/<platform>.json`
   and `cases/<platform>/…`, without the repository prefix:
   ```bash
   rsync -a /tmp/l2/l2-snapshots-linux-x64/ \
            packages/insomnia/test/libcurl-l2/__snapshots__/
   ```
   (`rsync`, not `cp -R`: the latter nests the directory on macOS.)
4. Sanity-check: exactly 4 files per platform, `jq -r .platform`/`.abi`/`.curl` as expected, no CRLF
   (`grep -c $'\r'` must be 0), and `git status` showing additions only.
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
- **`manifest` complains** — the registry and the snapshot tree disagree (orphan, missing case, or
  case files without a `meta` flag). Fix the tree, do not edit the registry to match a mistake.

## Upgrade day (Electron)

`meta/<platform>.json` records the exact `electron` and `node` versions in addition to the libcurl
and addon versions. An Electron upgrade changes those fields on every platform even when libcurl is
unchanged, so the gate fails with three meta diffs. Re-record them:

1. `git rm packages/insomnia/test/libcurl-l2/__snapshots__/meta/<platform>.json` for the affected
   platforms, then commit and push the deletions. The author workflow checks out the remote branch and
   only writes missing files, so the deletions must be on the remote branch before dispatching.
2. Run the author workflow with all three platforms (`platforms=linux-x64,win32-x64,darwin-arm64`)
   and `--ref <branch>` as described in "Recording a new platform".
3. Merge the artifacts as described in "Recording a new platform" (`git add` the restored files; they are
   staged as deletions until added) and commit the updated meta files.

No case snapshots change unless libcurl itself changed.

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
- **No TLS, proxy, multipart, or cookie coverage** yet (B3/B4). `helpers/normalize.ts` grows a rule
  only together with a selftest.
- **Loopback only.** Anything that needs a real remote endpoint belongs in the `@libcurl` e2e jobs.
- **Normalisation is lossy by design**: ports, volatile headers, absolute paths and negotiated curl
  versions are masked. `normalize.selftest.l2.ts` pins each mask and its inverse.
