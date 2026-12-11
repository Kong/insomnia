---
title: Git repository file sync
status: active
owners: [gatzjames, pavkout, CurryYangxx, yaoweiprc]
paths:
  - packages/insomnia/src/sync/git/repo-file-watcher.ts
  - packages/insomnia/src/sync/git/sync-queue.ts
  - packages/insomnia/src/sync/git/canonical-file.ts
related: []
tickets: [INS-2436, INS-2708, INS-2794, INS-2888, INS-3700, INS-3830]
last_verified: 2026-12-04
---

## 1. TL;DR

Keeps the files in a Git project's repository folder and the local database in sync, in both directions, so the folder is a real Git working tree that any Git tool or editor can use. It runs in the main process, one watcher per repository. All sync work of a repository goes through one serial queue, and the Git operations flush to disk before they read the working tree and import from disk after they change it. A missing file or folder is never read as "delete the data" unless the data is known to have come from that file.

## 2. Background and goals

Before this capability, a cloned repository lived in an app-internal layout: Git internals under a non-standard folder name, and the Insomnia YAML files only in the database, never on disk. No native Git command, editor or source-control view could work with it, although it was conceptually a Git repository. The project-scoped Git path was rebuilt so that the files are real and the database follows them ([#9789](https://github.com/Kong/insomnia/pull/9789), with the sync queue from [#9790](https://github.com/Kong/insomnia/pull/9790)).

2026-07-08: a Git project's folder can be anywhere on disk, chosen by the user ([#10155](https://github.com/Kong/insomnia/pull/10155), INS-2708). Insomnia owns the managed folder and may delete it; the user owns theirs and Insomnia never does. A user folder that is deleted, moved or on an unmounted drive is treated as unavailable: the collections are kept and sync resumes when it comes back.

2026-10-14: files that are not in the exact form Insomnia writes (edited by hand, or written by another version) come back as a change after every discard. A predictor of what the watcher writes for a file was added so the Git diff can warn about such changes ([#10585](https://github.com/Kong/insomnia/pull/10585), INS-3830), and later so per-entity stage and discard write files in that form ([#10619](https://github.com/Kong/insomnia/pull/10619)).

### Goals

- Native Git compatibility: the repository folder is a first-class Git repository that any Git client can operate on without knowing Insomnia internals.
- Two-way sync: changes made in Insomnia appear as file changes on disk, and changes made on disk (native pull, merge, rebase, editor edits) appear in the database and the UI.
- Correctness under concurrency: no duplicate writes, import loops or corrupted data when Insomnia and native Git act on the folder at nearly the same time.

### Non-goals

- Workspace-scoped (legacy) Git repositories: they keep their app-internal layout for backward compatibility and are not watched.

## 3. Concepts

| Term                   | Meaning                                                                                                                                                                              |
| ---------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| Workspace file         | The YAML file in the repository folder that holds one workspace in the Insomnia v5 format.                                                                                           |
| Import / flush         | Import: file to database (inbound). Flush: database to file (outbound). Both are done by the watcher, not by the Git operations.                                                     |
| Echo                   | The file-change event the watcher receives for a file it has just written itself. It must be recognized and skipped.                                                                 |
| Local-only workspace   | A workspace of a Git project that has never been synced to or from a file, for example one created before a repository was connected. Its missing file does not mean it was deleted. |
| File problem           | A file the watcher cannot import (Git conflict markers, not parsable) or cannot write (refused or failed write). Reported to the renderer; not the same as a Git merge conflict.     |
| Canonical form         | The exact content the watcher writes for a workspace after importing a given file. A file that differs from its canonical form is rewritten on the next flush.                       |
| Repository unavailable | The repository folder itself is missing. Distinct from "all files deleted".                                                                                                          |

## 4. Current design

### Components

| Component                | Responsibility                                                                                                                              | Runs in |
| ------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------- | ------- |
| Watcher registry         | The single entry point the Git operations use: starts and stops one watcher per repository and forwards their requests to it                | Main    |
| Repo file watcher        | Keeps one repository folder and the database in sync in both directions, including the project's lint ruleset, and tracks the file problems | Main    |
| Sync queue               | Runs every import and flush of one watcher one at a time, in order, and lets callers wait until all queued work is done                     | Main    |
| Canonical file predictor | Computes the content the watcher would write for a given file, by replaying the watcher's import and export on a scratch database           | Main    |

| External                                             | Interaction                                                                                                                   |
| ---------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------- |
| Git operations (sync domain, future record)          | Start and stop watchers, flush before reading the working tree, import all after changing it, ask for a file's canonical form |
| Insomnia v5 import and export (import-export domain) | Define the file format the watcher reads and writes                                                                           |
| Database (data domain)                               | Stores the workspaces and their file metadata; its change feed triggers flushes                                               |
| Renderer UI (consumer)                               | Reloads its data and shows file problems from the watcher's events                                                            |
| Native Git tools and editors (consumer)              | Change the files directly; the watcher imports their changes                                                                  |

### Constraints

| Constraint                                                                                                                                                                      | Consequence of violating it                                                                                                                                                                                               |
| ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Must run every import and flush of a repository through its one serial queue, including work requested by the Git operations                                                    | An import and a flush race: a flush overwrites external edits that were not imported yet, or the database and the files end in different states                                                                           |
| Must flush, and wait for the queue, before a Git operation reads or commits the working tree, and must import all files after one changes it (checkout, merge, pull, discard)   | Git status, diff and commit miss changes made in Insomnia; after a Git operation the database is stale, and the next flush writes the old data back over the new files, resurrecting a discarded change                   |
| Must not treat a missing repository folder as deleted files, and must not recreate it                                                                                           | A deleted, moved or unmounted folder wipes the project's collections from the database, or comes back as an empty folder without any user action                                                                          |
| Must not remove a workspace whose file is missing unless it was synced with a file before, or the user explicitly discarded its never-committed file                            | Connecting a repository to a project with local data deletes that data without a way to recover it (INS-2794); a discarded new workspace comes back on the next flush                                                     |
| Must write repository files only through the shared containment-checked write: never outside the repository folder, never into the Git directory, never through a symlink       | A crafted repository (a symlinked or poisoned file path) makes Insomnia overwrite files outside the repository, such as a shell startup file, which leads to code execution (INS-3700), or write into Git's own directory |
| Must not write private documents (such as private environments) to repository files, nor delete them when importing a file that does not contain them                           | Private data is committed and pushed to the remote, or is lost on every import                                                                                                                                            |
| Must make the canonical file predictor replay the watcher's own import and export against a separate database instance, never reimplement them and never touch the app database | Its predictions drift from what the watcher writes, or replaying a file overwrites or notifies on the user's real data                                                                                                    |

### Cross-module contracts

| Contract                                                        | Consumers                                                             | Compatibility rule                                                                                                                                        |
| --------------------------------------------------------------- | --------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Repository folder layout (files in users' repositories)         | Users' Git tools and editors, teammates' Insomnia, the Git operations | Any Insomnia v5 file outside Git's own directory is a workspace, `.spectral.yaml` at the root is the project lint ruleset, and other files are left alone |
| Workspace file location and last sync time (workspace metadata) | Renderer UI, importer, repository migration, the Git operations       | The location is relative to the repository root; a workspace without a sync time was never synced, so its missing file does not mean it was deleted       |
| Watcher control (main-process API)                              | The Git operations                                                    | A flush returns only after all queued work is done, so a Git operation that waits for it sees every change made in Insomnia                               |
| Data-synced event (IPC, main to renderer)                       | Renderer UI                                                           | Sent after every database change the watcher makes from files                                                                                             |
| File-problems event (IPC, main to renderer)                     | Renderer UI                                                           | Carries the complete current set of a repository's file problems, never a difference                                                                      |

### Code entry points

| Component                | Entry point                                                                                          |
| ------------------------ | ---------------------------------------------------------------------------------------------------- |
| Watcher registry         | `packages/insomnia/src/sync/git/repo-file-watcher.ts`, `packages/insomnia/src/main/git-service.ts`   |
| Repo file watcher        | `packages/insomnia/src/sync/git/repo-file-watcher.ts`, `packages/insomnia/src/main/safe-fs-write.ts` |
| Sync queue               | `packages/insomnia/src/sync/git/sync-queue.ts`                                                       |
| Canonical file predictor | `packages/insomnia/src/sync/git/canonical-file.ts`                                                   |

## 5. Diagrams

### Component relationships

```mermaid
flowchart LR
  subgraph Main
    gitops[["Git operations<br/>(future record)"]]
    registry[Watcher registry]
    watcher[Repo file watcher]
    queue[Sync queue]
    canon[Canonical file predictor]
  end
  subgraph Renderer
    ui[Renderer UI]
  end
  v5[["Insomnia v5 import / export<br/>(import-export)"]]
  db[(Database<br/>data)]
  scratch[(Scratch in-memory database)]
  folder[/Repository folder/]
  tools["Native Git, editors"]

  gitops -->|start, stop, flush, import all| registry
  registry --> watcher
  watcher -->|every import and flush| queue
  watcher -->|watch, read, write| folder
  watcher -->|change feed, read, write| db
  watcher --> v5
  watcher -->|data-synced, file-problems events| ui
  gitops -->|status, commit, checkout| folder
  gitops -->|canonical form of a file| canon
  canon --> v5
  canon --> scratch
  tools --> folder
```

### Data flow

Start-up of a watcher:

```mermaid
sequenceDiagram
  participant G as Git operations
  participant W as Repo file watcher
  participant D as Database
  participant F as Repository folder
  G->>W: start for repository
  W->>D: read known workspace files
  W->>F: read every YAML file
  W->>D: import files, remove workspaces whose synced file is gone
  W->>F: write local-only workspaces whose file is missing
  W->>W: start watching folder and database changes
```

A Git operation that changes the working tree, for example a pull:

```mermaid
sequenceDiagram
  participant G as Git operations
  participant Q as Sync queue
  participant W as Repo file watcher
  participant D as Database
  participant F as Repository folder
  participant R as Renderer UI
  G->>W: flush
  W->>Q: queue pending imports, then flush
  Q-->>G: all queued work done
  G->>F: pull and check out
  G->>W: import all files
  W->>Q: queue imports and deletions
  W->>D: write imported data
  W-->>R: data-synced, file-problems events
  F-->>W: change events for files already imported (skipped)
```

## 6. Decisions

### D-001: Real files on disk, kept in sync by a watcher

- **Status:** Accepted (2026-04-24)
- **Context:** The working tree of a Git project existed only as a view over the database, so the repository could not be used with native Git tools, editors or source-control views, and Git Sync was coupled to the app's data storage.
- **Options:**
  - (a) Keep serving the working tree from the database through the virtual file system client (the existing design): the repository stays invisible to standard Git tooling.
  - (b) Write the workspaces as real files in a standard repository layout, and sync files and database in both directions: native Git compatibility, but files and database must be kept consistent while both Insomnia and native Git change them.
- **Decision:** (b). The repository must be a first-class Git repository any Git client can operate on, and moving all project-scoped Git operations onto the files decouples Git from the app's data storage.
- **Consequences:** The Git operations work on the files only and depend on the watcher to flush before and import after them. Echoes, races and file deletions must be handled explicitly (see D-002 and the constraints). The workspace-scoped path is left on the old layout.

### D-002: One serial queue instead of a direction lock

- **Status:** Accepted (2026-04-24)
- **Context:** Imports and flushes are triggered by file events, database changes and Git operations at any time. Running them concurrently produces races between the two directions.
- **Options:**
  - (a) A direction lock that keeps imports and flushes from running at the same time: the alternative named when the queue was introduced; the sources give no further comparison.
  - (b) One FIFO queue per repository for all sync work in both directions, with tasks never running concurrently.
- **Decision:** (b). It removes every race between the two directions, and throughput is not a concern because sync events are infrequent.
- **Consequences:** Sync work of a repository is strictly sequential; a slow import delays the next flush. The Git operations get consistency by waiting for the queue to drain rather than by holding a lock.

## 7. Limitations and out of scope

- **Files not in canonical form cannot be discarded**: a hand-edited file, or one written by another Insomnia version, is rewritten after every import, so it shows a change that comes back after each discard until it is committed once. Users are warned instead of offered a one-click commit, because a commit is shared team history and would sweep in other staged work (INS-3830).
- **The undiscardable-change warning can miss cases**: the detection prefers missing a case to flagging a file wrongly (INS-3783).

## 8. Changelog

| Date       | Change                                                                                                                                                   | Decision     |
| ---------- | -------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------ |
| 2026-10-14 | The canonical file predictor is added; the Git operations use it to warn about changes a discard cannot undo (#10585, INS-3830)                          | —            |
| 2026-07-08 | Repository folders can be anywhere on disk; the user owns the folder, and a missing folder means unavailable, never all files deleted (#10155, INS-2708) | —            |
| 2026-04-24 | Initial design: real files in a standard layout, two-way sync through one serial queue per repository (#9789)                                            | D-001, D-002 |
