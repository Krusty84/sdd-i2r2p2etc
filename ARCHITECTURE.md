# ARCH: Idea2Go workflow for Codex

**Status:** Draft
**Date:** 2026-12-14
**Record Type:** Agent-Session
**Evidence:** Agent Session

## Overview

Idea2Go turns a reviewed idea into requirements and tasks. Each stage has a localized Markdown template, an ID prefix and one successor or none. Only an explicit decision can change the stage. See [common/plugin/workflow/workflow.json:8](common/plugin/workflow/workflow.json#L8) and [common/plugin/runtime/state-machine.mjs:21](common/plugin/runtime/state-machine.mjs#L21).

## System context

The author reviews a draft in Codex or in Idea2Go Workspace. Codex calls project hooks. The installed validator can check the same project outside Codex. See [common/plugin/hooks/hooks.json:3](common/plugin/hooks/hooks.json#L3) and [common/utility/Idea2Go-Validator:1](common/utility/Idea2Go-Validator#L1).

```plantuml
@startuml
actor Author
component "Idea2Go Workspace" as UI
component Codex
component "Project hooks" as Hooks
component "Idea2Go-Validator" as CLI
database "Project files" as Files
Author --> UI
Author --> Codex
Author --> CLI
UI --> Codex : explicit prompts
Codex --> Hooks : prompt or tool event
Hooks --> Files : validate and commit
Codex --> Files : edit active draft
CLI --> Files : read
UI --> Files : read
@enduml
```

Workspace bundles the validation modules. It reads the project and sends decisions to Codex. It cannot commit a transition. See [Idea2Go-Workspace/scripts/build.js:7](Idea2Go-Workspace/scripts/build.js#L7) and [Idea2Go-Workspace/src/core/model.js:33](Idea2Go-Workspace/src/core/model.js#L33).

## Repository structure

| Source | Purpose |
|---|---|
| [install.sh:1](install.sh#L1) and [installer-lib.mjs:475](installer-lib.mjs#L475) | Select options, check the target and install the project kit. |
| [common/config/STATUS.json:1](common/config/STATUS.json#L1) and [common/config/TRACE.json:1](common/config/TRACE.json#L1) | Initialize both v2 files at revision zero. |
| [common/plugin/runtime/controller.mjs:51](common/plugin/runtime/controller.mjs#L51) | Coordinate validation, decisions and recovery. |
| [locales/en/templates/tasks.md:9](locales/en/templates/tasks.md?plain=1#L9) and [locales/ru/templates/tasks.md:9](locales/ru/templates/tasks.md?plain=1#L9) | Define author fields and empty generated blocks. The selected locale also supplies messages and skills. |
| [tests/helpers.mjs:26](tests/helpers.mjs#L26) | Install isolated projects for tests. |

## System components

```plantuml
@startuml
component UserPromptSubmit as Prompt
component PreToolUse as Guard
component Controller
component "State machine" as State
component "Project validator" as Check
component "Standalone validator" as CLI
component "Parser and traceability" as Graph
component "Transaction manager" as Tx
database "Markdown, TRACE, STATUS" as Files
Prompt --> Controller : parsed decision
Guard --> Check
CLI --> Check
Controller --> Check
Check --> Graph
Check --> Files : read
Controller --> State
Controller --> Tx : proposed changes
Tx --> Check : verify
Tx --> Files : replace or restore
@enduml
```

- `UserPromptSubmit` intercepts decision candidates before model processing. The parser accepts exact short and legacy qualified commands. Malformed candidates cannot trigger recovery. [common/plugin/runtime/user-prompt-submit.mjs:20](common/plugin/runtime/user-prompt-submit.mjs#L20)
- `PreToolUse` checks writes against the current draft. It rejects moves, deletion, symbolic links and mixed targets. It permits conservative read commands and the installed argument-free validator. [common/plugin/runtime/pre-tool-use.mjs:206](common/plugin/runtime/pre-tool-use.mjs#L206)
- The validator reads the workflow, schemas, messages, state and documents. It checks ordered template fields, substantive content, references, coverage, ID history and generated blocks. [common/plugin/runtime/validator.mjs:54](common/plugin/runtime/validator.mjs#L54)
- The state machine calculates a proposed status. The controller builds the corresponding direct links. Only the transaction manager writes the decision. [common/plugin/runtime/controller.mjs:71](common/plugin/runtime/controller.mjs#L71)

## Startup and execution

1. The installer checks owned paths before staging and again before publication. It places assets under `.agents/idea2go`, skills under `.agents/skills` and project settings and hooks under `.codex`. It publishes TRACE and then STATUS last. [installer-lib.mjs:392](installer-lib.mjs#L392)
2. A successful in-place installation removes only matching regular distribution files. The manifest contains hashes of tracked files. External installation retains the distribution. [installer-lib.mjs:524](installer-lib.mjs#L524)
3. The user trusts the project and both hooks. The authoring skill reads the current state and the stage's search policy. It edits only the draft. [README.md:128](README.md?plain=1#L128)
4. Each decision takes an exclusive directory lock. A pending transaction consumes the invocation. Otherwise the controller verifies all approved stages before it commits a valid transition. Bypass mode cannot change or recover state. [common/plugin/runtime/controller.mjs:51](common/plugin/runtime/controller.mjs#L51)

| Decision | Effect |
|---|---|
| `approve` | Check the current draft, generate its blocks, register IDs, hash the final bytes and advance. Warn about invalid saved downstream documents. |
| `reject` | Keep the current draft, author text, links and ID history. Advance both revisions once. |
| `reopen` | The selected approved stage becomes draft. Later stages lock. Clear affected digests and generated content. Retain ID history and author text. |

The approved stages form a prefix. The final stage can stay approved. The standalone validator checks all existing documents, including saved downstream drafts. It exits with code 1 on inconsistency, pending recovery or an empty project. [common/plugin/runtime/status-store.mjs:71](common/plugin/runtime/status-store.mjs#L71), [common/plugin/runtime/standalone-validator.mjs:6](common/plugin/runtime/standalone-validator.mjs#L6)

## Data and state

- Requirement fields list EXP IDs. Task fields list REQ IDs. These direct references determine all derived output. Each source must have coverage when its dependent stage exists. [common/plugin/runtime/traceability.mjs:20](common/plugin/runtime/traceability.mjs#L20)
- The runtime writes sorted tables and the union of each task's expectations between paired comments. Verification regenerates the content from primary links. Reopening retains the empty delimiters. [common/plugin/runtime/traceability.mjs:99](common/plugin/runtime/traceability.mjs#L99)
- TRACE contains only approved `EXP → REQ` and `REQ → TASK` links. Both files carry the same revision. Duplicate, missing, extra and nonadjacent links fail validation. [common/plugin/runtime/trace-store.mjs:54](common/plugin/runtime/trace-store.mjs#L54)
- STATUS holds the stage paths, states, active and retired IDs, maximum issued numbers and SHA-256 digests. New numbers must exceed the saved maximum. Gaps are legal. Only approval retires previously active IDs. [common/plugin/runtime/identity-registry.mjs:66](common/plugin/runtime/identity-registry.mjs#L66)

## Key design decisions

**A single commit point.** The writer verifies the input bytes and publishes a synced `.agents/TRANSACTION.json` with original content, old and new SHA-256 hashes and both revisions. It syncs each temporary file before rename and its parent after rename. Changed Markdown comes first, then TRACE. Replacing STATUS commits the decision. Verification precedes journal removal. [common/plugin/runtime/transaction.mjs:145](common/plugin/runtime/transaction.mjs#L145)

**Repeatable recovery.** An unpublished journal temporary file precedes all target writes. A published journal must pass checksum and path checks. The runtime compares every target before recovery. Old STATUS requires restoration of changed originals. New STATUS requires verification of all committed files. Unknown bytes or a damaged journal block changes. The recovery command returns the resulting revision without executing another decision. [common/plugin/runtime/transaction.mjs:114](common/plugin/runtime/transaction.mjs#L114)

**Read-only checks.** Bun readers use a shared lock. Workspace uses the Node-compatible reader, which checks for a transaction before and after the read and compares input bytes again. A changed snapshot requires a refresh. [common/plugin/runtime/validator.mjs:120](common/plugin/runtime/validator.mjs#L120)

## External dependencies and integrations

Bun 1.4+ supplies filesystem operations and the FFI binding to system `flock` on macOS and Linux. A process exit releases the lock. The runtime makes no network requests. [common/plugin/runtime/transaction.mjs:12](common/plugin/runtime/transaction.mjs#L12)

Run `bun run test:unit` and `bun run test:integration` from the repository root. Integration tests use the real Codex app-server, an isolated profile and a loopback model fixture. Run `npm test` in `Idea2Go-Workspace` for the extension. [package.json:11](package.json#L11), [tests/integration/codex-driver.mjs:7](tests/integration/codex-driver.mjs#L7), [Idea2Go-Workspace/package.json:189](Idea2Go-Workspace/package.json#L189)

## Known constraints

- Installation is create-only. State v1 requires migration. Changing the version fields alone is unsafe. [installer-lib.mjs:244](installer-lib.mjs#L244)
- Hooks use absolute paths. After relocation, update and review them. [README.md:136](README.md?plain=1#L136)
- The lock coordinates participating processes. An external editor can still change files. The next check detects changes to approved content. Draft deletions before first approval have no registered history. [common/plugin/runtime/identity-registry.mjs:111](common/plugin/runtime/identity-registry.mjs#L111)
- Independent filesystem readers can observe intermediate files. Check the journal and revisions through the shared validator. The crash tests cover interrupted processes and recovery on local filesystems. [tests/transaction.test.mjs:1](tests/transaction.test.mjs#L1)
