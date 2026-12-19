# SECURITY_MODEL.md

The Idea2Go security model: the least-privilege principle and the separation
of responsibility between the user, Idea2Go, and the AI agent.

## 1. Who does what

| Operation | Agent | Idea2Go | User |
|---|---|---|---|
| Reading stage context | yes | yes | yes |
| Draft generation | yes | — | — |
| Saving a draft into the project | no | yes | yes (through Idea2Go) |
| Changing STATUS.json / TRACE.json | no | yes | no |
| Document validation | no | yes | yes (`idea2go validate`) |
| Starting approve | no | no | the user only |
| Starting reject / reopen | no | no | the user only |

Control commands are accepted exclusively through the Idea2Go CLI
(`idea2go approve`, `idea2go reject`). Agent reply text is never interpreted
as a command: a draft is detected by comparing the bytes of a file in the
agent's working directory, and only the deterministic controller changes
state on an explicit user command.

## 2. The isolated agent workspace

Each stage has its own working directory:
`.agents/runs/<runId>/workspace`. The orchestrator:

1. copies the stage instructions (`AGENTS.md`), the canonical template, the
   approved upstream documents, and the current draft into it;
2. starts the agent CLI with `cwd = workspace`;
3. after the turn, validates the workspace draft against the real project
   state and only then writes it into the project.

**Honesty about the boundary.** A separate working directory is not by itself
filesystem isolation: the agent process can technically reach paths outside
it. Idea2Go does not claim confinement of the agent process. The actual
restriction of the agent process comes from each agent's own mechanisms —
and it differs:

| Agent | Restriction mechanism | What is confirmed |
|---|---|---|
| Codex CLI | `-s workspace-write` + `approval_policy="never"` | the OS sandbox blocks writes outside the workspace; approvals are unavailable in exec mode and dangerous requests are denied |
| OpenCode | `permissions` in the `opencode.json` inside the workspace; without `--auto`, every ask request is denied | shell is forbidden by policy and, per stage, so is web; deny rules are enforced |
| DeepSeek Harness | `--permission-mode workspace-write --approval-policy never` | the permission mode is set by the CLI at start |
| Qwen Code | `--approval-mode auto-edit` + `--safe-mode` + `--exclude-tools`, inside a filesystem sandbox: macOS Seatbelt through `--sandbox sandbox-exec`; on Linux `tools.executionSandbox` from the user settings, confirmed by `qwen sandbox --verify` before each turn | the permission mode alone does not confine writes: `auto-edit` approves a write to any path (tested). The macOS sandbox blocks a write outside the workspace (`EPERM`, tested). The adapter reads the effective mode, tools, MCP servers and sandbox from the CLI before the model runs and stops the turn on a difference. Without a sandbox, it starts no turn |
| ZCode | `--mode edit` | the mode is set by the CLI; no built-in filesystem isolation is confirmed — the weakest perimeter of the supported set |

For Qwen Code, the least-privilege policy needs three more controls
(`adapters/qwen-code/README.md` has the details):

- only the read and edit tools (`read_file`, `glob`, `grep_search`,
  `write_file`, `edit`) are registered; `web_fetch` is added when the stage
  policy permits Internet access; commands, sub-agents, scheduling, memory,
  and MCP bridges are removed with `--exclude-tools`;
- the security-relevant environment variables of the CLI process are set by
  the adapter (`.env` files cannot override them), because `QWEN_SANDBOX`
  overrides the `--sandbox` flag and a `SANDBOX` marker disables the sandbox;
- the adapter removes `.qwen`, `.env`, and `.mcp.json` from the isolated
  workspace before each turn: the agent can write them, and Qwen Code reads
  them because folder trust is off by default.

Even if an agent's perimeter is breached, a second line protects project
integrity — the orchestrator itself: STATUS/TRACE change only through the
transactional controller under a `flock` lock, `#saveDraft` compares the
project digest before writing and rejects external changes, and `approve`
always re-verifies approved artifacts by SHA-256.

### The orchestrator applies the same boundary to itself

The workspace is an untrusted surface: the agent process runs in it
concurrently and can plant substitutes at any moment. Every file the
orchestrator reads from or writes into a workspace goes through one
mechanism, [core/storage/secure-fs.mjs](../core/storage/secure-fs.mjs).
The mechanism does this:

1. It verifies that the target path stays inside the working directory.
2. It opens each parent directory itself with `openat(O_NOFOLLOW)` and
   keeps the descriptor. A path substitution that happens after the check
   cannot redirect the access: the descriptor pins the verified location.
3. It reads only regular files that have no hard links. It writes only a
   fresh temporary file that it renames into place. A rename never writes
   through a symbolic link or into another inode.
4. It refuses special files (a FIFO, a device), so they cannot block or
   redirect orchestrator input and output.

A symbolic link in the target path or in a parent directory, a hard link,
or a special file aborts the turn with `IDEA2GO-SECURITY-002`. Nothing
outside the working directory changes when that happens. Normal workspace
files — the instructions, the template, the draft the agent writes — keep
working without changes.

## 3. Forbidden modes

Full-access modes are never used, neither automatically nor through
configuration:

- Codex: `danger-full-access`, `--approve-for-me`,
  `--dangerously-bypass-approvals-and-sandbox`, any `-c approval_policy`
  other than `never`;
- OpenCode: `--auto` and its hidden aliases (`--yolo`,
  `--dangerously-skip-permissions`);
- ZCode: `--mode yolo` (and any mode matching
  `full-access|yolo|bypass|dangerously`);
- DeepSeek Harness: any `--permission-mode` other than `workspace-write`;
- Qwen Code: `--yolo`, `-y`, `--approval-mode yolo`, `--approval-mode auto`.
  The adapter passes `--approval-mode auto-edit`, accepts no other key, and
  stops a turn that reports another effective mode.

Adapters must reject such values in configuration
(`IDEA2GO-SECURITY-001`). State is also unavailable in a bypass-permissions
mode: `executeControlCommand` refuses when
`permissionMode === "bypassPermissions"` (`IDEA2GO-SECURITY-001`).

## 4. Configuration and secrets

- `.agents/config.json` holds only the locale, the per-stage webSearch policy,
  `activeAgent`, and agent parameters (model, CLI path, timeout). API keys,
  tokens, and passwords are never stored in the project configuration.
- Idea2Go never changes the global agent settings (CODEX_HOME,
  `~/.config/opencode`, `$DSH_HOME`, `~/.qwen`, ZCode settings).
- The installer checks the Bun version, detects agents, runs no agent
  sessions, and installs no missing agent without consent.
- State files are written transactionally: a `wx` temporary file (0600),
  fsync, rename, directory fsync; STATUS is published last.
- `sessions.json` is updated only through one path: a locked
  read-modify-write under the same `flock` on `.agents`
  ([orchestrator/sessions.mjs](../orchestrator/sessions.mjs)). A process
  that holds an old snapshot of the state cannot write it back, so
  concurrent Idea2Go processes cannot erase committed history entries.

## 5. Concurrency and locks

All interprocess locks are one mechanism: a non-blocking `flock` on a
directory descriptor
([core/storage/transaction.mjs](../core/storage/transaction.mjs)). The
kernel releases the lock when the descriptor closes, when the process
exits, and when the process dies without cleanup. A crashed lock owner
never blocks the next operation.

- **The project lock** (`.agents`) is held only for short state
  operations: reading STATUS, one session read-modify-write, one decision
  commit, one draft save. It is never held for the duration of an agent
  request.
- **The run turn lock** (`.agents/runs/<runId>`) is held for the whole
  turn of one stage, including the agent request. It guarantees that one
  stage workspace is used by one turn at a time. A second turn of the same
  stage stops with `IDEA2GO-STATE-005` and names the busy workspace.

Session-state changes that race serialize: each one re-reads the committed
state inside the lock and applies its own change to it. Brief contention
is retried for a short bounded time; a persistent conflict returns the
`IDEA2GO-STATE-004` diagnostic to the user.

## 6. Filesystem checks

Path checks that resist symbolic links
([core/storage/project-root.mjs](../core/storage/project-root.mjs)):
symlinks are forbidden in `.agents` and artifact paths, escaping the
project root is forbidden, and invalid UTF-8 is rejected. The transaction
journal is verified by checksum and an allowed-file list; unknown bytes of
any participant stop recovery and demand that the journal be kept for
manual analysis.

The workspace checks work against a directory the agent can change at any
moment ([core/storage/secure-fs.mjs](../core/storage/secure-fs.mjs)):
every directory component is opened with `openat(O_NOFOLLOW)` and verified
while the descriptor pins it, the target must be a regular file with a
single link, and a write replaces the entry only through a rename of a
fresh temporary file. A substitution of a path component during the
operation cannot move the access outside the working directory.

## 7. What we do not promise

- Filesystem isolation for agents without their own sandbox: the boundary
  mechanism constrains what the orchestrator itself reads and writes, not
  what a running agent process can do.
- Read confinement. Qwen Code and its sandboxes permit reads of any file of
  the OS user. The macOS Seatbelt sandbox also permits writes to the
  temporary and cache directories, `~/.qwen`, `~/.npm`, and `~/.gitconfig`.
- Protection from deliberate actions by the user (for example, manually
  editing STATUS.json — the next validation detects it, but nothing blocks
  it).

## 8. Violations and diagnostics

- `idea2go doctor` — project integrity, agent availability, and the validity
  of their configuration.
- `./Idea2Go-Validator` — a standalone check of state and documents without
  writing.
- `idea2go validate` — the same check through the CLI.
- Any agent-turn error (crash, timeout, malformed output) leaves the project
  unchanged; the next control command first finishes the interrupted
  transaction.
- `IDEA2GO-SECURITY-002` — the orchestrator refused a path that breaks the
  workspace boundary: an escape, a symbolic link, a hard link, a special
  file, or a substitution during the operation. The turn aborts; nothing
  outside the working directory changes.
- `IDEA2GO-STATE-005` — another agent turn already uses this stage
  workspace. The message names the busy workspace.
- `IDEA2GO-STATE-004` — a concurrent operation holds the project lock for
  longer than the bounded retry. Stop the other operation, or try again.
