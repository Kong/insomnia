---
# Copy this file to docs/design/{domain}/{capability}.md and fill it in. Each section's comment says how to write it.
# Delete every HTML comment when you are done: CI rejects a record that still contains one.
# Which knowledge belongs in a record at all is in docs/design/README.md, "What a record holds".
# For the level of detail, read the reference record first: docs/design/sync/git-repo-file-sync.md.
title: Short capability name # e.g. "Insomnia v5 YAML format"
status: proposed # proposed | active | deprecated | rejected (README "Status")
owners: [github-handle] # GitHub handles of the people who confirm Decisions for this capability
# paths: only files this capability owns. A shared file that another record owns, even one not written yet, stays out;
# name it in Code entry points if a reader needs it.
paths: # Boundary files only (IPC definitions, schemas, public entry points). Never a directory: `**`, `dir/*` and `dir/*.ts` are rejected; a name glob such as `dir/git-*.ts` is fine
  - packages/{package}/src/{boundary-file}.ts
related: [] # Other records, relative to docs/design/, e.g. [data/vault.md]
tickets: [] # e.g. [INS-1234]
last_verified: YYYY-MM-DD # Last date a person or agent checked the living sections against the code
---

<!--
Sections marked "Living" are kept equal to the code and updated in place. Sections marked "Append-only" are added to,
never rewritten. The title comes from the frontmatter, so the body has no H1 heading.
Name things by role, not by code identifier: function, type and field names, data structures and enum values appear
only in Code entry points (exceptions in README "Stay at the level of the design").
-->

## 1. TL;DR

<!--
Living. 3 to 5 lines. A reader must be able to tell from this section alone whether the record matters for the task.
- Say what the capability does, where it runs (process, package) and the one to three rules that matter most.
- Do not list components or features; the sections below do that.
-->

{What this capability is, where it runs, and the most important rules.}

## 2. Background and goals

<!--
Append-only. Why the capability exists: the problem, the trigger (ticket, incident, security finding), the state before.
- A few sentences. If an older design document holds the full analysis, link it instead of copying it.
- When the scope grows later, add a dated paragraph; do not rewrite this one.
- Non-goals: product scope the capability never aims at, although a reader might expect it to. Gaps inside what it
  does cover belong in Limitations.
-->

{The problem this capability solves and why it was needed.}

### Goals

- {Goal}

### Non-goals

- {Non-goal}

## 3. Concepts

<!--
Living. Only terms that are ambiguous, or easy to confuse with another term in the codebase. Skip terms every Insomnia
engineer knows. One or two sentences each: what the term means, not how it is implemented or which fields it has.
Example: "Workspace scope | 'collection' or 'design'. A Workspace with collection scope is the collection; there is
no separate Collection model."
-->

| Term   | Meaning   |
| ------ | --------- |
| {Term} | {Meaning} |

## 4. Current design

<!--
Living. The design as it is in the code today; for a proposed record, as it is intended to be.
-->

### Components

<!--
First table: the components of this capability, one row each. Second table: everything outside it that it talks to.
- A component has its own responsibility and is called by other parts. A function, a class or a feature is not one.
- Responsibility: one sentence on what the component is responsible for, not how it does it.
    Keep: "Mock route publisher | Pushes a mock server's routes to the remote mockbin | Renderer"
    Cut:  "...serializes the routes to JSON, sends them with fetch and retries twice on a 5xx..."
- External: components owned by another record (even one not written yet) and consumers such as the renderer UI or
  users' tools. Name each by process or module role, never by screen or dialog, with its interaction in a few words.
  Add the owning record to `related`. A consumer is never a row of the first table.
- More than 5 to 7 components, or a component with Decisions of its own, is a signal to consider moving it into its own
  record. Split when it is cohesive on its own and readers would look it up separately; give the reason.
-->

| Component   | Responsibility               | Runs in                                               |
| ----------- | ---------------------------- | ----------------------------------------------------- |
| {Component} | {What it is responsible for} | {main / renderer / worker / hidden window / inso CLI} |

| External                         | Interaction                            |
| -------------------------------- | -------------------------------------- |
| {Name} ({owning record or role}) | {What it calls here, or what it gives} |

### Constraints

<!--
The most valuable section for agents, and the easiest to overfill. A row belongs here only if all three hold:
1. It must keep holding through any refactor.
2. Type checks and tests do not reliably catch a violation.
3. It spans components, processes or packages, or comes from outside the code (security, old data, platform limits).
   A rule that lives inside one function or file goes in a code comment there.
Write "Must ..." or "Must not ...", and always name the consequence: without it the next reader cannot weigh the rule.
State the rule, not the API or the parameter that implements it ("buffer bulk writes", not "call
bufferChangesIndefinitely()").
About 8 rows is a lot; more usually means implementation details crept in.
  Weak:   "Use buffering."
  Strong: "Must buffer bulk writes" | "Every write triggers a UI revalidation and the app lags badly"
-->

| Constraint      | Consequence of violating it |
| --------------- | --------------------------- |
| Must {rule}     | {What breaks}               |
| Must not {rule} | {What breaks}               |

### Cross-module contracts

<!--
Interfaces other modules or external parties depend on: IPC channels, model fields, persisted or exported formats,
events, CLI flags, API endpoints. Changing one is a change with architectural significance.
- Contract: its name by role and its kind ("sync IPC channel (main to renderer)"). Use the literal name only when users
  or stored data depend on it: a CLI flag, an environment variable, a marker written into users' files.
- Consumers: by role ("renderer UI, inso, users' CI configuration"), never by screen.
- Compatibility rule: in one sentence, what must keep holding for the consumers. How the contract works (fields,
  methods, values, what happens when) is read from the code.
    Keep: "Insomnia v5 YAML (export format) | Users, inso, Git Sync | Every older schema version is migrated on import"
    Cut:  "type: collection.insomnia.rest/5.0, then name, meta.id, collection[], environments..."
- Internal APIs between the packages of one capability are not contracts; Code entry points cover them.
- Delete the rows that do not apply.
-->

| Contract                | Consumers           | Compatibility rule                |
| ----------------------- | ------------------- | --------------------------------- |
| {Name by role} ({kind}) | {Who depends on it} | {What must keep holding for them} |

### Code entry points

<!--
The only place in a record that points into the code: one or two files per component where a reader starts. File
paths only, no symbols (CI checks that paths exist, not that symbols do), no line numbers, no exhaustive lists.
-->

| Component   | Entry point                        |
| ----------- | ---------------------------------- |
| {Component} | `packages/{package}/src/{file}.ts` |

## 5. Diagrams

<!--
Living. Mermaid only, so diagrams can be diffed and render on GitHub.
- Component relationships (flowchart): every record has one.
- Data flow (sequenceDiagram): only for a multi-step flow across components, such as a startup load or a sync.
- State machine (stateDiagram-v2): only for state that persists across sessions, such as a sync or login state.
Delete the subsections that do not apply. A diagram that repeats the component list in another shape adds nothing.
- Nodes and participants are components or processes, not functions. Arrow labels and sequence diagram messages name
  interactions ("push routes", "read settings"), not API calls, method names, retries or other implementation steps.
- Use `subgraph` for processes (main, renderer, worker, inso CLI), not for components. A component that runs in several
  processes goes outside the subgraphs, with the processes in its label. Draw a component owned by another record with
  another shape, e.g. `ext[(NeDB datastore)]`.
- Quote labels with punctuation: `n["Mockbin (remote)"]`. Line breaks: `<br/>`. Do not use `end` as a node id.
- About 15 nodes per diagram at most; split instead of shrinking. Check that it renders: GitHub shows a syntax error
  instead of a broken diagram.
-->

### Component relationships

```mermaid
flowchart LR
  subgraph Main
    a[Component A]
  end
  subgraph Renderer
    b[Component B]
  end
  ext[(External component<br/>owned by another record)]

  b -->|IPC channel| a
  a --> ext
```

### Data flow

```mermaid
sequenceDiagram
  participant R as Renderer
  participant M as Main
  participant D as Datastore
  R->>M: request over IPC
  M->>D: read or write
  D-->>M: result
  M-->>R: response
```

### State machine

```mermaid
stateDiagram-v2
  [*] --> Idle
  Idle --> Running: start
  Running --> Idle: done
  Running --> Failed: error
  Failed --> Idle: retry
```

## 6. Decisions

<!--
Append-only. A Decision exists only when there were real alternatives and the choice shapes the architecture:
reversing it would change a component boundary, a cross-module contract or a persisted format, or need rework across
modules. Judge by what reversing it would change, not by where its code lives: a choice implemented in one file can
still bind every module that uses it. A choice whose reversal stays inside one component (a library, an algorithm, a format
detail) goes in a code comment with its reason, even when it was a real trade-off.
"We use TypeScript" is not a Decision.
- Context: the forces that made a choice necessary, not the solution.
- Options: the alternatives that were actually considered, each with its main pro and con. No straw men.
- Decision: the choice and the deciding reason in one or two sentences.
    Weak:   "(b), because it is better."
    Strong: "(b). Keeps Node APIs out of the renderer, and the extra IPC hop is not on a hot path."
- Consequences: what follows, including the downsides that were accepted.
- Reasons come from people (plan, conversation, PR, ticket). If none says why, ask; never reconstruct it from the code.
- Number D-001, D-002, ... and never reuse or delete a number. When one is overturned, add a new Decision and set the
  old status to "Superseded by D-xxx"; never edit the old reasoning.
-->

### D-001: {Short decision title}

- **Status:** {Proposed | Accepted | Superseded by D-xxx | Rejected} ({YYYY-MM-DD})
- **Context:** {The problem and the forces that made a choice necessary.}
- **Options:**
  - (a) {Option}: {pros and cons}
  - (b) {Option}: {pros and cons}
- **Decision:** {The chosen option and the main reason.}
- **Consequences:** {What this makes easier or harder, and what follows from it.}

## 7. Limitations and out of scope

<!--
Living. What the design deliberately does not cover, and why. Constraints say what must hold; this says what is
intentionally not done.
- Keep an item only if it stops a reader from assuming coverage that is not there, or stops an agent from "fixing" an
  intentional limit. An edge case of one function goes in a code comment.
- One or two sentences: the limit and why it is accepted.
  Example: "No local mock server: routes are pushed to a remote mockbin (Insomnia Cloud or a self-hosted URL), so a mock
  needs a reachable server."
- A question the team has not settled about a capability that is already active is a Limitation marked "not decided".
- Open questions: only while the status is proposed, for points the design review has not settled. `/design-doc
  finalize` turns each into a Decision or a Limitation and deletes the subsection.
-->

- {What is not covered}: {why}.

### Open questions

- {Question}

## 8. Changelog

<!--
Append-only, newest first. Only changes to the shape of the design (README "Architectural significance", the
changelog test): would the component diagram, a contract or a Decision change? It answers "when did the design change
shape?", not "what did each PR do".
- No row for a new constraint, a feature completed, a bug fixed or a UI entry point within that shape: they update the
  living sections, and `git blame` on their rows shows when. No row for reference maintenance (a renamed file).
    Keep: "The inso CLI becomes a second reader of the export format; it must stay readable without the app"
    Cut:  "Add a copy-as-curl button", "Fix import of requests with empty headers",
          "Bulk imports are buffered" (a new constraint: the Constraints table holds it)
- Link the Decision the change implements, otherwise "—".
- No PR column: the row is added in the same PR as the change, so `git blame` on it finds the PR.
- Backfill: apply the same test to the history; usually only a few milestones pass. `git blame` cannot find their
  PRs, so cite the PR or ticket in the row.
-->

| Date       | Change           | Decision |
| ---------- | ---------------- | -------- |
| YYYY-MM-DD | {Initial design} | D-001    |
