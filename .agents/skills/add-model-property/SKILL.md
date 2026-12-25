---
name: add-model-property
description: 'Add a new property to an existing Insomnia data model (request, workspace, environment, ...) without making untouched documents show up as changed (or impossible to discard) in Git Sync or Cloud Sync. Use when adding a field to a model in insomnia-data, or when Git Sync or Cloud Sync shows changes on items the user never edited after a model change.'
---

# Add a Property to an Existing Model

## The rule

> **When the property is unset, it must stay absent from the stored document, on every read, and in every export.**

Two sync systems compare a document with what it looked like before your property existed. An untouched document must come out unchanged, or it shows as modified with no user edit.

### Git Sync (files)

A round trip: **file → import → DB → export → file**
(`packages/insomnia/src/sync/git/repo-file-watcher.ts`: `importFile` → `upsertDocs`, and the DB→FS flush calling `getInsomniaV5DataExport`).

A file stays clean only if `export(import(file)) === file`. A file written before your property existed does not contain it, so anything that fills in a value (a default on import, `init()`, a zod `.default()`) makes the export differ from the committed file. Discarding does not help: the discard restores the old content, the watcher re-imports it, and the re-export adds the value again. `isUndiscardableChange` in `sync/git/canonical-file.ts` detects exactly this, and `getInsomniaFileFormatIssue` reports such files as `non-canonical`.

### Cloud Sync (Insomnia VCS)

No export step: the working copy is the **documents read from the database**.

- `ui/sync-utils.ts` collects the sync candidates (requests, environments, workspace, ...) with `services.*` / `database.find` reads.
- `insomnia-vcs/src/util.ts` `getStagable` runs `hashDocument` on each one and compares it with the hash stored in the last snapshot. `hashDocument` is a deterministic stringify of the whole document, minus the keys in `insomnia-data/src/models/utils/ignore-keys.ts` (`modified`, plus `parentId` for workspaces and lint rulesets).
- A different hash means the item is listed as modified.

Every DB read goes through `initModel` (`insomnia-data/node-src/database/database-nedb.ts`: `find`, `findOne`, `insert`, `update`), which merges `model.init()` into the document. So a key added to `init()` appears on **every existing document of that model** the next time it is read. Its hash no longer matches the snapshot, so every item of that model in every synced workspace shows as modified. Restoring the snapshot version writes it back through the same `initModel`, so the key comes back and the item stays modified.

Cloud Sync cannot be fixed on the export side: whether the stored document gains a key is decided entirely by `init()`, `optionalKeys`, and what your code writes.

Apply defaults where the value is **read**, never where it is **stored**.

## Checklist

### 1. Model (`packages/insomnia-data/src/models/<model>.ts`)

- Do **not** add the field to `init()`: `initModel` would backfill it into every existing document on the next read (see the rule above).
- Add the key to the model's `optionalKeys` array. This is required: `initModel` deletes every key that is in neither `init()` nor `optionalKeys`, so without it the value is dropped each time the document is read or saved.
- Add the field to the zod schema as `.optional()` with **no** `.default()`. DB documents are not parsed with this schema, so a `.default()` does not change DB reads. It does leak into file import wherever the file schema spreads the model's shape (see step 2).
- Export the default as a constant next to the model so read sites can share it.

### 2. Import (`packages/insomnia/src/common/insomnia-v5.ts`, `import-v5-parser.ts`)

- In the matching `get*` function, pass the value through untouched: `field: data.field`.
  Do **not** write `data.field || DEFAULT`, `?? DEFAULT`, or any other fallback.
- Make sure the field is in the v5 file schema in `import-v5-parser.ts`. Import (`safeParse`) and export (`InsomniaFileSchema.parse`) both strip unknown keys, so a field missing there is silently dropped on every Git Sync write. Most file schemas spread the model's shape (e.g. `...rest` from `request.baseRequestSchema.shape` or `environment`'s shape), which picks the field up, along with any `.default()` it carries. Where a schema lists its fields explicitly (e.g. the workspace-level `headers`/`scripts`/`authentication`), add it yourself.
- Other fields in these functions use `|| ''` and `|| {}` because empty values are normalized away on export. That does not carry over to a field whose default is a meaningful value.

### 3. Export (`getInsomniaV5DataExport` in `insomnia-v5.ts`)

- Pass the value through: `field: resource.field`. `removeEmptyFields` drops `undefined`, so an unset field writes nothing. No `...(x ? { x } : {})` guard is needed.
- `removeEmptyFields` keeps `""`, `false` and `0`. If the DB can hold one of those for an unset field, it is written. Only a real `undefined` is dropped.

### 4. Read sites

- Resolve the default where the value is used. Prefer one shared helper over repeating `|| DEFAULT` at each site, and use it in the UI, the network layer, and any IPC or route that builds options from the model.
- Reading must never write. Do not store the effective value to the DB when a component mounts, a request opens, or a connection starts (compare `mapSocketIOBody`, which omits payload docs created merely by opening a request).

### 5. Other consumers of the model

Search for the model's other import/export paths and keep them consistent:

- `packages/insomnia/src/routes/...workspace.move.tsx` (move and duplicate go through import/export)
- `packages/insomnia-inso/src/db/adapters/insomnia-adapter.ts`
- model-specific converters (search `common/` for the model's name)
- `common/import.ts`, `ui/components/settings/export.tsx`, `plugins/context/data.ts`
- Cloud Sync: `ui/sync-utils.ts` (candidates), `insomnia-vcs/src/util.ts` (`hashDocument`). Only touch these if the property must be excluded from the hash (like `modified`) because it is local-only state. Such keys go in `models/utils/ignore-keys.ts`.

## Precedent: Environment `kvPairData` / `environmentType` / `confidentialKeys`

Added after the model existed, and they follow every step above:

- **Model** (`models/environment.ts`): in `optionalKeys`, not in `init()`.
- **Read site** (`ui/components/workspace-environments-editor.tsx`): a missing `environmentType` is treated as JSON when read, never stored.
- **Export / import** (`getConfidentialKeys` / `getKvPairFieldsFromConfidentialKeys` in `insomnia-v5.ts`): nothing is written when nothing is confidential, and nothing is added on import when the file has no `confidentialKeys`.
- **Tests**: `__tests__/insomnia-v5.test.ts` and `sync/git/__tests__/canonical-file.test.ts` (#10632).

## Decision: what does an explicit default look like on disk?

Two consistent designs exist. Pick one on purpose.

- **A. Pass-through (preferred):** unset stays absent, and an explicit value equal to the default is written and round-trips.
- **B. Strip default on export:** unset stays absent, but an explicit default is dropped on export, so a hand-written file with the explicit default is `non-canonical` once.

A has no non-canonical case. Choose B only if "unset" and "explicitly the default" should be the same thing on disk. With B, strip on **export only** and keep import a pass-through. Stripping on import as well is fine, but defaulting on import is never fine.

## Tests

`common/__tests__/import-export-roundtrip.test.ts` already guards this for every fixture in `common/__fixtures__/insomnia-v5-roundtrip/`, in the "Git Sync leaves files the user never touched unchanged" block:

- It replays each Insomnia fixture with `getCanonicalInsomniaFileContent` (same ids, same scratch-DB import then export that Git Sync does).
- It fails if the result has any key the source file lacked (`findAddedPaths`). The failure message names the path, e.g. `collection[].newField`.
- It fails if the replayed file is not itself stable under another replay (`getInsomniaFileFormatIssue`).

The old "reaches a stable fixed point" test compares two of our own exports, so a default added on import appears in both and the test still passes. It cannot detect this bug.

When you add a property:

- Keep at least one fixture that predates the property, and that does not contain it, for the model you changed (e.g. `dev_environment.yaml` for environments, `operations.yaml` for requests and folders). If none exists, add one. The "no added property" test is only as strong as the fixtures that lack the new field.
- Add a fixture or inline case with a non-default value and assert it survives import then export.
- Assert whichever explicit-default behavior you chose in the decision above.
- Cloud Sync: assert that `await initModel(type, docWithoutTheKey)` (`insomnia-data/node-src/database/init-model`, tests sit next to it) has no such key. `hashDocument` hashes the document's keys and values, so no added key means no hash change. The roundtrip fixtures only exercise Git Sync and do not cover this.
- Unit-test the effective-value helper for `undefined`, an invalid value, and each valid value.
- Optionally add a case to `sync/git/__tests__/canonical-file.test.ts` for the model, asserting `canonicalizeInsomniaFileContent(content) === content`.

Run:

```bash
npm test -w packages/insomnia -- import-export-roundtrip canonical-file
npm run type-check
npm run lint
```

## Quick diagnosis

Items show as modified, or their change cannot be discarded, after you add a property:

- **Git Sync:** one file shows as modified.
  1. Does an old file (without the field) import to a doc that has the field set? Look for `||`, `??`, `.default()` and `init()`.
  1. Does the export write a value for an unset field? Check the guard and what `removeEmptyFields` keeps.
  1. Replay it: `getCanonicalInsomniaFileContent(oldFile)` in `sync/git/canonical-file.ts` returns the exact content Git Sync will write. Diff it against `oldFile`.
- **Cloud Sync:** every item of one model shows as modified at once.
  1. Is the key in `init()`? Remove it and put it in `optionalKeys`.
  1. Does any code write the default into the document (on mount, on connect, on first open)? Reading must not write.
  1. Compare `hashDocument` of the document with and without the key to see which key changed the hash.
