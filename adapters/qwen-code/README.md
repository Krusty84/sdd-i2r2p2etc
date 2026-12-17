# Qwen Code adapter

Adapter for Qwen Code (`qwen`, <https://github.com/QwenLM/qwen-code>), Agent
Adapter Contract apiVersion 1. This file records the confirmed facts of the
CLI and the limits of the adapter. Re-verify them when the CLI version changes.

## Verified version

Qwen Code 0.30.3. Sources: the upstream tag `v0.30.3`, the official
documentation, and tests with the CLI. On macOS (arm64) the adapter ran
complete turns with the CLI. On Linux (Debian 12, arm64) the tests had no
credentials: they cover detection, the sandbox gate, the authentication
failure, and the stop of the process group. No model turn ran on Linux. The
adapter accepts 0.30.3 and newer versions. It stops a turn when the effective
permission mode, the tool list, the MCP servers, or the sandbox disagree with
this file.

## Command line

The adapter starts one headless process for each turn:

```text
qwen --input-format text --output-format stream-json --approval-mode auto-edit
     --safe-mode --exclude-tools <all other built-in tools>
     [--sandbox sandbox-exec] [--model M] [--resume <session-id>]
```

- The message goes through stdin. `cwd` is the isolated workspace.
- `--input-format text`: stdin is the prompt (limit 8 MB).
- `--output-format stream-json`: JSONL events on stdout: `system`, `assistant`,
  `user`, `stream_event`, `result`.
- `--approval-mode auto-edit`: the CLI approves file edits automatically.
  Commands, MCP tools, and questions need a confirmation. Headless mode cannot
  give a confirmation, so the CLI denies the call and the turn continues.
- `--safe-mode`: disables context files, hooks, extensions, skills, MCP
  servers, permission rules, and the approval mode of the settings files. It
  also removes the `web_search` tool. The CLI ignores `--core-tools`.
- `--exclude-tools`: removes the tools from the registry. The CLI cannot reach
  a removed tool through `tool_call`, `tool_search`, or sub-agents.
- `--sandbox sandbox-exec` (macOS): the CLI starts again inside the Seatbelt
  sandbox (profile `permissive-open`).
- `--resume <session-id>`: resumes one session of this workspace. An unknown
  id stops the CLI before the model runs.
- `-m, --model`: the model of this run.

## Tools

The specification stages need read and edit tools only: `read_file`, `glob`,
`grep_search`, `write_file`, `edit`. The adapter excludes all other built-in
tools. When the stage policy permits Internet access (`webSearch: true`), the
adapter also permits `web_fetch`.

The first output line (`system/init`) lists the registered tools. The adapter
compares the list with the tools above before the model starts. A tool outside
the list stops the turn. Thus a tool of a newer CLI version cannot start
without a change of this adapter.

## Security model

- **The sandbox is mandatory.** `auto-edit` approves a write to any path of the
  OS user. On macOS the adapter applies `--sandbox sandbox-exec`. The sandbox
  blocks a write outside the workspace (`EPERM`), tested with the CLI.
- **Linux:** the tool execution sandbox (`tools.executionSandbox`) is set only
  in the user or system settings. Before each turn the adapter runs
  `qwen sandbox --verify`: the CLI starts a payload inside the sandbox that
  tries to write a file outside the workspace. The turn starts only when the
  CLI reports `Filesystem: workspace-write` and `PASS host-writable outside
  file denied`. All other results give `IDEA2GO-SECURITY-001`.
- **Environment pins.** `.env` files do not override an exported variable.
  The adapter exports: `QWEN_SANDBOX` (`sandbox-exec` on macOS, `false` on
  Linux), `SEATBELT_PROFILE` (`permissive-open`), `QWEN_CODE_SAFE_MODE=1`,
  `QWEN_SYSTEM_MD=0`, `QWEN_SYSTEM_IDENTITY_MD=0`. It removes `SANDBOX`,
  `SANDBOX_ENFORCEMENT`, and `QWEN_CODE_SIMPLE`. `QWEN_SANDBOX` overrides the
  `--sandbox` flag; `SANDBOX` disables the sandbox; `QWEN_SYSTEM_MD` replaces
  the system prompt.
- **Workspace configuration.** Folder trust is off by default. Thus the CLI
  reads `.qwen/settings.json`, `.qwen/.env`, `.env`, and `.mcp.json` from the
  workspace, and the agent can write them. The adapter removes `.qwen`, `.env`,
  and `.mcp.json` from the workspace before each turn.
- **Sandbox banner.** On macOS the adapter stops a turn when the CLI does not
  report `using macos seatbelt (profile: permissive-open)`.

## Process tree

`launcher.mjs` starts the CLI as the leader of a new process group. The CLI
starts again inside the sandbox. A signal to the first process only does not
stop the sandboxed process. The launcher sends the signal to the full group,
and sends SIGKILL to the group when the CLI process has exited.

## Session

- The native session id is `session_id` of the `system/init` event.
- Sessions are stored in `~/.qwen/projects/<cwd>/chats/<session-id>.jsonl`.
- Before a resume, the adapter reads `qwen sessions list --json` for the
  workspace. An id that is not in the list gives `IDEA2GO-AGENT-006`. The
  orchestrator then restores the context.
- The adapter does not use `--continue`. It does not select a specific session.

## Result

The adapter accepts a turn when all these conditions are true:

- the process exit code is 0;
- the last `result` event has `is_error: false`;
- `terminal_reason` is `completed`, or is absent on version 0.30.3.

All other values of `terminal_reason` stop the turn. The response text is the
text of the last `assistant` event of the main agent. Reasoning and tool
results are not in the response.

## Configuration

`agents.qwen-code` in `.agents/config.json`: `executable` (absolute path),
`model`, `timeoutMs`. All other keys give `IDEA2GO-AGENT-004`. The adapter
stores no credentials. Set `model` in the configuration file; the installer
does not ask for it. An unknown model id makes the CLI exit with an
authentication message.

## Limits

- **Internet search is not available.** `--safe-mode` is mandatory and removes
  the `web_search` tool. `internetSearch` is `false`. `web_fetch` retrieves a
  URL when the stage policy permits it.
- **A resumed session can try `web_fetch` with the policy off.** The session
  keeps the turns that ran with the policy on. The CLI denies the call
  (`Matching deny rule: "web_fetch"`), and the reply can quote that denial.
- **Reads are not confined.** The agent can read any file of the OS user. This
  is a limit of the CLI and of its sandboxes.
- **The macOS sandbox permits writes** in the workspace, the temporary and
  cache directories, `~/.qwen`, `~/.npm`, and `~/.gitconfig`.
- **Linux: no model turn was tested.** The checks on Debian 12 (arm64, a
  container) had no credentials. The adapter refused a turn without a sandbox
  and with a read-only sandbox. With the Landlock sandbox (`workspace-write`,
  `network: "open"`) the gate passed, and the CLI stopped at the
  authentication failure. Bubblewrap did not work in the container; thus a
  closed command network was not available. Test the adapter with a model on
  Linux before you depend on it.
- **Each Linux sandbox check leaves an empty `qwen-sandbox-*` directory** in
  the temporary directory. The sandbox probe of the CLI does this.
- **Container sandboxes (`docker`, `podman`) are not used.** They pull an image
  automatically. The adapter does not support them.
- **Idea2Go must not start inside a Qwen Code sandbox.** The adapter removes
  the `SANDBOX` marker, thus the CLI applies its own sandbox again.
- A draft that a failed turn left in the workspace stays there. The
  orchestrator owns the workspace.

## Documentation

- Headless mode: `docs/users/features/headless.md` (output formats,
  `terminal_reason`, stdin).
- Approval modes: `docs/users/features/approval-mode.md`.
- Sandbox: `docs/users/features/sandbox.md` (Linux tool execution sandbox,
  macOS Seatbelt).
- Settings: `docs/users/configuration/settings.md`.

All paths are in the upstream repository at tag `v0.30.3`.

## Tests

- `tests/contract/qwen-code-adapter.test.mjs`: the adapter with the fake CLI
  `tests/fixtures/fake-qwen.mjs`.
- `tests/integration/qwen-code-agent.test.mjs`: the installed kit, the
  workflow, the installer, the CLI commands, agent switching.
- The fake CLI cannot show the filesystem sandbox. The tests show that the
  adapter demands the sandbox and stops a turn without it.
