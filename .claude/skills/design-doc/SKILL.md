---
name: design-doc
description: "Decide whether a change needs a design record, and draft, finalize, update or audit records in docs/design/. Use when finalizing a plan, when an implementation is done and before opening a PR, when changing files listed in a record's `paths`, or when asked to backfill or audit a design record."
argument-hint: 'draft | finalize | update | audit, optionally followed by a plan file or record path'
---

# Design records

Design records in `docs/design/` hold what the code cannot tell a reader: why a capability is built this way, which rules must keep holding, and which alternatives were rejected.

Read these before doing anything; this skill does not repeat them:

- `docs/design/README.md`: the rules (status, layers, level of detail, when to write a record, workflow) and the index of existing records.
- `docs/design/_template.md`: the only template. Its HTML comments say what each section holds.
- `references/writing-guide.md` in this skill folder: worked examples of decisions, good and bad sentences, Mermaid tips.

## Rules for every mode

1. **Start from the index.** Find the domain on the subsystem map and the existing records in `docs/design/README.md`. Prefer updating an existing record; never create a second record for the same capability.
1. **"What is" comes from the code, "why" comes from people.** The current design is read from the final code, never from the plan, which drifts during implementation. Reasons and rejected alternatives come from the plan, the conversation, the PR description, commit messages or the Jira ticket.
1. **Never invent a reason.** If the sources do not say why an option was chosen or what else was considered, ask the developer. Write nothing rather than a plausible guess.
1. **Verify every reference.** Grep or Read every file path and symbol before writing it down. No line numbers.
1. **Respect the permission split.** Updating an existing record (living layer, changelog, reference maintenance) is part of the change: do it without asking. A new record, a major revision, or a new or superseded Decision needs the developer's confirmation first: list the points you intend to write and mark where the "why" is missing.
1. **Review the draft before the check.** The script cannot judge content. Read every sentence, table cell and diagram label you wrote against "Do not write" in the README and the refactor test in `references/writing-guide.md`: would a behavior-preserving refactor, including a UI change, make it wrong? Rewrite or cut what fails. Material copied from an old design document or from the code (screen names, function internals) is the usual source.
1. **Finish with the check.** Run `npm run docs:design:check -- --base origin/develop`. Fix every error. If records were added or their title, status or `last_verified` changed, run `npm run docs:design:index` first. Read the reminders: each one is either handled in this change or has no architectural significance.

## The decision

Every mode that looks at a change starts by deciding, using "When to write a record" in the README:

1. Does the change have architectural significance? Most changes do not.
1. If it does: is there a record that covers it (update), or does it match two or more signals for a new record (new), or neither (none for now, explain in the PR description)?

State the result as one line, with a reason a reviewer can check:

```text
Design record: none — internal refactor of the request timeline, no contract or constraint changed
Design record: update data/field-encryption.md — inso CLI becomes a second consumer of the key (contract, changelog)
Design record: new sync/{capability}.md — design first; rejected alternatives and a persisted-format contract
Design record: major revision data/field-encryption.md — supersedes D-002 (key strategy)
```

Where the line goes:

- **In plan mode:** the plan ends with a `## Design Record` section that holds the line and, for new records or major revisions, the proposed outline. Approving the plan confirms it.
- **Without plan mode:** state the line in the conversation before opening the PR.
- **In every PR description you write:** include the line as is.

## Modes

### draft

A new `proposed` record (design first), or a proposed Decision added to an existing record.

- **Input:** the plan. Use the plan in the current conversation; otherwise the path given as argument; in Claude Code otherwise the newest file in `~/.claude/plans/`. Also read the related existing records.
- **Steps:**
  1. Confirm the decision is "new" or "major revision" and that the developer agreed (rule 5).
  1. Copy `docs/design/_template.md` to `docs/design/{domain}/{capability}.md`. A new domain also needs a node on the subsystem map in the README.
  1. Fill in: TL;DR, Background and goals, Concepts, the target design (components, constraints, contracts), Diagrams, and Decisions with the options from the plan. Leave out implementation steps, file-level task lists and test plans.
  1. Unsettled points go to "Open questions". Leave Code entry points and the Changelog empty or minimal: the code does not exist yet.
  1. `status: proposed`. `paths` may list the boundary files the design intends to add.
- **Output:** a record for a design PR that contains only the record. It is reviewed and merged before the implementation; if the design is turned down, it is merged with `status: rejected`.

**Backfill** (a record for a capability that already exists, for example a migrated document): same steps, but the design is read from the code, the status is `active`, the code entry points are filled in, and Decisions come only from evidence (existing design documents, PR and ticket history, the developer). Leave a Decision out rather than reconstruct its reasoning.

### finalize

After a design-first implementation: turn the `proposed` record into an `active` one, in the implementation PR.

- **Input:** the proposed record and the change: `git diff $(git merge-base origin/develop HEAD)`.
- **Steps:**
  1. Compare every statement in the living layer with the code and correct it to match the code.
  1. For each deviation from the design: if it was a trade-off made during the implementation (the developer chose between options in the conversation), write it up as a D-xxx without asking again. If its reason is unknown, ask.
  1. Empty "Open questions": each item becomes a Decision or a Limitation. Delete the subsection.
  1. Fill in `paths` with the real boundary files, the Code entry points, and set `status: active` and `last_verified` to today.
  1. Add a changelog row (date, change, Decision). There is no PR column: `git blame` on the row finds the PR.
- **Output:** the record in the same PR as the code.

### update

After an implementation (checkpoint 3), or after a CI reminder.

- **Input:** the change since the merge base, including uncommitted work (`git diff $(git merge-base origin/develop HEAD)` and untracked files), plus any plan, PR description, commits or ticket for the "why".
- **Steps:**
  1. Make the decision and state the line. If it is "none", stop.
  1. Find the affected records: those whose `paths` match changed files (the check's "records to review" reminder lists them) and those covering the area according to the index.
  1. For a change with architectural significance: update the living sections that are now wrong and add a changelog row. Add a D-xxx only if there was a real trade-off, with the developer's reasons.
  1. For reference maintenance (a boundary file or symbol renamed, a wording fix): update the reference only, no changelog row.
  1. If the decision is "new" or "major revision", switch to the confirmation flow of rule 5, then `draft` (or backfill).
- **Output:** record changes in the same PR as the code.

### audit

Periodic or on request: find where `active` records no longer match the code.

- **Input:** one record, or all `active` records. To prioritize, count commits under each record's `paths` since its `last_verified`: `git log --oneline --since={last_verified} -- {paths}`.
- **Steps:**
  1. For each record, check every statement in the living layer against the code: components and responsibilities, each constraint (is it still enforced or relied on?), contracts (channel names, fields, formats, flags), entry points, diagrams.
  1. Fix what can be verified from the code, and set `last_verified` to today.
  1. List what cannot be decided from the code (a constraint that may no longer be wanted, a Decision that the code now contradicts) for the record's owners instead of changing it.
  1. Also list directories with many recent changes that no record covers.
- **Output:** a fix PR with the record changes, and a list of open points for the owners.
