---
name: design-doc
description: "Decide whether a change needs a design record, and draft, finalize, update or audit records in docs/design/. Use when finalizing a plan, when an implementation is done and before opening a PR, when changing files listed in a record's `paths`, or when asked to backfill or audit a design record."
argument-hint: 'draft | finalize | update | audit, optionally followed by a plan file or record path'
---

# Design records

This skill is the procedure. The rules are elsewhere, and this file does not repeat them:

- `docs/design/README.md`: what a record holds, when to write one, who confirms what, the checks, and the index of existing records.
- `docs/design/_template.md`: the only template. The comment in each section says how to write that section, with examples, and its first lines name the reference record that shows the expected level of detail. Read it before writing or changing any section, also in an existing record, where the comments have been deleted.

## Rules for every mode

1. **Start from the index.** Find the domain on the subsystem map and the existing records in the README. Prefer updating an existing record; never create a second record for the same capability.
1. **"What is" comes from the code, "why" comes from people.** The current design is read from the final code, never from the plan, which drifts during implementation. Reasons and rejected alternatives come from the plan, the conversation, the PR description, commit messages or the Jira ticket.
1. **Never invent a reason.** A reason is why an option was chosen and what else was considered. It comes from the sources; if they do not say, ask the developer, and write nothing rather than a plausible guess. What the code does, and what breaks when a rule is violated, are facts: read them from the code and check them there.
1. **Verify every reference.** Grep or Read every file path and every literal name (CLI flag, environment variable, format marker) before writing it down. No line numbers.
1. **Confirm an outline before writing.** A new record, a major revision, a backfill and a new Decision need the developer's confirmation (README "Who decides, who acts"), and agreeing that a record is needed is not agreeing to its content. First read the reference record the template names, to calibrate the level of detail. Then show the outline below, with the lines that apply, and stop until the developer confirms or corrects it. In plan mode it goes in the plan's Design Record section, and approving the plan confirms it. An update to an existing record needs no outline.

   ```text
   Outline: docs/design/{domain}/{capability}.md ({new | major revision | backfill | new Decision})
   Paths:       the boundary files `paths` will list (they decide when CI reminds about the record)
   Non-goals:   one line each
   Components:  one line each, name and responsibility; external: names only
   Constraints: one line each, "Must ..." and the consequence in a few words
   Contracts:   one line each, name and compatibility rule
   Decisions:   title, the options, and where the "why" comes from
   Limitations: one line each
   Changelog:   one line per row
   Leaving out: what the sources hold that the record will not, and where it goes instead (code comment, original document, nowhere)
   Unsure:      what you could not place, and every missing "why"
   ```

1. **Review the draft before the check.** The script cannot judge content. Read every sentence, table row and diagram label you wrote against the two tests and "Stay at the level of the design" in the README's "What a record holds", and against the comment of its section in the template. Search the draft for backticks: outside Code entry points, each one must be one of the README's exceptions. Cut what fails. A "why" worth keeping goes into a code comment next to the code it explains: in the same PR when the PR already changes that file or the developer confirmed the comment in the outline; otherwise list it in the PR description, so a docs-only PR does not touch unrelated code. Material copied from an old design document or from the code is the usual source of what fails.
1. **Finish with the check.** Run `npm run docs:design:check -- --base origin/develop`. Fix every error. If records were added or their title, status or `last_verified` changed, run `npm run docs:design:index` first. Read the reminders: each one is either handled in this change or has no architectural significance.

## The decision

Every mode that looks at a change starts by applying "When to write a record" in the README. State the result as one line, with a reason a reviewer can check:

```text
Design record: none — internal refactor of the request timeline, no contract or constraint changed
Design record: update import-export/v5-yaml.md — inso CLI becomes a second reader of the format (contract, changelog)
Design record: new sync/{capability}.md — design first; rejected alternatives and a persisted-format contract
Design record: major revision data/{capability}.md — supersedes D-002 (storage engine)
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
  1. Confirm the decision is "new" or "major revision", then show the outline and wait for the developer (rule 5).
  1. Copy `docs/design/_template.md` to `docs/design/{domain}/{capability}.md`. A new domain also needs a node on the subsystem map in the README.
  1. Fill in: TL;DR, Background and goals, Concepts, the target design (components, constraints, contracts), Diagrams, and Decisions with the options from the plan. Leave out implementation steps, file-level task lists and test plans.
  1. Unsettled points go to "Open questions". Leave Code entry points and the Changelog empty or minimal: the code does not exist yet.
  1. `status: proposed`. `paths` may list the boundary files the design intends to add. Delete every template comment.
- **Output:** a record for a design PR that contains only the record. It is reviewed and merged before the implementation; if the design is turned down, it is merged with `status: rejected`.

**Backfill** (a record for a capability that already exists, for example a migrated document): same steps, but the design is read from the code, the status is `active`, the code entry points are filled in, and Decisions come only from evidence (existing design documents, PR and ticket history, the developer). Leave a Decision out rather than reconstruct its reasoning. Date the Decisions and the changelog rows by when the design was accepted or implemented (the design document's or the code's merge date), not today; which rows the history gets is in the template's Changelog comment. An existing design document usually holds far more than a record should: take from it only what passes the two tests, and link it from Background instead of copying it. Its open questions cannot stay open questions in an `active` record: each becomes a Limitation marked "not decided", or a Decision if the sources settle it.

### finalize

After a design-first implementation: turn the `proposed` record into an `active` one, in the implementation PR.

- **Input:** the proposed record and the change: `git diff $(git merge-base origin/develop HEAD)`.
- **Steps:**
  1. Compare every statement in the living layer with the code and correct it to match the code.
  1. For each deviation from the design: if it was a trade-off made during the implementation (the developer chose between options in the conversation), write it up as a D-xxx without asking again, if it qualifies as a Decision (template, Decisions); otherwise as a code comment. If its reason is unknown, ask.
  1. Empty "Open questions": each item becomes a Decision or a Limitation. Delete the subsection.
  1. Fill in `paths` with the real boundary files, the Code entry points, and set `status: active` and `last_verified` to today.
  1. Add a changelog row.
- **Output:** the record in the same PR as the code.

### update

After an implementation (checkpoint 3), or after a CI reminder.

- **Input:** the change since the merge base, including uncommitted work (`git diff $(git merge-base origin/develop HEAD)` and untracked files), plus any plan, PR description, commits or ticket for the "why".
- **Steps:**
  1. Make the decision and state the line. If it is "none", stop.
  1. Find the affected records: those whose `paths` match changed files (the check's "records to review" reminder lists them) and those covering the area according to the index.
  1. For a change with architectural significance: update the living sections that are now wrong. Add a changelog row only if the README's changelog test passes, and a D-xxx only if there was a real trade-off that qualifies as a Decision, with the developer's reasons.
  1. For reference maintenance: update the reference only, no changelog row.
  1. If the decision is "new" or "major revision", switch to the confirmation flow of rule 5, then `draft` (or backfill).
- **Output:** record changes in the same PR as the code.

### audit

Periodic or on request: find where `active` records no longer match the code, or hold more than they should.

- **Input:** one record, or all `active` records. To prioritize, count commits under each record's `paths` since its `last_verified`: `git log --oneline --since={last_verified} -- {paths}`.
- **Steps:**
  1. For each record, check every statement in the living layer against the code: components and responsibilities, each constraint (is it still enforced or relied on?), contracts (what crosses the boundary, compatibility rules, flags), entry points, diagrams.
  1. Fix what can be verified from the code, and set `last_verified` to today.
  1. Apply rule 6 to the living layer as well: list statements that fail the two tests as candidates to move into code comments.
  1. List what cannot be decided from the code (a constraint that may no longer be wanted, a Decision that the code now contradicts) for the record's owners instead of changing it.
  1. Also list directories with many recent changes that no record covers.
- **Output:** a fix PR with the record changes, and a list of open points for the owners.
