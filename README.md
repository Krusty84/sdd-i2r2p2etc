# Human-Controlled Idea2Go Workflow for Codex CLI

A repository-local Codex plugin for deterministic, human-governed Specification-Driven Development.

## Features

- Guides specifications through explicit `idea`, `requirements`, and `tasks` authoring skills.
- Develops the IDEA through a mandatory plain-language opening, focused interview rounds, scoped Internet research, explicit alternatives and boundaries, and observable success criteria.
- Keeps stage transitions under human control with exact `$idea2go-approve` and `$idea2go-reject` invocations, including the plugin-qualified forms emitted when those skills are selected through Codex.
- Exposes the current stage, revision, stage states, and artifact paths in `.agents/STATUS.json`.
- Validates artifact structure, schemas, cross-stage references, transitive traceability, and requirement coverage on approval.
- Installs the argument-free `Idea2Go-Validator` utility for read-only artifact validation outside Codex sessions.
- Persists validated `EXP-*` → `REQ-*` → `TASK-*` relationships in the runtime-owned `.agents/TRACE.json` file.
- Preserves stable `EXP-*`, `REQ-*`, and `TASK-*` identifiers and detects changes to frozen artifacts.
- Restricts Codex writes to the active draft artifact while protecting workflow state and approved documents.
- Supports English and Russian content without changing skill names, filenames, workflow states, or traceability identifiers.
- Checks Codex and Bun, asks for the model, reasoning effort, and Internet-search permission, then installs transactionally under `.agents/` and `.codex/` and registers through a repository-local Codex marketplace.

## Installation

Run the interactive installer from the target project:

```sh
/path/to/idea2go/install.sh
```

If the complete Idea2Go distribution was copied into the target project, run its local
`./install.sh`. After the files are installed and Codex registration succeeds, this in-place
mode automatically removes only regular files listed in the shipped
`distribution-manifest.json` whose SHA-256 still matches the reference. Eligible paths are
files under `tests/`, `common/`, and `locales/`, plus `install.mjs`, `install.sh`,
`installer-lib.mjs`, `update-manifest.mjs`, `package.json`, `ARCHITECTURE.md`, and
`HOW_TO_ADD_A_NEW_STAGE.md`. Directories belonging to these files are removed only when empty.

Changed files, unknown files and directories, and symbolic links remain. For example, your
test in `tests/`, extra files in `common/` or `locales/`, and edited package metadata or
development documentation survive installation, along with their containing directories.
Cleanup never follows symbolic links, including links in parent directories. The installed
plugin under `.agents/plugins/idea2go-workflow/` retains only the selected locale.
`README.md`, `LICENSE`, `distribution-manifest.json`, `.git/`, unrelated project files, and
the installed `.agents/` and `.codex/` trees are kept. The installer reports removed and
preserved paths as counts and prints any cleanup warnings.

The entire manifest is validated before any deletion. If it is missing, unreadable, or
invalid, all cleanup is skipped with a warning; the installed plugin remains available.
If Codex registration fails, the distribution sources are also kept; use the printed manual
registration commands. Running an installer located outside the target project never cleans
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
and stops without modifying the project when that file or another Idea2Go-owned target already
exists. In in-place mode only, the copied distribution's own `.codex/config.toml` is replaced
transactionally by the selected values.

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

The stage states are `locked` (not available yet), `draft` (editable and awaiting a decision), and `approved` (accepted and immutable). Conversational phrases such as “looks good” never approve an artifact; only an explicit `$idea2go-approve` invocation changes the state. Both decision skills apply to the stage named by `currentStage` in `.agents/STATUS.json`.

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
