---
title: Local database field-level encryption
status: active
owners: [yaoweiprc]
paths:
  - packages/insomnia-data/src/models/utils/encrypted-field.ts
  - packages/insomnia-data/src/models/encrypted-field-paths.ts
  - packages/insomnia-data/node-src/database/field-encryption/value.ts
  - packages/insomnia-data/node-src/database/field-encryption/hooks.ts
  - packages/insomnia-data/node-src/database/field-encryption/key-format.ts
  - packages/insomnia/src/main/local-encryption-key.ts
  - packages/insomnia/src/main/ipc/field-encryption.ts
  - packages/insomnia/src/main/ipc/reserved-storage-keys.ts
  - packages/insomnia-inso/src/db/adapters/ne-db-adapter.ts
related: []
tickets: [INS-2368]
last_verified: 2026-12-01
---

## 1. TL;DR

Sensitive fields (auth secrets, tokens, certificate keys, cookie values, request snapshots) are encrypted with AES-256-GCM in NeDB's serialization hooks, so they are ciphertext in the `.db` files and plaintext in memory. The key is generated locally on first launch, protected with Electron's async `safeStorage`, and owned by the main process. inso can read the encrypted database when it is given the exported key. The rules that matter most: the read hook never throws (a throw deletes the document), the key is never regenerated while a key file exists (that orphans every encrypted value), and the key is on disk and verified before any data is encrypted with it.

## 2. Background and goals

The local `.db` files stored API credentials as plaintext JSON: auth passwords and tokens, OAuth tokens, certificate private keys, cloud credentials and cookie values. A penetration test flagged this as a security risk (INS-2368). Before this change, only environment variables of type `SECRET` were encrypted, by the Vault, which each caller invokes by hand.

The record was migrated from `packages/insomnia-data/docs/field-encryption-design.md`, which still holds the full original analysis (the per-model field audit and the option comparisons).

### Goals

- Encryption at rest for sensitive fields in the local database.
- Transparent: no prompt, no login, no backup step, and works in Scratch Pad mode. Business logic, queries, Git Sync, Cloud Sync and import/export keep working on plaintext.
- Existing plaintext databases are migrated automatically, and no failure loses data.
- inso can still read a local data directory.

### Non-goals

- Encrypting the whole database or whole documents; non-sensitive fields stay readable for debugging.
- Encrypting export files, Git Sync YAML or Cloud Sync payloads; they are produced from plaintext in memory.
- Moving the encrypted database between machines. The key is device-bound; the export exists for inso on the same machine.
- Replacing the Vault, which keeps encrypting `SECRET` environment variables with its own key.

## 3. Concepts

| Term                  | Meaning                                                                                                                                                                                                                    |
| --------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| datastore             | One NeDB `Datastore`, persisted as one `insomnia.{Type}.db` file; one per model type. Not an Insomnia Collection.                                                                                                          |
| encrypted field path  | A path inside a document of one type whose value is encrypted, e.g. `authentication.password`, `cookies[].value` (`[]` means every array element). Derived from the model schemas.                                         |
| ciphertext            | A value on an encrypted field path that is well-formed: `enc:insomnia:v1:` followed by valid base64 of at least 28 bytes. A string with the prefix anywhere else, or malformed, is ordinary plaintext.                     |
| local encryption key  | The AES-256 key, generated per installation on first launch. Stored as the `fieldEncryptionKey` entry of `ElectronStorage`, wrapped by `safeStorage`. Unrelated to the Vault key and to the account's E2EE keys.           |
| failure report        | The list of `{ type, _id, path }` whose ciphertext could not be decrypted while loading. Owned by one database instance, reconciled against the loaded documents, and shown to the user.                                   |
| degraded mode         | A session in which the key could not be loaded or created. The database opens without hooks: ciphertext loads and saves verbatim but does not work, and new values are written as plaintext until the next healthy launch. |
| key reset (set aside) | The only way a key file is replaced: the user confirms in degraded mode, the main process renames the file to `fieldEncryptionKey.bak-{time}` and restarts, and the next launch creates a new key.                         |

## 4. Current design

### Components

- **Encrypted field definitions**: sensitive fields are marked with `encrypted()` on the model's Zod schema; the path table for every type is derived from the schemas once, on first use. Five models that are not on Zod yet list their paths by hand in `encryptedFields`, merged into the same table. Lives in `insomnia-data` (runs wherever models load: main, renderer, inso).
- **Value cipher**: encrypts and decrypts one string value with AES-256-GCM via synchronous `node:crypto`, and owns the value format and the "is it ciphertext" check. Node side of `insomnia-data`.
- **Serialization hooks**: `afterSerialization` / `beforeDeserialization` that encrypt and decrypt the values on a document's encrypted paths, record decryption failures in the failure report, and are attached only to datastores whose type has encrypted paths. Node side of `insomnia-data`; used by the main process and inso.
- **Database integration**: `init()` of the NeDB database takes the key per instance, attaches the hooks (persistent instances only), waits for every datastore to load, rejects with the failed datastores, and reconciles the failure report. It exposes `refreshFieldDecryptionFailures` / `resetFieldDecryptionFailures` to its wrapper. Main process. The datastores themselves belong to the persistence layer of the `data` domain.
- **Local key provider**: creates, protects, verifies and loads the key with async `safeStorage`, storing it through the durable and strict methods of `ElectronStorage`; falls back to degraded mode instead of plaintext; sets the key file aside on a confirmed reset. A guard keeps the renderer-facing storage IPC away from the key file. Main process.
- **Field encryption controller**: the main-process side of the user-facing flows, reached by the renderer as the `fieldEncryption` IPC handler: status (failures, degraded mode), reset failed fields, reset key (with a native confirmation), dismiss, and key export. The renderer side is `FieldEncryptionIssueModal` and the Local Encryption Key panel in Preferences.
- **inso NeDB adapter** (consumer): when given a key, parses it, warns when it was exported on another host, and loads the data directory with the same hooks; reports undecryptable values as an error and encrypted values without a key as a warning. inso CLI.

### Constraints

| Constraint                                                                                                                                                                                                                                 | Consequence of violating it                                                                                                                                                          |
| ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| Must encrypt only in the serialization hooks; documents in memory stay plaintext                                                                                                                                                           | Queries on encrypted fields fail, and sync, export and Git Sync would read ciphertext                                                                                                |
| Must not throw from `beforeDeserialization`: an unparseable line or a failed field is returned unchanged, a failed field is reported                                                                                                       | NeDB counts the line as corrupt and skips it silently (`corruptAlertThreshold: 0.9`), and the rewrite at the end of the load deletes the document for good                           |
| Must not fall back to plaintext when encrypting a field fails; `afterSerialization` throws                                                                                                                                                 | A bug in the path walk would leave secrets on disk while every test passes, and the security finding would silently reopen                                                           |
| Must write a value that already starts with `enc:insomnia:v1:` unchanged                                                                                                                                                                   | Values that failed to decrypt are encrypted a second time and stay unreadable even with the right key                                                                                |
| Must treat a value as ciphertext only on an encrypted path of its type and only when well-formed                                                                                                                                           | User data that contains the prefix (a body, a header) is reported as a decryption failure, and the reset clears it                                                                   |
| Must persist the new key durably and verify it (read back, decrypt, compare) before any datastore is opened with hooks                                                                                                                     | A crash between encrypting the `.db` files and saving the key makes the data unreadable                                                                                              |
| Must create a key only when the key file does not exist. Must not delete or overwrite a key file that cannot be read; the only exception is the reset the user confirms in degraded mode, which renames it                                 | Every encrypted value on disk is orphaned                                                                                                                                            |
| Must read and write the key file only with `ElectronStorage.getItemStrict` and `setItemDurable`, never `getItem` / `setItem`                                                                                                               | `getItem` turns a corrupt file into "no key" and a new key is generated; `setItem` writes late, without fsync, and swallows errors                                                   |
| Must not store the key in plaintext when `safeStorage` fails; run in degraded mode instead                                                                                                                                                 | The key sits next to the data it protects, which defeats the encryption. The existing sync `secret-storage.ts` helper does fall back to plaintext and must not be reused for the key |
| Must load the key only after `app.whenReady()`                                                                                                                                                                                             | `isAsyncEncryptionAvailable()` resolves false before ready, and every launch runs in degraded mode                                                                                   |
| Must keep the reserved key name, and every name that reaches the same file (case, trailing dots, alternate data streams, the `.bak` copies, hard links), blocked in the renderer-facing `electronStorage` and `secretStorage` IPC handlers | A compromised renderer can delete the key file (orphaning the data at the next launch) or plant a key of its choice                                                                  |
| Must ask for the key reset confirmation in the main process, and accept a reset only in degraded mode with a key file present                                                                                                              | A compromised renderer, or a stray click, could throw away a working key                                                                                                             |
| Must pass the key per database instance through `init()` options, never through module-level state                                                                                                                                         | In-memory scratch instances (Git Sync canonical files, the Node request sender, tests) would pick up a key they must not use                                                         |
| Must apply `encrypted()` last, to the finished string schema: `encrypted(z.string().min(1)).optional()`, not `encrypted(z.string()).min(1)`                                                                                                | String refinements copy the schema node without the mark, and the field silently stays plaintext. The snapshot of the path table is the only signal                                  |
| Must encrypt as a whole string any field that embeds secrets in an encoded form, such as `RequestVersion.compressedRequest`                                                                                                                | The secrets encrypted on the Request are readable in another datastore                                                                                                               |
| Must make `init()` wait for every datastore load and reject naming the failed ones; startup reports it in a native error box and exits                                                                                                     | A failed load never answers its queued queries: the app hangs without a window, or later in the UI                                                                                   |

### Cross-module contracts

| Contract                                                                                                                                                                                                                                     | Kind                           | Consumers                                                                                  |
| -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------ | ------------------------------------------------------------------------------------------ |
| Encrypted value: `enc:insomnia:v1:` + base64(IV 12 bytes ‖ tag 16 bytes ‖ ciphertext). The version segment lets readers keep decoding old formats                                                                                            | Persisted format (`.db` files) | App, inso, backups in `{dataPath}/backups/`, older Insomnia versions (read it as a string) |
| Encrypted field path table (`getEncryptedFieldPathsByType`, `getEncryptedFieldPathsForType`); adding an `encrypted()` mark or a field to a shared schema such as the authentication schema changes it                                        | Model metadata                 | Serialization hooks in the app and in inso, the failure reconciliation, inso's key warning |
| Key file `{dataPath}/localStorage/fieldEncryptionKey`: `{ "version": 1, "ciphertext": "<base64>" }`, the ciphertext being the `safeStorage`-wrapped JWK. Unknown version or shape is an unusable key file (degraded mode, never overwritten) | Persisted format               | Local key provider only                                                                    |
| Exported key: the JWK `{"kty":"oct","k":…,"x-insomnia-host":…}` or the base64 of that JSON text; both produced by `exportFieldEncryptionKey` and accepted by `parseFieldEncryptionKey`                                                       | Export format                  | Preferences copy / export, inso, users' CI configuration                                   |
| `fieldEncryption` IPC handler: `getStatus`, `resetFailedFields`, `resetKey`, `dismiss`, `isKeyAvailable`, `getKey`. The dispatcher exposes every method of the handler class to the renderer, so the class holds API methods only            | IPC (main ↔ renderer)         | `FieldEncryptionIssueModal`, Local Encryption Key panel                                    |
| `init({ fieldEncryptionKey })` and the `refreshFieldDecryptionFailures` / `resetFieldDecryptionFailures` internals of `createNedbDatabase`                                                                                                   | Database API                   | `database.main.ts`                                                                         |
| inso `--encryption-key` option and `INSOMNIA_ENCRYPTION_KEY` environment variable. The option wins, it is not read from `.insorc`, and `--printOptions` masks it. Only the NeDB source uses it                                               | CLI flag                       | CI pipelines and scripts that run inso on a local data directory                           |

### Code entry points

| Component                   | Entry point                                                                                                                                                                                                      |
| --------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Encrypted field definitions | `packages/insomnia-data/src/models/utils/encrypted-field.ts` `encrypted`, `getEncryptedFieldPaths`; `packages/insomnia-data/src/models/encrypted-field-paths.ts` `getEncryptedFieldPathsByType`                  |
| Value cipher                | `packages/insomnia-data/node-src/database/field-encryption/value.ts` `encryptValue`, `decryptValue`                                                                                                              |
| Serialization hooks         | `packages/insomnia-data/node-src/database/field-encryption/hooks.ts` `createFieldEncryptionHooks`, `getHooksForType`                                                                                             |
| Database integration        | `packages/insomnia-data/node-src/database/database-nedb.ts` `init`; `packages/insomnia/src/main/database.main.ts`                                                                                                |
| Local key provider          | `packages/insomnia/src/main/local-encryption-key.ts` `createLocalEncryptionKeyProvider`, `getLocalEncryptionKey`; `packages/insomnia/src/main/ipc/reserved-storage-keys.ts` `assertStorageKeyAllowedForRenderer` |
| Field encryption controller | `packages/insomnia/src/main/ipc/field-encryption.ts` `createFieldEncryptionController`, `FieldEncryptionIpcHandler`                                                                                              |
| inso NeDB adapter           | `packages/insomnia-inso/src/db/adapters/ne-db-adapter.ts`; key format in `packages/insomnia-data/node-src/database/field-encryption/key-format.ts` `parseFieldEncryptionKey`                                     |

## 5. Diagrams

### Component relationships

```mermaid
flowchart LR
  subgraph Main["Main process"]
    keyp[Local key provider]
    dbi[Database integration]
    hooks[Serialization hooks]
    cipher[Value cipher]
    ctrl[Field encryption controller]
  end
  subgraph Renderer
    ui["Issue modal and<br/>Preferences key panel"]
  end
  subgraph Inso["inso CLI"]
    adapter[inso NeDB adapter]
  end
  defs[Encrypted field definitions]
  os[(OS credential store<br/>via safeStorage)]
  store[(NeDB datastores<br/>.db files)]

  keyp -->|wrap and unwrap key| os
  keyp -->|key| dbi
  dbi -->|attach per datastore| hooks
  hooks --> cipher
  hooks -->|paths per type| defs
  hooks -->|serialize and deserialize lines| store
  dbi -->|failure report| ctrl
  keyp -->|key, set aside| ctrl
  ui -->|fieldEncryption IPC| ctrl
  adapter -->|exported key| hooks
```

### Data flow

Startup of the app. The first launch with encryption is the migration: the load reads plaintext and the rewrite encrypts it.

```mermaid
sequenceDiagram
  participant E as entry.main (after app ready)
  participant K as Local key provider
  participant S as safeStorage
  participant D as Database integration
  participant N as NeDB datastores
  participant C as Controller
  E->>D: initDatabase(mainDatabase)
  D->>K: get key
  alt key file exists
    K->>S: decryptStringAsync (retry if temporarily unavailable)
    S-->>K: key (re-wrap if shouldReEncrypt)
  else no key file
    K->>S: encryptStringAsync(new key)
    K->>K: setItemDurable, read back, decrypt, compare
  end
  K-->>D: key, or none (degraded mode)
  D->>N: load every datastore (hooks only on types with encrypted paths)
  N->>N: read lines through beforeDeserialization
  N->>N: rewrite file through afterSerialization
  N-->>D: all loads settled
  alt a load failed
    D-->>E: AggregateError, native error box, quit
  else loaded
    D->>D: reconcile failure report
    D->>C: provide controller (key or none, failure report)
  end
```

### State machine

The local key across launches.

```mermaid
stateDiagram-v2
  [*] --> NoKeyFile
  NoKeyFile --> Healthy: created, saved and verified
  NoKeyFile --> NoKeyFile: protection or verification failed (session without encryption, retry next launch)
  Healthy --> Healthy: next launch (re-wrap on shouldReEncrypt)
  Healthy --> Degraded: key file cannot be decrypted or parsed
  Degraded --> Healthy: a later launch can decrypt it
  Degraded --> NoKeyFile: user confirms reset (file renamed to .bak, restart)
```

## 6. Decisions

### D-001: Encrypt sensitive fields in NeDB's serialization hooks

- **Status:** Accepted (2026-11-17)
- **Context:** Secrets must be encrypted on disk without touching business logic, and NeDB answers every query from the documents it holds in memory.
- **Options:**
  - (a) NeDB `afterSerialization` / `beforeDeserialization` hooks, per field: memory stays plaintext, only `init()` changes.
  - (b) Encrypt in every database method (`insert`, `update`, `find`, ...): ciphertext in memory breaks queries on those fields, and every method and helper (`duplicate`, `batchModifyDocs`) must be changed.
  - (c) Replace NeDB with an encrypted engine (SQLCipher-style): rewrites the storage layer.
  - (d) Rely on OS filesystem encryption: no code, but the user has to set it up and it is not portable.
  - (e) Encrypt the whole serialized line in the hooks: as simple as (a), but the `.db` files become opaque and cannot be debugged.
  - (f) Each module encrypts its own fields, like the Vault: scattered, easy to miss a field, not transparent.
- **Decision:** (a). Transparent, query-compatible, and the smallest change.
- **Consequences:** Everything above the hooks sees plaintext. The hooks become a place where a throw deletes data (see Constraints), and non-sensitive fields stay readable on disk by design.

### D-002: Use a locally generated key protected by safeStorage

- **Status:** Accepted (2026-11-17)
- **Context:** The key must need no user interaction, work without login (Scratch Pad), stay stable, and be usable by inso.
- **Options:**
  - (a) Electron `safeStorage` as the cipher itself: zero interaction, but not available in inso (Node) and bound to the machine.
  - (b) The Vault key: stable and user-controlled, but needs a manual generate-and-save step, and losing it loses the data.
  - (c) The account's symmetric key: zero interaction and recoverable by logging in again, but it changes on a passphrase reset or an E2EE toggle (orphaning the local data) and requires login.
  - (d) A local AES-256 key generated on first launch and wrapped by `safeStorage`: zero interaction, works without login, never changes; machine-bound and not recoverable from a server.
- **Decision:** (d). Always available and stable; inso gets it through an explicit export.
- **Consequences:** Losing the OS credential store (reinstall) loses the key; the data must stay on the machine it was encrypted on. An OS-side key rotation only re-wraps the key file and never touches `.db` ciphertext.

### D-003: Synchronous node:crypto in the main process, not WebCrypto

- **Status:** Accepted (2026-11-17)
- **Context:** The hooks run for every line of every load, and NeDB awaits the hook one document at a time during the startup rewrite.
- **Options:**
  - (a) WebCrypto (`crypto.subtle`): async only, so its per-call overhead is paid per document; measured about 6× slower over 20k values.
  - (b) `node:crypto` `createCipheriv` / `createDecipheriv` with a `KeyObject` created once.
- **Decision:** (b), for startup time.
- **Consequences:** The cipher is Node-only and lives in the Node side of `insomnia-data`; the renderer never encrypts or decrypts.

### D-004: Async safeStorage for the key, with degraded mode instead of plaintext

- **Status:** Accepted (2026-11-17)
- **Context:** The sync and async `safeStorage` APIs are different code paths. On Linux with the `basic_text` backend, sync encryption reported unavailable while async succeeded. The existing sync helper stores the value in plaintext when sync encryption is unavailable.
- **Options:**
  - (a) Sync `safeStorage` through the existing helper, with its plaintext fallback.
  - (b) Async `encryptStringAsync` / `decryptStringAsync`, retry with bounded backoff only on "temporarily unavailable", and degraded mode when it still fails.
- **Decision:** (b). The key must never be stored in plaintext, and the async API is available in more environments.
- **Consequences:** Key loading must wait for `app.whenReady()`. A session can run without encryption; the user is told, and the next healthy launch encrypts what was written meanwhile.

### D-005: A compact, versioned, prefixed string as the encrypted value format

- **Status:** Accepted (2026-11-17)
- **Context:** Ciphertext replaces a string value inside a JSON line and must be told apart from plaintext during migration and in mixed states.
- **Options:**
  - (a) A JSON envelope such as base64 of `{iv, t, ad, d}`: self-describing, but each value more than doubles in size.
  - (b) `enc:insomnia:v1:` + base64(IV ‖ tag ‖ ciphertext).
- **Decision:** (b). Compact; the version allows a later format; the `insomnia` segment makes an accidental match by user data unlikely (a bare `enc:` is a plausible user string); base64 never needs JSON escaping, so a line can be scanned for ciphertext without parsing.
- **Consequences:** Readers dispatch on the version and must keep decoding `v1`. Lines without the prefix are not parsed on read, which keeps plaintext datastores and the first launch cheap.

### D-006: Mark encrypted fields on the model schemas and derive the paths

- **Status:** Accepted (2026-11-17)
- **Context:** The set of encrypted fields must not drift from the models as fields are added or renamed.
- **Options:**
  - (a) A separately maintained list of paths per type.
  - (b) Zod `.meta()` / the global registry on the field: next to the field, but the metadata leaks into the published `insomnia.schema` JSON generated with `z.toJSONSchema()`.
  - (c) A dedicated Zod registry (`encrypted()`), with paths derived by walking the schema.
- **Decision:** (c). The mark sits next to the field and nothing leaks into the published schema.
- **Consequences:** The walk reads Zod internals; it is an exhaustive switch over Zod's node kinds, so a Zod upgrade that adds one fails type-check. Union variants are merged by field name, not by discriminator, so a name that is secret in one variant is encrypted in all (API Key auth's `key`, a header name, is encrypted because Hawk's `key` is secret). A snapshot test of the derived table makes every change visible in review.

### D-007: The write hook fails closed

- **Status:** Accepted (2026-11-17)
- **Context:** With the key in memory and `node:crypto`, encryption does not fail in normal operation; a failure means a bug in our code.
- **Options:**
  - (a) Fall back to writing the field in plaintext.
  - (b) Throw, naming the type and path but never the value.
- **Decision:** (b). With (a), a bug would be invisible: data round-trips, tests pass, and the secrets stay on disk.
- **Consequences:** If it ever happens on a user's machine, the insert or update rejects (the change is lost on restart), or during startup that datastore fails to load and its file stays untouched. This is not degraded mode, which is an explicit state the user is told about.

### D-008: Migration is the first load with hooks

- **Status:** Accepted (2026-11-17)
- **Context:** Existing databases hold plaintext; the migration must be invisible and survive being killed at any point.
- **Options:**
  - (a) A separate migration step with its own state and a pre-migration backup.
  - (b) Rely on NeDB rewriting every datastore at the end of each load: the first load with hooks reads plaintext and writes ciphertext.
- **Decision:** (b). NeDB replaces each file atomically, a mixed state of encrypted and plaintext datastores reads correctly, and the next launch finishes the job, so no state or resume logic is needed. Users who update through the updater already get a backup of all `.db` files per version.
- **Consequences:** Every launch pays an encrypt pass for the rewrite. The same mechanism encrypts values written during a degraded session or by an older version.

### D-009: inso warns, instead of failing, on encrypted data without a key

- **Status:** Accepted (2026-11-18)
- **Context:** `run collection` and `run test` load every type, including `RequestVersion`, which holds ciphertext in almost every data directory that has history.
- **Options:**
  - (a) Fail when encrypted values are found and no key is given.
  - (b) Warn once with the count per type and how to pass the key, and carry on; a request that needs a value fails on its own.
- **Decision:** (b). (a) would stop inso on almost every data directory used without a key, including runs that never touch a secret. A key that cannot decrypt the data is still an error.
- **Consequences:** A missing key shows up as a warning followed by failing requests rather than as an immediate error.

## 7. Limitations and out of scope

- **The encrypted fields are fixed by the model schemas**: users cannot choose which fields are encrypted.
- **Key protection on Linux `basic_text` is weak**: the async API works there, but no OS keyring stands behind it. The app does not detect or warn about this backend.
- **Downgrading to a version without encryption**: the older version reads ciphertext as literal strings, so encrypted fields (and features that decode them, such as restoring a request from `RequestVersion`) do not work there. It writes them back verbatim, so they stay recoverable; values re-entered there are plaintext until the next upgrade.
- **Backups written before encryption stay plaintext** in `{dataPath}/backups/`; they are not rewritten. Restoring one works and is encrypted on the next load.
- **Legacy `GitRepository.credentials` is not encrypted**: the field is deprecated and a startup migration moves it to `GitCredentials` and clears it.
- **Confidential environment variables are not encrypted**: confidential is a display-masking policy. `SECRET` variables are encrypted by the Vault.
- **Only non-empty strings are encrypted**: `''` would reveal its emptiness anyway, `null` carries no secret, and non-string values on an encrypted path (older or imported data, since NeDB does not enforce the schema) stay plaintext rather than fail the write.
- **Lone UTF-16 surrogates** in a secret are not preserved: values are encrypted as UTF-8 and decrypt with U+FFFD in their place.
- **The write hook skips values by prefix only**: a crafted plaintext value on an encrypted path that starts with `enc:insomnia:v1:` is written unencrypted.
- **Models not on Zod yet** (ClientCertificate, CloudCredential, OAuth2Token, GitCredentials, RequestVersion) list their encrypted paths by hand in `encryptedFields`; a test checks that the first segment of each path is a field of the model.
- **The key passes through the renderer during copy and export**, and a compromised renderer could call `getKey`. It already has full database access through IPC, so this adds only offline decryption of a copy of the `.db` files.
- **inso rewrites the data directory in place**: with the right key this is what the app does on its next start; with a key that does not belong to the data, remaining plaintext values are encrypted with a foreign key and become unreadable in that installation. The host name in the exported key only produces a warning, and it does not catch a wrong key from the same machine.
- **Read-stream errors** (for example a directory in place of a datafile) are not handled by NeDB and the load never settles; this is independent of encryption and `init()` cannot report it.
- **The renderer's other file access** (outside the storage IPC handlers) was not audited for writes to the key file.

## 8. Changelog

| Date       | Change                                                                                                                                                     | Decision    |
| ---------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------- |
| 2026-11-18 | The key can leave the app: exported from the main process as JWK or base64 with the host name, and inso becomes a second consumer of the key and the hooks | D-009       |
| 2026-11-17 | Initial design: field-level encryption in NeDB serialization hooks with a local key protected by async safeStorage; startup reports failed datastore loads | D-001–D-008 |
