# ARCHITECTURE.md — Idea2Go

**Status:** Draft
**Date:** 2026-12-16

## Overview

Idea2Go turns a reviewed idea into requirements and tasks (Specification-Driven
Development). Each stage has a localized template, an ID prefix, and one
successor. Only the deterministic engine changes state, and only on an explicit
user command. An AI agent is attached through adapters and knows nothing about
the workflow state: it writes a draft in an isolated workspace, and the
orchestrator validates the draft and saves it into the project itself.

```plantuml
@startuml
actor User
component "idea2go CLI" as CLI
component Orchestrator
component "Workflow Engine (core/)" as Core
component "Agent Registry (adapters/)" as Registry
component "Agent adapter" as Adapter
component "Agent CLI" as Agent
database "Project files\n(docs/, .agents/)" as Files
User --> CLI : approve / reject / start
CLI --> Orchestrator
Orchestrator --> Core : validate & commit decisions
Core --> Files : transactional STATUS/TRACE
Orchestrator --> Registry : get adapter
Registry --> Adapter
Orchestrator --> Adapter : startSession / sendMessage
Adapter --> Agent : Bun.spawn (headless CLI)
Agent --> Files : writes only its isolated workspace
Orchestrator --> Files : saves the validated draft
@enduml
```

## Components

| Component | Location | Responsibility |
|---|---|---|
| Core | [core/](../core/) | State machine, decision controller, validator, traceability, ID registries, transactions, directory locks, the secure workspace file mechanism. Independent of agents. |
| Orchestrator | [orchestrator/](../orchestrator/) | Agent session lifecycle, stage context, isolated workspaces, the Bun.spawn transport, draft saving, per-run turn locks. |
| Adapter contract and registry | [adapters/contract.mjs](../adapters/contract.mjs), [adapters/registry.mjs](../adapters/registry.mjs) | The agent program contract and loading of trusted adapters. |
| Adapters | [adapters/codex/](../adapters/codex/), [adapters/opencode/](../adapters/opencode/), [adapters/deepseek-harness/](../adapters/deepseek-harness/), [adapters/qwen-code/](../adapters/qwen-code/), [adapters/zcode/](../adapters/zcode/), [adapters/mock/](../adapters/mock/) | All CLI-specific facts of each agent: arguments, output parsing, sessions, permissions. |
| CLI | [cli/args.mjs](../cli/args.mjs), [cli/idea2go.mjs](../cli/idea2go.mjs) | The init/start/status/validate/approve/reject/agents/doctor commands and the interactive mode. |
| Schemas | [schemas/](../schemas/) | JSON schemas for artifacts, STATUS, TRACE, the workflow, and agent messages. |
| Locales | [locales/{en,ru}/](../locales/) | messages, templates, stage instructions. |
| Installer | [install.sh](../install.sh), [install.mjs](../install.mjs), [installer-lib.mjs](../installer-lib.mjs) | Transactional installation of the kit into a project, the `idea2go` launcher, `Idea2Go-Validator`. |

## Separation of responsibility

| Operation | Agent | Idea2Go | User |
|---|---|---|---|
| Reading context | yes | yes | yes |
| Draft generation | yes | — | — |
| Saving a draft | no | yes | yes |
| STATUS.json / TRACE.json | no | yes | no |
| Validation | no | yes | yes |
| approve / reject | no | no | the user only |

Only the user starts control decisions, through the CLI. Agent reply text is
never interpreted as a command. See [SECURITY_MODEL.md](SECURITY_MODEL.md)
for details.

## Work flow

1. User: `idea2go start` (interactive, or `--message`).
2. The orchestrator reads STATUS under a shared project lock
   (`inspectProject`), reserves the stage run in `sessions.json` through a
   locked read-modify-write, and takes the run turn lock
   (`.agents/runs/<runId>`) for the whole turn. It then prepares the
   isolated workspace `.agents/runs/<runId>/workspace`: instructions
   (`AGENTS.md`), the template, the approved upstream documents, and the
   current draft — every workspace read and write goes through the boundary
   mechanism of [core/storage/secure-fs.mjs](../core/storage/secure-fs.mjs).
3. The orchestrator takes the adapter from the registry (`detect()` →
   `getCapabilities()` → `resumeSession()` or `startSession()`), renders one
   message ([orchestrator/context.mjs](../orchestrator/context.mjs)), and
   calls `sendMessage()` with a timeout. While the agent runs, no global
   lock is held; only the run turn lock stays taken.
4. The adapter starts the agent CLI through `Bun.spawn`
   ([orchestrator/transport/process.mjs](../orchestrator/transport/process.mjs)),
   parses the output, and returns a normalized result
   (`question | message | draft | progress | error`) checked against the
   schema. The user input is made durable in the session state before the
   request; the reply right after it arrives — each through one locked
   read-modify-write, so a concurrent process can never lose a committed
   entry.
5. The orchestrator compares the workspace draft bytes with the project; on a
   difference it validates the draft against the real project state
   (`inspectProject` with overrides) and saves it through the single write
   path (`#saveDraft`: digest comparison, a 0600 temporary file, fsync,
   rename, parent-directory fsync) under the exclusive project lock.
6. The user decides: `idea2go approve` / `idea2go reject` /
   `idea2go reject <stage>` — the same deterministic controller
   ([core/workflow/controller.mjs](../core/workflow/controller.mjs)) commits
   the decision through the journal
   ([core/storage/transaction.mjs](../core/storage/transaction.mjs)).

Switching the agent (`idea2go agents use <id>`) touches no data: the next
turn opens a new native session and restores the context from the
instructions, the approved documents, the ID registry, and the complete
prior dialogue (`prior-dialogue.md` in the agent workspace) — the stored
history in `.agents/sessions.json` is never embedded in a request.

## Data and state

- `docs/{IDEA,REQUIREMENTS,TASKS}.md` — the artifacts; template structure,
  direct `EXP-* → REQ-* → TASK-*` references, empty paired
  `IDEA2GO:TRACE` / `IDEA2GO:EXPECTATIONS` markers.
- `.agents/STATUS.json` — revision, `currentStage`, stage states
  (`locked | draft | approved`), ID registries (`maxIssued`, `activeIds`,
  `retiredIds`, `approvalDigest`).
- `.agents/TRACE.json` — only approved adjacent-stage links; the revision
  matches STATUS.
- `.agents/config.json` — `locale`, per-stage `webSearch`, optional
  `activeAgent` and `agents`. No secrets.
- `.agents/sessions.json` — orchestrator state (the stage's agent, the native
  session, the project digest, the dialogue). Takes no part in workflow
  decisions. Concurrent processes change it only through the locked
  read-modify-write of [orchestrator/sessions.mjs](../orchestrator/sessions.mjs)
  (see [Locks and concurrency](#locks-and-concurrency)).
- `.agents/runs/<runId>/workspace` — isolated agent workspaces.

The decision transaction is unchanged: the checksummed journal is published
first, the changed documents next, STATUS last; recovery is idempotent and
does not run a new command. Readers outside Bun use a shared lock and a
second byte comparison (`readProject`).

## Locks and concurrency

One mechanism, a non-blocking `flock` on a directory descriptor
([core/storage/transaction.mjs](../core/storage/transaction.mjs)), serves
every lock. The kernel releases it when the owning process exits or dies,
so a crash never blocks later work.

| Lock | Scope | Held for |
|---|---|---|
| Project lock on `.agents` | STATUS/TRACE reads, each `sessions.json` read-modify-write, a decision commit, a draft save | One short state operation |
| Run turn lock on `.agents/runs/<runId>` | One turn of one stage | The whole turn, including the agent request |

Session state (`sessions.json`) changes only through
`updateSessions`: read, modify, and write inside one exclusive project
lock. A mutator always sees the state the last writer committed, so
concurrent processes cannot erase committed history, and a stale snapshot
cannot be written back. A second turn of the same stage stops with
`IDEA2GO-STATE-005` and names the busy workspace; brief project-lock
contention is retried for a bounded time and then reports
`IDEA2GO-STATE-004`.

## Installed kit

```text
<project>/
├── idea2go                  CLI launcher (shell, absolute paths)
├── Idea2Go-Validator        standalone read-only check
└── .agents/
    ├── STATUS.json  TRACE.json  TRANSACTION.json  config.json  sessions.json
    ├── runs/<runId>/workspace
    └── idea2go/
        ├── cli/  core/  orchestrator/  adapters/  schemas/
        ├── defaults/{STATUS,TRACE}.json
        └── templates/  messages/  instructions/   (the selected locale only)
```

`.codex/` directories and agent skills are not installed. Supported agents:
codex, opencode, deepseek-harness, qwen-code, zcode; mock is for tests.
Capabilities and limitations of each are in
[AGENT_COMPATIBILITY.md](AGENT_COMPATIBILITY.md);
the contract is in [AGENT_ADAPTER_CONTRACT.md](AGENT_ADAPTER_CONTRACT.md).

## External dependencies

- Bun 1.4+ (FS, the `flock` and `openat`/`mkdirat`/`renameat`/`unlinkat`
  FFI bindings on macOS/Linux).
- Agent CLIs are external products; Idea2Go does not change their global
  settings and stores none of their secrets.

## Tests

- `bun run test:unit` — core, installer, CLI arguments, messages,
  instructions, the secure workspace file mechanism, locked session
  updates.
- `bun run test:contract` — the adapter contract (registry, capabilities,
  configuration, scripted turns), and each adapter against its fake CLI.
- `bun run test:integration` — the full cycle through the mock agent, agent
  switching, CLI crashes, timeouts, corrupted sessions, write races,
  workspace boundary violations (symbolic links, hard links, special
  files, substitution races), concurrent session writes from independent
  processes, and the death of a lock-owning process; the installed kit with
  the Qwen Code adapter and its fake CLI.
- Tests contact no paid API.

## Known constraints

- Installation is create-only; path conflicts need manual resolution.
- Filesystem isolation of the agent process depends on each agent's own
  mechanisms. The orchestrator enforces the boundary for its own workspace
  reads and writes (`openat(O_NOFOLLOW)` walks, hard-link and special-file
  refusal, atomic rename), and guarantees state integrity with a second
  line (transactions, digests) — see
  [SECURITY_MODEL.md](SECURITY_MODEL.md).
- ZCode headless has no stable output schema or session resume: its adapter
  runs with `structuredOutput: false`, `sessionResume: false`.
- Qwen Code runs only inside a filesystem sandbox: the built-in Seatbelt
  sandbox on macOS, `tools.executionSandbox` (user settings) on Linux.
  Without a sandbox its adapter starts no turn. Its adapter also verifies
  the effective permission mode and the tool list before the model runs, and
  starts the CLI through `adapters/qwen-code/launcher.mjs` so that a cancel
  stops the sandboxed process. Internet search is not available with Qwen
  Code (`web_search` is removed by the mandatory `--safe-mode`).
- Idea2Go-Workspace (VSCode) reads the same data, but orchestrator
  integration is future work.
