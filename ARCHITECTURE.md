# Architecture

## Overview

This repository packages Idea2Go, a project-local Codex workflow package for a human-controlled Specification-Driven Development (SDD) workflow. Version 1 has three ordered stages: `idea`, `requirements`, and `tasks`.

The system deliberately separates content generation from workflow control:

- Three localized Codex skills author Markdown artifacts; the IDEA skill develops the user's intent through an interactive interview, while two localized decision skills expose explicit approval and rejection invocations.
- Locale-neutral JavaScript runtime code parses decision invocations, resolves them against `STATUS.json.currentStage` or an explicit stage to reopen, validates artifacts, changes workflow state, and enforces write policy.
- The human is the only source of state-changing skill invocations. Conversational approval is never interpreted as a transition.

The installed project state lives in `.agents/STATUS.json`; each stage entry names its generated artifact. Validated traceability links live beside it in `.agents/TRACE.json`; generated specifications live in `docs/`. The installer creates service files under `.agents/` and the selected Codex model configuration in `.codex/config.toml`, but it does not create `docs/` or any artifact.

## Repository structure

| Path | Responsibility |
| --- | --- |
| [`install.sh`](install.sh) | User-facing macOS/Linux installer. Checks Bun, offers its installation or upgrade when needed, and forwards selections to the Bun installer. |
| [`install.mjs`](install.mjs) | Bun installation entry point. Collects or accepts the locale, model, reasoning effort, and Internet-search permission, installs into the selected project, and prints the localized post-install quick reference. |
| [`installer-lib.mjs`](installer-lib.mjs) | Selection validation, preflight checks, staged project configuration, resources and skill assembly, rollback, and manifest-checked distribution cleanup. |
| [`update-manifest.mjs`](update-manifest.mjs) and [`distribution-manifest.json`](distribution-manifest.json) | Maintainer command and versioned SHA-256 reference for tracked distribution files eligible for cleanup. |
| [`common/config/`](common/config) | Locale-neutral initial `STATUS.json` and `TRACE.json`. |
| [`common/plugin/`](common/plugin) | Source hook definition, runtime, workflow definition, and schemas shared by every locale; the source directory name is retained for import stability. |
| [`locales/en/`](locales/en) and [`locales/ru/`](locales/ru) | Localized skills, templates, display metadata, and runtime messages. |
| [`tests/`](tests) | Unit, installer, hook, controller, traceability, and Codex CLI integration tests. |

Installation copies `common/plugin/{runtime,schemas,workflow}` and the selected locale's `templates/` and `messages/` into `.agents/idea2go/`. Exactly five localized skills, including `agents/openai.yaml` and `allow_implicit_invocation: false`, go into `.agents/skills/`. The installer creates `.agents/STATUS.json`, `.agents/TRACE.json`, `.agents/config.json`, `.codex/hooks.json`, `.codex/config.toml`, and `Idea2Go-Validator`. It returns `targetRoot`, `resourceRoot`, `skillsRoot`, `hooksPath`, `codexConfigPath`, and `validatorPath`; no marketplace path is returned. The Idea2Go config retains locale and independent `webSearch.<stage>` booleans; the Codex config contains only the selected model and effort. Runtime modules stay at their existing source paths. Internal `pluginRoot` parameters and `PLUGIN_ROOT` still mean the resource root resolved relative to the runtime file; they do not depend on a Codex plugin API.

## Main runtime components

### Hook boundary

[`common/plugin/hooks/hooks.json`](common/plugin/hooks/hooks.json) is the generator input for two project command hooks. Its `command` fields are handler paths relative to the resource root, not executable shell commands. The installer preserves events, matcher, timeout and status messages, and substitutes shell-quoted canonical absolute paths to the installing Bun executable and final handlers in `.codex/hooks.json`:

- `UserPromptSubmit` invokes [`user-prompt-submit.mjs`](common/plugin/runtime/user-prompt-submit.mjs). Non-Idea2Go prompts continue normally. The closed grammar in [`command-parser.mjs`](common/plugin/runtime/command-parser.mjs) accepts the short `$idea2go-approve` and `$idea2go-reject` forms with the old qualified forms accepted only for compatibility; valid inputs are executed and blocked from reaching the model, while malformed decision candidates are rejected.
- `PreToolUse` invokes [`pre-tool-use.mjs`](common/plugin/runtime/pre-tool-use.mjs) for `Bash`, `apply_patch`, `Edit`, and `Write`. It fails closed when it cannot prove a write is safe, permits only the current draft artifact, rejects artifact deletion or moves, and accepts only a conservative set of read-only shell commands.

Both hooks receive JSON on standard input and return Codex hook JSON on standard output. Hook trust remains under Codex and user control.

### Workflow controller and state machine

[`controller.mjs`](common/plugin/runtime/controller.mjs) coordinates every decision invocation. It finds the project root, loads workflow and localized runtime data, resolves a decision without an explicit stage to `STATUS.json.currentStage`, validates relevant artifacts, asks the state machine for the next state, and persists it.

[`state-machine.mjs`](common/plugin/runtime/state-machine.mjs) implements the only state-changing rules:

| Action | Required state | Result |
| --- | --- | --- |
| `reject` | `draft` | Current stage remains editable in `draft`. |
| `approve` | `draft` | The artifact is validated and frozen, the current stage becomes `approved`, and the declared next stage becomes `draft`. |
| `reopen` (internal action for `$idea2go-reject <stage>`) | `approved` | The selected stage becomes the current `draft`; every later stage becomes `locked`. Earlier approvals and all document bytes remain intact. |

The last stage can end in `approved`. Earlier stages must be approved, later stages must be locked, and the current stage must be `draft` unless the final stage is already `approved`. These cross-stage invariants are checked by [`status-store.mjs`](common/plugin/runtime/status-store.mjs), not only by the transition function.

Reopening works both after completion and with a later unfinished draft, including reopening
an earlier approved stage during revision. Every later stage must pass ordinary approval
again; saved dependent documents are checked and revised when their stage becomes draft.

[`common/plugin/workflow/workflow.json`](common/plugin/workflow/workflow.json) declares stage order and each stage's skill, artifact, template, schema, identifier prefix, and successor:

| Stage | Artifact | Identifier prefix |
| --- | --- | --- |
| `idea` | `docs/IDEA.md` | `EXP` |
| `requirements` | `docs/REQUIREMENTS.md` | `REQ` |
| `tasks` | `docs/TASKS.md` | `TASK` |

### Status, trace, and identity persistence

[`status-store.mjs`](common/plugin/runtime/status-store.mjs) treats `.agents/STATUS.json` as the source of truth. Each `stages.<id>.artifact` value must match the corresponding workflow artifact. Reads validate both [`status.schema.json`](common/plugin/schemas/status.schema.json) and workflow-level invariants. Mutations use an exclusive `STATUS.json.lock`, compare the expected revision, increment it exactly once, write and sync `STATUS.json.tmp`, then atomically rename it over `STATUS.json`. The containing directory is also synced on non-Windows systems.

[`trace-store.mjs`](common/plugin/runtime/trace-store.mjs) owns `.agents/TRACE.json`. The file stores normalized adjacent-stage edges as `{ "source": "EXP-001", "target": "REQ-001" }` and `{ "source": "REQ-001", "target": "TASK-001" }`. Reads validate [`trace.schema.json`](common/plugin/schemas/trace.schema.json), reject duplicate or non-adjacent links, and compare the stored set with relationships derived from approved artifacts. Writes use a synced temporary file and atomic rename. Approval replaces the graph through the approved stage; rejection leaves the current draft's links absent while retaining links owned by earlier approved stages.

Each stage keeps a version 1 identity registry with `maxIssued`, `activeIds`, `retiredIds`, and a SHA-256 `approvalDigest`. [`identity-registry.mjs`](common/plugin/runtime/identity-registry.mjs) allows gaps for all prefixes: `EXP-002` or `EXP-001, EXP-003` can be approved without renumbering or rewriting artifacts or references. Approval records exactly the artifact's active IDs and sets `maxIssued` to the maximum of its previous value and the approved ID numbers, not the record count. It preserves registered retired IDs and retires previously active IDs now absent; skipped numbers are not automatically retired. IDs new to the saved registry must exceed its previous `maxIssued`, and registered retired IDs cannot be reused.

Registry integrity accepts both existing contiguous version 1 registries and sparse registries, while rejecting invalid numbers, numeric duplicates, active/retired overlap, and numbers above `maxIssued`. The proposed registry is checked before state or trace writes. Digest checks continue to detect changes to approved artifacts. Rejection keeps the current stage in draft without registering its IDs. The runtime does not keep a complete history of draft edits, so it cannot deterministically detect deletion and reuse before the first approval.

Reopening preserves `maxIssued`, `activeIds`, and `retiredIds` on every stage and clears
`approvalDigest` on the selected and all later stages. A locked stage may have ID history
but cannot have an approval digest; all other registry checks remain in force. IDs are
registered only on approval, using the existing retirement and increasing-number rules.
`removeStageLinks()` removes every edge touching the reopened or later stages, retaining
only relationships between stages that stay approved. Ordinary STATUS write failures,
including revision conflicts, restore the original TRACE bytes through the existing
atomic writer, preserving noncanonical whitespace too. This uses the existing lock and
per-file writes, with no new persistent files or transaction system; `schemaVersion` stays 1.

### Artifact and traceability validation

[`validator.mjs`](common/plugin/runtime/validator.mjs) validates the requested stage and every preceding stage. It:

1. Resolves artifact paths without allowing project escape or symbolic links.
2. Parses the localized Markdown against its canonical localized template.
3. Validates the parsed model against the stage schema.
4. Validates cross-artifact references and coverage.
5. Computes artifact digests, entity ID sets, and normalized trace links for persistence and freeze checks.

[`artifact-parser.mjs`](common/plugin/runtime/artifact-parser.mjs) requires the template's level-one and level-two headings, non-empty mandatory sections, replaced placeholders, correctly formed record headings, and localized field labels in template order. It converts the Markdown records into locale-neutral models.

[`traceability.mjs`](common/plugin/runtime/traceability.mjs) rejects duplicate and dangling identifiers. Requirements must reference known expectations. Tasks must reference known requirements, report the exact transitive expectation set, and collectively cover every requirement. The same validated models produce the persisted `EXP → REQ` and `REQ → TASK` edge list, so `TRACE.json` does not rely on the human-readable Markdown tables.

Schemas are evaluated by the dependency-free subset implementation in [`schema-validator.mjs`](common/plugin/runtime/schema-validator.mjs).

### Skills and localization

The five localized skills under [`locales/`](locales) all disable implicit invocation in `agents/openai.yaml`. The three authoring skills check `STATUS.json`, read `config.json` and the installed template, apply the current stage's Internet-search policy, and limit themselves to one stage artifact. The two universal decision skills, `$idea2go-approve` and `$idea2go-reject`, provide discoverable explicit entry points; `UserPromptSubmit` intercepts them before model processing, and the deterministic runtime remains the enforcement layer.

The localized [`idea2go-idea` skills](locales/en/skills/idea2go-idea) enforce a problem-first discovery flow. After precondition checks, the first user-facing message only asks for a plain-language account of the idea; no artifact write or Internet research happens before the answer. The skill then restates the intent, checks for a proposed solution that obscures the underlying problem, and interviews in bounded rounds covering the core idea, working scenarios, boundaries, alternatives, and observable outcomes. Schedule, budget, predetermined implementation choices, and scale are explored only when the user's account raises them. When enabled for the stage, focused Internet research can test assumptions and reveal existing alternatives, but its findings remain distinct from user requirements.

The localized IDEA templates include a mandatory `Considered Alternatives` / `Рассмотренные варианты` section. Proposed and rejected solutions are recorded there with their rationale; scenario-derived expectations continue to use stable `EXP-*` identifiers because the runtime has no separate user-story entity type.

Locale selection happens once at installation. English and Russian installations share stage IDs, state names, file names, schemas, runtime code, and traceability identifiers. Only skills, templates, metadata, and user-facing messages differ.

## Data flow

### Decision invocation

1. The human submits exactly `$idea2go-approve`, `$idea2go-reject`, or `$idea2go-reject idea|requirements|tasks` (one stage), either as plain text or by selecting the corresponding Idea2Go skill in Codex. No additional confirmation is requested.
2. `UserPromptSubmit` receives the short command (legacy qualified forms remain compatible), recognizes the candidate, and loads the workflow definition.
3. The command parser maps argument-free forms to `approve` or `reject`, and reject with a stage argument to internal `reopen`. Qualified reject supports the same argument. Incorrect case, unknown stages, extra arguments or text, and approve with arguments are rejected.
4. The controller reads and validates `STATUS.json` and `TRACE.json`. State-changing commands are rejected in `bypassPermissions` mode.
5. The controller uses `STATUS.json.currentStage` for argument-free commands and the specified stage for `reopen`. For `approve`, the validator parses all artifacts through the current stage, checks earlier approved artifacts and stored links, then records IDs, the content digest, and normalized links in `TRACE.json`. For `reopen`, it validates through the last currently approved stage, checks every approved digest and the complete saved TRACE before any write. The linear invariant makes approved stages a prefix, so incomplete draft and locked artifacts are excluded.
6. Reject and reopen remove links touching the selected stage or any later stage from `TRACE.json`; ordinary STATUS write failures restore the previous trace bytes before the command exits.
7. The next status is committed under the revision lock.
8. The hook returns a localized result and blocks the original control command from model processing.

### Artifact authoring

1. The human explicitly invokes the skill for the current stage.
2. The skill reads `STATUS.json`, its `webSearch.<stage>` value from `config.json`, the existing artifact if present, and the installed template.
3. When the value is `true`, focused research is required and material findings use direct sources; when it is `false`, the skill does not use Internet search during that stage.
4. For the IDEA stage, the skill first requests a plain-language account and waits for the user before restating, interviewing, or researching the idea.
5. Once the user recognizes the restated intent and every goal has an observable outcome, the skill writes the collected problem, expectations, alternatives, constraints, assumptions, boundaries, and open questions into `docs/IDEA.md`.
6. During a draft, `PreToolUse` permits the active artifact path and denies other writes it observes. The model can edit content but cannot transition state.
7. A later explicit `$idea2go-approve` invocation performs deterministic validation, freezes the current artifact, and advances the workflow; `$idea2go-reject` leaves it in draft.

### Installation

1. With no arguments, [`install.sh`](install.sh) prints an example command and asks whether to continue interactively; refusal, Enter, or EOF exits before setup. With arguments or after confirmation, it checks the operating system, locates Bun 1.4+, and asks permission before installing or upgrading Bun. Installation never invokes Codex.
2. [`install.mjs`](install.mjs) accepts the target (defaulting to the current directory) and accepts or asks for the locale, model, compatible reasoning effort, and Internet-search permission.
3. [`installer-lib.mjs`](installer-lib.mjs) canonicalizes the target and validates selections and owned paths before writing. Existing `.agents/`, `.agents/skills/`, and `.codex/` parents must be ordinary directories. Only owned resource/state/config files, the five skill directories, and the Validator conflict. A legacy `.agents/plugins/idea2go-workflow` installation stops with an explicit no-migration error; no global registration is changed.
4. The installer assembles all resources, selected localized files, model config, and generated project hooks in a temporary directory inside the target. The generated commands reference final paths, including correctly quoted spaces, Cyrillic text, and apostrophes.
5. A second preflight precedes commit. Staged targets are renamed into place; a partial commit rolls back only its targets and removes only empty parent directories it created. In-place installation keeps the existing special backup/restore handling for the distribution's own `.codex/config.toml`. There is no user-config merge.
6. Successful transactional in-place installation is followed by cleanup using the shipped `distribution-manifest.json`. Before deleting anything, the installer validates the complete schema version 1 manifest, unique canonical relative paths within fixed cleanup areas, and SHA-256 syntax. Only listed regular files with matching hashes are unlinked; changed files, unknown content, and symlinks are preserved. Parent directories are checked with `lstat`, and only empty directories associated with listed files are removed using `rmdir`. The manifest, installed `.agents/` and `.codex/` trees, `README.md`, `LICENSE`, and `.git/` remain. Invalid or missing manifests skip cleanup with a warning. Failed transactions and external installations do not clean distribution sources.
7. Cleanup returns `{ removed, preserved, warnings }`. The CLI reports paths to the installed resources, skills, hooks, configuration and Validator, followed by counts, warnings, and localized workflow instructions. Users open a new session, verify project trust, and review both hook definitions with `/hooks`. The installer does not grant trust.

## Key design decisions

- **Deterministic governance:** authoring skills can propose content only. Exact decision-skill invocations and JavaScript transition code own state.
- **Problem-first IDEA discovery:** the IDEA skill requires the user to explain the intent before it investigates or writes, separates the underlying task from proposed solutions, and asks about delivery circumstances only when the user introduces them.
- **Defense in depth:** prompt instructions constrain model behavior, hooks constrain observed tool calls, path checks reject traversal and symbolic links, and digests detect edits to frozen artifacts.
- **Declarative stage order:** the workflow file drives stage lookup, successors, artifact paths, schemas, and `currentStage` decision targeting. Runtime semantic parsers still define the three v1 record shapes.
- **Localized presentation, stable data:** language-specific assets are selected mechanically at install time while persisted identifiers and runtime semantics remain language-neutral.
- **Crash-resistant runtime writes:** exclusive transition locking, optimistic status revisions, synced temporary files, atomic per-file renames, and trace rollback on ordinary status-write failure avoid partially written runtime JSON.
- **No runtime package dependencies:** the package uses Bun's built-in Node.js compatibility modules and an in-repository schema subset, reducing installation surface and keeping hooks self-contained.

## External dependencies and integrations

- Bun 1.4.0 or newer is required by [`package.json`](package.json) and enforced by the installer.
- Codex provides native project skill discovery, project configuration, hook execution and trust, and the hook payload/response contract; no marketplace or plugin cache is involved. See [skills](https://learn.chatgpt.com/docs/build-skills) and [hooks](https://learn.chatgpt.com/docs/hooks).
- The installer and deterministic runtime have no third-party package dependencies and make no network calls during normal operation. Each authoring skill separately instructs Codex whether to perform focused Internet research according to `.agents/config.json`; this policy does not remove the network tool itself.
- The integration tests expect a `codex` executable with `skills/list`, `hooks/list`, and project hook support (verified with 0.151.0), plus permission to listen on loopback, and use a temporary `CODEX_HOME` so they do not change the developer's normal Codex configuration.

## Build and validation notes

There is no compilation or bundling step. Run these checks from the repository root:

- `bun test` runs the complete Bun test suite.
- `bun run test:unit` runs the non-integration tests in `tests/*.test.mjs`.
- `bun run test:integration` uses the real Codex app-server to inspect project skills and both hook definitions, approve exact hook hashes in a disposable profile, and run actual prompt/tool events through installed handlers. A scripted loopback Responses endpoint supplies authoring patches and the untrusted decision-skill response; it tests host wiring and fallback instruction delivery, not a remote model's reasoning.
- `bun run manifest:update` builds the versioned cleanup reference from Git-tracked regular files in the allowed distribution areas, using their current working-tree bytes. Add new files to Git tracking first, run the command after all source/test/documentation changes, then review and commit the manifest together with the distribution. Installation never invokes this generator.

Run the interactive installer from a target project with `/path/to/install.sh`. Direct `bun /path/to/install.mjs` remains available and supports `--locale`, `--model`, `--reasoning-effort`, and `--web-search` for non-interactive use.

The test helpers install isolated English or Russian projects in temporary directories. Tests cover exact short and plugin-qualified decision parsing, legal and illegal transitions, status concurrency, identifier lifetime, persisted trace links, hook write policy, transactional installation, localized IDEA interview invariants and templates, localized post-install output, and Codex CLI compatibility.

When changing a schema, template, or workflow entry, update both locales and the relevant parser/tests together. The localized templates are part of validation behavior, not documentation examples.

## Known constraints

- Hook commands contain absolute Bun and handler paths. Moving a project or Bun requires manually updating `.codex/hooks.json` and reviewing the new hook hashes.
- Codex parent-directory discovery follows Git repository boundaries. Start from the installed root for projects without Git; the installer does not initialize Git or change global discovery settings.
- Legacy plugin installations are not migrated. Disable old Idea2Go in the active profile before enabling project hooks to prevent duplicate processing; follow the manual transition in [README.md](README.md).
- Revision invalidates every later approval; there is no selective impact analysis, document versioning, snapshot restoration, or automatic editing of dependent artifacts. The standalone Validator still checks all existing documents and can report stale dependent references during revision; approve checks only through the current stage.
- Adding a stage is not purely a workflow JSON change. The initial `STATUS.json`, status schema, localized assets, artifact schema, and—when introducing a new record shape or prefix—the artifact parser must also change.
- The repository schema validator implements only the JSON Schema keywords used by the checked-in schemas; it is not a general Draft 2020-12 implementation.
- The hook guard observes only the Codex tool events and command forms configured in `hooks.json`. It is not an operating-system sandbox. External filesystem changes to approved artifacts are detected by digest checks during a later approval or reopening transition.
- The strict `PreToolUse` policy denies filesystem-changing shell commands throughout an installed Idea2Go project and allows matched writes only to the current artifact while its stage is in `draft`, including a reopened stage. After final approval, matched write tools remain read-only until an approved stage is explicitly reopened.
- An abrupt process termination can leave `STATUS.json.lock`; recovery currently requires confirming no transition is running and removing the stale lock manually.
- Installation is create-only. Existing owned targets, including `.codex/config.toml`, cause preflight failure; there is no config merge, upgrade, repair, or uninstall flow. The only exception is the distribution's own `.codex/config.toml` during an in-place copied-distribution install; it is transactionally replaced with the selected model configuration.
- Cleanup hashes detect changes against the shipped reference; the manifest is not a signed authenticity guarantee. Cleanup assumes no concurrent filesystem mutation: parent and file checks reduce races but path-based filesystem calls cannot make checking and deletion atomic. Stale hashes conservatively preserve files, so changed documentation, metadata, user files, links, and their directories can remain after installation.
- Mandatory Markdown headings and record fields must match the selected locale's template exactly. The semantic traceability graph is derived from record reference fields; the human-readable traceability section itself is not cross-checked against that graph.
