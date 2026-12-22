# Idea2Go — agent-independent Specification-Driven Development

Idea2Go helps teams turn an idea into reviewed requirements and implementation
tasks with any supported AI agent. A deterministic local runtime owns the
workflow state; the agent only interviews you and drafts documents.

## What Is This?

An external orchestrator drives the agent CLI of your choice
(**Codex CLI**, **OpenCode**, **DeepSeek Harness**, **Qwen Code**, **ZCode**)
through every
stage: `idea -> requirements -> tasks`. The agent works in an isolated
workspace and never touches project state. Idea2Go validates each draft and
saves it into the project itself. Only you approve or reject a stage, from the
terminal, explicitly.

## Features

- Agent-independent SDD workflow with an external orchestrator; adapters for
  Codex CLI, OpenCode, DeepSeek Harness, Qwen Code and ZCode, plus a
  deterministic mock agent for tests.
- Develops the IDEA through a mandatory plain-language opening, focused
  interview rounds, scoped Internet research, explicit alternatives and
  boundaries, and observable success criteria.
- Lets you approve or reopen a stage in the terminal interface or the CLI.
  Agent text cannot change the stage.
- Names the stage of a command: `idea2go requirements approve`. The command
  operates only on that stage. It does nothing when the stage is not in the
  necessary state.
- Reopens an approved stage with `idea2go reject idea|requirements|tasks`,
  preserving author text and ID history while requiring approval of every
  later stage again.
- Switches the agent at any stage or inside a stage without losing
  documents, state, revisions, traceability, ID history or prior approvals;
  context is restored from Idea2Go data.
- Validates artifact structure, schemas, cross-stage references, transitive
  traceability and requirement coverage on approval; standalone validation
  via `idea2go validate` and `./Idea2Go-Validator`.
- Persists validated `EXP-* -> REQ-* -> TASK-*` relationships in the
  runtime-owned `.agents/TRACE.json`; stable identifiers, retired-ID
  protection, frozen-artifact digests.
- Transactional state writes with journal-based crash recovery; a next
  decision first finishes an interrupted one.
- English and Russian content without changing IDs, filenames, states or
  traceability.
- Least-privilege agents: isolated workspaces, per-agent permission
  mechanisms, no full-access modes, no secrets in project configuration.
  See [docs/SECURITY_MODEL.md](docs/SECURITY_MODEL.md).
- Adding a new agent requires one new adapter directory — no core, CLI or
  installer changes. See
  [docs/HOW_TO_ADD_A_NEW_AGENT.md](docs/HOW_TO_ADD_A_NEW_AGENT.md).

## Requirements

macOS or Linux, Bun 1.4+, system `flock`. The workflow itself needs one of
the supported agent CLIs installed and authenticated by you; the installer
detects what is available and never installs agents without consent. Qwen
Code needs a filesystem sandbox: the built-in sandbox on macOS, or
`tools.executionSandbox` in your Qwen Code settings on Linux.

## How to install

Run the bundled wizard from the target project in an interactive terminal.
No package installation is needed.

```sh
/path/to/idea2go/install.sh
```

The wizard always starts in English. Choose English or Русский for both
the interface and project documents. Accept the current folder or type
another existing path. Choose an agent, its model settings if supported,
and Internet search permission. Use ↑ and ↓ to select, Enter to accept,
Esc to go back and Ctrl+C to cancel. On the review screen, only Y or Д
(either case) starts installation.

Any argument selects the text CLI. It asks for missing settings. To use
the text prompts in the current folder, run the following command.

```sh
./install.sh --target .
```

Use `--locale ru` or `--locale en` to skip the language prompt. A run
without arguments also uses text prompts when input or output is redirected
or `TERM=dumb`. The same mode selection applies to `bun install.mjs`.

For unattended installation, supply all three required settings.

```sh
./install.sh \
  --target /path/to/target-project \
  --locale en \
  --agent codex \
  --web-search true
```

`--agent` accepts any shipped adapter id: `codex`, `opencode`,
`deepseek-harness`, `qwen-code`, `zcode`, `mock` (test-only). The installer
checks the configuration and installs transactionally.

During interactive setup, Codex supplies its visible models and the reasoning
levels for each model. OpenCode lists `provider/model` IDs in the target
project. Choose a model, enter an ID manually, or use the agent settings.
If the list is unavailable, empty, or takes longer than 10 seconds, setup
still offers manual entry and agent settings. Qwen Code uses these two
choices. DeepSeek Harness, ZCode and Mock skip the model prompt.

Choosing agent settings omits both overrides from `.agents/config.json`
and the CLI. Choosing the default effort saves only the model. Supplying
`--model` or `--reasoning-effort` skips both prompts and saves only the
values supplied. With `--locale`, `--agent` and `--web-search` set, setup
runs without prompts or a catalog query.

Each interactive model menu requests a fresh list. New models and levels
appear on the next installer run without updating Idea2Go. `idea2go start`
uses the saved configuration without looking up models.

If the complete Idea2Go distribution was copied into the target project, its
local `./install.sh` also removes only unchanged distribution files listed in
`distribution-manifest.json` after a successful installation; changed,
unknown and non-regular paths are preserved. The manifest is validated before
any deletion; if it is missing or invalid, cleanup is skipped with a warning.

To build the three terminal interfaces, run these commands from the repository root.
Add all new files and the three bundles in `tui/dist/` to the Git index
before you update the distribution manifest.

```sh
(cd tui && bun install --frozen-lockfile && bun run build)
git add tui
bun run manifest:update
bun run test
```

### Installed layout

```text
<project>/
├── idea2go                  CLI launcher (absolute paths, no PATH dependency)
├── Idea2Go-Validator        standalone read-only check
└── .agents/
    ├── STATUS.json  TRACE.json  TRANSACTION.json  config.json  sessions.json
    ├── runs/<runId>/workspace     isolated agent workspaces
    └── idea2go/                   the runtime kit (cli, core, orchestrator,
                                  adapters, schemas, templates, messages,
                                  instructions and tui/dist/ with
                                  orchestrator.mjs and validator.mjs)
```

`.codex/` directories and agent skills are not installed and not required.
Installation is create-only: existing owned targets abort it without changes.
Existing project data (documents, STATUS, TRACE, config) stays compatible —
see [docs/MIGRATION.md](docs/MIGRATION.md).

## How to use

Run `./idea2go` in an interactive terminal to open the current stage.
The interface uses the project language. It sends a request only when you
start a stage or send a message. The installed kit includes the interface
and its dependencies.

Press Esc to leave the input field. Your text stays in memory until you exit.
Use 1, 2 or 3 to view a stage. Use Tab or Shift+Tab to select an action.
Press Enter to run it. Use V to read the document and the arrow or page
keys to scroll. Use A to request approval or R to revise or reopen a stage.
Press Y or Д to confirm a decision. Press Esc to cancel.
After you approve the tasks, press Enter to open the export form.
Relative paths start at the project root. Select a new folder.
Press Ctrl+C to cancel a request or exit when idle.

For the text dialogue, use the CLI for each stage.

1. Run `./idea2go start` and talk to your agent (or
   `./idea2go start --message "..."` for a single turn). The agent interviews
   you, writes the draft in its isolated workspace, and Idea2Go validates and
   saves it into the project.
2. Review the saved document.
3. Decide in the terminal:
   - `./idea2go approve` — validates, freezes the artifact and unlocks the
     next stage;
   - `./idea2go reject` — keeps the current stage in draft for revision.
4. Repeat for `requirements`, then `tasks`.

Other commands:

```text
./idea2go init [--locale en|ru] [--agent <id>]   create project state only
./idea2go status                                   stage, revision, active agent
./idea2go validate                                 deterministic checks
./idea2go export ./spec                            export an approved specification
./idea2go <stage> start|approve|reject             bind the command to one stage
./idea2go reject idea|requirements|tasks           reopen an approved stage
./idea2go agents list|detect                       installed agents
./idea2go agents use <agent-id>                    switch agent anytime
./idea2go doctor                                   project + agents + config
```

Stage states are `locked`, `draft` and `approved`; the current stage, revision
and per-stage registries live in `.agents/STATUS.json`. Conversational
phrases cannot approve a stage. Confirm approval in the interface or run
`./idea2go approve`.
The agent never approves or rejects anything either: it does not even see
the workflow state.

### Check the project

Run `./Idea2Go-Validator` in a terminal to see the results in the project
language. The validator reads the project once. It does not change files,
start an agent or recover a transaction.

Use the up and down arrows to select a check. Press Enter to open it.
Use Tab or Shift+Tab to select an action. Use the left and right arrows
to move between errors. Press V to read the checked file. Use the arrow
or page keys to scroll. Press Esc to go back.

Use 0 for the summary and 1 to 4 for the idea, requirements, tasks and links.
Edit files in a separate editor. Press R to read the files again.
Press Q or Ctrl+C to exit.

Run `./Idea2Go-Validator check` for one text report. The validator also uses
this mode if you redirect input or output or set `TERM=dumb`.
It returns 0 on success and 1 on error. Use `./Idea2Go-Validator --help` for help.

### Naming the stage

Put the stage id before the command: `./idea2go idea start`,
`./idea2go requirements start --message "..."`, `./idea2go tasks reject`.
The command operates only on that stage.

| Stage state | `start` | `approve` | `reject` |
|---|---|---|---|
| `locked` | Error | Error | Error |
| `draft` | Dialogue with the agent | Approval | Stage stays in draft |
| `approved` | Error | Error | Stage is reopened |

A command without a stage id operates on the current stage.
`./idea2go tasks reject` and `./idea2go reject tasks` are the same command
for an approved stage.

### Switching agents

Run `./idea2go agents use opencode` at any moment. Documents, state,
revisions, traceability, ID history and prior approvals are untouched. The
next `./idea2go start` opens a new native session of the new agent and
restores the full context from Idea2Go data. If the agent's saved session is
gone, Idea2Go restores the context the same way.

### Interrupted decisions

If a decision was interrupted, the next `idea2go approve`/`reject`
only finishes recovery and reports the resulting revision
without applying the new command. Run `./Idea2Go-Validator` for a read-only
check. Keep `.agents/TRANSACTION.json` if recovery reports damage.

### Revising an approved specification

`./idea2go reject requirements` (the stage must be `approved`) reopens it:
`./idea2go requirements reject` is the same command. The stage becomes
`draft`, later stages become `locked`, generated blocks
are cleared, author text and ID history are preserved, revision increments
once. Reopening validates all still-approved artifacts first; external
changes to approved documents block the command.

### Exporting an approved specification

After you approve all three stages, run `./idea2go export ./spec`. Use a new
directory name, absolute or relative to your working directory. Export checks
the approved documents and graph under a shared lock. It stops on an unfinished
transaction or a changed original. It leaves the workflow and existing paths
unchanged.

Copy the entire directory to the implementation repository. It contains
`IDEA.md`, `REQUIREMENTS.md`, `TASKS.md`, `TRACE.json`, `MANIFEST.json`,
`AGENTS.md` and `validate.mjs`. Only Node.js is needed to check the copy offline.
From the implementation repository, run the applicable command.

```sh
node spec/validate.mjs                              # specification only
node spec/validate.mjs --implementation .           # report missing links
node spec/validate.mjs --implementation . --strict  # require both links per task
```

The validator locates the package beside its own file. The implementation path
is relative to the working directory. Give the agent an explicit instruction
because it may skip nested `AGENTS.md` files.

> Read spec/AGENTS.md and implement the project according to the specification.
>
> Прочитай spec/AGENTS.md и реализуй проект по спецификации.

Put each marker on its own comment line before the implementation or test.
Use one or more space-separated task IDs. The marker determines the role, so
code and tests can share a file.

```js
// @implements TASK-007 TASK-008
export function validatePassword(password) {
  return password.length >= 12;
}

// @verifies TASK-007
test("rejects short passwords", () => {
  assert.equal(validatePassword("123"), false);
});
```

| Comment | Supported file extensions |
|---|---|
| `//` | JS/TS `.js .jsx .mjs .cjs .ts .tsx .mts .cts`, Swift `.swift`, Java `.java`, Kotlin `.kt .kts`, C/C++ `.c .cc .cpp .cxx .c++ .h .hh .hpp .hxx`, C# `.cs .csx`, Go `.go`, Rust `.rs` |
| `#` | Python `.py .pyw .pyi`, Ruby `.rb`, shell `.sh .bash .zsh .ksh` |
| `//` or `#` | PHP `.php .phtml` |
| `--` | SQL `.sql` |

The recursive scan reads UTF-8 source files. It skips the package, symlinks, binary files, `.agents`,
`.git`, `node_modules`, `vendor`, `.venv`, `dist`, `build`, `.build`, `target`,
`coverage`, `examples`, `samples` and `docs`. Directory names match exactly at
any depth. When scanning the project root, real source files and tests in
these directories are also excluded. Each task counts once in each total, regardless of how many
locations or parents it has. Unknown or malformed task IDs are errors. Report
missing automated tests explicitly. Never add a fictitious marker. Markers
declare links only. Review the code and run the project's tests separately.

Each valid invocation writes `traceability.html` beside `validate.mjs`, including
when validation fails. The package directory must be writable. The original
seven files remain unchanged; the derived report is not in `MANIFEST.json`.
Invalid arguments leave an existing report unchanged. A write failure exits
with code 1 and warns that any previous report is stale. After a successful
write, the final console line is `Report: <path>`.

Open the report directly in a browser, without a server or network. It includes
overview, table, matrix, graph and diagnostics views, with local CSV and SVG
downloads. Each run uses current documents and markers. A specification-only
run removes previous implementation results. Markers do not prove completion
or passing tests; the validator does not execute project code or tests.
To share a result, run the required validation command, check its exit status
and timestamp, then send `traceability.html`. Send the seven-file package as
well if the recipient needs to validate again. The report contains document
text and relative source locations, but no source or test contents.

The validator reads source files and updates only the derived report. It checks SHA-256 over the original bytes of
each file except the manifest. A Markdown checksum mismatch remains a warning
even in strict mode. The actual documents must still pass schema, reference,
coverage, generated table and graph checks. A changed graph or validator is
an error. Checksums cannot establish authenticity if someone replaces both
the files and the manifest. Exit codes are `0` for success with or without
warnings, `1` for errors and `2` for invalid arguments.

### Internet search by stage

Edit the `webSearch` values in `.agents/config.json` to control focused
Internet research per authoring stage. This is an authoring-stage policy;
agents without web capabilities report that limitation honestly. Qwen Code
cannot search the web in Idea2Go (see
[docs/AGENT_COMPATIBILITY.md](docs/AGENT_COMPATIBILITY.md)); with the policy
on, it can retrieve a URL.

## Extending

- New stage: [docs/HOW_TO_ADD_A_NEW_STAGE.md](docs/HOW_TO_ADD_A_NEW_STAGE.md)
- New agent: [docs/HOW_TO_ADD_A_NEW_AGENT.md](docs/HOW_TO_ADD_A_NEW_AGENT.md),
  with the full working mock adapter example.
- Adapter contract: [docs/AGENT_ADAPTER_CONTRACT.md](docs/AGENT_ADAPTER_CONTRACT.md).
- Agent capabilities and confirmed CLI facts:
  [docs/AGENT_COMPATIBILITY.md](docs/AGENT_COMPATIBILITY.md).
- Security model: [docs/SECURITY_MODEL.md](docs/SECURITY_MODEL.md).
- Architecture: [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md).

## Development

```sh
bun install             # development dependencies for DOM tests
bun run test:unit        # core, installer, CLI, locales
bun run test:contract    # adapter contract
bun run test:integration # full cycle via the mock agent, failures, switches
bun run manifest:update  # regenerate distribution-manifest.json
```

The tests use the bundled mock agent CLI. No paid API is contacted. Export
integration tests also require a real Node.js executable on `PATH`.
