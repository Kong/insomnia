# Design Records

Design records are the long-term design context of Insomnia, for engineers and for agents. Each record describes one capability: why it exists, how its components fit together, which rules must keep holding, and which alternatives were rejected. They contain what is expensive or impossible to recover by reading the code, and nothing else.

Start here before planning or changing a module: find the domain on the map, open the related record, and read its TL;DR, Constraints and Decisions.

- [Subsystem map](#subsystem-map)
- [Index](#index)
- [How to read a design record](#how-to-read-a-design-record)
- [Organization](#organization)
- [What a record holds](#what-a-record-holds)
- [When to write a record](#when-to-write-a-record)
- [Workflow](#workflow)
- [Checks](#checks)

## Subsystem map

Each node is a domain. Groups are layers, not processes: entry points, features, execution engines and the foundation they share. Arrows show the main dependencies or calls, not every import; `ui --> Features` means the UI depends on every feature domain. Most domains span several processes, so the table lists where each one runs, and the process model itself belongs to `platform`.

```mermaid
flowchart TB
  subgraph Entry["Entry points"]
    ui[ui]
    cli[cli / inso]
  end
  subgraph Features
    network[network]
    testing[testing]
    spec[spec]
    mock[mock]
    sync[sync]
    konnect[konnect]
    ai[ai]
  end
  subgraph Engines["Execution engines"]
    templating[templating]
    scripting[scripting]
    plugins[plugins]
  end
  subgraph Foundation
    data[(data)]
    import-export[import-export]
    account[account]
  end

  ui --> Features
  cli --> network
  cli --> testing
  cli --> spec
  cli --> import-export
  testing --> network
  network --> templating
  network --> scripting
  network --> plugins
  templating --> plugins
  spec --> import-export
  sync --> import-export
  sync --> account
  sync --> ai
  mock --> ai
  mock --> account
  konnect --> data
  import-export --> data
  network --> data
  templating --> data
```

Paths are relative to `packages/insomnia/src/` unless they name a package.

| Domain          | Covers                                                                                                                                                                                         | Runs in                                                                | Code                                                                             |
| --------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------- | -------------------------------------------------------------------------------- |
| `ui`            | Renderer-wide UI architecture: routing, loaders and actions, tabs, shared state                                                                                                                | Renderer                                                               | `routes/`, `ui/`                                                                 |
| `cli`           | The inso CLI: commands, data sources (NeDB, Git repository, export file), reporters                                                                                                            | Node                                                                   | `insomnia-inso`                                                                  |
| `network`       | The request pipeline (load data, pre-request script, render, plugin hooks, send, after-response script, store) and every protocol: HTTP, gRPC, WebSocket, Socket.IO, MCP client; auth, cookies | Pipeline in the renderer (Node in inso), transports in main            | `network/`, `main/network/`, `main/mcp/`                                         |
| `testing`       | Collection runner, iteration data, unit test suites                                                                                                                                            | Renderer, Node                                                         | `common/iteration-data.ts`, `insomnia-testing`                                   |
| `spec`          | API design documents, Spectral linting, generating a collection from a spec                                                                                                                    | Renderer, utility process, Node                                        | `main/lint-process.mjs`, `main/bundle-spectral-ruleset.ts`                       |
| `mock`          | Mock servers and routes. Routes are stored locally and pushed over HTTP to a remote mockbin (Insomnia Cloud or a self-hosted URL); there is no local mock server                               | Renderer, remote mockbin                                               | `insomnia-api/src/mock.ts`                                                       |
| `sync`          | Git Sync and Cloud Sync                                                                                                                                                                        | Main                                                                   | `sync/`, `main/git-service.ts`, `main/cloud-sync/`, `insomnia-vcs`               |
| `konnect`       | Konnect integration: control planes synced into collections, the debugger, decK                                                                                                                | Renderer                                                               | `konnect/`                                                                       |
| `ai`            | LLM configuration and the `insomnia-llm` plugin; generated mock routes, commit messages and MCP sampling responses                                                                             | Main, utility processes                                                | `main/llm-config-service.ts`, `main/*-process.mjs`                               |
| `templating`    | Liquid rendering, the render context, built-in tags, masking confidential values                                                                                                               | Renderer Web Worker, reading data through a protocol served by main    | `templating/`, `common/templating/`, `ui/worker/`                                |
| `scripting`     | Pre-request and after-response scripts, their sandbox and security policy, the `insomnia` / `pm` script API                                                                                    | Hidden window (an experimental QuickJS worker behind a setting), Node  | `scripting/`, `insomnia-scripting-environment`                                   |
| `plugins`       | Plugin loading, the plugin window, request and response hooks, actions, the QuickJS sandbox and permissions for template tags, themes                                                          | Plugin window, renderer Web Worker                                     | `plugins/`, `main/plugin-window.ts`, `templating/sandbox/`                       |
| `data`          | Models, NeDB persistence, migrations, field-level encryption, Vault encryption                                                                                                                 | Main, other processes through IPC proxies; inso opens its own database | `insomnia-data`, `main/database.main.ts`                                         |
| `import-export` | Importers (Postman, OpenAPI, HAR, curl, WSDL, Insomnia v1 to v4), the Insomnia v5 YAML format and its schema migrations                                                                        | Main, renderer, Node                                                   | `main/importers/`, `common/insomnia-v5.ts`, `common/insomnia-schema-migrations/` |
| `account`       | Login and session, organizations and permissions, the Insomnia Cloud API client                                                                                                                | Renderer, main                                                         | `common/account/`, `main/authorize-user-*.ts`, `insomnia-api`                    |
| `platform`      | Not a map node. The process model (main, renderer, templating worker, hidden window, plugin window, utility processes), IPC conventions, `runtimes/`, startup, window security, updates        | All                                                                    | `entry.*.ts`, `main/ipc/`, `runtimes/`                                           |

Where a component belongs when several domains touch it:

- **Vault encryption** belongs to `data`: it protects stored data. `account` only supplies the key.
- **The v5 YAML format** belongs to `import-export`. It is also the Git Sync file format and an inso input, so `sync` and `cli` depend on it and do not describe it.
- **The MCP client** belongs to `network`: it is one more request protocol.
- **`runtimes/`** belongs to `platform`. Its renderer and Node adapters are why the network and templating code runs both in the app and in inso.
- **`scripting` calls back into `network`** (`insomnia.sendRequest`). The arrow is left out to keep the map readable.

A node can exist before its subdirectory: `docs/design/{domain}/` is created with the first record of that domain. A new domain needs a node on the map, and CI checks that every subdirectory has one.

## Index

<!-- The block below is generated from the frontmatter of every record by `npm run docs:design:index`. Do not edit it by hand. -->
<!-- index:start -->

- `data`
  - [Local database field encryption](data/field-encryption.md) (`active`, verified 2026-12-04)
- `sync`
  - [Git repository file sync](sync/git-repo-file-sync.md) (`active`, verified 2026-12-04)

<!-- index:end -->

## How to read a design record

### Status

| Status       | Meaning                                         | How to use it                                                            |
| ------------ | ----------------------------------------------- | ------------------------------------------------------------------------ |
| `proposed`   | Design reviewed, not implemented yet            | Intent, not current state. The blueprint for the implementation          |
| `active`     | Implemented; the living sections match the code | Current state                                                            |
| `deprecated` | The module was removed or replaced              | History only, not current state                                          |
| `rejected`   | The design was turned down or abandoned         | Keeps the reasons it was not done, so the discussion does not start over |

When an `active` record and the code disagree, the code wins. Fix the record in the same pull request.

### Two layers

A record is split by how stable its content is:

- **Append-only layer**: Background and goals, Decisions (D-001, D-002, ...) and Changelog. Entries are added, never rewritten or deleted. An overturned decision is marked `Superseded by D-xxx`. This layer cannot go out of date.
- **Living layer**: TL;DR, Concepts, Current design, Diagrams, Limitations. It is updated in place and must match the code.

Why not plain ADRs or archived plans:

|                          | ADR                               | Archived plan                       | Design record                             |
| ------------------------ | --------------------------------- | ----------------------------------- | ----------------------------------------- |
| Granularity              | One decision per file, immutable  | One per development task            | One per capability, maintained over time  |
| Shows the current design | No, several ADRs must be combined | No, only the moment it was written  | Yes, the living layer is updated in place |
| Shows why                | Yes                               | Partly                              | Yes, Decisions are append-only            |
| Risk of going stale      | Low                               | High, full of implementation detail | Medium, kept low by checks and audits     |

## Organization

### Layout

```text
docs/design/
  README.md              this file: map, conventions, index
  _template.md           the only template
  data/field-encryption.md
  sync/git-sync.md
  ...
```

- All records live in this directory, not in the packages, so there is one entry point and cross-package designs have an obvious home.
- Subdirectories are functional domains (see the [map](#subsystem-map)), not code directories: `main/` and `routes/` are technical layers, not domains.
- Records are written in English. Keep headings short and avoid punctuation in them, so anchor links stay simple.
- Files starting with `_` are not records.

### Level of detail

A record describes **components and how they interact** (the Component level of the C4 model). A component has its own responsibility and is called by other parts; it is not a function or a class.

| Level                    | Where it goes                                   | Example                                                                                 |
| ------------------------ | ----------------------------------------------- | --------------------------------------------------------------------------------------- |
| Domain                   | A subdirectory, a node on the map               | `data/`                                                                                 |
| Capability               | One record                                      | `data/field-encryption.md`                                                              |
| Component                | Sections and diagram nodes inside a record      | The importers, the v5 YAML serializer, and their interaction with the database and inso |
| Feature, function, class | Not in a record (code comments, PR description) | The import warnings dialog, a "copy as curl" button                                     |

### Component ownership

A component is described in detail (responsibility, constraints, entry points) in exactly one record. Other records draw it as an external node, describe only their interaction with it, and list the owning record in `related`. When a component grows big enough to deserve its own record is described in the template's Components section.

## What a record holds

**A record holds only what cannot be learned from the code, or only at a high cost.** Imagine an agent that did not take part in the work and reads only the code. If it can answer these two questions correctly at a reasonable cost, the knowledge does not belong in a record:

- Why is it done this way?
- What must not be done?

Every sentence, table row and diagram label must pass two tests:

1. **Refactor test**: a behavior-preserving refactor, including a UI change, would not make it wrong.
1. **Code test**: it spans components, processes or packages, or comes from outside the code (security, compatibility with old data, platform limits, product decisions). Knowledge that lives inside one file or one component is learned faster from the code, so it goes in a code comment there, even when it is true and important.

**Stay at the level of the design.** A record shows the design thinking; the implementation is read from the code. Name things by their role ("the importer", "the sync IPC channel", "the settings file"), not by their code identifiers. Function, method, variable, type and field names, data structures, enum values and file-naming patterns do not appear in a record, except:

- In **Code entry points**, which point to the files where a reader starts.
- When the name is itself a contract with something outside the code, so that renaming it breaks users or stored data: a CLI flag, an environment variable, a marker written into users' files. Even then, describe the structure and its compatibility rule, not its fields.
- The technologies a Decision chooses between (a storage engine, a sandbox runtime, a cipher).

Names of domain entities that users and engineers share, such as Request, RequestVersion or Workspace, and the domain names of the [map](#subsystem-map), such as data or sync, are not code identifiers: write them as plain words, without backticks.

Put knowledge at the lowest level that fits:

| Knowledge                                                                                                     | Where it goes                    |
| ------------------------------------------------------------------------------------------------------------- | -------------------------------- |
| What this change did                                                                                          | PR description, commit message   |
| A "why" or a rule that affects one function, file or component (a workaround, an edge case, a library choice) | A code comment, next to the code |
| A feature inside a component                                                                                  | The code and the PR description  |
| A "why" or constraint across components, modules or processes                                                 | A design record                  |

- **Write**: why, constraints, rejected options and why they were rejected, cross-module contracts, entry files.
- **Do not write**: feature lists, UI entry points, code identifiers outside the exceptions above, field lists and data structures, line numbers, step-by-step implementation, code snippets, function internals, TODO lists, test plans.

To write a record, copy [`_template.md`](_template.md): it is the only template, and the comment in each section says how to write that section, with examples.

## When to write a record

What triggers a record is the change itself, not whether it was planned in plan mode or made by an agent. A new feature is not a reason to write a record by itself.

### Architectural significance

A change has architectural significance only if it changes at least one of:

1. The boundary or responsibility of a module
1. The data flow between modules
1. A cross-module contract: IPC, persisted format, export format, public CLI or API
1. A constraint other modules must follow
1. An existing Decision

If none of these change, the record is not touched. A change that has architectural significance updates the living sections it makes wrong, and adds a Decision only when there was a real trade-off that shapes the architecture.

**The changelog test is narrower**: a row records a change to the shape of the design, that is criterion 1, 2, 3 or 5. In practice: would the component diagram, a contract or a Decision change? A new constraint (criterion 4 alone), a feature completed or a bug fixed within the existing shape updates the living sections without a row; `git blame` on the constraint's row shows when it was added. Many changes evolve the shape within an existing Decision (the inso CLI becoming a second reader of an existing export format) and get a row without a Decision. **Reference maintenance** (a boundary file or entry file was renamed, a wording fix) updates the reference only, without a row.

### Deciding

1. **Does the change have architectural significance?** If not, no record. This is the result for most changes.
1. If it does:
   - It falls within an existing record: update that record.
   - No record covers it, and it matches two or more of the signals below: create a record.
   - No record covers it, and it matches at most one signal: do not create one yet. Explain it in the PR description; a record can be created when more changes accumulate in the same area.
   - It overturns a core Decision, or changes a component's responsibility or boundary: major revision.

Signals for a new record (the more, the stronger):

1. **Rejected alternatives**: there was a real trade-off and the reasons are not obvious. Code shows what was chosen, not why the rest was not.
1. **Hidden constraints**: they come from outside the code (security, compatibility with old data, export or Git Sync files, platform limits, performance limits, product decisions), and breaking them does not fail type checks or tests.
1. **Crossing boundaries**: the flow spans two or more processes or packages (main and renderer IPC, Web Worker, inso CLI, insomnia-data) and understanding it means reading many files.
1. **Persistence or external contracts**: data models, migrations, file formats, cloud APIs. Mistakes are hard to roll back.

Examples:

| Change                                                                                        | Result                      | Why                                                                                                       |
| --------------------------------------------------------------------------------------------- | --------------------------- | --------------------------------------------------------------------------------------------------------- |
| Add a copy button to the response pane                                                        | None                        | UI entry point, no module boundary or contract changes                                                    |
| Show import warnings in a dialog                                                              | None                        | Completes an existing feature                                                                             |
| The same, but it introduces "an import writes nothing until the whole file has parsed"        | Update: one constraint      | A rule every caller of the importer relies on, and breaking it would not fail a test                      |
| Fix a bug in how the YAML serializer handles empty arrays, rules unchanged                    | None                        | Component internals. If the fix is subtle, a code comment next to it                                      |
| Replace the YAML library inside the serializer, output unchanged                              | None                        | A choice inside one component: its reason goes in a code comment, not in a Decision                       |
| A new model type that follows the existing `models.<type>` CRUD pattern                       | None                        | Follows an existing pattern. The CI coverage reminder fires; it can be ignored                            |
| The inso CLI starts reading a format the app already exports                                  | Update: diagrams, changelog | A new consumer of an existing contract. No new trade-off, no D-xxx                                        |
| Rename a file listed in a record's `paths`                                                    | Update: reference only      | Reference maintenance: fix `paths` and entry points, no changelog row                                     |
| Field-level encryption of the local database                                                  | New                         | Security, persisted format, spans insomnia-data, main and inso, several rejected alternatives             |
| Replace NeDB with another storage engine                                                      | Major revision              | Overturns a core Decision: add a D-xxx and mark the old one `Superseded by D-xxx`                         |
| A new capability that spans two processes but has one obvious design and no hidden constraint | None for now                | Only one signal. Explain the design in the PR description; create the record when more changes accumulate |

**When in doubt, choose no record or a code comment.** A missing record can be added later; an unnecessary one costs maintenance forever. Disputed cases are added to the table above to calibrate it.

## Workflow

### Who decides, who acts

Agents make the call, and how much they may do on their own depends on the risk. Relying on people to remember misses changes; full automation produces low-quality records.

| Step                                                   | Who                                   | Notes                                                                                                                    |
| ------------------------------------------------------ | ------------------------------------- | ------------------------------------------------------------------------------------------------------------------------ |
| Decide                                                 | **Agent**                             | Applies [Deciding](#deciding) and gives the result with a reason: no record, update X, or new record or major revision Y |
| Update an existing record (living layer and changelog) | **Agent**                             | Part of "done", like updating tests. No need to ask; people review it in the PR diff                                     |
| New record, major revision, new or overturned Decision | **Agent proposes, a person confirms** | A new record has a maintenance cost, and the "why" of a Decision must come from people; agents must not make it up       |
| Manual runs                                            | **People**                            | `/design-doc {mode}` at any time: backfill existing modules, fill gaps, audit                                            |

If the developer does not respond to a proposal (for example, ends the session), the agent does not create the record. CI reminders and code review catch what was missed, including changes to hand-written code: the developer runs `/design-doc update` and the agent writes it.

### Three checkpoints

All three happen in the conversation between the developer and the agent, not on GitHub.

1. **When a plan is finalized** (the main checkpoint with plan mode). The plan ends with a "Design Record" section stating the result and the proposal. Approving the plan confirms it. A new record or major revision goes **design first**: the record is drafted as `proposed` and reviewed by the team in a **design PR** that contains only the record. It is merged into `develop` once approved, or merged as `rejected` if it is turned down, so the reasons stay. When the implementation is done, the record is reconciled with the final code and becomes `active` in the implementation PR.
1. **During implementation, when a trade-off comes up that the plan did not foresee** (a deviation from the plan, two viable approaches). The agent stops and asks, listing the options with their pros and cons, and the developer chooses. That exchange is the material for a Decision, written up without asking again.
1. **When the implementation is done, before the PR** (the main checkpoint without plan mode). The agent states the result. It updates an existing record in the same PR; for a new record, major revision or new Decision, it shows an outline first (what each section will hold, what it leaves out, where it needs the developer's "why") and writes once the developer confirms. Agreeing that a record is needed is not agreeing to its content.

### Overview

```mermaid
flowchart TB
  P[Plan or develop<br/>read docs/design/README.md and related records first] --> Q{Result}
  Q -->|No record| N[Develop as usual, add code comments where needed]
  Q -->|New record or major revision| D1["/design-doc draft<br/>status: proposed"]
  D1 --> D2[Design PR: record only<br/>team review]
  D2 -->|Approved| D3[Merge into develop]
  D2 -->|Abandoned| DR[Merge with status: rejected]
  D3 --> I1[Implement]
  I1 --> I2["/design-doc finalize<br/>reconcile, set active"]
  Q -->|Update an existing record| I3[Implement]
  I3 --> I4["/design-doc update"]
  I2 --> PR[Implementation PR: code and record]
  I4 --> PR
  PR --> CI{CI: Design Docs workflow}
  CI -->|Static checks fail| X[Blocked]
  CI -->|Code under paths changed, record did not| C[Bot comment, not blocking]
  CI --> M[Review and merge]
  M -.monthly.-> A["/design-doc audit"] -.fix PR.-> M
```

Agents follow `.claude/skills/design-doc/SKILL.md`, which `AGENTS.md` points to. In Claude Code, run it with `/design-doc draft`, `finalize`, `update` or `audit`; other agents read the file directly.

## Checks

The Design Docs workflow runs on every pull request. Run the same checks locally:

```bash
npm run docs:design:check                           # static checks
npm run docs:design:check -- --base origin/develop  # static checks and reminders for your branch
npm run docs:design:index                           # regenerate the index above
```

**Static checks** fail the PR:

- Frontmatter has the required fields and valid values, and no unknown fields.
- The sections are exactly the template's, in order. Open questions only while the record is `proposed`.
- `paths` lists files, not whole directories. In an `active` record, every entry matches at least one file, and every repository path in inline code exists.
- No line-number links (`#L123`).
- No HTML comments left over from the template.
- Every domain subdirectory has a node on the subsystem map (`platform` needs a link).
- The index is up to date.

**Reminders** are posted as a single PR comment and never fail the PR:

- **Records to review**: the PR changes a file listed in an `active` record's `paths`, but not the record.
- **New contract files without a record**: the PR adds a file under `packages/insomnia/src/main/ipc/` or `packages/insomnia-data/src/models/` that no record covers.

A reminder is a prompt to check, not a demand: if the change has no [architectural significance](#architectural-significance), nothing needs to be done. The comment is updated on every push and removed once no reminder applies. Reminders on PRs from forks are written to the job summary only, because those PRs cannot comment.
