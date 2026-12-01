---
# Copy this file to docs/design/{domain}/{capability}.md, fill it in, and delete every HTML comment.
# The rules behind each section are in docs/design/README.md.
title: Short capability name # e.g. "Local database field-level encryption"
status: proposed # proposed | active | deprecated | rejected (see README "How to read a design record")
owners: [github-handle] # GitHub handles of the people who confirm Decisions for this capability
paths: # Boundary files only (IPC definitions, schemas, public entry points), never a whole directory like dir/**
  - packages/{package}/src/{boundary-file}.ts
related: [] # Other records, relative to docs/design/, e.g. [data/vault.md]
tickets: [] # e.g. [INS-1234]
last_verified: YYYY-MM-DD # Last date a person or agent checked the living sections against the code
---

<!--
How to write a design record

- Level: components and how they interact (C4 "Component" level). A component has its own responsibility and is
  called by other parts. Functions, classes and individual features do not belong here.
- Refactor test: if a behavior-preserving refactor would make a sentence wrong, delete the sentence.
- Write: why, constraints, rejected options and why they were rejected, cross-module contracts, entry files and symbols.
- Do not write: feature lists, UI entry points, line numbers, step-by-step implementation, code snippets longer than
  about 10 lines, function internals, TODO lists, test plans.
- Every file path and symbol must exist in the repository. Link files without line numbers.
- Two layers:
  - Append-only: 2 Background and goals, 6 Decisions, 8 Changelog. Add to them, never rewrite history.
  - Living: 1 TL;DR, 3 Concepts, 4 Current design, 5 Diagrams, 7 Limitations. Keep them equal to the code.
- The title comes from the frontmatter, so the body has no H1 heading.
-->

## 1. TL;DR

<!--
3 to 5 lines. A reader must be able to tell from this section alone whether the record is relevant to the task at hand.
Say what the capability does, where it sits (process, package) and the one or two facts that matter most.
-->

{What this capability is, where it runs, and the most important constraint.}

## 2. Background and goals

<!--
Append-only. Why the capability exists: the problem, the trigger (ticket, incident, security finding), and the state
before it. Keep it short. When the scope grows later, add a dated paragraph instead of rewriting this one.
-->

{The problem this capability solves and why it was needed.}

### Goals

- {Goal}

### Non-goals

<!-- Things a reader might expect this capability to do, but that it deliberately does not. -->

- {Non-goal}

## 3. Concepts

<!--
Living. Terms used in this record whose meaning is not obvious, or that are easy to confuse with another term in the
codebase. Skip terms every Insomnia engineer already knows.
Example: "datastore: one NeDB Datastore, persisted as one insomnia.{Type}.db file. Not an Insomnia Collection."
-->

| Term   | Meaning   |
| ------ | --------- |
| {Term} | {Meaning} |

## 4. Current design

<!--
Living. The design as it is in the code today (for a proposed record: as it is intended to be).
Describe components and their responsibilities, not features.
-->

### Components

<!--
One bullet per component: name, responsibility, process or package it runs in.
A component owned by another record is not described again: name it, describe only the interaction, and add that record
to `related` in the frontmatter.
More than 5 to 7 components, or a component with its own Decisions, is a signal to consider splitting it into its own
record. Use judgment: split only when it makes the records clearer.
-->

- **{Component}**: {responsibility}. Runs in {main | renderer | worker | hidden window | inso CLI}.

### Constraints

<!--
The most valuable section for agents. Rules that must keep holding through any refactor, and whose violation is not
reliably caught by the type checker or the tests. Each rule starts with "Must" or "Must not" and names the consequence.
An implementation detail is not a constraint: how a hook walks the fields may change freely, the rule it serves may not.
Example:
| Must encrypt sensitive fields only in the serialization layer; in-memory documents stay plaintext | Encrypting in the DB methods breaks queries on those fields |
-->

| Constraint      | Consequence of violating it |
| --------------- | --------------------------- |
| Must {rule}     | {What breaks}               |
| Must not {rule} | {What breaks}               |

### Cross-module contracts

<!--
Interfaces other modules or external parties depend on: IPC channels, model fields, persisted or exported formats,
events, CLI flags, API endpoints. Changing one of these is a change with architectural significance.
Delete the rows that do not apply.
-->

| Contract | Kind                                                 | Consumers           |
| -------- | ---------------------------------------------------- | ------------------- |
| `{name}` | {IPC channel / model field / file format / CLI flag} | {Who depends on it} |

### Code entry points

<!--
One or two top-level entry points per component: file path and symbol name. No line numbers, no exhaustive file lists.
-->

| Component   | Entry point                                   |
| ----------- | --------------------------------------------- |
| {Component} | `packages/{package}/src/{file}.ts` `{symbol}` |

## 5. Diagrams

<!--
Living. Mermaid only, so diagrams can be diffed and edited and render on GitHub. Draw components, not functions.
Components owned by another record are drawn as external nodes. Only the first diagram is expected; delete the others
unless the record has what they show.
- Component relationships (flowchart): the default, every record has one.
- Data flow (sequenceDiagram): only for a multi-step flow across components, such as a startup load or a sync.
- State machine (stateDiagram-v2): only for state that persists across sessions, such as a key lifecycle or sync state.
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
Append-only. Write a decision only when there were real alternatives and a trade-off. Number them D-001, D-002, ...
and never reuse or delete a number. When a decision is overturned, add a new one and change the old status to
"Superseded by D-xxx".
Context and reasons come from people (plan, PR discussion, ticket). If they cannot be found, ask; do not invent them.

Filled-in example:

### D-003: Encrypt RequestVersion.compressedRequest as a whole string

- **Status:** Accepted (2026-10-12)
- **Context:** RequestVersion stores a gzip+base64 snapshot of the full request, so field-level encryption on Request
  alone leaves secrets readable.
- **Options:**
  - (a) Decompress, encrypt the fields, recompress.
  - (b) Encrypt the whole blob.
  - (c) Stop storing auth in snapshots.
- **Decision:** (b). Simplest, and the field is never queried.
- **Consequences:** Snapshot diffs are no longer readable from the raw .db file.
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
Living. What the design deliberately does not cover, and why. This stops readers from assuming full coverage and stops
agents from "fixing" intentional limits. Constraints say what must hold; this section says what is intentionally not done.
Example: "Confidential environment variables are not encrypted: confidential is a display-masking policy. SECRET
variables are encrypted by the Vault."
-->

- {What is not covered}: {why}.

### Open questions

<!--
Only allowed while status is proposed: points the design review has not settled yet.
`/design-doc finalize` must empty this list: each item becomes a Decision or a Limitation, then delete this subsection.
-->

- {Question}

## 8. Changelog

<!--
Append-only, newest first. One row per change with architectural significance (see README "Architectural significance"):
module boundary or responsibility, data flow between modules, a cross-module contract, a constraint other modules must
follow, or an existing Decision. Feature additions, UI entry points and renames of referenced files or symbols do not
get a row; the full history is in `git log` for the paths above.
Link the Decision when the change implements one, otherwise "—".
There is no PR column: the row is added in the same PR as the change, so `git blame` on the row finds that PR.
-->

| Date       | Change           | Decision |
| ---------- | ---------------- | -------- |
| YYYY-MM-DD | {Initial design} | D-001    |
