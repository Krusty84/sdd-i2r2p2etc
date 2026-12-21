# AGENT_COMPATIBILITY.md

The capability matrix of the supported agents and the confirmed facts about
their CLIs. All values are verified against official documentation, source
code, or locally installed CLIs (2026-12). Unconfirmed parameters are never
used by the adapters.

## Capability matrix

| Capability | Codex CLI | OpenCode | DeepSeek Harness | Qwen Code | ZCode |
|---|---|---|---|---|---|
| headless | ✅ `codex exec` | ✅ `opencode run` | ✅ `dsh headless` | ✅ stdin prompt, `-p` | ✅ `-p` |
| structuredOutput | ✅ `--json` (JSONL) | ✅ `--format json` (JSONL) | ✅ `--json` (NDJSON) | ✅ `--output-format stream-json` (JSONL) | ❌ no stable schema |
| streaming | ✅ live events | ✅ live events | ✅ live events | ✅ live events | ❌ |
| sessionResume | ✅ `exec resume <id>` | ✅ `--session <id>` | ✅ `--session-id <id>` | ✅ `--resume <id>` | ❌ |
| modelSelection | ✅ `-m` | ✅ `--model provider/model` | ❌ no CLI flag | ✅ `-m`, `--model` | ❌ no CLI flag |
| reasoningEffort | ✅ `-c model_reasoning_effort` | ❌ | ❌ | ❌ | ❌ |
| toolRestrictions | ✅ `-s workspace-write` | ✅ `permissions` in opencode.json | ✅ `--permission-mode` | ✅ `--exclude-tools`, verified from the `system/init` event | ✅ `--mode edit/build` |
| internetSearch | ❌ not controllable from the exec CLI | ✅ webfetch/websearch policies | ❌ | ❌ no search tool under `--safe-mode`; `web_fetch` follows the stage policy | ❌ |
| attachments | ✅ `-i` | ✅ `--file` | ❌ | ❌ stdin text only | ✅ `--attach` |

`mock` is the test agent shipped with the kit; its capabilities are described
in [HOW_TO_ADD_A_NEW_AGENT.md](HOW_TO_ADD_A_NEW_AGENT.md).

## Confirmed details per agent

### Codex CLI (verified on 0.172.0; openai/codex sources, developers.openai.com/codex docs)

- The installer starts `codex app-server` over stdio, sends `initialize` and `initialized`, then follows `model/list` pages via `nextCursor`. It skips hidden entries and uses `model` for the CLI. Each entry supplies its own optional reasoning levels and defaults.
- Turn: `codex exec --json --skip-git-repo-check -C <workspace> -s workspace-write -c approval_policy="never" [-m M] [-c model_reasoning_effort="E"] -` (message on stdin).
- JSONL events: `thread.started` (`thread_id`), `turn.started`, `item.started|updated|completed` (`item.type`: `agent_message` holds the final text, `command_execution`, `reasoning`, `file_change`, …), `turn.completed` (`usage`), `turn.failed` (`error`), `error` (`message`).
- Resume: `codex exec resume <thread-id> -`; the id is the `thread_id` from `thread.started`.
- Exit codes: 0 — turn completed; 1 — turn failure / fatal error; 2 — argument error. Resume takes no `-s/-C`: the root and sandbox are recorded in the thread.
- Headless mode never asks for approvals: the CLI itself denies approval requests (`approval_policy=never` is the exec default).
- `--dangerously-bypass-approvals-and-sandbox`, `--approve-for-me`, and `danger-full-access` are never used by the adapter (Idea2Go security policy).

### OpenCode (verified on v2.0.32; sst/opencode sources)

- The installer runs `opencode models` in the target project and keeps unique `provider/model` IDs in output order. OpenCode has no reasoning effort prompt.
- Turn: `opencode run --format json [--session <id>] [--model provider/model]`; the message goes through stdin (`run` reads non-TTY stdin and merges it with arguments).
- JSONL: every line carries `sessionID`; types are `step_start`, `text` (`part.text`), `tool_use`, `step_finish`, `error`. There is no final summary object.
- `--session <id>` continues a session; an unknown id silently creates a new session with that id — therefore the adapter's `resumeSession` first verifies the id through `opencode session list --format json`.
- Permissions: the `permissions` array in `opencode.json`; without `--auto`, every ask request is auto-denied and the run continues — which is exactly least privilege. `--auto` (and its hidden aliases) is never used by the adapter.
- The adapter writes an `opencode.json` into the isolated workspace: `edit` allowed, `shell` denied, webfetch/websearch follow the stage policy.
- Exit codes: 0 — success (including denied ask requests), 1 — error, 130 — SIGINT.

### DeepSeek Harness (github.com/deepseek-ai/deepseek-harness; `dsh`, DeepSeek's official open-source harness)

- Turn: `dsh headless --json --permission-mode workspace-write --approval-policy never [--session-id <id>] -` (message on stdin, cwd = workspace; resume requires the same cwd and preset).
- NDJSON: `session` (`sessionId`), `status` (`turn_start|step_start|step_end|turn_end`), `thinking`, `text`, `tool_call`, `tool_result`, and the final `final` (`sessionId`, `reason.kind`, `text`). Success = exit 0 AND `reason.kind === "completed"`.
- Headless strings are bounded by dsh itself (8 KB per string, 32 KB per event): long drafts travel through the workspace file, never through chat text.
- Model choice from the headless CLI is unavailable (profile/UI settings) → `modelSelection: false`; `getModelOptions()` returns `null`.
- Profiles and configuration live in `$DSH_HOME/profiles/<name>` (default `~/.dsh`). Idea2Go does not change dsh global settings.

### ZCode (Z.ai; verified locally: ZCode.app 0.18.4, the `zcode.cjs` CLI bundled with the app)

- Turn: `zcode.cjs -p <message> --mode edit --cwd <workspace> --json`.
- `-p` defaults to yolo mode — Idea2Go always passes `--mode` explicitly (`edit`; `yolo` is forbidden by the contract).
- `-p --json` output has no documented schema: `structuredOutput: false`; the adapter extracts text defensively (JSON/JSONL/raw-text fallback).
- The confirmed build has no native headless session resume (`--resume`/`-c` belong to interactive sessions) → `sessionResume: false`; the orchestrator restores context from Idea2Go data in every message.
- No model selection from the CLI → `modelSelection: false`.
- Detection: PATH → the bundled path `/Applications/ZCode.app/Contents/Resources/glm/zcode.cjs`.
- There is no official public documentation of the headless CLI; everything above was verified locally through `--help` and binary behavior. Re-verify the adapter when the ZCode build changes.

### Qwen Code (QwenLM/qwen-code; verified on 0.30.3: upstream tag `v0.30.3` sources, official documentation, CLI tests on macOS arm64, credential-free checks on Linux)

- Turn: `qwen --input-format text --output-format stream-json --approval-mode auto-edit --safe-mode --exclude-tools <all other built-in tools> [--sandbox sandbox-exec] [-m M] [-r <session-id>]` (message on stdin, cwd = workspace).
- JSONL events: `system` (`subtype: "init"` holds `session_id`, `cwd`, `tools`, `mcp_servers`, `permission_mode`, `model`, `qwen_code_version`; no credentials), `assistant` (`message.content`: `text`, `thinking`, `tool_use` blocks), `user` (tool results), `stream_event`, and the terminal `result` (`is_error`, `terminal_reason`, `result`, `error.message`, `permission_denials`). A failed sub-agent emits its own `result` with `is_error: true` in the middle of the stream; the terminal event is the last `result`.
- `terminal_reason`: the adapter accepts `completed` only. Documented other values: `max_tokens`, `model_refusal`, `hook_stopped`, `tool_ended_turn`, `session_token_limit`, `user_prompt_blocked` (with `is_error: false`), and `loop_detected`, `prompt_too_long`, `api_error`, `budget_exceeded`, `cancelled`, `structured_output_missing`, `execution_error` (with `is_error: true`). The field is absent on some exit paths of 0.30.3 (slash-command replies, startup authentication failure); the adapter tolerates the absence on 0.30.3 only.
- Exit codes: 0 — success; 1 — API error, lost session, invalid arguments; 42 — input error; 44 — sandbox failure; 52 — configuration error; 53 — turn limit; 55 — run budget; 130 — cancellation. The sandbox banner and the safe-mode notice go to stderr also on success.
- Resume: `--resume <session-id>` for the same workspace. An unknown id stops the CLI before the model runs (stderr, exit 1). Sessions are stored in `~/.qwen/projects/<cwd>/chats/<session-id>.jsonl`; the adapter verifies the id with `qwen sessions list --json` (local files only, 0.5 s) before a resume.
- Permissions: the `--approval-mode` flag has the highest precedence; no settings file and no environment variable can raise the mode. `auto-edit` approves `edit`, `write_file`, `notebook_edit`, **reads outside the workspace, and web tools**; commands, MCP tools and questions are denied in headless mode (`execution_denied`). `--exclude-tools` unregisters tools; a removed tool is unreachable through `tool_call`, `tool_search`, and sub-agents.
- `--safe-mode` disables context files, hooks, extensions, skills, MCP servers, permission rules, memory, and settings-sourced approval modes. It **removes the `web_search` tool** and makes the CLI **ignore `--core-tools`**.
- Sandbox: `--sandbox sandbox-exec` (macOS) confines writes to the workspace, the temporary and cache directories, `~/.qwen`, `~/.npm`, and `~/.gitconfig`. Tested with the CLI: a write inside the workspace succeeds; a write outside fails with `EPERM`. On Linux the tool execution sandbox (`tools.executionSandbox`) is settings-only. Before a turn the adapter runs `qwen sandbox --verify`: the CLI tries to write a file outside the workspace from inside the sandbox. The adapter refuses a turn when the CLI does not report `Filesystem: workspace-write` and `PASS host-writable outside file denied`.
- Precedence hazards that the adapter neutralizes: `QWEN_SANDBOX` overrides the `--sandbox` flag; an inherited `SANDBOX` marker disables the sandbox; a `SEATBELT_PROFILE` name loads a profile file from the settings directory; `QWEN_SYSTEM_MD` replaces the system prompt; `.env` files and `.qwen/settings.json` in the workspace are honored because folder trust is off by default.
- The CLI starts again inside the sandbox. A signal to the first process leaves the sandboxed agent alive (measured: 66 s after a cancel). `launcher.mjs` starts the CLI in its own process group and signals the group.
- Verified with the adapter and the CLI on macOS: detection, a turn, native resume, a question, an edit inside the workspace, a refused write outside the workspace, `web_fetch` with the policy on, a refused `web_fetch` call with the policy off (also on a resumed session, where the model can still try the tool), and a timeout that stops the sandboxed agent (8.2 s).
- Verified on Linux (Debian 12 arm64, a container, no credentials): detection, all adapter flags in `--help`, the `qwen sandbox --verify` report, the refusal without a sandbox, the sandbox gate with Landlock, the authentication failure (`No auth type is selected` → `IDEA2GO-AGENT-003`), and the process-group stop of `launcher.mjs`. No model turn ran on Linux.
- `getModelOptions()` returns `null`. The installer offers manual model entry or agent settings. It never parses the interactive `/model` menu.
- Not verified at runtime: a model turn on Linux, and versions other than 0.30.3. The adapter verifies the effective posture of each turn and stops the turn when it differs.

## Behavior when a capability is missing

- No `sessionResume` → the orchestrator restores the context itself: the
  message carries the instructions, the approved documents, the ID registry,
  and a brief instruction that points at the workspace files (including the
  complete prior dialogue in `prior-dialogue.md`); it opens a new session
  for each turn.
- No `modelSelection` / `reasoningEffort` → the installer does not ask for
  these parameters; their absence is stated here and in the
  `idea2go agents detect` output.
- No `structuredOutput` → the adapter parses conservatively and reports a
  failure honestly; safety does not depend on it: the draft is read from the
  workspace, not from reply text.
- Agent unavailable (`detect()` = false) → `idea2go start` refuses with a
  clear error; `idea2go doctor` marks the line FAIL. A missing agent is
  never installed without user consent.

## Forbidden agent

Claude is not supported: no adapter, configuration, instructions, tests, or
dependencies are created; `adapters/claude` is absent from the kit, and the
registry rejects the id as unknown.
