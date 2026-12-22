# ARCHITECTURE.md — Idea2Go

**Status:** Draft
**Date:** 2026-12-22

## Overview

Idea2Go uses three stages for Specification-Driven Development.
An agent writes a draft in a separate workspace. The orchestrator
validates the draft before it saves the file to the project.
Only a user command can approve or reject a stage.

[workflow.json](../core/workflow/workflow.json) defines the stage order.
Each stage has a template and a schema.

| Stage | Project artifact | Records | References |
|---|---|---|---|
| `idea` | `docs/IDEA.md` | Expectations (`EXP-*`) | None |
| `requirements` | `docs/REQUIREMENTS.md` | Requirements (`REQ-*`) | Expectation IDs |
| `tasks` | `docs/TASKS.md` | Tasks (`TASK-*`) | Requirement IDs |

The [traceability module](../core/traceability/traceability.mjs) checks
that requirements cover all expectations and tasks cover all requirements.
It derives the expectations for each task from these references.

## Repository structure

| Source | Responsibility |
|---|---|
| [install.mjs](../install.mjs), [tui/installer/](../tui/installer/) | Collect installation settings through text prompts, arguments, or the terminal wizard. |
| [cli/idea2go.mjs](../cli/idea2go.mjs) | Find the project and dispatch commands. |
| [orchestrator/](../orchestrator/) | Manage stage runs, workspaces, dialogue, and draft saves. |
| [adapters/](../adapters/) | Detect agent CLIs, check settings, start processes, and normalize replies. |
| [core/workflow/](../core/workflow/), [core/storage/](../core/storage/) | Apply stage transitions, lock directories, and recover interrupted decisions. |
| [core/validation/](../core/validation/), [core/traceability/](../core/traceability/) | Parse artifacts and check IDs, references, coverage, and generated text. |
| [core/export/](../core/export/) | Build the specification package, its validator, and the HTML report. |
| [common/](../common/), [schemas/](../schemas/), [locales/](../locales/) | Supply initial state, the validator launcher, JSON schemas, and English or Russian resources. |

## Installation

[install.sh](../install.sh) starts the Bun installer. With no arguments,
the installer opens the wizard in an interactive terminal. Arguments,
redirected input or output, or `TERM=dumb` select the text CLI.
The wizard requires confirmation. Both interfaces call `executeInstallation`
([ADR-0018](adr/0018-share-the-installation-procedure.md)).

Each interactive model menu requests a fresh list through
[`getModelOptions`](AGENT_ADAPTER_CONTRACT.md#installer-model-catalog).
Codex and OpenCode supply catalogs. If the lookup fails or exceeds ten
seconds, users can enter a model ID or keep the agent settings.
Unattended installation skips the lookup
([ADR-0013](adr/0013-query-agent-model-catalogs.md)).

[installer-lib.mjs](../installer-lib.mjs) stages the runtime and one locale
in the target project. It checks for conflicts before and after staging.
It installs `.agents/idea2go/`, the `idea2go` launcher, `Idea2Go-Validator`,
and initial state. It publishes `STATUS.json` last. If a move fails, the
installer removes the files it installed. It cannot update an existing kit
([ADR-0004](adr/0004-create-only-staged-installation.md)).

## Project data

| Path under `.agents/` | Contents |
|---|---|
| `STATUS.json` | Revision, current stage, stage states, ID registries, and approval digests. |
| `TRACE.json` | Links between adjacent approved stages at the same revision as `STATUS.json`. |
| `TRANSACTION.json` | Temporary decision journal with original file contents and checksums. |
| `config.json` | Locale, search permissions per stage, active agent, and adapter settings. |
| `sessions.json` | Run ID, agent, native session ID, draft digest, and dialogue for each stage run. |
| `runs/<runId>/workspace/` | Working files for one stage run. |

## Data flow and design decisions

[The CLI parser](../cli/args.mjs) binds `start`, `approve`, and `reject`
to a named stage. A concurrent decision cannot redirect that command.
Without a stage ID, the command uses the current stage
([ADR-0012](adr/0012-bind-commands-to-the-named-stage.md)).

### Agent selection

The [registry](../adapters/registry.mjs) checks each adapter against the
[contract](AGENT_ADAPTER_CONTRACT.md). The kit supports Codex, OpenCode,
DeepSeek Harness, Qwen Code, and ZCode. Tests use the `mock` adapter.

`agents use` validates adapter settings before it writes `config.json`.
`start --agent` overrides the selection for one invocation.
`doctor` fails on project errors or an unknown, unavailable, or incorrectly
configured active agent. It warns about inactive agents with problems
or a missing selection
([ADR-0014](adr/0014-check-the-selected-agent.md)).

### Draft and dialogue

1. `start` calls [`Orchestrator.turn`](../orchestrator/orchestrator.mjs).
   It checks the stage, reserves a run for the draft, and locks that run.
2. [`prepareWorkspace`](../orchestrator/context.mjs) refreshes the instructions,
   template, and approved upstream documents. It keeps unsaved work if the
   project draft has not changed.
3. The adapter resumes a native session when possible. An agent switch
   starts a new session in the same workspace. For a new session with
   prior dialogue, the orchestrator writes the full history to
   `prior-dialogue.md`. The message lists the files to read
   ([ADR-0010](adr/0010-restore-session-through-workspace-files.md)).
4. The orchestrator saves the input before it calls `sendMessage`.
   The adapter runs the agent CLI through the
   [process transport](../orchestrator/transport/process.mjs).
   The orchestrator checks the reply against the
   [result schema](../schemas/agent/result.schema.json) before it saves
   the reply in the transcript.
5. The orchestrator compares the workspace artifact with the project copy.
   If they differ, `#saveDraft` checks the stage state and the original
   draft digest again. [`inspectProject`](../core/validation/validator.mjs)
   checks the proposed content in memory before the orchestrator replaces
   the project file. A draft save leaves the revision unchanged.

### Decisions and recovery

`approve` and `reject` call the [controller](../core/workflow/controller.mjs)
directly. The [initial state](../common/config/STATUS.json) sets `idea`
to `draft` and locks the other stages.

- Approval checks the draft and approved artifacts. The controller records
  IDs and the digest. It generates tables for requirements and tasks.
  The [state machine](../core/workflow/state-machine.mjs) opens the next
  stage if one exists.
- `<stage> reject` keeps a draft in `draft` or reopens an approved stage.
  `reject <stage>` requires an approved stage. Reopening locks later stages
  and clears affected generated text. Author text and ID history remain.

Each decision advances the revision once. The controller writes the
journal, changed artifacts, `TRACE.json`, then `STATUS.json`.
After an interruption, the next control command runs recovery only.
Recovery checks the digest of `STATUS.json`. It verifies the new revision
or restores the original files. Unknown file contents stop recovery
([ADR-0002](adr/0002-transactional-decision-journal-and-recovery.md)).

### Project validation and export

`idea2go validate` and `Idea2Go-Validator` use the same
[read-only project check](../core/validation/standalone-validator.mjs).
They check existing artifacts and the approved links. A pending
transaction blocks this check and export.

After all three approvals, [`exportSpecification`](../core/export/export.mjs)
reads a snapshot under a shared project lock. Bun bundles the validation
rules into `validate.mjs`. The package contains the three artifacts,
`TRACE.json`, `AGENTS.md`, `validate.mjs`, and `MANIFEST.json`.
The exporter [checks the package](../core/export/package.mjs) in a
temporary directory before it publishes the package to a new path
([ADR-0015](adr/0015-export-approved-specifications.md)).

The [exported validator](../core/export/validate.mjs) runs offline with
Node.js. It reuses [`validateDocument`](../core/validation/document.mjs)
to check the copy. A Markdown checksum mismatch gives a warning.
A checksum mismatch for `TRACE.json` or `validate.mjs` gives an error.

With `--implementation`, the [scanner](../core/export/implementation.mjs)
reads `@implements` and `@verifies` in source comments. Missing links
give warnings by default and errors with `--strict`. The validator
does not run project code or tests
([ADR-0016](adr/0016-link-tasks-to-code-and-tests.md)).

Each invocation with valid arguments writes
[`traceability.html`](../core/export/report.mjs), even if validation fails.
The report stays outside `MANIFEST.json`. The package directory must
permit writes ([ADR-0017](adr/0017-derive-the-traceability-report.md)).

## Locks and concurrency

[transaction.mjs](../core/storage/transaction.mjs) uses nonblocking
`flock` on directory descriptors. The kernel releases a lock when the
descriptor closes.

- Project validation and the export snapshot use a shared lock on `.agents/`.
  Decisions and draft saves use an exclusive lock.
  [`updateSessions`](../orchestrator/sessions.mjs) reads, changes, and
  saves session data under one exclusive lock. It retries brief conflicts.
- The lock on `.agents/runs/<runId>/` covers the entire turn.
  A concurrent turn on the same run fails with `IDEA2GO-STATE-005`.
  The orchestrator releases the project lock before the agent request
  ([ADR-0008](adr/0008-directory-flock-mechanism-and-run-turn-lock.md)).

## External dependencies and constraints

- The kit requires Bun 1.4 or later. Native file operations use
  `libSystem` on macOS or `libc.so.6` on Linux.
- [secure-fs.mjs](../core/storage/secure-fs.mjs) rejects symbolic links,
  hard links, and special files during orchestrator access to the workspace.
  The agent process depends on its own permissions.
  Qwen Code requires a verified filesystem sandbox. ZCode cannot resume
  native sessions. See the [security model](SECURITY_MODEL.md) and
  [agent compatibility](AGENT_COMPATIBILITY.md).
- [Idea2Go Workspace](../Idea2Go-Workspace/ARCHITECTURE.md) is a separate
  VS Code extension. It reads project state and uses its own Codex client.

## Build and validation

- Run `bun install` at the repository root for the DOM tests.
  `bun run test` runs unit, contract, integration, and wizard tests.
  Export tests require Node.js on `PATH`.
- After changes to the wizard, run `bun install --frozen-lockfile` and
  `bun run build` in [tui/](../tui/). Include `tui/dist/installer.mjs`
  in the distribution.
- Stage new distribution files before you run `bun run manifest:update`
  at the root. [update-manifest.mjs](../update-manifest.mjs) reads paths
  from the Git index and hashes file contents on disk. In-place cleanup
  removes only files that match [distribution-manifest.json](../distribution-manifest.json).
