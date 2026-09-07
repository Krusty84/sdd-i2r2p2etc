# Human-Controlled Idea2Go Workflow for Codex CLI

A project-local Codex workflow package for deterministic, human-governed Specification-Driven Development.

## Features

- Guides specifications through explicit `idea`, `requirements`, and `tasks` authoring skills.
- Develops the IDEA through a mandatory plain-language opening, focused interview rounds, scoped Internet research, explicit alternatives and boundaries, and observable success criteria.
- Keeps stage transitions under human control with exact `$idea2go-approve` and `$idea2go-reject` invocations.
- Reopens an approved stage with `$idea2go-reject idea|requirements|tasks`, preserving documents and ID history while requiring approval of every later stage again.
- Exposes the current stage, revision, stage states, and artifact paths in `.agents/STATUS.json`.
- Validates artifact structure, schemas, cross-stage references, transitive traceability, and requirement coverage on approval.
- Installs the argument-free `Idea2Go-Validator` utility for read-only artifact validation outside Codex sessions.
- Persists validated `EXP-*` → `REQ-*` → `TASK-*` relationships in the runtime-owned `.agents/TRACE.json` file.
- Preserves stable `EXP-*`, `REQ-*`, and `TASK-*` identifiers and detects changes to frozen artifacts.
- Restricts Codex writes to the active draft artifact while protecting workflow state and approved documents.
- Supports English and Russian content without changing skill names, filenames, workflow states, or traceability identifiers.
- Checks Bun, asks for the language, model, reasoning effort, and Internet-search permission, then installs project skills and hooks transactionally under `.agents/` and `.codex/` without plugin registration.

## Installation

Installation needs macOS or Linux and Bun 1.4+. `install.sh` offers to install or update Bun
when necessary. Codex is needed to use the workflow and run integration tests; the installer
never executes Codex or changes its global configuration, registrations, or plugin cache.

Run the interactive installer from the target project:

```sh
/path/to/idea2go/install.sh
```

Without arguments, the script first prints an example command with all installation options
and asks whether to continue interactively. Answer `y` to start; `n`, Enter, or end of input
exits before environment checks or installation. Supplying arguments skips this question.

If the complete Idea2Go distribution was copied into the target project, run its local
`./install.sh`. After the transactional installation succeeds, this in-place
mode automatically removes only regular files listed in the shipped
`distribution-manifest.json` whose SHA-256 still matches the reference. Eligible paths are
files under `tests/`, `common/`, and `locales/`, plus `install.mjs`, `install.sh`,
`installer-lib.mjs`, `update-manifest.mjs`, `package.json`, `ARCHITECTURE.md`, and
`HOW_TO_ADD_A_NEW_STAGE.md`. Directories belonging to these files are removed only when empty.

Changed files, unknown files and directories, and symbolic links remain. For example, your
test in `tests/`, extra files in `common/` or `locales/`, and edited package metadata or
development documentation survive installation, along with their containing directories.
Cleanup never follows symbolic links, including links in parent directories. The installed
resources under `.agents/idea2go/` and skills under `.agents/skills/` retain only the selected locale.
`README.md`, `LICENSE`, `distribution-manifest.json`, `.git/`, unrelated project files, and
the installed `.agents/` and `.codex/` trees are kept. The installer reports removed and
preserved paths as counts and prints any cleanup warnings.

The entire manifest is validated before any deletion. If it is missing, unreadable, or
invalid, all cleanup is skipped with a warning; the installed package remains available.
Failed installations keep the distribution sources. Running an installer located outside the target project never cleans
either the target's distribution-like paths or the installer's source tree.

Distribution maintainers: after completing all source, test, and documentation changes,
add new distribution files to Git tracking and run `bun run manifest:update` in the
distribution repository. Review and commit `distribution-manifest.json` with those changes.
The command selects tracked regular files in the allowed cleanup areas and hashes their
current working-tree content, excluding untracked files and Git symlinks. The manifest has
`schemaVersion: 1` and a `files` array of `{ "path": "relative/path", "sha256": "..." }`
records; hashes use 64 lowercase hexadecimal characters and paths use `/` separators.
The installer only reads this reference; it never generates or updates it from a target
project. Do not regenerate the reference from a user's installed or modified project.

The installer asks for the content language, Codex model, supported reasoning effort, and whether all authoring stages may use focused Internet search. For a non-interactive installation, pass the target project directory and every selection explicitly:

```sh
/path/to/idea2go/install.sh \
  --target /path/to/target-project \
  --locale en \
  --model gpt-5.6-sol \
  --reasoning-effort high \
  --web-search true
```

The selected model and effort are written to `.codex/config.toml`. Installation is create-only
and stops before writing if `.codex/config.toml`, `.codex/hooks.json`, `.agents/idea2go`, one of
the five Idea2Go skill directories, an Idea2Go state/config file, or `Idea2Go-Validator` already
exists. Existing ordinary `.agents/skills/` and `.codex/` directories and unrelated content
are allowed. User configurations are not merged. In in-place mode only, the copied distribution's own `.codex/config.toml` is replaced
transactionally by the selected values.

## Installed layout and trust

```text
<project>/
├── .agents/
│   ├── STATUS.json
│   ├── TRACE.json
│   ├── config.json
│   ├── idea2go/
│   │   ├── runtime/
│   │   ├── schemas/
│   │   ├── workflow/
│   │   ├── templates/
│   │   └── messages/
│   └── skills/
│       ├── idea2go-idea/
│       ├── idea2go-requirements/
│       ├── idea2go-tasks/
│       ├── idea2go-approve/
│       └── idea2go-reject/
├── .codex/
│   ├── config.toml
│   └── hooks.json
└── Idea2Go-Validator
```

Codex discovers the five [project skills](https://learn.chatgpt.com/docs/build-skills) in
`.agents/skills/` and loads [project hooks](https://learn.chatgpt.com/docs/hooks) beside its
configuration. There is no plugin manifest, marketplace, registration command, or installed
`.agents/plugins/idea2go-workflow/` directory.

After installation, open a **new Codex session in the project**, verify that the project is
trusted, then use `/hooks` to review and trust both Idea2Go definitions: `UserPromptSubmit`
and `PreToolUse`. Project trust and hook trust are separate; installation grants neither.
Before hook trust, approval is not applied and the decision skill asks you to check trust
and retry. For startup from a subdirectory, use a Git project so Codex discovers the parent
project's skills and configuration. In a directory without Git, start Codex at the installed
project root. The installer does not initialize Git or alter global root-discovery settings.

Hook commands contain shell-quoted, canonical absolute paths to the Bun executable used for
installation and the installed handlers. They do not rely on `PATH`, plugin variables, or
the shell's working directory. **After moving an installed project**, update the handler
paths in `.codex/hooks.json`, start a new session, and review/trust the changed definitions.
If Bun moves, update its executable path too. Automatic relocation is not supported.

## Manual transition from the old plugin format

Automatic migration is not supported. If the old local Idea2Go plugin is detected, installation
stops without changing its files, `STATUS`, `TRACE`, or documents.

1. Back up the old project, including `.agents/`, `.codex/`, and `docs/`.
2. Disable the old Idea2Go plugin in every Codex profile you will use for this project **before
   enabling the new hooks**. Otherwise old and new hooks may process the same command twice.
   The installer never disables or removes global registrations.
3. Install the new format in a fresh project directory or checkout and verify the installed
   locale and hook trust. Keep the old installation and its state as a separate backup.
4. For the supported fresh workflow, bring reviewed artifact content through the stages in
   order and approve each explicitly. Preserving an in-progress state requires a separately
   reviewed manual transfer of matching state, trace, documents, and locale; the installer
   does not perform or validate such a migration. Do not overwrite a new installation with
   the entire old `.agents/` or `.codex/` tree.

## Using the workflow

Enter every `$idea2go-*` invocation in the Codex chat for the installed project. Do not run it in the terminal. Each decision skill invocation must be the entire message, in lowercase, with no extra text.

For each stage, use the same decision loop:

1. Send `$idea2go-idea` to create or revise `docs/IDEA.md`.
2. Read the artifact while it remains editable in `draft`.
3. Send one of these separate messages:
   - `$idea2go-approve` validates and accepts the current artifact, freezes it, and unlocks the next stage.
   - `$idea2go-reject` keeps the current artifact in `draft`; invoke its authoring skill to revise it before making another decision.
4. Repeat the loop with `$idea2go-requirements`, then with `$idea2go-tasks`.

Read `.agents/STATUS.json` to inspect the current stage, revision, every stage state, and the corresponding artifact path.

The stage states are `locked` (unavailable for editing), `draft` (editable and awaiting a decision), and `approved` (accepted and frozen until explicitly reopened). Conversational phrases such as “looks good” never approve an artifact; only an explicit `$idea2go-approve` invocation approves it. Without an argument, both decision skills apply to the stage named by `currentStage` in `.agents/STATUS.json`. `$idea2go-approve` never accepts arguments.

### Revising an approved specification

Send one exact command: `$idea2go-reject idea`, `$idea2go-reject requirements`, or
`$idea2go-reject tasks`. The stage must already be `approved`. The command itself is the
decision; there is no second confirmation. Legacy qualified invocations such as
`$idea2go-workflow:idea2go-reject requirements` accept the same optional stage argument;
argument-free qualified approve/reject calls remain compatible. Unknown stages, extra
arguments, extra text, and incorrect case are rejected.

For example, after completing all stages, `$idea2go-reject requirements` leaves:

```text
idea: approved
requirements: draft
tasks: locked
currentStage: requirements
```

Earlier approvals remain intact, the chosen stage becomes the current draft, and every
later stage becomes locked, even if it was an unfinished draft. Revision increases once.
All Markdown documents remain byte-for-byte unchanged. Invoke the authoring skill named
in the result, review the draft, and approve it normally. Approving REQUIREMENTS unlocks
TASKS; use the saved TASKS document as the basis for checking references and making revisions.
Every later stage requires approval again, regardless of how small the change is. During
revision, another explicit reject with a stage argument can reopen an earlier approved stage.
Reopening draft or locked stages is an error.

Before reopening, the runtime validates all currently approved artifacts, compares their
approval digests, and checks stored TRACE links. External changes to approved documents
block the command. Incomplete draft and locked documents do not block this preflight.
The chosen and later stages retain `maxIssued`, `activeIds`, and `retiredIds`; their
`approvalDigest` values are cleared. TRACE retains only links between stages that remain
approved. A locked stage may therefore retain ID history, but no approval digest.
The next approval records removed previously approved IDs as retired, preserves surviving
IDs, and requires new numbers above `maxIssued`. Reopening never permits retired ID reuse.
Draft edits do not register IDs. No document snapshots or automatic dependent-document edits
are created. Commands remain disabled in `bypassPermissions` mode.

### Editing drafts

Relative `apply_patch` paths resolve from the tool's working directory (`cwd`), while the
active artifact path is relative to the project root. From `nested/`, use
`../docs/IDEA.md` (or its absolute path) to edit the root IDEA draft; `docs/IDEA.md`
would target `nested/docs/IDEA.md` and is denied. Targets outside the project, symbolic
links in the target or its parent directories, other files, approved artifacts, Delete,
Move, and patches mixing allowed and forbidden targets remain blocked.

Keep existing `EXP-*`, `REQ-*`, and `TASK-*` IDs when editing a draft. Gaps are allowed, with or without a preceding reject: `EXP-002` and `EXP-001, EXP-003` are valid sets. Approval does not renumber IDs or rewrite documents or references. New IDs must exceed the stage registry's saved `maxIssued`; approval updates this maximum by ID number, not record count. Registered retired IDs remain forbidden, and skipped numbers are not automatically retired.

The runtime records IDs on approval, not on each draft edit or reject. It does not retain a complete history of deletion and reuse before the first approval, so it cannot guarantee deterministic detection of such reuse. Authors must preserve ID stability using the available draft and conversation context.

## Validating artifacts outside Codex

Run the installed utility from the project root without arguments:

```sh
./Idea2Go-Validator
```

The utility finds the Idea2Go project from the current directory and validates every existing
workflow artifact through the latest stage found in `docs/`. It uses the installed localized
templates, JSON schemas, and cross-stage traceability rules. Missing future artifacts are
ignored, while a later artifact without its required earlier stages is rejected. The utility
is read-only: it does not approve stages or modify `.agents/STATUS.json` or `.agents/TRACE.json`.
It exits with status `0` on success and `1` on validation or project-discovery errors.

During revision it still checks every existing document. Between changing REQUIREMENTS
and adapting TASKS it may report temporarily stale task references; this is expected.
Approval checks only the current stage and its predecessors, so requirements can be
approved before those saved tasks are updated.

Approval and `Idea2Go-Validator` share the same deterministic checks for completeness,
structure, and links. For IDEA, REQUIREMENTS, and TASKS in either locale, they reject
unreplaced `<…>` placeholders, unchanged content instructions from the installed canonical
template, and fields or individual list items containing only `...` or `…`, even beside
filled items. Error `IDEA2GO-VALIDATION-002` identifies the section or record ID and the
problematic field, block, or list item. A failed approval leaves documents, STATUS, and
TRACE byte-for-byte unchanged; the standalone utility writes nothing.

Template instructions are compared as whole paragraphs or list items in the corresponding
section and record field, trimming outer whitespace and collapsing whitespace sequences.
Headings, field labels, sample IDs, and traceability table rows are excluded. A longer block
that mentions an instruction, ordinary sentences with ellipses, `x`, and appropriate
`None.` / `Нет.` answers remain allowed. These checks do not assess meaning or text quality,
require a minimum length, or impose a Given / When / Then format. Content review remains
the human reviewer's responsibility.

## Internet search by stage

Edit the `webSearch` values in `.agents/config.json` to control focused Internet research independently for each authoring stage:

```json
{
  "schemaVersion": 1,
  "locale": "en",
  "webSearch": {
    "idea": true,
    "requirements": true,
    "tasks": true
  }
}
```

The installer initially applies its single permission choice to all three values. Each stage reads its own value whenever its authoring skill is invoked. `true` makes focused Internet research part of that stage's workflow and completion criteria; `false` instructs the skill not to use Internet search during that stage. You can edit the values independently after installation.

This is an authoring-skill policy, not a global removal of Codex's network capability. The deterministic runtime and hooks do not make network calls themselves.
