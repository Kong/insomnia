# Writing guide for design records

Worked examples for the rules in `docs/design/README.md`. When a case here and the README disagree, the README wins; fix this file.

## Deciding: examples

The question is always: could an agent that only reads the code answer "why is it done this way?" and "what must not be done?" at a reasonable cost? If yes, no record.

| Change                                                                                        | Result                      | Why                                                                                                                           |
| --------------------------------------------------------------------------------------------- | --------------------------- | ----------------------------------------------------------------------------------------------------------------------------- |
| Add a copy button to the response pane                                                        | None                        | UI entry point, no module boundary or contract changes                                                                        |
| Report fields that failed to decrypt in a dialog                                              | None                        | Completes an existing feature                                                                                                 |
| The same, but it introduces "a decryption failure must never block startup"                   | Update: one constraint      | A rule other modules must follow, and breaking it would not fail a test                                                       |
| Fix a bug inside the encryption hook's field walk, rules unchanged                            | None                        | Component internals. If the fix is subtle, a code comment next to it                                                          |
| A new model type that follows the existing `models.<type>` CRUD pattern                       | None                        | Follows an existing pattern. The CI coverage reminder fires; it can be ignored                                                |
| inso CLI reads the encrypted database with `--encryption-key`                                 | Update: diagrams, changelog | A new consumer of the key; "the key can move between app and CLI" becomes a cross-module contract. No new trade-off, no D-xxx |
| Rename a file listed in a record's `paths`                                                    | Update: reference only      | Reference maintenance: fix `paths` and entry points, no changelog row                                                         |
| Field-level encryption of the local database                                                  | New                         | Security, persisted format, spans insomnia-data, main and inso, several rejected alternatives                                 |
| Replace the local key with the account key                                                    | Major revision              | Overturns the key strategy Decision: add a D-xxx and mark the old one `Superseded by D-xxx`                                   |
| A new capability that spans two processes but has one obvious design and no hidden constraint | None for now                | Only one signal. Explain the design in the PR description; create the record when more changes accumulate                     |

When unsure, choose "none" or a code comment. A missing record can be added later; an unnecessary one costs maintenance forever.

## Sentences: keep or cut

Apply the refactor test: would a behavior-preserving refactor make the sentence wrong?

| Sentence                                                                                                      | Verdict | Reason                                                |
| ------------------------------------------------------------------------------------------------------------- | ------- | ----------------------------------------------------- |
| "Must encrypt sensitive fields only in the serialization layer; in-memory documents stay plaintext."          | Keep    | A constraint that survives any refactor               |
| "The hook loops over the paths with a `for...of` loop and calls `encryptValue()` for each."                   | Cut     | Function internals                                    |
| "See `hooks.ts` line 42."                                                                                     | Cut     | Line numbers go stale; name the file and the symbol   |
| "Users can export the key from Preferences."                                                                  | Cut     | UI entry point                                        |
| "The key leaves the app only through an explicit export; inso receives it as a flag or environment variable." | Keep    | Cross-module contract                                 |
| "TODO: migrate ClientCertificate to Zod."                                                                     | Cut     | TODO list; belongs in a ticket                        |
| "Models that are not on Zod yet list their encrypted fields by hand; they are merged into the same table."    | Keep    | Explains a current limitation and how it is contained |

## Constraints

A constraint is a rule that must keep holding through any refactor, and whose violation the type checker and the tests do not reliably catch. Write it as "Must ..." or "Must not ...", and always name the consequence: without it, the next reader cannot weigh the rule.

| Weak                            | Strong                                                                                                                                              |
| ------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------- |
| "Be careful with the key file." | "Must not regenerate the key when the key file exists but cannot be read" / "Every encrypted field on disk becomes unreadable"                      |
| "Use buffering."                | "Must buffer bulk writes with `bufferChangesIndefinitely()` and `flushChanges()`" / "Every write triggers a UI revalidation and the app lags badly" |
| "Hooks should handle errors."   | "Must not throw from the read hook" / "NeDB treats the line as corrupt, skips it, and the next rewrite deletes the document"                        |

Not a constraint: something the type checker enforces, or a choice that may change freely (naming, internal structure).

## Decisions

A Decision exists only when there were real alternatives. "We use TypeScript" is not a Decision.

- **Context** names the forces, not the solution.
- **Options** are the alternatives that were actually considered, each with its main pro and con. Do not add straw men to make the choice look better.
- **Decision** states the choice and the deciding reason in one or two sentences.
- **Consequences** include the downsides that were accepted.
- Reasons come from people. If the plan or the conversation does not contain them, ask; never reconstruct them from the code.

Weak: "Decision: (b), because it is better." Strong: "Decision: (b). Simplest, and the field is never queried, so losing field-level access costs nothing."

When a Decision is overturned, add a new one that says what changed, and set the old one's status to `Superseded by D-xxx`. Never edit the old one's reasoning.

## Changelog

One row per change with architectural significance: date, change, and the Decision it implements (or "—"). The question it answers is "when and how did the architecture change?". There is no PR column; the row is added in the same PR as the change, so `git blame` on it finds the PR.

| Row                                                                                | Verdict                                      |
| ---------------------------------------------------------------------------------- | -------------------------------------------- |
| "inso CLI becomes a second consumer; the key must be portable between app and CLI" | Keep                                         |
| "Encrypt RequestVersion snapshots" (links D-003)                                   | Keep                                         |
| "Add an export-key button to Preferences"                                          | Cut: UI entry point                          |
| "Rename hooks.ts to field-encryption-hooks.ts"                                     | Cut: reference maintenance, `git log` has it |
| "Fix decryption of cookies with empty values"                                      | Cut: a bug fix inside the component          |

## Components and ownership

- A component has its own responsibility and is called by other parts: "serialization hooks", "key provider", "failure report". A function or a class is not a component.
- Each component is described in one record only. Other records draw it as an external node, describe only their interaction with it, and list the owning record in `related`.
- More than 5 to 7 components, or a component with Decisions of its own, is a signal to consider a split, not a rule. Decide on the merits: split when the component is cohesive on its own and readers would look it up separately; keep it in place when splitting would scatter one topic. State the reason when you propose a split.
- Name consumers and callers by process or module role, not by where they appear in the UI. This applies everywhere a name is needed: component descriptions, the Consumers column of Contracts, and diagram nodes. A UI change that keeps the behavior must not make the record wrong.

| Text                                                                             | Verdict                                              |
| -------------------------------------------------------------------------------- | ---------------------------------------------------- |
| Consumers: "renderer UI, inso, users' CI configuration"                          | Keep                                                 |
| Consumers: "Preferences copy / export, inso"                                     | Cut: names a UI location; write "renderer UI"        |
| Diagram node `ui["Renderer UI"]`                                                 | Keep                                                 |
| Diagram node `ui["Issue modal and<br/>Preferences key panel"]`                   | Cut: lists screens; one "Renderer UI" node is enough |
| "The renderer reaches the controller through the `fieldEncryption` IPC handler." | Keep: names the contract, not the screen             |

## Mermaid

- Draw the component flowchart in every record. Add a sequence diagram only when a flow takes several steps across components, and a state diagram only when state persists across sessions. A diagram that repeats the component list in another shape adds nothing: delete it.
- Quote labels that contain punctuation: `cmd["/design-doc draft"]`, `n["Key (safeStorage)"]`.
- Line breaks in labels: `<br/>`.
- Do not use `end` as a node id; it closes a subgraph.
- Use `subgraph` for processes (main, renderer, worker, inso CLI), not for components.
- Draw components owned by another record with a different shape, for example `ext[(NeDB datastore)]`, and say in the text which record owns it.
- In a `sequenceDiagram`, participants are components or processes, not functions.
- Keep a diagram to about 15 nodes. Split it into several diagrams instead of shrinking the text.
- Check the result renders: GitHub shows a syntax error instead of the diagram.
