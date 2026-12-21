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
- Keeps stage transitions under human control with exact `idea2go approve`
  and `idea2go reject` commands. Agent text is never a command.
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

Run the interactive installer from the target project:

```sh
/path/to/idea2go/install.sh
```

Non-interactive:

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
                                  instructions — selected locale only)
```

`.codex/` directories and agent skills are not installed and not required.
Installation is create-only: existing owned targets abort it without changes.
Existing project data (documents, STATUS, TRACE, config) stays compatible —
see [docs/MIGRATION.md](docs/MIGRATION.md).

## How to use

For each stage, the same loop:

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
./idea2go <stage> start|approve|reject             bind the command to one stage
./idea2go reject idea|requirements|tasks           reopen an approved stage
./idea2go agents list|detect                       installed agents
./idea2go agents use <agent-id>                    switch agent anytime
./idea2go doctor                                   project + agents + config
```

Stage states are `locked`, `draft` and `approved`; the current stage, revision
and per-stage registries live in `.agents/STATUS.json`. Conversational
phrases never approve anything — only an explicit `idea2go approve` does.
The agent never approves or rejects anything either: it does not even see
the workflow state.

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

If a decision was interrupted, the next `idea2go approve`/`reject` (or any
other command) only finishes recovery and reports the resulting revision
without applying the new command. Run `./Idea2Go-Validator` for a read-only
check. Keep `.agents/TRANSACTION.json` if recovery reports damage.

### Revising an approved specification

`./idea2go reject requirements` (the stage must be `approved`) reopens it:
`./idea2go requirements reject` is the same command. The stage becomes
`draft`, later stages become `locked`, generated blocks
are cleared, author text and ID history are preserved, revision increments
once. Reopening validates all still-approved artifacts first; external
changes to approved documents block the command.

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
bun run test:unit        # core, installer, CLI, locales
bun run test:contract    # adapter contract
bun run test:integration # full cycle via the mock agent, failures, switches
bun run manifest:update  # regenerate distribution-manifest.json
```

The tests use the bundled mock agent CLI; no paid API is contacted.
