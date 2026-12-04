# Design Records

Design records are the long-term design context of Insomnia, for engineers and for agents. Each record describes one capability: why it exists, how its components fit together, which rules must keep holding, and which alternatives were rejected. They contain what is expensive or impossible to recover by reading the code, and nothing else.

Start here before planning or changing a module: find the domain on the map, open the related record, and read its TL;DR, Constraints and Decisions.

- [Subsystem map](#subsystem-map)
- [Index](#index)
- [How to read a design record](#how-to-read-a-design-record)
- [Organization](#organization)
- [Format](#format)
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
  - [Local database field-level encryption](data/field-encryption.md) (`active`, verified 2026-12-01)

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

| Level                    | Where it goes                                   | Example                                                                                   |
| ------------------------ | ----------------------------------------------- | ----------------------------------------------------------------------------------------- |
| Domain                   | A subdirectory, a node on the map               | `data/`                                                                                   |
| Capability               | One record                                      | `data/field-encryption.md`                                                                |
| Component                | Sections and diagram nodes inside a record      | Serialization hooks, key provider, and their interaction with the NeDB datastore and inso |
| Feature, function, class | Not in a record (code comments, PR description) | The decryption error dialog, the "export key" button in Preferences                       |

### Component ownership and splitting

- **One owner per component.** A component is described in detail (responsibility, constraints, entry points) in exactly one record. Other records draw it as an external node, describe only their interaction with it, and list the owning record in `related`.
- **Consider splitting when it grows.** More than 5 to 7 components, or a component that collects Decisions of its own, is a signal to consider moving that component into its own record and referencing it. It is a guideline, not a rule: judge whether the record still reads as one cohesive topic and whether readers would look the component up on its own, and give the reason when proposing a split.

## Format

Copy [`_template.md`](_template.md). It explains every section in HTML comments.

### Frontmatter

| Field           | Purpose                                                                                                |
| --------------- | ------------------------------------------------------------------------------------------------------ |
| `title`         | Capability name. The record body has no H1 heading                                                     |
| `status`        | `proposed`, `active`, `deprecated` or `rejected`                                                       |
| `owners`        | GitHub handles of the people who confirm Decisions                                                     |
| `paths`         | Boundary files of the components (IPC definitions, schemas, public entry points). Used to detect drift |
| `related`       | Other records, relative to `docs/design/`                                                              |
| `tickets`       | Jira tickets                                                                                           |
| `last_verified` | Last date the living layer was checked against the code                                                |

`paths` lists boundary files only, never a whole directory. A glob may only select files by name (`field-encryption*.ts`); `**` and a bare `*` or `*.ext` file name are rejected. Most changes inside a module have no architectural significance, and covering whole directories would turn drift warnings into noise. The cost is that an internal change with architectural impact is not flagged automatically; the agent rules and code review cover that case.

### Sections

1. **TL;DR**: 3 to 5 lines, enough to decide whether the record matters for the task.
1. **Background and goals**: the problem, goals, non-goals.
1. **Concepts**: terms that are ambiguous or easy to confuse.
1. **Current design**: components and responsibilities; **Constraints**; cross-module contracts; code entry points.
1. **Diagrams**: Mermaid only. A `flowchart` of the components is the default. Add a `sequenceDiagram` only for a multi-step flow across components (startup load, sync), and a `stateDiagram-v2` only for state that persists across sessions (key lifecycle, sync state).
1. **Decisions**: append-only, D-001, D-002, ...
1. **Limitations and out of scope**: what the design deliberately does not cover, and why. Open questions are allowed here only while the record is `proposed`.
1. **Changelog**: append-only, newest first.

**Constraints** are the most valuable part for agents and the hardest to infer from code: rules that must keep holding through any refactor and whose violation the type checker and tests do not reliably catch. Each starts with "Must" or "Must not" and names the consequence. For example: "Must buffer bulk writes with `bufferChangesIndefinitely()` and `flushChanges()`; otherwise every write triggers a UI revalidation and the app lags badly."

### Content rules

> If a behavior-preserving refactor would make a sentence wrong, the sentence does not belong in the record.

- Write: why, constraints, rejected options and why they were rejected, cross-module contracts, entry files and symbols.
- Do not write: feature lists, UI entry points, line numbers, step-by-step implementation, code snippets longer than about 10 lines, function internals, TODO lists, test plans.

### Decisions and changelog

|              | Decisions                                                      | Changelog                                                              |
| ------------ | -------------------------------------------------------------- | ---------------------------------------------------------------------- |
| Answers      | **Why** A and not B                                            | **When and how** the architecture changed                              |
| Written when | There were real alternatives and a trade-off                   | A change has [architectural significance](#architectural-significance) |
| Size         | A subsection: context, options, decision, consequences, status | One row                                                                |
| Frequency    | Rare, mostly when a capability is created or reworked          | Low, a few rows per module per year                                    |

The changelog is a history of the architecture, not of every pull request; `git log` on the `paths` already has that. A row has no PR column: it is added in the same PR as the change, so `git blame` on the row finds that PR.

- A change with architectural significance updates the living layer and adds a changelog row.
- **Reference maintenance** (a boundary file or entry symbol was renamed, a typo or wording fix) updates the reference only, without a changelog row.

A decision that is implemented usually produces a changelog row that links it. The reverse is not true: many changes evolve the architecture within an existing decision (for example, the inso CLI becoming a second consumer of an existing key strategy). They change a contract but involve no new trade-off, so they get a changelog row only.

## When to write a record

What triggers a record is the change itself, not whether it was planned in plan mode or made by an agent.

**A record holds only what cannot be learned from the code, or only at a high cost.** Imagine an agent that did not take part in the work and reads only the code. If it can answer these two questions correctly at a reasonable cost, no record is needed:

- Why is it done this way?
- What must not be done?

A new feature is not a reason to write a record by itself.

Put knowledge at the lowest level that fits:

| Knowledge                                                              | Where it goes                    |
| ---------------------------------------------------------------------- | -------------------------------- |
| What this change did                                                   | PR description, commit message   |
| A "why" that affects one function or file (a workaround, an edge case) | A code comment, next to the code |
| A feature inside a component                                           | The code and the PR description  |
| A "why" or constraint across components, modules or processes          | A design record                  |

### Architectural significance

A change has architectural significance only if it changes at least one of:

1. The boundary or responsibility of a module
1. The data flow between modules
1. A cross-module contract: IPC, persisted format, export format, public CLI or API
1. A constraint other modules must follow
1. An existing Decision

The same test decides whether a change goes into a record and whether it gets a changelog row. If none of these change, the record is not touched.

### Deciding

1. **Does the change have architectural significance?** If not, no record. This is the result for most changes.
1. If it does:
   - It falls within an existing record: update that record.
   - No record covers it, and it matches two or more of the signals below: create a record.
   - No record covers it, and it matches at most one signal: do not create one yet. Explain it in the PR description; a record can be created when more changes accumulate in the same area.

Signals for a new record (the more, the stronger):

1. **Rejected alternatives**: there was a real trade-off and the reasons are not obvious. Code shows what was chosen, not why the rest was not.
1. **Hidden constraints**: they come from outside the code (security, compatibility with old data, export or Git Sync files, platform limits, performance limits, product decisions), and breaking them does not fail type checks or tests.
1. **Crossing boundaries**: the flow spans two or more processes or packages (main and renderer IPC, Web Worker, inso CLI, insomnia-data) and understanding it means reading many files.
1. **Persistence or external contracts**: data models, migrations, file formats, cloud APIs. Mistakes are hard to roll back.

| Result                           | When                                                                                                                                                   | Example                                                                                                                                                                              |
| -------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| **No record** (most common)      | No architectural significance: completing a feature, a UI entry point, following an existing pattern, component internals                              | Reporting decryption failures; an "export key" button in Preferences; a copy button on the response pane                                                                             |
| Update an existing record        | Architectural significance, within an existing record                                                                                                  | inso CLI decrypts with `--encryption-key`: the CLI becomes a second consumer and "the key can move between app and CLI" becomes a contract. Update the diagrams, add a changelog row |
| **New record or major revision** | New: a new capability matching two or more signals. Major revision: a core Decision is overturned, or a component's responsibility or boundary changes | Field-level encryption of the local database: security, persisted format, spans data, main and inso, several rejected alternatives                                                   |

The same change can land in different results depending on its details. Reporting decryption failures is feature work, but if it introduces a global rule ("a decryption failure must not block startup"), that rule is added to Constraints.

**When in doubt, choose no record or a code comment.** Disputed cases are collected as examples to calibrate this guide.

## Workflow

### Who decides, who acts

Agents make the call, and how much they may do on their own depends on the risk. Relying on people to remember misses changes; full automation produces low-quality records.

| Step                                                   | Who                                   | Notes                                                                                                                    |
| ------------------------------------------------------ | ------------------------------------- | ------------------------------------------------------------------------------------------------------------------------ |
| Decide                                                 | **Agent**                             | Applies [Deciding](#deciding) and gives the result with a reason: no record, update X, or new record or major revision Y |
| Update an existing record (living layer and changelog) | **Agent**                             | Part of "done", like updating tests. No need to ask; people review it in the PR diff                                     |
| New record, major revision, new or overturned Decision | **Agent proposes, a person confirms** | A new record has a maintenance cost, and the "why" of a Decision must come from people; agents must not make it up       |
| Manual runs                                            | **People**                            | `/design-doc {mode}` at any time: backfill existing modules, fill gaps, audit                                            |

If the developer does not respond to a proposal (for example, ends the session), the agent does not create the record. CI reminders and code review catch what was missed.

### Three checkpoints

All three happen in the conversation between the developer and the agent, not on GitHub.

1. **When a plan is finalized** (the main checkpoint with plan mode)
   - The plan ends with a "Design Record" section stating the result and the proposal, for example "new record `sync/{name}.md`, design first" or "add D-004 to `data/field-encryption.md`: ...".
   - Approving the plan confirms it. There is no separate confirmation step.
   - A new record or major revision goes **design first**: after the plan is approved, the first step is the record, not the code.
     1. `/design-doc draft` turns the plan into a `proposed` record: background, concepts, target design, diagrams, decisions with the alternatives. No implementation details.
     1. A **design PR** with the record only is reviewed by the team on GitHub. It is cheap to review and not buried in a code diff.
     1. Once approved, it is merged into `develop`. `proposed` tells other agents that this is intent, not current state. If it is turned down, it is merged as `rejected`, so the reasons stay.
     1. When the implementation is done, `/design-doc finalize` checks the living layer against the final code. Each deviation from the design either corrects the record or gets a D-xxx explaining it. Open questions become Decisions or Limitations, the status becomes `active`, a changelog row is added, and all of it goes into the implementation PR.
1. **During implementation, when a trade-off comes up that the plan did not foresee**
   - For example, a deviation from the plan, or two viable approaches.
   - The agent stops and asks, listing the options with their pros and cons, and the developer chooses.
   - That exchange is the material for a Decision. The agent writes it up as D-xxx when finishing, without asking again.
1. **When the implementation is done, before the PR** (the main checkpoint without plan mode)
   - The agent states the result.
   - "Update an existing record": the agent runs `/design-doc update`, in the same PR as the code.
   - "New record, major revision or new Decision": the agent lists the points it intends to write and marks where it needs the developer's "why". It writes the record once the developer confirms or fills them in.

### Scenarios

| Scenario                             | Update an existing record                                                              | New record, major revision or new Decision                  |
| ------------------------------------ | -------------------------------------------------------------------------------------- | ----------------------------------------------------------- |
| Agent, with plan mode                | Agent updates it                                                                       | Checkpoint 1: proposed in the plan, confirmed with the plan |
| Agent, without plan mode             | Agent updates it                                                                       | Checkpoint 3: proposed at the end, confirmed in the reply   |
| Hand-written code, no agent involved | A CI comment flags it; the developer runs `/design-doc update` and the agent writes it | Same                                                        |

Only the last case needs a person to start it, and even then the agent writes the content and the person confirms.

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
- Every domain subdirectory has a node on the subsystem map (`platform` needs a link).
- The index is up to date.

**Reminders** are posted as a single PR comment and never fail the PR:

- **Records to review**: the PR changes a file listed in an `active` record's `paths`, but not the record.
- **New contract files without a record**: the PR adds a file under `packages/insomnia/src/main/ipc/` or `packages/insomnia-data/src/models/` that no record covers.

A reminder is a prompt to check, not a demand: if the change has no [architectural significance](#architectural-significance), nothing needs to be done. The comment is updated on every push and removed once no reminder applies. Reminders on PRs from forks are written to the job summary only, because those PRs cannot comment.
